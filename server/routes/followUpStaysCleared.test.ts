/** @jest-environment node */
import http from 'node:http';
import { eq } from 'drizzle-orm';
import { communications, contacts, inboundEmails } from '../db/schema.js';
import { createApp } from '../app.js';
import { aggregateBriefingData } from '../lib/briefingAggregator.js';
import fs from 'node:fs';
import path from 'node:path';
import { createContactFromEmail } from '../lib/emailAutomationService.js';
import { FOLLOW_UP_SUBJECT } from '../lib/followUpState.js';
import * as engine from '../lib/emailClassificationEngine.js';
import type { EmailClassificationResult } from '../lib/emailClassificationTypes.js';
import { persistForwardMetadata } from '../lib/emailClassificationService.js';
import { processInboundEmail } from '../lib/inboundEmailProcessingService.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from '../lib/testDb.js';
import {
  SEEKER,
  SEEKER_NAME,
  VENDOR_B,
  vendorBMassResend,
  vendorBQuestionForward,
  vendorBRealReply,
} from '../lib/__fixtures__/pingRecruiterThreads.js';
import { computeReminders } from '../../src/lib/reminders.js';
import type { Application } from '../../src/types/application.js';
import type { Contact } from '../../src/types/contact.js';

// The "I followed up" regression, end to end: the click is saved through the API
// exactly as the store's logFollowUp sends it and state is reloaded from the API.
// `ingest` sets up the thread with "create contact"; mail after the click goes
// through the real inbound processing (`receive`), with the LLM label mocked.
// Every identity is invented.

jest.mock('../lib/emailClassificationEngine.js', () => ({
  ...jest.requireActual('../lib/emailClassificationEngine.js'),
  classifyInboundEmailWithLlm: jest.fn(),
}));

/** A label real mail gets that never reaches "create contact" (below 75, not on its list). */
const followUpRequired: EmailClassificationResult = {
  classification: 'Follow-up Required',
  classificationConfidence: 70,
  companyName: 'Initech',
  positionTitle: 'Solutions Architect',
  recruiterName: 'Omar Vance',
  requiresResponse: false,
  suggestedAction: null,
  actionDueAt: null,
  interviewDetected: false,
  interviewDatetime: null,
  aiSummary: null,
} as unknown as EmailClassificationResult;

const SUBJECT = 'FW: RE: Solutions Architect - Initech - Remote';
// Mon 11-16 12:00 Pacific.
const CLICK = '2026-11-16T20:00:00.000Z';
const at = (day: string) => new Date(`${day}T12:00:00-08:00`);

/** An earlier reply from Omar (Fri 11-13 10:05 AM), forwarded by the seeker. */
const earlierReply = vendorBRealReply
  .replace('Monday, November 23, 2026 9:42 AM', 'Friday, November 13, 2026 10:05 AM')
  .replace('Yes, fully remote, 12 months with a likely extension.', 'Remote, yes. Let me check the length.');

/** The seeker's own later message to Omar (Wed 11-18), not a reply from him. */
const ownNudge = vendorBQuestionForward
  .replace('Friday, November 13, 2026 8:51 AM', 'Wednesday, November 18, 2026 8:30 AM')
  .replace('Before you submit me: is this role fully remote, and what is the contract length?', 'Any news on the contract length?');

async function setup() {
  const db = createTestDb();
  const userId = seedTestUser(db, { email: SEEKER, name: SEEKER_NAME });
  const appId = seedApplication(db, userId, {
    id: 'app-1',
    company: 'Acme Bank',
    roleTitle: 'Solutions Architect',
    status: 'recruiter_screen',
  });
  const saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'test-session-secret-for-follow-up';
  const cookie = `session=${encodeURIComponent(createSessionToken(userId))}`;
  const server = http.createServer(createApp(db));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const ingest = (id: string, textBody: string, receivedAt: string) => {
    seedInboundEmail(db, {
      id,
      fromEmail: SEEKER,
      toEmail: 'inbox@app.example',
      subject: SUBJECT,
      receivedAt,
      payload: JSON.stringify({ TextBody: textBody, FromName: SEEKER_NAME }),
      classification: 'Other',
      classificationConfidence: 85,
    });
    persistForwardMetadata(db, id, { subject: SUBJECT, fromEmail: SEEKER, fromName: SEEKER_NAME, textBody });
    createContactFromEmail(db, userId, id, appId);
  };
  /** Mail arriving after the click, through the real inbound processing. */
  const receive = async (
    id: string,
    textBody: string,
    receivedAt: string,
    { fromEmail = SEEKER, toEmail = 'inbox@app.example', label = followUpRequired } = {},
  ) => {
    jest.mocked(engine.classifyInboundEmailWithLlm).mockResolvedValue(label);
    seedInboundEmail(db, {
      id,
      fromEmail,
      toEmail,
      subject: SUBJECT,
      receivedAt,
      payload: JSON.stringify({ TextBody: textBody, FromName: SEEKER_NAME }),
    });
    await processInboundEmail(db, id, { userId });
  };
  /** Today's "Ping recruiter" cards as a fresh page load would compute them. */
  const pings = async (day: string) => {
    const apps = (await call('GET', '/applications')).body as Application[];
    const contacts = (await call('GET', '/contacts')).body as Contact[];
    return computeReminders(apps, contacts, at(day)).filter((r) => r.type === 'recruiter_no_reply');
  };
  const briefFollowUps = (day: string) => aggregateBriefingData(db, userId, at(day)).followUpNeeded;
  const close = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    process.env.SESSION_SECRET = saved;
  };
  return { db, userId, call, ingest, receive, pings, briefFollowUps, close };
}

/** "I followed up" on Today, saved the way useJobSearchStore.logFollowUp saves it. */
async function clickFollowedUp(ctx: Awaited<ReturnType<typeof setup>>) {
  const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
  expect((await ctx.call('PUT', `/contacts/${omar.id}`, { lastContactDate: '2026-11-16' })).status).toBe(200);
  const logged = await ctx.call('POST', '/communications', {
    applicationId: 'app-1',
    contactId: omar.id,
    channel: 'email',
    direction: 'outbound',
    subject: FOLLOW_UP_SUBJECT,
    body: '',
    occurredAt: CLICK,
  });
  expect(logged.status).toBe(201);
  return omar.id;
}

/** Omar's thread before the click: your question 11-13, his reply 11-13. */
async function threadBeforeClick() {
  const ctx = await setup();
  ctx.ingest('c-question', vendorBQuestionForward, '2026-11-13T16:52:00.000Z');
  ctx.ingest('c-reply-1', earlierReply, '2026-11-13T18:10:00.000Z');
  expect(await ctx.pings('2026-11-18')).toHaveLength(1);
  return ctx;
}

it('the server reads the same follow-up subject the store writes', () => {
  const store = fs.readFileSync(path.join(process.cwd(), 'src', 'store', 'useJobSearchStore.ts'), 'utf8');
  expect(store).toContain(`subject: '${FOLLOW_UP_SUBJECT}',`);
});

describe('"I followed up" stays cleared until the recruiter genuinely replies', () => {
  it('reloaded from the API, the card is gone and stays gone past 3 business days with no reply', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(omar.followedUpAt).toBe(CLICK);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-13T18:05:00.000Z'));
      for (const day of ['2026-11-16', '2026-11-19', '2026-11-20', '2026-11-27', '2026-12-15']) {
        expect({ day, pings: await ctx.pings(day) }).toEqual({ day, pings: [] });
        expect({ day, brief: ctx.briefFollowUps(day) }).toEqual({ day, brief: [] });
      }
    } finally {
      await ctx.close();
    }
  });

  it('a genuine reply after the click brings it back 3 business days later', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      ctx.ingest('c-reply-2', vendorBRealReply, '2026-11-23T17:45:00.000Z');
      expect(await ctx.pings('2026-11-25')).toEqual([]);
      const [card] = await ctx.pings('2026-11-26');
      expect(card?.title).toBe('Ping recruiter: Acme Bank');
      expect(ctx.briefFollowUps('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it('re-processing an older reply after a new one does not hide the card again', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      ctx.ingest('c-reply-2', vendorBRealReply, '2026-11-23T17:45:00.000Z');
      // Forwarding it again restarts the contact date (11-24), as it did before.
      ctx.ingest('c-reply-1-again', earlierReply, '2026-11-24T15:00:00.000Z');
      expect(await ctx.pings('2026-11-30')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it('a reply labelled Follow-up Required at 70 (never "create contact") still brings it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-reply-2', vendorBRealReply, '2026-11-23T17:45:00.000Z');
      // The label really is one "create contact" never sees.
      const stored = ctx.db.select().from(inboundEmails).where(eq(inboundEmails.id, 'r-reply-2')).get();
      expect({ label: stored?.classification, confidence: stored?.classificationConfidence }).toEqual({
        label: 'Follow-up Required',
        confidence: 70,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-23T17:42:00.000Z'));
      // Their reply restarts the clock: quiet for 3 business days, then a nudge.
      expect(await ctx.pings('2026-11-25')).toEqual([]);
      expect(await ctx.pings('2026-11-26')).toHaveLength(1);
      expect(ctx.briefFollowUps('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it('a Not Job Related email from the recruiter is not their reply', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-newsletter', 'Our office is closed for the holidays.\n\nOmar', '2026-11-23T17:45:00.000Z', {
        fromEmail: VENDOR_B,
        toEmail: SEEKER,
        label: { ...followUpRequired, classification: 'Not Job Related' } as EmailClassificationResult,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-13T18:05:00.000Z'));
      expect(await ctx.pings('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it("an applicant-tracking no-reply contact's status mail is not a reply", async () => {
    const ctx = await setup();
    try {
      ctx.db
        .insert(contacts)
        .values({
          id: 'c-ats',
          userId: ctx.userId,
          applicationId: 'app-1',
          name: 'Acme Careers',
          email: 'no-reply@ats-example.test',
          lastContactDate: '2026-11-10',
          createdAt: '2026-11-10T00:00:00.000Z',
          updatedAt: '2026-11-10T00:00:00.000Z',
        })
        .run();
      expect(await ctx.pings('2026-11-16')).toHaveLength(1);
      const logged = await ctx.call('POST', '/communications', {
        applicationId: 'app-1',
        contactId: 'c-ats',
        channel: 'email',
        direction: 'outbound',
        subject: FOLLOW_UP_SUBJECT,
        body: '',
        occurredAt: CLICK,
      });
      expect(logged.status).toBe(201);
      await ctx.receive('r-ats', 'Your application status has been updated.', '2026-11-23T17:45:00.000Z', {
        fromEmail: 'no-reply@ats-example.test',
        toEmail: SEEKER,
        label: { ...followUpRequired, classification: 'General Update', recruiterName: null } as unknown as EmailClassificationResult,
      });
      const ats = ctx.db.select().from(contacts).where(eq(contacts.id, 'c-ats')).get();
      expect({ lastReplyAt: ats?.lastReplyAt ?? null, lastContactDate: ats?.lastContactDate }).toEqual({
        lastReplyAt: null,
        lastContactDate: '2026-11-10',
      });
    } finally {
      await ctx.close();
    }
  });

  it('"create contact" on a forwarded no-reply status email does not record a reply either', async () => {
    const ctx = await threadBeforeClick();
    try {
      ctx.ingest(
        'c-ats-forward',
        `________________________________
From: Acme Careers <no-reply@ats-example.test>
Sent: Monday, November 23, 2026 9:00 AM
To: Jordan Pike <${SEEKER}>
Subject: RE: Solutions Architect - Initech - Remote


Your application status has been updated.
`,
        '2026-11-23T17:05:00.000Z',
      );
      const ats = ((await ctx.call('GET', '/contacts')).body as Contact[]).find(
        (c) => c.email === 'no-reply@ats-example.test',
      );
      expect(ats).toBeDefined();
      expect(ats?.lastReplyAt ?? null).toBeNull();
    } finally {
      await ctx.close();
    }
  });

  const quotedFollowUp = `________________________________
From: Jordan Pike <${SEEKER}>
Sent: Monday, November 16, 2026 11:55 AM
To: Omar Vance <${VENDOR_B}>
Subject: RE: Solutions Architect - Initech - Remote


Hi Omar, any update on the contract length?

Jordan
`;

  it.each([
    ['an Outlook header block', quotedFollowUp],
    ['-----Original Message-----', quotedFollowUp.replace('________________________________', '-----Original Message-----')],
  ])("the recruiter's direct reply quoting your follow-up under %s brings it back", async (_label, quote) => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-direct', `Hi Jordan,\n\nStill waiting on the client.\n\nOmar\n\n${quote}`, '2026-11-23T17:45:00.000Z', {
        fromEmail: VENDOR_B,
        toEmail: SEEKER,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-23T17:45:00.000Z'));
      expect(await ctx.pings('2026-11-25')).toEqual([]);
      expect(await ctx.pings('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  const ownEarlier = `________________________________
From: Omar Vance <${VENDOR_B}>
Sent: Thursday, November 12, 2026 2:10 PM
To: Jordan Pike <${SEEKER}>
Subject: Solutions Architect - Initech - Remote


Hi Jordan,

Solutions Architect, Initech, remote, 12-month contract. Interested?

Omar
`;

  it.each([
    ['his own earlier email', ownEarlier],
    ['his own mass mail', vendorBMassResend],
  ])("the recruiter's direct reply quoting %s brings it back", async (_label, quote) => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-self-quote', `Hi Jordan,\n\nChecking in on my note below.\n\nOmar\n\n${quote}`, '2026-11-23T17:45:00.000Z', {
        fromEmail: VENDOR_B,
        toEmail: SEEKER,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-23T17:45:00.000Z'));
      expect(await ctx.pings('2026-11-25')).toEqual([]);
      expect(await ctx.pings('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  // createContactFromEmail never saves your own address (its "ownAddresses"
  // guard), so the label that reaches "create contact" adds no duplicate.
  it('a direct Scheduling reply quoting your follow-up adds no contact under your own address', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-schedule', `Hi Jordan,\n\nCan you talk Tuesday at 10?\n\nOmar\n\n${quotedFollowUp}`, '2026-11-23T17:45:00.000Z', {
        fromEmail: VENDOR_B,
        toEmail: SEEKER,
        label: { ...followUpRequired, classification: 'Scheduling', classificationConfidence: 90 } as EmailClassificationResult,
      });
      const all = (await ctx.call('GET', '/contacts')).body as Contact[];
      expect(all.filter((c) => c.email === SEEKER)).toEqual([]);
      const [omar] = all.filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-23T17:45:00.000Z'));
    } finally {
      await ctx.close();
    }
  });

  it('a direct reply whose role title is worded differently still counts (one contact has that address)', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-retitled', 'Hi Jordan,\n\nThe client is still deciding.\n\nOmar', '2026-11-23T17:45:00.000Z', {
        fromEmail: VENDOR_B,
        toEmail: SEEKER,
        label: { ...followUpRequired, positionTitle: 'Senior Cloud Engineer' } as EmailClassificationResult,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-23T17:45:00.000Z'));
      expect(await ctx.pings('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it('a reply you log by hand brings it back 3 business days later', async () => {
    const ctx = await threadBeforeClick();
    try {
      const omarId = await clickFollowedUp(ctx);
      const logged = await ctx.call('POST', '/communications', {
        applicationId: 'app-1',
        contactId: omarId,
        channel: 'phone',
        direction: 'inbound',
        subject: 'Omar called back',
        body: '',
        occurredAt: '2026-11-23T19:00:00.000Z',
      });
      expect(logged.status).toBe(201);
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(omar.lastReplyAt).toBe('2026-11-23T19:00:00.000Z');
      expect(await ctx.pings('2026-11-25')).toEqual([]);
      expect(await ctx.pings('2026-11-26')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it('a hand-logged reply dated in the future counts as now, not later', async () => {
    const ctx = await threadBeforeClick();
    try {
      const omarId = await clickFollowedUp(ctx);
      const before = Date.now();
      await ctx.call('POST', '/communications', {
        applicationId: 'app-1',
        contactId: omarId,
        channel: 'phone',
        direction: 'inbound',
        subject: 'Omar called back',
        body: '',
        occurredAt: '2099-01-01T00:00:00.000Z',
      });
      const omar = ctx.db.select().from(contacts).where(eq(contacts.id, omarId)).get();
      expect(Date.parse(omar?.lastReplyAt ?? '')).toBeGreaterThanOrEqual(before);
      expect(Date.parse(omar?.lastReplyAt ?? '')).toBeLessThanOrEqual(Date.now());
    } finally {
      await ctx.close();
    }
  });

  it("logging a reply against another user's contact changes nothing", async () => {
    const ctx = await threadBeforeClick();
    try {
      const omarId = await clickFollowedUp(ctx);
      const other = seedTestUser(ctx.db, { id: 'user-other-2', email: 'quill.ash@example.test', name: 'Quill Ash' });
      const { followedUpAtByContact } = await import('../lib/followUpState.js');
      const { recordLoggedReply } = await import('../lib/followUpState.js');
      recordLoggedReply(ctx.db, other, omarId, '2026-11-23T19:00:00.000Z');
      expect(followedUpAtByContact(ctx.db, ctx.userId).get(omarId)).toBe(CLICK);
      const omar = ctx.db.select().from(contacts).where(eq(contacts.id, omarId)).get();
      expect(Date.parse(omar?.lastReplyAt ?? '')).toBe(Date.parse('2026-11-13T18:05:00.000Z'));
    } finally {
      await ctx.close();
    }
  });

  it('"create contact" on a second no-reply status email for an existing contact records no reply', async () => {
    const ctx = await threadBeforeClick();
    try {
      const status = (sent: string) => `________________________________
From: Acme Careers <no-reply@ats-example.test>
Sent: ${sent}
To: Jordan Pike <${SEEKER}>
Subject: RE: Solutions Architect - Initech - Remote


Your application status has been updated.
`;
      ctx.ingest('c-ats-1', status('Monday, November 23, 2026 9:00 AM'), '2026-11-23T17:05:00.000Z');
      ctx.ingest('c-ats-2', status('Tuesday, November 24, 2026 9:00 AM'), '2026-11-24T17:05:00.000Z');
      const ats = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter(
        (c) => c.email === 'no-reply@ats-example.test',
      );
      expect(ats).toHaveLength(1);
      expect(ats[0].lastReplyAt ?? null).toBeNull();
    } finally {
      await ctx.close();
    }
  });

  it('through the real processing, a bulk re-send still does not bring it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      await ctx.receive('r-resend', vendorBMassResend, '2026-11-23T17:45:00.000Z');
      expect(await ctx.pings('2026-12-15')).toEqual([]);
      expect(ctx.briefFollowUps('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('the earlier reply re-forwarded from another of your addresses does not bring it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      // From another address of yours, with your main address in To (that is
      // how it is known to be yours).
      await ctx.receive('r-alias', earlierReply, '2026-11-24T15:00:00.000Z', {
        fromEmail: 'jordan.alt@seeker-mail.example',
        toEmail: `inbox@app.example, ${SEEKER}`,
      });
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(Date.parse(omar.lastReplyAt ?? '')).toBe(Date.parse('2026-11-13T18:05:00.000Z'));
      expect(await ctx.pings('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('a closed thread on the role is not someone to chase in the brief either', async () => {
    const ctx = await threadBeforeClick();
    try {
      ctx.db
        .insert(contacts)
        .values({
          id: 'c-closed-vendor',
          userId: ctx.userId,
          applicationId: 'app-1',
          name: 'Rae Moss',
          email: 'rae.moss@vendor-c.example',
          lastContactDate: '2026-11-02',
          threadClosedAt: '2026-11-03T00:00:00.000Z',
          createdAt: '2026-11-02T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
        })
        .run();
      await clickFollowedUp(ctx);
      expect(await ctx.pings('2026-12-15')).toEqual([]);
      expect(ctx.briefFollowUps('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('a bulk re-send (you in Bcc, same job) does not bring it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      ctx.ingest('c-resend', vendorBMassResend, '2026-11-23T17:45:00.000Z');
      expect(await ctx.pings('2026-12-15')).toEqual([]);
      expect(ctx.briefFollowUps('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('a duplicate import of the earlier reply does not bring it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      ctx.ingest('c-reply-1-again', earlierReply, '2026-11-24T15:00:00.000Z');
      expect(await ctx.pings('2026-12-15')).toEqual([]);
      expect(ctx.briefFollowUps('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('your own later message to the recruiter does not bring it back', async () => {
    const ctx = await threadBeforeClick();
    try {
      await clickFollowedUp(ctx);
      ctx.ingest('c-own-nudge', ownNudge, '2026-11-18T16:35:00.000Z');
      expect(await ctx.pings('2026-12-15')).toEqual([]);
      expect(ctx.briefFollowUps('2026-12-15')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('with a second recruiter on the role, the click still restarts the clock for both surfaces', async () => {
    const ctx = await threadBeforeClick();
    try {
      ctx.db
        .insert(contacts)
        .values({
          id: 'c-other-vendor',
          userId: ctx.userId,
          applicationId: 'app-1',
          name: 'Rae Moss',
          email: 'rae.moss@vendor-c.example',
          lastContactDate: '2026-11-02',
          createdAt: '2026-11-02T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
        })
        .run();
      await clickFollowedUp(ctx);
      expect(await ctx.pings('2026-11-17')).toEqual([]);
      expect(ctx.briefFollowUps('2026-11-17')).toEqual([]);
      // Later, the other recruiter is still chased: by name on Today, and in the brief.
      const [card] = await ctx.pings('2026-12-15');
      expect(card?.description).toContain('Rae Moss');
      expect(ctx.briefFollowUps('2026-12-15')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });

  it("another user's follow-up for the same contact id clears nothing", async () => {
    const ctx = await threadBeforeClick();
    try {
      const [omar] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      const otherUser = seedTestUser(ctx.db, { id: 'user-other', email: 'quill.ash@example.test', name: 'Quill Ash' });
      ctx.db
        .insert(communications)
        .values({
          id: 'other-user-follow-up',
          userId: otherUser,
          applicationId: 'app-1',
          contactId: omar.id,
          channel: 'email',
          direction: 'outbound',
          subject: FOLLOW_UP_SUBJECT,
          body: '',
          occurredAt: CLICK,
          createdAt: CLICK,
          updatedAt: CLICK,
        })
        .run();
      const [reloaded] = ((await ctx.call('GET', '/contacts')).body as Contact[]).filter((c) => c.email === VENDOR_B);
      expect(reloaded.followedUpAt ?? null).toBeNull();
      expect(await ctx.pings('2026-11-19')).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });
});
