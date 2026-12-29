/** @jest-environment node */
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { getActivityMetrics } from './activityMetrics.js';
import { autoArchiveForUser, quietApplications, reopenAutoArchived, runAutoArchive } from './autoArchive.js';
import {
  applyThreadSignals,
  resolvePendingApproval,
  runEmailAutomation,
  setEmailApplicationLink,
  updatePipelineFromEmail,
} from './emailAutomationService.js';
import { applySafeAutomationRules } from './emailProcessingAutomation.js';
import { pipelineNumbers } from './pipelineNumbers.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from './testDb.js';

// Invented identities throughout.
const NOW = new Date('2026-12-28T18:00:00.000Z');
const OLD = '2026-10-01T00:00:00.000Z';
const RECENT = '2026-12-20T00:00:00.000Z';

type Db = ReturnType<typeof createTestDb>;
let db: Db;
let userId: string;

beforeEach(() => {
  db = createTestDb();
  userId = seedTestUser(db);
});

const app = (id = 'app-1') =>
  db.select().from(schema.applications).where(eq(schema.applications.id, id)).get()!;
const quietIds = (days = 30) => quietApplications(db, userId, days, NOW).map((a) => a.id);
const seedApp = (overrides: Parameters<typeof seedApplication>[2] = {}) =>
  seedApplication(db, userId, { createdAt: OLD, company: 'Borealis', roleTitle: 'Platform Lead', ...overrides });
const stamps = { createdAt: OLD, updatedAt: OLD };

function seedContact(overrides: Partial<typeof schema.contacts.$inferInsert> = {}) {
  db.insert(schema.contacts)
    .values({
      id: 'c-1',
      userId,
      applicationId: 'app-1',
      name: 'Lena Ortiz',
      email: 'lena.ortiz@borealis.example',
      ...stamps,
      ...overrides,
    })
    .run();
}

function seedEmail(overrides: Parameters<typeof seedInboundEmail>[1] = {}) {
  return seedInboundEmail(db, {
    id: 'e-1',
    fromEmail: 'lena.ortiz@borealis.example',
    receivedAt: '2026-12-30T17:00:00.000Z',
    classification: 'Scheduling',
    classificationConfidence: 95,
    companyName: 'Borealis',
    positionTitle: 'Platform Lead',
    recruiterName: 'Lena Ortiz',
    subject: 'Intro call with Lena Ortiz',
    ...overrides,
  });
}

const userEmail = () => db.select().from(schema.users).where(eq(schema.users.id, userId)).get()!.email;
const archiveAll = () => autoArchiveForUser(db, userId, 30, NOW);

describe('which roles are quiet', () => {
  it('takes Saved and Applied only', () => {
    for (const status of [
      'saved',
      'applied',
      'recruiter_screen',
      'interviewing',
      'final_round',
      'offer',
      'rejected',
      'ghosted',
    ]) {
      seedApp({ id: status, status });
    }
    expect(quietIds().sort()).toEqual(['applied', 'saved']);
  });

  it('counts from the last activity: 30 days is quiet, one day less is not', () => {
    seedApp({ id: 'at-30', updatedAt: '2026-11-28T18:00:00.000Z' });
    seedApp({ id: 'under-30', updatedAt: '2026-11-28T18:00:01.000Z' });
    expect(quietIds()).toEqual(['at-30']);
  });

  it.each<[string, () => void]>([
    ['a contact in touch recently', () => seedContact({ lastContactDate: '2026-12-20' })],
    ['a recent reply', () => seedContact({ lastReplyAt: RECENT })],
    [
      'a recent message',
      () =>
        db
          .insert(schema.communications)
          .values({ id: 'm-1', userId, applicationId: 'app-1', occurredAt: RECENT, ...stamps })
          .run(),
    ],
    [
      'an interview ahead',
      () =>
        db
          .insert(schema.interviews)
          .values({ id: 'i-1', userId, applicationId: 'app-1', scheduledAt: '2027-01-15T18:00:00.000Z', ...stamps })
          .run(),
    ],
    [
      'an open task',
      () =>
        db
          .insert(schema.followUpTasks)
          .values({ id: 't-1', userId, applicationId: 'app-1', title: 'Send portfolio', dueDate: OLD, ...stamps })
          .run(),
    ],
    [
      'an approval waiting for you',
      () => {
        seedEmail({ receivedAt: OLD });
        db.insert(schema.emailAutomationPendingApprovals)
          .values({
            id: 'p-1',
            userId,
            inboundEmailId: 'e-1',
            applicationId: 'app-1',
            approvalType: 'pipeline_update',
            proposedStatus: 'recruiter_screen',
            confidence: 60,
            reason: 'low_confidence_classification',
            createdAt: OLD,
          })
          .run();
      },
    ],
  ])('leaves a role with %s alone', (_what, seed) => {
    seedApp();
    expect(quietIds()).toEqual(['app-1']);
    seed();
    expect(quietIds()).toEqual([]);
  });
});

describe('mail that changed nothing on the role', () => {
  // From an address that isn't a saved contact, so only matching ties it to the role.
  const mail = (overrides: Parameters<typeof seedEmail>[0] = {}) =>
    seedEmail({
      fromEmail: 'talent@borealis.example',
      recruiterName: null,
      subject: 'An update',
      receivedAt: '2026-12-10T17:00:00.000Z',
      ...overrides,
    });

  it.each(['Follow-up Required', 'General Update', 'Other', null])('keeps the role open (%s)', (classification) => {
    seedApp();
    mail({ classification });
    expect(quietIds()).toEqual([]);
  });

  it('keeps every role at the company open when it names none', () => {
    seedApp({ id: 'lead' });
    seedApp({ id: 'analyst', roleTitle: 'Data Analyst' });
    seedApp({ id: 'elsewhere', company: 'Cinder Labs' });
    mail({ classification: 'General Update', positionTitle: null });
    expect(quietIds()).toEqual(['elsewhere']);
  });

  it.each(['Not Job Related', 'Already Submitted Elsewhere'])(
    'counts mail from a saved contact even when it is labelled %s',
    (classification) => {
      seedApp();
      seedContact();
      mail({ classification, fromEmail: 'Lena Ortiz <Lena.Ortiz@borealis.example>', companyName: null, positionTitle: null });
      expect(quietIds()).toEqual([]);
    },
  );

  it('counts a booking that names only the contact, whatever else its company resembles', () => {
    seedApp();
    seedContact();
    seedApp({ id: 'active', company: 'Talent C', roleTitle: 'Analyst', status: 'interviewing' });
    seedApp({ id: 'group', company: 'Talent C Group', roleTitle: 'Buyer' });
    seedApp({ id: 'partners', company: 'Talent C Partners', roleTitle: 'Planner' });
    db.insert(schema.contacts)
      .values({ id: 'c-2', userId, applicationId: 'active', name: 'Lena Ortiz Ramos', email: 'l@talent-c.example', ...stamps })
      .run();
    mail({ classification: 'Scheduling', companyName: 'Talent C', positionTitle: null, recruiterName: 'Lena Ortiz', fromEmail: 'no-reply@calendar.example', subject: 'Intro call' });
    expect(quietIds()).not.toContain('app-1');
  });

  // A hiring system's no-reply address, saved as a contact, writes for many employers.
  it.each<[string, (shared: string) => Parameters<typeof seedEmail>[0]]>([
    ['sent to the app', (shared) => ({ fromEmail: shared })],
    ['forwarded by you', (shared) => ({ fromEmail: userEmail(), originalSenderEmail: shared })],
  ])('ignores mail about another company from a shared address saved as a contact (%s)', (_how, from) => {
    for (const shared of ['no-reply@us.greenhouse-mail.io', 'no-reply@ashbyhq.com']) {
      seedApp({ id: shared });
      seedContact({ id: shared, applicationId: shared, name: 'Borealis Hiring Team', email: shared });
      mail({ id: shared, classification: 'Application Confirmation', companyName: 'Cinder Labs', positionTitle: null, ...from(shared) });
    }
    expect(quietIds()).toHaveLength(2);
  });

  it('still counts mail about this company from a shared address', () => {
    seedApp();
    seedContact({ name: 'Borealis Hiring Team', email: 'no-reply@ashbyhq.com' });
    mail({ classification: 'General Update', fromEmail: 'no-reply@ashbyhq.com', positionTitle: null });
    expect(quietIds()).toEqual([]);
  });

  it('counts mail from a person who writes through a hiring system', () => {
    seedApp();
    seedContact({ email: 'lena.ortiz@hire.lever.co' });
    mail({ classification: 'Other', fromEmail: 'lena.ortiz@hire.lever.co', companyName: null, positionTitle: null });
    expect(quietIds()).toEqual([]);
  });

  it.each(['applied', 'rejected'])('counts mail for the role it names, not a similar one (named role %s)', (status) => {
    seedApp({ id: 'kites', roleTitle: 'Workshop Manager, Kites' });
    seedApp({ id: 'lanterns', roleTitle: 'Workshop Manager, Lanterns', status });
    mail({ classification: 'Rejection', positionTitle: 'Workshop Manager, Lanterns' });
    expect(quietIds()).toEqual(['kites']);
  });

  it('keeps a role open when the named title is another company’s', () => {
    seedApp({ roleTitle: 'Workshop Manager, Kites' });
    seedApp({ id: 'elsewhere', company: 'Cinder Labs', roleTitle: 'Workshop Manager, Lanterns' });
    seedApp({ id: 'namesake', company: 'Borealis Health', roleTitle: 'Workshop Manager, Lanterns', status: 'rejected' });
    mail({ classification: 'Rejection', positionTitle: 'Workshop Manager, Lanterns' });
    expect(quietIds()).toEqual(['elsewhere']);
  });

  it.each([
    ['Sr. Kite Designer', 'Senior Kite Designer, Festival Displays (Remote - US)'],
    ['VP Kites', 'Vice President of Kites'],
    ['Workshop Manager, Lanterns', 'Workshop Manager, Kites'],
    ['Platform Lead', 'Unknown role'],
  ])('keeps the only role there open when mail names "%s" and it is "%s"', (named, roleTitle) => {
    seedApp({ roleTitle });
    mail({ classification: 'Follow-up Required', positionTitle: named });
    expect(quietIds()).toEqual([]);
  });

  it('keeps a role open when mail names it without its team, even if an old role had that title', () => {
    seedApp({ roleTitle: 'Senior Kite Designer, Festivals' });
    seedApp({ id: 'old', roleTitle: 'Senior Kite Designer', status: 'rejected' });
    mail({ classification: 'Follow-up Required', positionTitle: 'Senior Kite Designer' });
    expect(quietIds()).toEqual([]);
  });

  it.each([
    ['Sr. Kite Designer', 'Senior Kite Designer'],
    ['VP Kites', 'Vice President, Kites'],
    ['Kite Designer 2', 'Kite Designer II'],
    ['Kite Designer, Senior', 'Senior Kite Designer'],
    ['Front-end Kite Engineer', 'Frontend Kite Engineer'],
    ['Kite Designer & Builder', 'Kite Designer and Builder'],
    ['Kite Designer', 'Kite Designer, Festivals'],
    ['Kite Designer (Remote - US)', 'Kite Designer, Festivals'],
    ['Kite Designer (Hybrid)', 'Kite Designer (Contract)'],
    ['Unknown role', 'Kite Designer'],
  ])('keeps "%s" open when mail names it as an old rejected role did: "%s"', (live, old) => {
    for (const [roleTitle, named] of [[live, old], [old, live]]) {
      seedApp({ id: roleTitle, roleTitle });
      seedApp({ id: 'old', roleTitle: named, status: 'rejected' });
      mail({ id: named, classification: 'Follow-up Required', positionTitle: named });
      expect(quietIds()).toEqual([]);
      db.delete(schema.applications).run();
    }
  });

  it('keeps a role open when the subject names it too', () => {
    seedApp({ roleTitle: 'Workshop Manager, Kites' });
    seedApp({ id: 'lanterns', roleTitle: 'Workshop Manager, Lanterns', status: 'rejected' });
    mail({ classification: 'Other', positionTitle: 'Workshop Manager, Lanterns', subject: 'From Workshop Manager, Lanterns to Workshop Manager, Kites' });
    expect(quietIds()).toEqual([]);
  });

  it('keeps a role open when the named title is at a company that only shares a word', () => {
    seedApp({ company: 'Borealis Inc', roleTitle: 'Workshop Manager, Kites' });
    seedApp({ id: 'lanterns', company: 'Borealis Health', roleTitle: 'Workshop Manager, Lanterns', status: 'rejected' });
    mail({ classification: 'Other', positionTitle: 'Workshop Manager, Lanterns' });
    expect(quietIds()).toEqual([]);
  });

  it('counts a booking with your contact even when another role has its title', () => {
    seedApp({ roleTitle: 'Workshop Manager, Kites' });
    seedContact();
    seedApp({ id: 'lanterns', roleTitle: 'Workshop Manager, Lanterns', status: 'rejected' });
    mail({ classification: 'Scheduling', positionTitle: 'Workshop Manager, Lanterns', fromEmail: 'no-reply@calendar.example', subject: 'Intro call with Lena Ortiz' });
    expect(quietIds()).toEqual([]);
  });

  it('an email you linked to one role says nothing about another', () => {
    seedApp();
    seedApp({ id: 'other', roleTitle: 'Data Analyst', status: 'interviewing' });
    mail({ classification: 'General Update', positionTitle: null });
    expect(quietIds()).toEqual([]);
    setEmailApplicationLink(db, userId, 'e-1', 'other');
    expect(quietIds()).toEqual(['app-1']);
  });

  it.each<[string, Parameters<typeof seedEmail>[0]]>([
    ['is older than the quiet days', { receivedAt: '2026-11-01T17:00:00.000Z' }],
    ['is not job related', { classification: 'Not Job Related' }],
    ['is about another company', { companyName: 'Cinder Labs', fromEmail: 'talent@cinder.example' }],
    ['was deleted', { deletedAt: RECENT }],
    ['is another user’s', { toEmail: 'bram@example.test' }],
  ])('does not when it %s', (_why, overrides) => {
    seedApp();
    seedTestUser(db, { id: 'user-2', email: 'bram@example.test' });
    mail(overrides);
    expect(quietIds()).toEqual(['app-1']);
  });
});

describe('archiving', () => {
  it('archives and remembers the stage; running again changes nothing', () => {
    seedApp({ status: 'saved' });
    expect(archiveAll()).toBe(1);
    expect(app()).toMatchObject({
      status: 'ghosted',
      autoArchivedFrom: 'saved',
      autoArchivedAt: NOW.toISOString(),
    });
    const before = app();
    expect(archiveAll()).toBe(0);
    expect(app()).toEqual(before);
  });

  it('runs only for users who turned it on, on their own roles', () => {
    seedApp();
    const other = seedTestUser(db, { id: 'user-2', email: 'bram@example.test' });
    seedApplication(db, other, { id: 'app-other', createdAt: OLD });
    expect(runAutoArchive(db, NOW)).toBe(0);

    db.update(schema.users).set({ autoArchiveDays: 30 }).where(eq(schema.users.id, userId)).run();
    expect(runAutoArchive(db, NOW)).toBe(1);
    expect(app().status).toBe('ghosted');
    expect(app('app-other').status).toBe('applied');
  });

  it('a reopened role is not archived again on the next run', () => {
    seedApp();
    autoArchiveForUser(db, userId, 30, new Date());
    expect(reopenAutoArchived(db, userId, 'app-1')).toBe(true);
    expect(app()).toMatchObject({ status: 'applied', autoArchivedAt: null, autoArchivedFrom: null });
    expect(autoArchiveForUser(db, userId, 30, new Date())).toBe(0);
  });

  it('does not count an archived Saved role as an application', () => {
    // Mid-month, so the month is the same in every timezone.
    const midMonth = '2026-10-14T20:00:00.000Z';
    seedApp({ id: 'was-saved', status: 'saved', createdAt: midMonth, updatedAt: midMonth });
    seedApp({ id: 'was-applied', status: 'applied', createdAt: midMonth, updatedAt: midMonth });
    expect(archiveAll()).toBe(2);
    expect(getActivityMetrics(db, userId, new Date(midMonth)).applicationsThisMonth).toBe(1);
    const roles = db.select().from(schema.applications).all();
    expect(pipelineNumbers(roles, [], NOW).responseRate.rolesInRate).toBe(1);
  });
});

describe('a new email about an auto-archived role', () => {
  const run = () => applySafeAutomationRules(db, userId, 'e-1');

  it('reopens it and then moves it on, as if it was never archived', () => {
    seedApp();
    archiveAll();
    seedEmail();
    run();
    expect(app()).toMatchObject({ status: 'recruiter_screen', autoArchivedAt: null, autoArchivedFrom: null });
  });

  it('finds it from a booking that names only the contact', () => {
    seedApp();
    seedContact();
    archiveAll();
    seedEmail({ fromEmail: 'no-reply@calendar.example', companyName: 'Talent C', positionTitle: null });
    run();
    expect(app().status).toBe('recruiter_screen');
  });

  it('ends at Rejected when the late reply is a rejection', () => {
    seedApp();
    archiveAll();
    seedEmail({ classification: 'Rejection', subject: 'Your application' });
    run();
    expect(app()).toMatchObject({ status: 'rejected', autoArchivedAt: null });
  });

  it('reopens it on a genuine reply from its contact, whatever the label', () => {
    seedApp();
    seedContact();
    archiveAll();
    seedEmail({ classification: 'Follow-up Required', classificationConfidence: 40, companyName: null, positionTitle: null });
    applyThreadSignals(db, userId, 'e-1');
    expect(app().status).toBe('applied');
  });

  it('reopens it when you link the email by hand', () => {
    seedApp();
    archiveAll();
    seedEmail({ companyName: null, positionTitle: null });
    expect(setEmailApplicationLink(db, userId, 'e-1', 'app-1')).toBe(true);
    expect(app().status).toBe('applied');
  });

  it('reopens it when you link an email from before the archive', () => {
    seedApp();
    archiveAll();
    seedEmail({ receivedAt: '2026-12-25T17:00:00.000Z', companyName: null, positionTitle: null });
    setEmailApplicationLink(db, userId, 'e-1', 'app-1');
    expect(app().status).toBe('applied');
  });

  it('reopens it when you run the actions on an email from before the archive', () => {
    seedApp();
    archiveAll();
    seedEmail({ receivedAt: '2026-11-01T17:00:00.000Z' });
    runEmailAutomation(db, userId, 'e-1');
    expect(app()).toMatchObject({ status: 'recruiter_screen', autoArchivedAt: null });
  });

  it('reopens nothing when it fits two roles', () => {
    seedApp();
    archiveAll();
    seedApp({ id: 'app-2', roleTitle: 'Data Analyst' });
    seedEmail({ classification: 'General Update', positionTitle: null, fromEmail: 'talent@borealis.example', recruiterName: null, subject: 'An update' });
    run();
    expect(app().status).toBe('ghosted');
  });

  // Which of two roles it means is yours to say, exactly as if neither was archived.
  it.each(['Offer', 'Interview Request', 'Scheduling', 'Recruiter Outreach'])(
    'still asks you about a late %s that fits two roles, and approving it reopens the role',
    (classification) => {
      const late = { classification, classificationConfidence: 60, positionTitle: null, fromEmail: 'talent@borealis.example', recruiterName: null, subject: 'An update' };
      const approvals = () =>
        db
          .select()
          .from(schema.emailAutomationPendingApprovals)
          .all()
          .filter((a) => a.approvalType === 'pipeline_update')
          .map(({ applicationId, proposedStatus }) => ({ applicationId, proposedStatus }));
      const setUp = (archived: boolean) => {
        db = createTestDb();
        userId = seedTestUser(db);
        seedApp();
        if (archived) archiveAll();
        seedApp({ id: 'app-2', roleTitle: 'Data Analyst' });
        seedEmail(late);
        run();
      };
      setUp(false);
      const expected = approvals();
      expect(expected).toHaveLength(1);
      setUp(true);
      expect(approvals()).toEqual(expected);
      expect(app().status).toBe('ghosted');

      const pending = db.select().from(schema.emailAutomationPendingApprovals).all();
      const approval = pending.find((a) => a.approvalType === 'pipeline_update')!;
      resolvePendingApproval(db, userId, approval.id, 'approved');
      expect(app()).toMatchObject({ status: expected[0].proposedStatus, autoArchivedAt: null });
    },
  );

  it('does not reopen it for mail from before the archive, or mail not about this role', () => {
    seedApp();
    archiveAll();
    seedEmail({ receivedAt: '2026-10-02T00:00:00.000Z' });
    run();
    expect(app().status).toBe('ghosted');

    db.update(schema.inboundEmails)
      .set({ receivedAt: '2026-12-30T17:00:00.000Z', classification: 'Already Submitted Elsewhere' })
      .run();
    run();
    expect(app().status).toBe('ghosted');
  });

  it('never reopens a role you archived yourself', () => {
    seedApp({ status: 'ghosted' });
    seedEmail();
    run();
    setEmailApplicationLink(db, userId, 'e-1', 'app-1');
    expect(app().status).toBe('ghosted');
  });

  it("cannot reach another user's role", () => {
    seedApp();
    archiveAll();
    seedTestUser(db, { id: 'user-2', email: 'bram@example.test' });
    expect(reopenAutoArchived(db, 'user-2', 'app-1')).toBe(false);
    expect(app().status).toBe('ghosted');
  });

  it('still lets a re-analysis make the stage change', () => {
    seedApp();
    archiveAll();
    seedEmail();
    // Reopened by the contact path first; the stage move has not happened yet.
    updatePipelineFromEmail(db, userId, 'e-1', { applicationId: 'app-1', status: 'applied', force: true });
    expect(app().status).toBe('applied');
    const actions = db.select().from(schema.emailAutomationAuditLog).all().map((r) => r.actionType);
    expect(actions).toContain('reopen_application');
  });
});
