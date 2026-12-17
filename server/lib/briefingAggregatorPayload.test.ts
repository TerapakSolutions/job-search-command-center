/** @jest-environment node */
import { aggregateBriefingData } from './briefingAggregator.js';
import { createTestDb, seedInboundEmail, seedTestUser } from './testDb.js';

// The daily briefing counts new recruiter emails from a few summary fields.
// The raw message (`payload`, with attachments) can be megabytes per email,
// so building the briefing must not read it. Invented identities.

function recordSql(db: ReturnType<typeof createTestDb>) {
  const seen: string[] = [];
  const client = db.$client;
  const prepare = client.prepare.bind(client);
  jest.spyOn(client, 'prepare').mockImplementation(((sql: string) => {
    seen.push(sql);
    return prepare(sql);
  }) as typeof client.prepare);
  return seen;
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('builds the briefing without reading raw inbound messages', () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-07-01T12:00:00.000Z'));
  const db = createTestDb();
  const userId = seedTestUser(db);
  seedInboundEmail(db, {
    id: 'big',
    classification: 'Recruiter Outreach',
    receivedAt: '2026-07-01T08:00:00.000Z',
    payload: JSON.stringify({ TextBody: 'x'.repeat(100_000) }),
  });

  const seen = recordSql(db);
  const data = aggregateBriefingData(db, userId);

  expect(data.newRecruiterEmails.map((e) => e.id)).toEqual(['big']);
  const inboundReads = seen.filter((sql) => /from\s+"inbound_emails"/i.test(sql));
  expect(inboundReads.length).toBeGreaterThan(0);
  for (const sql of inboundReads) expect(sql).not.toMatch(/"payload"/);
});
