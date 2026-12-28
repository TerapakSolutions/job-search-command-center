import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  applications,
  communications,
  contacts,
  emailApplicationLinks,
  emailAutomationPendingApprovals,
  followUpTasks,
  interviews,
  users,
} from '../db/schema.js';

/** Only stages where nobody is talking to you yet. Later ones are closed by hand. */
const AUTO_ARCHIVE_STATUSES = new Set(['saved', 'applied']);

/** Must match src/lib/autoArchive.ts (the server does not import from src/). */
export const MIN_AUTO_ARCHIVE_DAYS = 14;
export const MAX_AUTO_ARCHIVE_DAYS = 365;

export const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidAutoArchiveDays(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_AUTO_ARCHIVE_DAYS &&
    value <= MAX_AUTO_ARCHIVE_DAYS
  );
}

type AutoArchiveFields = {
  status: string;
  autoArchivedAt?: string | null;
  autoArchivedFrom?: string | null;
};

/** Archived by the quiet-days rule, not by you. Only these reopen on their own. */
export function isAutoArchived(app: AutoArchiveFields): boolean {
  return app.status === 'ghosted' && Boolean(app.autoArchivedAt && app.autoArchivedFrom);
}

export interface QuietApplication {
  id: string;
  company: string;
  roleTitle: string;
  status: string;
  quietDays: number;
}

/** A stored day (YYYY-MM-DD) or instant as milliseconds; a day counts to its end. */
function timeOf(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const at = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? at + DAY_MS : at;
}

/**
 * Saved and Applied roles with no activity of any kind for `days` days. Activity
 * is anything on the role, its contacts, messages, linked emails, interviews and
 * tasks: the role's own updatedAt misses most of those. A date in the future (an
 * interview) counts as activity, an open task or a waiting approval always does.
 * The Settings preview and the archiving itself both use this one list.
 */
export function quietApplications(
  db: Db,
  userId: string,
  days: number,
  now: Date = new Date(),
): QuietApplication[] {
  const latest = new Map<string, number>();
  const touch = (applicationId: string | null, ...values: Array<string | null | undefined>) => {
    if (!applicationId) return;
    for (const value of values) {
      const at = timeOf(value);
      if (!Number.isNaN(at)) latest.set(applicationId, Math.max(latest.get(applicationId) ?? 0, at));
    }
  };

  const apps = db
    .select()
    .from(applications)
    .where(eq(applications.userId, userId))
    .all()
    .filter((app) => AUTO_ARCHIVE_STATUSES.has(app.status));
  if (apps.length === 0) return [];

  for (const a of apps) {
    touch(a.id, a.createdAt, a.updatedAt, a.dateApplied, a.submittedDate, a.interviewDate);
  }
  for (const c of db
    .select({
      applicationId: contacts.applicationId,
      updatedAt: contacts.updatedAt,
      lastContactDate: contacts.lastContactDate,
      lastReplyAt: contacts.lastReplyAt,
    })
    .from(contacts)
    .where(eq(contacts.userId, userId))
    .all()) {
    touch(c.applicationId, c.updatedAt, c.lastContactDate, c.lastReplyAt);
  }
  for (const m of db
    .select({
      applicationId: communications.applicationId,
      updatedAt: communications.updatedAt,
      occurredAt: communications.occurredAt,
    })
    .from(communications)
    .where(eq(communications.userId, userId))
    .all()) {
    touch(m.applicationId, m.updatedAt, m.occurredAt);
  }
  for (const l of db
    .select({ applicationId: emailApplicationLinks.applicationId, createdAt: emailApplicationLinks.createdAt })
    .from(emailApplicationLinks)
    .where(eq(emailApplicationLinks.userId, userId))
    .all()) {
    touch(l.applicationId, l.createdAt);
  }
  for (const i of db
    .select({
      applicationId: interviews.applicationId,
      updatedAt: interviews.updatedAt,
      scheduledAt: interviews.scheduledAt,
    })
    .from(interviews)
    .where(eq(interviews.userId, userId))
    .all()) {
    touch(i.applicationId, i.updatedAt, i.scheduledAt);
  }

  const waiting = new Set<string | null>();
  for (const t of db
    .select({
      applicationId: followUpTasks.applicationId,
      completed: followUpTasks.completed,
      updatedAt: followUpTasks.updatedAt,
    })
    .from(followUpTasks)
    .where(eq(followUpTasks.userId, userId))
    .all()) {
    if (!t.completed) waiting.add(t.applicationId);
    touch(t.applicationId, t.updatedAt);
  }
  for (const p of db
    .select({ applicationId: emailAutomationPendingApprovals.applicationId })
    .from(emailAutomationPendingApprovals)
    .where(
      and(
        eq(emailAutomationPendingApprovals.userId, userId),
        eq(emailAutomationPendingApprovals.status, 'pending'),
      ),
    )
    .all()) {
    waiting.add(p.applicationId);
  }

  return apps
    .filter((app) => !waiting.has(app.id))
    .map((app) => ({
      id: app.id,
      company: app.company,
      roleTitle: app.roleTitle,
      status: app.status,
      // No readable date at all: never archive it on a guess.
      quietDays: Math.floor((now.getTime() - (latest.get(app.id) ?? now.getTime())) / DAY_MS),
    }))
    .filter((app) => app.quietDays >= days)
    .sort((a, b) => b.quietDays - a.quietDays);
}

/** Archives this user's quiet roles and returns how many. Nothing is deleted. */
export function autoArchiveForUser(
  db: Db,
  userId: string,
  days: number,
  now: Date = new Date(),
): number {
  const timestamp = now.toISOString();
  return db.transaction((tx) => {
    let archived = 0;
    for (const app of quietApplications(db, userId, days, now)) {
      archived += tx
        .update(applications)
        .set({
          status: 'ghosted',
          autoArchivedAt: timestamp,
          autoArchivedFrom: app.status,
          updatedAt: timestamp,
        })
        .where(
          and(
            eq(applications.id, app.id),
            eq(applications.userId, userId),
            eq(applications.status, app.status),
          ),
        )
        .run().changes;
    }
    return archived;
  });
}

/** Every user who turned it on. One user's failure does not stop the others. */
export function runAutoArchive(db: Db, now: Date = new Date()): number {
  let archived = 0;
  for (const user of db.select({ id: users.id, days: users.autoArchiveDays }).from(users).all()) {
    if (!isValidAutoArchiveDays(user.days)) continue;
    try {
      archived += autoArchiveForUser(db, user.id, user.days, now);
    } catch (err) {
      console.error('[auto-archive] failed for a user', err instanceof Error ? err.name : 'unknown');
    }
  }
  if (archived > 0) console.log(`[auto-archive] archived ${archived} quiet application(s)`);
  return archived;
}

/**
 * Puts an auto-archived role back at the stage it was in. The fresh updatedAt
 * restarts its quiet days. Does nothing to a role you archived yourself.
 */
export function reopenAutoArchived(db: Db, userId: string, applicationId: string): boolean {
  const app = db
    .select()
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .get();
  if (!app || !isAutoArchived(app)) return false;
  db.update(applications)
    .set({
      status: app.autoArchivedFrom!,
      autoArchivedAt: null,
      autoArchivedFrom: null,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .run();
  return true;
}
