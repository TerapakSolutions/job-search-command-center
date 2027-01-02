/** @jest-environment node */
import http from 'node:http';
import { createApp } from '../app.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedTestUser } from '../lib/testDb.js';

// 07:30 UTC on Dec 21 is still Dec 20 in Pacific, the app's day: a UTC date would fail here.
const NOW = '2026-12-21T07:30:00.000Z';
const PACIFIC_DAY = '2026-12-20';
jest.mock('../lib/id.js', () => ({
  ...jest.requireActual('../lib/id.js'),
  nowIso: () => '2026-12-21T07:30:00.000Z',
}));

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

// What the edit form sends: every field, dateApplied included.
const form = {
  company: 'Client Co',
  roleTitle: 'Solution Architect',
  jobUrl: '',
  workLocationType: 'hybrid',
  location: 'Example City',
  dateApplied: null as string | null,
  status: 'saved',
  notes: '',
  interviewDate: null,
};

describe('applications: moving a card into Applied saves the applied date (#170)', () => {
  const saved = process.env.SESSION_SECRET;
  beforeAll(() => {
    process.env.SESSION_SECRET = 'test-session-secret-for-applied-date';
  });
  afterAll(() => {
    process.env.SESSION_SECRET = saved;
  });

  async function scenario(
    created: Partial<typeof form> & { imported?: boolean },
    update: Record<string, unknown>,
  ): Promise<string | null> {
    const { id, db, headers } = await create(created);
    return withServer(db, async (baseUrl) => {
      const put = await fetch(`${baseUrl}/api/applications/${id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(update),
      });
      expect(put.status).toBe(200);
      const returned = (await put.json()) as { dateApplied: string | null };
      const stored = (await (
        await fetch(`${baseUrl}/api/applications/${id}`, { headers })
      ).json()) as { dateApplied: string | null };
      expect(returned.dateApplied).toBe(stored.dateApplied);
      return stored.dateApplied;
    });
  }

  async function create(created: Partial<typeof form> & { imported?: boolean }) {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const headers = {
      Cookie: `session=${encodeURIComponent(createSessionToken(userId))}`,
      'Content-Type': 'application/json',
    };
    return withServer(db, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/applications`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...form, ...created }),
      });
      const { id, dateApplied } = (await res.json()) as { id: string; dateApplied: string | null };
      return { id, dateApplied, db, headers };
    });
  }

  it("saves today's Pacific date when a card with no date moves to Applied", async () => {
    expect(new Date(NOW).toISOString().slice(0, 10)).not.toBe(PACIFIC_DAY);
    await expect(scenario({ status: 'saved' }, { status: 'applied' })).resolves.toBe(PACIFIC_DAY);
  });

  it('saves the date when the form changes the stage to Applied with the date left blank', async () => {
    await expect(
      scenario({ status: 'saved' }, { ...form, status: 'applied', dateApplied: null }),
    ).resolves.toBe(PACIFIC_DAY);
  });

  it('never changes an applied date that is already set', async () => {
    const set = { status: 'saved', dateApplied: '2026-11-02' };
    await expect(scenario(set, { status: 'applied' })).resolves.toBe('2026-11-02');
    // A form opened before the date reached it sends null: the stored date is kept.
    await expect(
      scenario(set, { ...form, status: 'applied', dateApplied: null }),
    ).resolves.toBe('2026-11-02');
  });

  it('uses the date given with the move', async () => {
    await expect(
      scenario({ status: 'saved' }, { status: 'applied', dateApplied: '2026-12-01' }),
    ).resolves.toBe('2026-12-01');
  });

  it('invents no date when an undated Applied role is archived and that is undone', async () => {
    await expect(
      scenario({ status: 'ghosted' }, { status: 'applied', undo: true }),
    ).resolves.toBeNull();
    // A stored date survives the undo.
    await expect(
      scenario({ status: 'ghosted', dateApplied: '2026-11-02' }, { status: 'applied', undo: true }),
    ).resolves.toBe('2026-11-02');
    // Reopening it as Applied by hand is still a move.
    await expect(scenario({ status: 'ghosted' }, { status: 'applied' })).resolves.toBe(PACIFIC_DAY);
  });

  it('saves no applied date for a move to a later stage', async () => {
    await expect(scenario({ status: 'saved' }, { status: 'recruiter_screen' })).resolves.toBeNull();
  });

  it('never invents a date when an undated role that is already Applied is edited', async () => {
    // A restored backup is the way to get one: adding a role as Applied saves the day.
    const undated = { status: 'applied', imported: true };
    await expect(
      scenario(undated, { ...form, status: 'applied', notes: 'Called back' }),
    ).resolves.toBeNull();
    await expect(scenario(undated, { status: 'applied' })).resolves.toBeNull();
  });

  it('still lets the form clear the date of a role that is already Applied', async () => {
    await expect(
      scenario(
        { status: 'applied', dateApplied: '2026-11-02' },
        { ...form, status: 'applied', dateApplied: null },
      ),
    ).resolves.toBeNull();
  });

  it("saves today's Pacific date when a role is added as Applied with no date (#187)", async () => {
    expect((await create({ status: 'applied' })).dateApplied).toBe(PACIFIC_DAY);
  });

  it('keeps the date given when a role is added, and adds none for other stages', async () => {
    expect((await create({ status: 'applied', dateApplied: '2026-12-01' })).dateApplied).toBe('2026-12-01');
    expect((await create({ status: 'saved' })).dateApplied).toBeNull();
    expect((await create({ status: 'recruiter_screen' })).dateApplied).toBeNull();
  });

  it('invents no date for an undated Applied role restored from a backup', async () => {
    expect((await create({ status: 'applied', imported: true })).dateApplied).toBeNull();
  });
});
