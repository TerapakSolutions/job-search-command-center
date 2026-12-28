/** @jest-environment node */
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { getActivityMetrics } from './activityMetrics.js';
import { autoArchiveForUser, quietApplications, reopenAutoArchived, runAutoArchive } from './autoArchive.js';
import {
  applyThreadSignals,
  setEmailApplicationLink,
  updatePipelineFromEmail,
} from './emailAutomationService.js';
import { applySafeAutomationRules } from './emailProcessingAutomation.js';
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
    seedApp({ status: 'saved', createdAt: OLD });
    const at = new Date('2026-10-01T20:00:00.000Z');
    const before = getActivityMetrics(db, userId, at).applicationsThisMonth;
    archiveAll();
    expect(getActivityMetrics(db, userId, at).applicationsThisMonth).toBe(before);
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
