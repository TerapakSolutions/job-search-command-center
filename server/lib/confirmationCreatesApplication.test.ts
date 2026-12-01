/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { applications, contacts } from '../db/schema.js';
import { createId, nowIso } from './id.js';
import { processInboundEmail } from './inboundEmailProcessingService.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from './testDb.js';

/**
 * The bug a user sees: a forwarded Application Confirmation for a new role is
 * processed and no application row is MADE, so the day's count is short.
 * These run the whole processing service (the path the timeline reports) and
 * count application rows.
 */
const SENDER = 'talent@acme-containers.example';
const COMPANY = 'Acme Containers';

let classifiedRole = '';

jest.mock('./emailClassificationEngine.js', () => ({
  classifyInboundEmailWithLlm: jest.fn().mockResolvedValue(null),
  classifyInboundEmailWithRules: jest.fn().mockImplementation(() => ({
    classification: 'Application Confirmation',
    classificationConfidence: 98,
    companyName: 'Acme Containers',
    positionTitle: classifiedRole,
    recruiterName: null,
    requiresResponse: false,
    suggestedAction: 'Track application',
    actionDueAt: null,
    interviewDetected: false,
    interviewDatetime: null,
    aiSummary: 'Application received',
  })),
}));

type TestDb = ReturnType<typeof createTestDb>;

function seedAppWithContact(db: TestDb, userId: string, roleTitle: string, status: string) {
  const appId = seedApplication(db, userId, {
    id: 'app-old',
    company: COMPANY,
    roleTitle,
    status,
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
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function processConfirmation(
  emailRole: string,
  existing: { roleTitle: string; status: string },
) {
  classifiedRole = emailRole;
  const db = createTestDb();
  const userId = seedTestUser(db);
  seedAppWithContact(db, userId, existing.roleTitle, existing.status);
  const emailId = seedInboundEmail(db, {
    fromEmail: SENDER,
    subject: 'Thank you for applying',
    receivedAt: new Date().toISOString(),
  });
  await processInboundEmail(db, emailId, { userId });
  const apps = db.select().from(applications).where(eq(applications.userId, userId)).all();
  return {
    apps,
    old: apps.find((a) => a.id === 'app-old')!,
    created: apps.filter((a) => a.id !== 'app-old'),
  };
}

describe('an Application Confirmation for a new role makes an application row', () => {
  it('prod shape: closed app, different role -> +1 row dated today', async () => {
    const { apps, old, created } = await processConfirmation(
      'Senior Principal Gadget Integration Engineer',
      { roleTitle: 'Senior Manager, Widgets (Platform)', status: 'rejected' },
    );
    expect(apps).toHaveLength(2);
    expect(old.status).toBe('rejected');
    expect(created[0].roleTitle).toBe('Senior Principal Gadget Integration Engineer');
    expect(created[0].status).toBe('applied');
    expect(created[0].dateApplied).toBe(todayKey());
  });

  it('open app, different role, same company, sender is a contact -> +1 row dated today', async () => {
    const { apps, old, created } = await processConfirmation(
      'Senior Principal Gadget Integration Engineer',
      { roleTitle: 'Senior Manager, Widgets (Platform)', status: 'interviewing' },
    );
    expect(apps).toHaveLength(2);
    expect(old.status).toBe('interviewing');
    expect(created[0].roleTitle).toBe('Senior Principal Gadget Integration Engineer');
    expect(created[0].dateApplied).toBe(todayKey());
  });

  it('open app, near-variant title ("Sr." vs "Senior") -> +0 rows', async () => {
    const { apps } = await processConfirmation('Sr. Widget Engineer', {
      roleTitle: 'Senior Widget Engineer',
      status: 'applied',
    });
    expect(apps).toHaveLength(1);
  });

  it('control: open app, same title -> +0 rows', async () => {
    const { apps } = await processConfirmation('Senior Widget Engineer', {
      roleTitle: 'Senior Widget Engineer',
      status: 'applied',
    });
    expect(apps).toHaveLength(1);
  });
});
