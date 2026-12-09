/** @jest-environment node */
import { eq } from 'drizzle-orm';
import {
  applications,
  contacts,
  emailAutomationPendingApprovals,
} from '../db/schema.js';
import { matchEmailToApplications, roleMatchScore } from './emailApplicationMatcher.js';
import { applySafeAutomationRules } from './emailProcessingAutomation.js';
import { createId, nowIso } from './id.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from './testDb.js';

/**
 * An Application Confirmation announces a NEW application. A forwarded
 * confirmation for one role was attached to an older, rejected application
 * for a different role at the same company: the two titles shared one weak
 * token ("Senior"), so the role-conflict guard (score === 0) let it through,
 * and sender-is-a-contact (+40) plus exact company (+30) cleared the 70
 * threshold. No application was created, so the day's count came up short.
 *
 * A confirmation may join an existing application only when the role is the
 * same and that application is still open.
 */
const SENDER = 'talent@acme-containers.example';
const COMPANY = 'Acme Containers';
const OLD_ROLE = 'Senior Manager, Widgets (Platform)';
const NEW_ROLE = 'Senior Principal Gadget Integration Engineer';

type TestDb = ReturnType<typeof createTestDb>;

function seedAppWithContact(
  db: TestDb,
  userId: string,
  overrides: { id: string; roleTitle: string; status: string },
) {
  const appId = seedApplication(db, userId, {
    id: overrides.id,
    company: COMPANY,
    roleTitle: overrides.roleTitle,
    status: overrides.status,
    dateApplied: '2026-11-10',
  });
  const ts = nowIso();
  db.insert(contacts)
    .values({
      id: createId(),
      userId,
      applicationId: appId,
      name: 'Robin Example',
      email: SENDER,
      linkedIn: '',
      messageNotes: '',
      nextAction: '',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return appId;
}

function match(
  db: TestDb,
  userId: string,
  positionTitle: string | null,
  classification = 'Application Confirmation',
) {
  return matchEmailToApplications(db, userId, {
    inboundEmailId: createId(),
    fromEmail: SENDER,
    companyName: COMPANY,
    positionTitle,
    recruiterName: null,
    classification,
  });
}

function processEmail(
  db: TestDb,
  userId: string,
  positionTitle: string | null,
  classification = 'Application Confirmation',
) {
  const emailId = seedInboundEmail(db, {
    fromEmail: SENDER,
    subject: classification === 'Rejection' ? 'An update on your application' : 'Thank you for applying',
    classification,
    classificationConfidence: 98,
    companyName: COMPANY,
    positionTitle,
    receivedAt: '2026-12-01T18:00:00.000Z',
  });
  const result = applySafeAutomationRules(db, userId, emailId);
  return { emailId, result };
}

function appsFor(db: TestDb, userId: string) {
  return db.select().from(applications).where(eq(applications.userId, userId)).all();
}

describe('fixture shape', () => {
  it('the two roles share one weak token: score above 0 but below the confirmation role floor (8)', () => {
    const score = roleMatchScore(NEW_ROLE, OLD_ROLE);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(8);
  });
});

describe('an Application Confirmation joins an existing application only for the same, open role', () => {
  it('prod shape: different role on a rejected application -> no match; a new application is created', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'rejected' });

    expect(match(db, userId, NEW_ROLE).bestMatch).toBeNull();

    processEmail(db, userId, NEW_ROLE);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(2);
    const old = apps.find((a) => a.id === 'app-old')!;
    expect(old.status).toBe('rejected');
    expect(old.dateApplied).toBe('2026-11-10');
    const created = apps.find((a) => a.id !== 'app-old')!;
    expect(created.company).toBe(COMPANY);
    expect(created.roleTitle).toBe(NEW_ROLE);
    expect(created.status).toBe('applied');
    expect(created.dateApplied).toBe('2026-12-01');
  });

  it('rule (a): different role (weak token overlap) on an OPEN application -> no match; a new application is created', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'interviewing' });

    expect(match(db, userId, NEW_ROLE).bestMatch).toBeNull();

    processEmail(db, userId, NEW_ROLE);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(2);
    expect(apps.find((a) => a.id === 'app-old')!.status).toBe('interviewing');
    expect(apps.find((a) => a.id !== 'app-old')!.roleTitle).toBe(NEW_ROLE);
  });

  it.each(['rejected', 'ghosted'])(
    'rule (b): same role on a %s application -> not matched or reopened; a new application is created',
    (status) => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedAppWithContact(db, userId, { id: 'app-old', roleTitle: NEW_ROLE, status });

      expect(match(db, userId, NEW_ROLE).bestMatch).toBeNull();

      processEmail(db, userId, NEW_ROLE);

      const apps = appsFor(db, userId);
      expect(apps).toHaveLength(2);
      expect(apps.find((a) => a.id === 'app-old')!.status).toBe(status);
      const created = apps.find((a) => a.id !== 'app-old')!;
      expect(created.roleTitle).toBe(NEW_ROLE);
      expect(created.status).toBe('applied');
    },
  );

  it('no role on the email + closed application at the company -> no match; creates an "Unknown role" application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'rejected' });

    expect(match(db, userId, null).bestMatch).toBeNull();

    const { emailId } = processEmail(db, userId, null);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(2);
    expect(apps.find((a) => a.id === 'app-old')!.status).toBe('rejected');
    const created = apps.find((a) => a.id !== 'app-old')!;
    expect(created.company).toBe(COMPANY);
    expect(created.roleTitle).toBe('Unknown role');
    expect(created.status).toBe('applied');
    expect(created.dateApplied).toBe('2026-12-01');
    const approvals = db
      .select()
      .from(emailAutomationPendingApprovals)
      .where(eq(emailAutomationPendingApprovals.inboundEmailId, emailId))
      .all();
    expect(approvals.map((a) => a.approvalType)).not.toContain('create_application_suggestion');
  });

  it('no role on the email + OPEN "Unknown role" application at the company -> no second application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: 'Unknown role', status: 'applied' });

    const { emailId, result } = processEmail(db, userId, null);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].id).toBe('app-old');
    expect(apps[0].status).toBe('applied');
    expect(apps[0].roleTitle).toBe('Unknown role');
    expect(result).toBeTruthy();
    const approvals = db
      .select()
      .from(emailAutomationPendingApprovals)
      .where(eq(emailAutomationPendingApprovals.inboundEmailId, emailId))
      .all();
    expect(approvals.map((a) => a.approvalType)).not.toContain('create_application_suggestion');
  });

  it('control: same role on an OPEN application -> still matches; no new application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: NEW_ROLE, status: 'applied' });

    expect(match(db, userId, NEW_ROLE).bestMatch?.applicationId).toBe('app-old');

    processEmail(db, userId, NEW_ROLE);

    expect(appsFor(db, userId)).toHaveLength(1);
  });

  it('control: no role on the email + OPEN application -> still matches (today)', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'applied' });

    expect(match(db, userId, null).bestMatch?.applicationId).toBe('app-old');
  });
});

describe('other classifications keep today\'s matching', () => {
  it('control: a Rejection with the same weak-overlap role still matches the open application and rejects it', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'interviewing' });

    expect(match(db, userId, NEW_ROLE, 'Rejection').bestMatch?.applicationId).toBe('app-old');

    processEmail(db, userId, NEW_ROLE, 'Rejection');

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].status).toBe('rejected');
  });

  it('control: a Recruiter Outreach still matches a closed application for the company', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedAppWithContact(db, userId, { id: 'app-old', roleTitle: OLD_ROLE, status: 'rejected' });

    expect(match(db, userId, OLD_ROLE, 'Recruiter Outreach').bestMatch?.applicationId).toBe(
      'app-old',
    );
  });
});

describe('a company-only confirmation counts the day it arrives', () => {
  it('"Thank you for applying to Globex!" with no extracted company or role -> "Unknown role" application dated that day, no approval', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      fromEmail: 'no-reply@ashbyhq.com',
      subject: 'Fwd: Thank you for applying to Globex!',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: null,
      positionTitle: null,
      receivedAt: '2026-12-08T17:52:00.000Z',
    });

    applySafeAutomationRules(db, userId, emailId);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].company).toBe('Globex');
    expect(apps[0].roleTitle).toBe('Unknown role');
    expect(apps[0].status).toBe('applied');
    expect(apps[0].dateApplied).toBe('2026-12-08');
    const approvals = db
      .select()
      .from(emailAutomationPendingApprovals)
      .where(eq(emailAutomationPendingApprovals.inboundEmailId, emailId))
      .all();
    expect(approvals).toHaveLength(0);
  });
});

describe('company-only creation guards (review follow-ups)', () => {
  it.each([
    ['jobs-noreply@linkedin.com', null],
    ['no-reply@indeed.com', null],
    // Classification stores the sender-domain guess in companyName.
    ['jobs-noreply@linkedin.com', 'Linkedin'],
    ['no-reply@indeed.com', 'Indeed'],
    // Free-form extraction can add a suffix to the platform name.
    ['jobs-noreply@linkedin.com', 'LinkedIn Jobs'],
    ['no-reply@indeed.com', 'Indeed Apply'],
    ['jobs@match.indeed.com', 'Match'],
    // A board on an unlisted domain still resolves to a board name.
    ['alerts@indeedemail.com', null],
    // Gate and saved record agree: a board name wins resolution, so no app.
    ['careers@globex.example', 'LinkedIn'],
  ])(
    'a job-board sender (%s, companyName %s) with no company in the content -> no application; approval queued',
    (fromEmail, companyName) => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      const emailId = seedInboundEmail(db, {
        fromEmail,
        subject: 'Your application was sent',
        classification: 'Application Confirmation',
        classificationConfidence: 95,
        companyName,
        positionTitle: null,
      });

      applySafeAutomationRules(db, userId, emailId);

      expect(appsFor(db, userId)).toHaveLength(0);
      const approvals = db
        .select()
        .from(emailAutomationPendingApprovals)
        .where(eq(emailAutomationPendingApprovals.inboundEmailId, emailId))
        .all();
      expect(approvals.map((a) => a.approvalType)).toContain('create_application_suggestion');
    },
  );

  it('a Workday tenant sender with no role -> "Unknown role" application for the tenant', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      fromEmail: 'globex@myworkday.com',
      subject: 'Thank you for your application',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: null,
      positionTitle: null,
    });

    applySafeAutomationRules(db, userId, emailId);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].roleTitle).toBe('Unknown role');
  });

  it('a job board naming the employer in the subject -> "Unknown role" application for the employer', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      fromEmail: 'jobs-noreply@linkedin.com',
      subject: 'Thank you for applying to Globex!',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: 'Linkedin',
      positionTitle: null,
    });

    applySafeAutomationRules(db, userId, emailId);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].company).toBe('Globex');
  });

  it('an employer emailing from its own domain with a generic subject -> "Unknown role" application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      fromEmail: 'careers@globex.example',
      subject: 'Thank you for your application',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: 'Globex',
      positionTitle: null,
    });

    applySafeAutomationRules(db, userId, emailId);

    expect(appsFor(db, userId)).toHaveLength(1);
  });

  function seedGlobexConfirmation(db: TestDb) {
    return seedInboundEmail(db, {
      fromEmail: 'no-reply@ashbyhq.com',
      subject: 'Fwd: Thank you for applying to Globex!',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: null,
      positionTitle: null,
      receivedAt: '2026-12-08T17:52:00.000Z',
    });
  }

  it('an approval already pending for the email is closed when the application is created', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedGlobexConfirmation(db);
    const ts = nowIso();
    db.insert(emailAutomationPendingApprovals)
      .values({
        id: 'stale-approval',
        userId,
        inboundEmailId: emailId,
        approvalType: 'create_application_suggestion',
        applicationId: null,
        proposedStatus: 'applied',
        currentStatus: null,
        confidence: 95,
        reason: 'insufficient_company_role_extraction',
        status: 'pending',
        createdAt: ts,
      })
      .run();

    applySafeAutomationRules(db, userId, emailId);

    expect(appsFor(db, userId)).toHaveLength(1);
    const stale = db
      .select()
      .from(emailAutomationPendingApprovals)
      .where(eq(emailAutomationPendingApprovals.id, 'stale-approval'))
      .all()[0];
    expect(stale.status).toBe('approved');
    expect(stale.resolvedAt).toBeTruthy();
  });

  it('reanalysis of the same company-only confirmation does not add a second application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedGlobexConfirmation(db);

    applySafeAutomationRules(db, userId, emailId);
    applySafeAutomationRules(db, userId, emailId);

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(1);
    expect(apps[0].roleTitle).toBe('Unknown role');
  });
});

describe('role-less confirmations from one employer on different days', () => {
  function seedConfirmation(db: TestDb, receivedAt: string) {
    return seedInboundEmail(db, {
      fromEmail: 'no-reply@us.greenhouse-mail.io',
      subject: 'Fw: Thank you for your application to Globex',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: 'Globex',
      positionTitle: null,
      receivedAt,
    });
  }

  it('an earlier "Unknown role" application at the company -> a new application for the new day', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-earlier',
      company: 'Globex',
      roleTitle: 'Unknown role',
      status: 'applied',
      dateApplied: '2026-11-27',
    });

    applySafeAutomationRules(db, userId, seedConfirmation(db, '2026-12-08T18:35:00.000Z'));

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(2);
    expect(apps.find((a) => a.id === 'app-earlier')!.dateApplied).toBe('2026-11-27');
    const created = apps.find((a) => a.id !== 'app-earlier')!;
    expect(created.roleTitle).toBe('Unknown role');
    expect(created.dateApplied).toBe('2026-12-08');
  });

  it('an earlier application with a named role at the company -> also a new application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-earlier',
      company: 'Globex',
      roleTitle: 'Engineering Manager, Widgets',
      status: 'applied',
      dateApplied: '2026-12-01',
    });

    applySafeAutomationRules(db, userId, seedConfirmation(db, '2026-12-08T18:35:00.000Z'));

    expect(appsFor(db, userId)).toHaveLength(2);
  });

  it('the same confirmation forwarded twice the same day -> one application', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);

    applySafeAutomationRules(db, userId, seedConfirmation(db, '2026-12-08T18:35:00.000Z'));
    applySafeAutomationRules(db, userId, seedConfirmation(db, '2026-12-08T21:10:00.000Z'));

    expect(appsFor(db, userId)).toHaveLength(1);
  });
});

describe('a confirmation that names its role, after an "Unknown role" application on an earlier day', () => {
  function seedNamedConfirmation(db: TestDb, receivedAt: string) {
    return seedInboundEmail(db, {
      fromEmail: 'no-reply@globex.example',
      subject: 'Fw: Thank you for applying to Globex!',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: 'Globex',
      positionTitle: 'Principal Gadget Engineer, Widgets Platform',
      receivedAt,
    });
  }

  it('a different day -> a new application with the named role; the earlier one is untouched', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-earlier',
      company: 'Globex',
      roleTitle: 'Unknown role',
      status: 'applied',
      dateApplied: '2026-12-08',
    });

    applySafeAutomationRules(db, userId, seedNamedConfirmation(db, '2026-12-09T18:44:30.000Z'));

    const apps = appsFor(db, userId);
    expect(apps).toHaveLength(2);
    expect(apps.find((a) => a.id === 'app-earlier')!.dateApplied).toBe('2026-12-08');
    const created = apps.find((a) => a.id !== 'app-earlier')!;
    expect(created.roleTitle).toBe('Principal Gadget Engineer, Widgets Platform');
    expect(created.dateApplied).toBe('2026-12-09');
  });

  it('the same day -> still the same application, no second one', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-earlier',
      company: 'Globex',
      roleTitle: 'Unknown role',
      status: 'applied',
      dateApplied: '2026-12-09',
    });

    applySafeAutomationRules(db, userId, seedNamedConfirmation(db, '2026-12-09T18:44:30.000Z'));

    expect(appsFor(db, userId)).toHaveLength(1);
  });
});
