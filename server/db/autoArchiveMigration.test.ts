/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const MIGRATIONS = path.join(process.cwd(), 'server', 'db', 'migrations');

/**
 * 0021 only ADDS nullable columns. Migrating in two steps proves the journal
 * entry is ordered after 0020: drizzle skips, without an error, an entry whose
 * `when` is older than the last one applied.
 */
it('0021_auto_archive adds nullable columns, leaves it off, and changes no rows', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscc-migrations-'));
  try {
    const before = path.join(tmp, 'migrations');
    fs.cpSync(MIGRATIONS, before, { recursive: true });
    const journalPath = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: Array<{ idx: number }> };
    journal.entries = journal.entries.filter((e) => e.idx <= 20);
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: before });
    sqlite
      .prepare(
        `INSERT INTO users (id, google_id, email, name, created_at, updated_at)
         VALUES ('u-1', 'g-1', 'pella@example.test', 'Pella Wren', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO applications (id, user_id, company, role_title, status, created_at, updated_at)
         VALUES ('a-1', 'u-1', 'Acme Bank', 'Engineer', 'ghosted', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
      )
      .run();
    const user = sqlite.prepare('SELECT * FROM users').get() as object;
    const app = sqlite.prepare('SELECT * FROM applications').get() as object;

    migrate(db, { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare('SELECT * FROM users').get()).toEqual({ ...user, auto_archive_days: null });
    expect(sqlite.prepare('SELECT * FROM applications').get()).toEqual({
      ...app,
      auto_archived_at: null,
      auto_archived_from: null,
    });
    sqlite.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
