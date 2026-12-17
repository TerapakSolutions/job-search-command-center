/** @jest-environment node */
import { listInboundEmailsForUser } from './inboundEmailService.js';
import { createTestDb, seedInboundEmail, seedTestUser } from './testDb.js';

// The Inbound Emails list shows a summary line per email. The raw message
// (`payload`, which carries the full body and attachments) can be many
// megabytes per email, so loading the list must not read it: reading every
// payload on every load is what made the page slow. Invented identities.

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

describe('listInboundEmailsForUser', () => {
  it('lists emails without reading their raw payload', () => {
    const db = createTestDb();
    seedTestUser(db);
    seedInboundEmail(db, { id: 'big', payload: JSON.stringify({ TextBody: 'x'.repeat(100_000) }) });
    seedInboundEmail(db, { id: 'small', receivedAt: '2026-07-02T09:00:00.000Z' });

    const seen = recordSql(db);
    const result = listInboundEmailsForUser(db, 'user-test-1');

    expect(result.items.map((e) => e.id)).toEqual(['small', 'big']);
    const inboundReads = seen.filter((sql) => /from\s+"inbound_emails"/i.test(sql));
    expect(inboundReads.length).toBeGreaterThan(0);
    for (const sql of inboundReads) expect(sql).not.toMatch(/"payload"/);
  });
});
