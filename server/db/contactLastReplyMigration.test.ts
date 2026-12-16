/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const MIGRATIONS = path.join(process.cwd(), 'server', 'db', 'migrations');

/**
 * 0020 only ADDS one nullable column to `contacts`. Prod has 0000–0019 and real
 * contact rows, which must come through unchanged with `last_reply_at` NULL.
 * Migrating in two steps also proves the journal entry is ordered after 0019:
 * drizzle skips, without an error, an entry whose `when` is older than the last
 * one applied.
 */
it('0020_contact_last_reply_at adds one nullable column and changes no rows', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscc-migrations-'));
  try {
    const before = path.join(tmp, 'migrations');
    fs.cpSync(MIGRATIONS, before, { recursive: true });
    const journalPath = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    journal.entries = journal.entries.filter((e) => e.idx <= 19);
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: before });
    // Invented user and contact.
    sqlite
      .prepare(
        `INSERT INTO users (id, google_id, email, name, avatar_url, created_at, updated_at)
         VALUES ('u-1', 'g-1', 'pella@example.test', 'Pella Wren', NULL, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO contacts (id, user_id, name, email, last_contact_date, thread_kept_open_at, created_at, updated_at)
      VALUES ('c-1', 'u-1', 'Maya Lund', 'maya.lund@vendor-a.example', '2026-11-10', '2026-11-12T00:00:00.000Z', '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')`,
      )
      .run();
    const cols = () =>
      sqlite.prepare(`PRAGMA table_info('contacts')`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>;
    expect(cols().some((c) => c.name === 'last_reply_at')).toBe(false);
    const rowsBefore = sqlite.prepare(`SELECT * FROM contacts`).all() as Array<Record<string, unknown>>;

    migrate(db, { migrationsFolder: MIGRATIONS });
    const col = cols().find((c) => c.name === 'last_reply_at');
    expect({ notnull: col?.notnull, dflt: col?.dflt_value }).toEqual({ notnull: 0, dflt: null });
    expect(sqlite.prepare(`SELECT * FROM contacts`).all()).toEqual(
      rowsBefore.map((r) => ({ ...r, last_reply_at: null })),
    );
    sqlite.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
