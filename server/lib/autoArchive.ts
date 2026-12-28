import { and, eq, gte, isNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  applications,
  communications,
  contacts,
  emailApplicationLinks,
  emailAutomationPendingApprovals,
  followUpTasks,
  inboundEmails,
  interviews,
  users,
} from '../db/schema.js';
import {
  isBookingClassification,
  isNoReplyAddress,
  loadMatchData,
  matchEmailToApplications,
  namesAnotherApplication,
} from './emailApplicationMatcher.js';
import { resolveEmployerCompany, resolveRoleTitle } from './emailAutomationMessages.js';
import { isAutoArchived } from './emailPipelineAutomation.js';
import { emailAddressesIn, getUserEmailContext, inboundEmailBelongsToUser } from './inboundEmailService.js';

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

export interface QuietApplication {
  id: string;
  company: string;
  roleTitle: string;
  status: string;
  /** At least this many: mail older than the window is not read. For sorting, not display. */
  quietDays: number;
}

/** A stored day (YYYY-MM-DD) or instant as milliseconds; a day counts to its end. */
function timeOf(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const at = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? at + DAY_MS : at;
}

// Mail that says nothing about whether a role is alive.
const NOT_ROLE_NEWS = new Set(['Not Job Related', 'Already Submitted Elsewhere']);
/** With no company named, only a saved contact's own address (40) ties an email to a role. */
const SENDER_MATCH = 40;

/**
 * Which of these roles your mail since `since` could be about. Most mail changes
 * nothing on the role it matches (an update from a sender who isn't a contact), so
 * the match is worked out here. Deliberately loose: a doubtful match keeps a role
 * open, unless the mail names another of your roles there. SQLite blocks the server
 * while this runs, so it reads no payload (which can be megabytes), and a role
 * found once is not looked for again. Two kinds of mail can't be judged from the
 * remaining roles alone: a booking, matched against all of them, and one you
 * linked by hand, which is only about the role you chose.
 */
function rolesWithMail(db: Db, userId: string, roleIds: Set<string>, since: Date): Set<string> {
  const found = new Set<string>();
  const { userEmail, contactEmails, otherUserEmails } = getUserEmailContext(db, userId);
  const all = loadMatchData(db, userId);
  let apps = all.apps.filter((app) => roleIds.has(app.id));
  let userContacts = all.userContacts.filter((c) => roleIds.has(c.applicationId ?? ''));

  const links = new Map(
    db
      .select({ emailId: emailApplicationLinks.inboundEmailId, roleId: emailApplicationLinks.applicationId })
      .from(emailApplicationLinks)
      .where(eq(emailApplicationLinks.userId, userId))
      .all()
      .map((link) => [link.emailId, link.roleId]),
  );
  const rows = db
    .select({
      id: inboundEmails.id,
      fromEmail: inboundEmails.fromEmail,
      toEmail: inboundEmails.toEmail,
      subject: inboundEmails.subject,
      classification: inboundEmails.classification,
      companyName: inboundEmails.companyName,
      positionTitle: inboundEmails.positionTitle,
      recruiterName: inboundEmails.recruiterName,
      originalSenderEmail: inboundEmails.originalSenderEmail,
      originalSenderName: inboundEmails.originalSenderName,
      originalSubject: inboundEmails.originalSubject,
      originalCompany: inboundEmails.originalCompany,
    })
    .from(inboundEmails)
    .where(and(gte(inboundEmails.receivedAt, since.toISOString()), isNull(inboundEmails.deletedAt)))
    .all();
  for (const row of rows) {
    if (apps.length === 0) break;
    if (!inboundEmailBelongsToUser(row, userEmail, contactEmails, otherUserEmails)) continue;
    const linkedTo = links.get(row.id);
    if (linkedTo) {
      if (roleIds.has(linkedTo)) found.add(linkedTo);
      continue;
    }
    const fromEmail = row.originalSenderEmail ?? row.fromEmail;
    // Mail from a saved contact is contact, even when the label is wrong. A no-reply
    // address saved as one is not: a hiring system's writes for many employers.
    const sender = emailAddressesIn(fromEmail)[0];
    const fromPerson = sender && !isNoReplyAddress(sender);
    for (const c of userContacts) {
      if (fromPerson && c.applicationId && c.email.trim().toLowerCase() === sender) found.add(c.applicationId);
    }
    if (NOT_ROLE_NEWS.has(row.classification ?? '')) continue;
    const subject = row.originalSubject ?? row.subject;
    const { companyName, positionTitle } = row;
    const company =
      resolveEmployerCompany({
        companyName,
        originalCompany: row.originalCompany,
        subject,
        senderEmail: fromEmail,
      }) ?? companyName;
    const namedRole = resolveRoleTitle({ positionTitle, subject }) ?? positionTitle;
    const booking = isBookingClassification(row.classification);
    const { matches } = matchEmailToApplications(
      db,
      userId,
      {
        inboundEmailId: row.id,
        fromEmail,
        companyName: company,
        positionTitle: namedRole,
        recruiterName: row.recruiterName ?? row.originalSenderName,
        classification: row.classification,
        subject,
        ownEmails: [userEmail],
      },
      booking ? all : { apps, userContacts },
    );
    const hits = matches.filter((match) => {
      if (!company && match.confidence < SENDER_MATCH) return false;
      // A booking can be tied to a role by the person it names, whatever the title.
      const app = booking ? undefined : apps.find((a) => a.id === match.applicationId);
      return !app || !namesAnotherApplication({ companyName: company, positionTitle: namedRole, subject }, app, all.apps);
    });
    if (hits.length === 0) continue;
    for (const hit of hits) found.add(hit.applicationId);
    apps = apps.filter((app) => !found.has(app.id));
    userContacts = userContacts.filter((c) => !found.has(c.applicationId ?? ''));
  }
  return found;
}

/**
 * Saved and Applied roles with no activity of any kind for `days` days. Activity
 * is anything on the role, its contacts, messages, matching emails, interviews and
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

  const quiet = apps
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
  if (quiet.length === 0) return [];

  // Matching mail is the slow part, so only for what everything else calls quiet.
  const since = new Date(now.getTime() - days * DAY_MS);
  const withMail = rolesWithMail(db, userId, new Set(quiet.map((app) => app.id)), since);
  return quiet.filter((app) => !withMail.has(app.id));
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
