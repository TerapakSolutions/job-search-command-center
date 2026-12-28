/** @jest-environment node */
import http from 'node:http';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import * as schema from '../db/schema.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from '../lib/testDb.js';

type TestDb = ReturnType<typeof createTestDb>;
const OLD = '2026-01-05T00:00:00.000Z';

describe('/api/auto-archive', () => {
  let db: TestDb;
  let alice: string;
  let bram: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    process.env.SESSION_SECRET = 'test-session-secret-for-auto-archive';
    db = createTestDb();
    alice = seedTestUser(db, { id: 'user-alice', email: 'alice@example.test' });
    bram = seedTestUser(db, { id: 'user-bram', email: 'bram@example.test' });
    seedApplication(db, alice, { id: 'a-applied', createdAt: OLD });
    seedApplication(db, alice, { id: 'a-screen', status: 'recruiter_screen', createdAt: OLD });
    seedApplication(db, bram, { id: 'b-applied', createdAt: OLD });
    server = http.createServer(createApp(db));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const call = async (method: string, path: string, body?: unknown, user: string | null = alice) => {
    const res = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(user && { Cookie: `session=${encodeURIComponent(createSessionToken(user))}` }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const app = (id: string) =>
    db.select().from(schema.applications).where(eq(schema.applications.id, id)).get()!;

  it('is off for a new user', async () => {
    expect(await call('GET', '/auto-archive')).toEqual({ status: 200, body: { days: null } });
  });

  it('the preview lists what saving would archive, and changes nothing', async () => {
    const { body } = await call('GET', '/auto-archive/preview?days=30');
    expect((body.applications as Array<{ id: string }>).map((a) => a.id)).toEqual(['a-applied']);
    expect(app('a-applied').status).toBe('applied');
    expect((await call('GET', '/auto-archive')).body.days).toBeNull();
  });

  it('turning it on archives the same roles, and only yours', async () => {
    expect((await call('PUT', '/auto-archive', { days: 30 })).body).toEqual({ days: 30, archived: 1 });
    expect(app('a-applied').status).toBe('ghosted');
    expect(app('a-screen').status).toBe('recruiter_screen');
    expect(app('b-applied').status).toBe('applied');
  });

  it('turning it off archives nothing', async () => {
    await call('PUT', '/auto-archive', { days: 30 });
    seedApplication(db, alice, { id: 'a-later', createdAt: OLD });
    expect((await call('PUT', '/auto-archive', { days: null })).body).toEqual({ days: null, archived: 0 });
    expect(app('a-later').status).toBe('applied');
  });

  it.each([13, 366, 30.5, '30', undefined, true])('refuses %p and saves nothing', async (days) => {
    expect((await call('PUT', '/auto-archive', { days })).status).toBe(422);
    expect((await call('GET', '/auto-archive')).body.days).toBeNull();
    expect(app('a-applied').status).toBe('applied');
  });

  it('answers 401 when signed out', async () => {
    expect((await call('GET', '/auto-archive', undefined, null)).status).toBe(401);
    expect((await call('PUT', '/auto-archive', { days: 30 }, null)).status).toBe(401);
  });

  describe('once archived', () => {
    beforeEach(async () => {
      await call('PUT', '/auto-archive', { days: 30 });
    });

    it.each([{ status: 'applied', undo: true }, { status: 'applied' }])(
      'moving it back with %j clears the mark and invents no applied date',
      async (body) => {
        await call('PUT', '/applications/a-applied', body);
        expect(app('a-applied')).toMatchObject({
          status: 'applied',
          autoArchivedAt: null,
          autoArchivedFrom: null,
          dateApplied: null,
        });
      },
    );

    it('Restore from a page that has not refreshed does not pull back a role that moved on', async () => {
      await call('PUT', '/applications/a-applied', { status: 'interviewing' });
      const res = await call('PUT', '/applications/a-applied', { status: 'applied', undo: true });
      expect(res.body.status).toBe('interviewing');
      expect(app('a-applied').status).toBe('interviewing');
    });

    it('keeps the mark when the form is saved without a stage change', async () => {
      await call('PUT', '/applications/a-applied', { status: 'ghosted', notes: 'No answer' });
      expect(app('a-applied')).toMatchObject({ status: 'ghosted', autoArchivedFrom: 'applied', notes: 'No answer' });
    });

    it('archiving it yourself from a page that still showed Applied clears the mark', async () => {
      await call('PUT', '/applications/a-applied', { status: 'ghosted', archivedByYou: true });
      expect(app('a-applied')).toMatchObject({ status: 'ghosted', autoArchivedAt: null, autoArchivedFrom: null });
    });

    it.each<[string, string]>([
      ['update-pipeline', 'recruiter_screen'],
      ['create-contact', 'applied'],
    ])('the %s button on an old email works on it', async (action, status) => {
      seedInboundEmail(db, {
        id: 'e-1',
        toEmail: 'alice@example.test',
        fromEmail: 'lena.ortiz@borealis.example',
        recruiterName: 'Lena Ortiz',
        classification: 'Interview Request',
        classificationConfidence: 95,
        subject: 'Intro call',
      });
      const res = await call('POST', `/inbound-emails/e-1/automation/${action}`, { applicationId: 'a-applied' });
      expect(res.status).toBe(200);
      expect(app('a-applied')).toMatchObject({ status, autoArchivedAt: null });
    });

    it.each(['communications', 'interviews', 'follow-up-tasks'])('adding to /%s reopens it', async (path) => {
      const res = await call('POST', `/${path}`, { applicationId: 'a-applied' });
      expect(res.status).toBe(201);
      expect(app('a-applied').status).toBe('applied');
    });
  });
});
