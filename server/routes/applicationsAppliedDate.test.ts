/** @jest-environment node */
import http from 'node:http';
import { createApp } from '../app.js';
import { pacificDay } from '../lib/aiSpend.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedTestUser } from '../lib/testDb.js';

async function withServer<T>(
  db: ReturnType<typeof createTestDb>,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(createApp(db));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('applications: applied date default on move to applied', () => {
  const saved = process.env.SESSION_SECRET;
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-for-applied-date';
  });
  afterAll(() => {
    process.env.SESSION_SECRET = saved;
  });

  it('defaults dateApplied to today Pacific when moving to applied without overwriting existing dates', async () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const cookie = `session=${encodeURIComponent(createSessionToken(userId))}`;
    await withServer(db, async (baseUrl) => {
      const createRes = await fetch(`${baseUrl}/api/applications`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: 'Acme',
          roleTitle: 'Engineer',
          status: 'saved',
          dateApplied: null,
        }),
      });
      const { id } = (await createRes.json()) as { id: string };

      // Moving to recruiter_screen leaves dateApplied null
      const screenRes = await fetch(`${baseUrl}/api/applications/${id}`, {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'recruiter_screen' }),
      });
      const screenApp = (await screenRes.json()) as { dateApplied: string | null };
      expect(screenApp.dateApplied).toBeNull();

      // Moving to applied defaults dateApplied to today's Pacific date
      const appliedRes = await fetch(`${baseUrl}/api/applications/${id}`, {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'applied' }),
      });
      const appliedApp = (await appliedRes.json()) as { dateApplied: string | null };
      expect(appliedApp.dateApplied).toBe(pacificDay(new Date()));

      // Existing dateApplied is preserved
      await fetch(`${baseUrl}/api/applications/${id}`, {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'saved', dateApplied: '2026-10-01' }),
      });
      const reapplyRes = await fetch(`${baseUrl}/api/applications/${id}`, {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'applied' }),
      });
      const reapplyApp = (await reapplyRes.json()) as { dateApplied: string | null };
      expect(reapplyApp.dateApplied).toBe('2026-10-01');
    });
  });
});
