import { eq, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  applications,
  contacts,
  communications,
  followUpTasks,
  interviews,
  documents,
} from '../db/schema.js';
import { Router } from 'express';
import { createCrudRouter } from '../lib/crudRouter.js';
import { pacificDay } from '../lib/aiSpend.js';
import { reopenAutoArchived } from '../lib/autoArchive.js';
import { followedUpAtByContact, recordLoggedReply } from '../lib/followUpState.js';

const PAY_PERIODS = new Set(['year', 'hour']);
const EMPLOYMENT_TYPES = new Set(['full_time', 'w2_contract', 'c2c', '1099']);

function oneOf(allowed: Set<string>, value: unknown): string | null {
  return typeof value === 'string' && allowed.has(value) ? value : null;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Moving a role INTO Applied saves that day (Pacific) as its applied date, when it has none (#170).
 * The CASE reads the row before the update: on a move, a date already stored is kept; a role that
 * was already Applied gets the body's dateApplied as before, so editing an undated Applied role never
 * invents a date. Applies only when the request names Applied and gives no date, and never when the
 * request undoes an archive: that puts the role back, it is not a new application. Nor when the
 * quiet-days rule archived it from Applied and it goes back there.
 */
export function appliedDateOnMove(
  body: Record<string, unknown>,
  timestamp: string,
): { dateApplied?: SQL } {
  if (body.status !== 'applied' || body.dateApplied || body.undo === true) return {};
  const otherwise = body.dateApplied === undefined ? sql`${applications.dateApplied}` : sql`NULL`;
  return {
    dateApplied: sql`CASE WHEN ${applications.status} = 'ghosted' AND ${applications.autoArchivedFrom} = 'applied' THEN ${applications.dateApplied} WHEN ${applications.status} <> 'applied' THEN coalesce(${applications.dateApplied}, ${pacificDay(new Date(timestamp))}) ELSE ${otherwise} END`,
  };
}

/**
 * A stage change ends an auto-archive, so a role you later archive yourself is never reopened by an
 * email. Saving the form without changing the stage keeps it (the form always sends the status).
 * `archivedByYou` covers a tab still showing the old stage when the quiet-days rule got there first.
 */
function clearAutoArchiveOnMove(body: Record<string, unknown>) {
  if (body.status === undefined) return {};
  if (body.archivedByYou === true) return { autoArchivedAt: null, autoArchivedFrom: null };
  const status = String(body.status);
  return {
    autoArchivedAt: sql`CASE WHEN ${applications.status} <> ${status} THEN NULL ELSE ${applications.autoArchivedAt} END`,
    autoArchivedFrom: sql`CASE WHEN ${applications.status} <> ${status} THEN NULL ELSE ${applications.autoArchivedFrom} END`,
  };
}

/**
 * Adding a role as Applied saves that day (Pacific) when no date is given (#187). A restored backup
 * keeps the gap: the role was applied to on a day nobody recorded, not today.
 */
function appliedDateOnCreate(body: Record<string, unknown>, timestamp: string): string | null {
  if (body.dateApplied) return String(body.dateApplied);
  return body.status === 'applied' && body.imported !== true ? pacificDay(new Date(timestamp)) : null;
}

export function applicationsRouter(db: Db) {
  return createCrudRouter({
    db,
    table: applications,
    idCol: applications.id,
    userIdCol: applications.userId,
    buildCreate: (body, id, timestamp) => ({
      id,
      company: String(body.company ?? ''),
      roleTitle: String(body.roleTitle ?? ''),
      jobUrl: String(body.jobUrl ?? ''),
      workLocationType: String(body.workLocationType ?? 'remote'),
      location: String(body.location ?? ''),
      salaryMin: body.salaryMin != null ? Number(body.salaryMin) : null,
      salaryMax: body.salaryMax != null ? Number(body.salaryMax) : null,
      payPeriod: oneOf(PAY_PERIODS, body.payPeriod),
      employmentType: oneOf(EMPLOYMENT_TYPES, body.employmentType),
      agency: optionalText(body.agency),
      submittedDate: optionalText(body.submittedDate),
      dateApplied: appliedDateOnCreate(body, timestamp),
      status: String(body.status ?? 'saved'),
      notes: String(body.notes ?? ''),
      interviewDate: body.interviewDate ? String(body.interviewDate) : null,
      autoArchivedAt: null as string | null,
      autoArchivedFrom: null as string | null,
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.company !== undefined && { company: String(body.company) }),
      ...(body.roleTitle !== undefined && { roleTitle: String(body.roleTitle) }),
      ...(body.jobUrl !== undefined && { jobUrl: String(body.jobUrl) }),
      ...(body.workLocationType !== undefined && {
        workLocationType: String(body.workLocationType),
      }),
      ...(body.location !== undefined && { location: String(body.location) }),
      ...(body.salaryMin !== undefined && {
        salaryMin: body.salaryMin != null ? Number(body.salaryMin) : null,
      }),
      ...(body.salaryMax !== undefined && {
        salaryMax: body.salaryMax != null ? Number(body.salaryMax) : null,
      }),
      ...(body.payPeriod !== undefined && {
        payPeriod: oneOf(PAY_PERIODS, body.payPeriod),
      }),
      ...(body.employmentType !== undefined && {
        employmentType: oneOf(EMPLOYMENT_TYPES, body.employmentType),
      }),
      ...(body.agency !== undefined && { agency: optionalText(body.agency) }),
      ...(body.submittedDate !== undefined && {
        submittedDate: optionalText(body.submittedDate),
      }),
      ...(body.dateApplied !== undefined && {
        dateApplied: body.dateApplied ? String(body.dateApplied) : null,
      }),
      ...appliedDateOnMove(body, timestamp),
      ...clearAutoArchiveOnMove(body),
      ...(body.status !== undefined && {
        // Undo only puts back a role that is still archived: from a page that has
        // not refreshed, it must not pull a role that has moved on backward.
        status:
          body.undo === true
            ? sql`CASE WHEN ${applications.status} = 'ghosted' THEN ${String(body.status)} ELSE ${applications.status} END`
            : String(body.status),
      }),
      ...(body.notes !== undefined && { notes: String(body.notes) }),
      ...(body.interviewDate !== undefined && {
        interviewDate: body.interviewDate ? String(body.interviewDate) : null,
      }),
      updatedAt: timestamp,
    }),
  });
}

export function contactsRouter(db: Db) {
  const router = Router();
  // The list carries each contact's latest "I followed up" (from the logged
  // activity), so Today keeps a cleared card cleared after a reload. Read-only:
  // it is never stored on the contact or accepted from the client.
  router.get('/', (req, res) => {
    const userId = req.userId!;
    const followedUp = followedUpAtByContact(db, userId);
    const rows = db.select().from(contacts).where(eq(contacts.userId, userId)).all();
    res.json(rows.map((row) => ({ ...row, followedUpAt: followedUp.get(row.id) ?? null })));
  });
  router.use(contactsCrudRouter(db));
  return router;
}

function contactsCrudRouter(db: Db) {
  return createCrudRouter({
    db,
    table: contacts,
    idCol: contacts.id,
    userIdCol: contacts.userId,
    buildCreate: (body, id, timestamp) => ({
      id,
      applicationId: body.applicationId ? String(body.applicationId) : null,
      name: String(body.name ?? ''),
      email: String(body.email ?? ''),
      linkedIn: String(body.linkedIn ?? ''),
      phone: optionalText(body.phone),
      title: optionalText(body.title),
      company: String(body.company ?? ''),
      source: String(body.source ?? 'manual'),
      lastContactDate: body.lastContactDate
        ? String(body.lastContactDate)
        : null,
      messageNotes: String(body.messageNotes ?? ''),
      nextAction: String(body.nextAction ?? ''),
      declineDetectedAt: optionalText(body.declineDetectedAt),
      threadClosedAt: optionalText(body.threadClosedAt),
      threadKeptOpenAt: optionalText(body.threadKeptOpenAt),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.applicationId !== undefined && {
        applicationId: body.applicationId ? String(body.applicationId) : null,
      }),
      ...(body.name !== undefined && { name: String(body.name) }),
      ...(body.email !== undefined && { email: String(body.email) }),
      ...(body.linkedIn !== undefined && { linkedIn: String(body.linkedIn) }),
      ...(body.phone !== undefined && { phone: optionalText(body.phone) }),
      ...(body.title !== undefined && { title: optionalText(body.title) }),
      ...(body.company !== undefined && { company: String(body.company) }),
      ...(body.source !== undefined && { source: String(body.source) }),
      ...(body.lastContactDate !== undefined && {
        lastContactDate: body.lastContactDate
          ? String(body.lastContactDate)
          : null,
      }),
      ...(body.messageNotes !== undefined && {
        messageNotes: String(body.messageNotes),
      }),
      ...(body.nextAction !== undefined && {
        nextAction: String(body.nextAction),
      }),
      ...(body.declineDetectedAt !== undefined && {
        declineDetectedAt: optionalText(body.declineDetectedAt),
      }),
      ...(body.threadClosedAt !== undefined && {
        threadClosedAt: optionalText(body.threadClosedAt),
      }),
      ...(body.threadKeptOpenAt !== undefined && {
        threadKeptOpenAt: optionalText(body.threadKeptOpenAt),
      }),
      updatedAt: timestamp,
    }),
  });
}

export function communicationsRouter(db: Db) {
  return createCrudRouter({
    db,
    table: communications,
    idCol: communications.id,
    userIdCol: communications.userId,
    // A reply you log yourself counts as their reply (see followUpState). Any
    // message you log is activity, so it reopens a role archived for being quiet.
    afterCreate: (row, userId) => {
      reopenAutoArchived(db, userId, String(row.applicationId));
      if (row.direction === 'inbound' && typeof row.contactId === 'string') {
        recordLoggedReply(db, userId, row.contactId, String(row.occurredAt));
      }
    },
    buildCreate: (body, id, timestamp) => ({
      id,
      applicationId: String(body.applicationId ?? ''),
      contactId: body.contactId ? String(body.contactId) : null,
      channel: String(body.channel ?? 'email'),
      direction: String(body.direction ?? 'outbound'),
      subject: String(body.subject ?? ''),
      body: String(body.body ?? ''),
      occurredAt: String(body.occurredAt ?? timestamp),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.applicationId !== undefined && {
        applicationId: String(body.applicationId),
      }),
      ...(body.contactId !== undefined && {
        contactId: body.contactId ? String(body.contactId) : null,
      }),
      ...(body.channel !== undefined && { channel: String(body.channel) }),
      ...(body.direction !== undefined && { direction: String(body.direction) }),
      ...(body.subject !== undefined && { subject: String(body.subject) }),
      ...(body.body !== undefined && { body: String(body.body) }),
      ...(body.occurredAt !== undefined && {
        occurredAt: String(body.occurredAt),
      }),
      updatedAt: timestamp,
    }),
  });
}

export function followUpTasksRouter(db: Db) {
  return createCrudRouter({
    db,
    table: followUpTasks,
    idCol: followUpTasks.id,
    userIdCol: followUpTasks.userId,
    afterCreate: (row, userId) => {
      reopenAutoArchived(db, userId, String(row.applicationId));
    },
    buildCreate: (body, id, timestamp) => ({
      id,
      applicationId: String(body.applicationId ?? ''),
      contactId: body.contactId ? String(body.contactId) : null,
      title: String(body.title ?? ''),
      description: String(body.description ?? ''),
      dueDate: String(body.dueDate ?? timestamp.slice(0, 10)),
      completed: Boolean(body.completed),
      completedAt: body.completedAt ? String(body.completedAt) : null,
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.applicationId !== undefined && {
        applicationId: String(body.applicationId),
      }),
      ...(body.contactId !== undefined && {
        contactId: body.contactId ? String(body.contactId) : null,
      }),
      ...(body.title !== undefined && { title: String(body.title) }),
      ...(body.description !== undefined && {
        description: String(body.description),
      }),
      ...(body.dueDate !== undefined && { dueDate: String(body.dueDate) }),
      ...(body.completed !== undefined && { completed: Boolean(body.completed) }),
      ...(body.completedAt !== undefined && {
        completedAt: body.completedAt ? String(body.completedAt) : null,
      }),
      updatedAt: timestamp,
    }),
  });
}

export function interviewsRouter(db: Db) {
  return createCrudRouter({
    db,
    table: interviews,
    idCol: interviews.id,
    userIdCol: interviews.userId,
    afterCreate: (row, userId) => {
      reopenAutoArchived(db, userId, String(row.applicationId));
    },
    buildCreate: (body, id, timestamp) => ({
      id,
      applicationId: String(body.applicationId ?? ''),
      scheduledAt: String(body.scheduledAt ?? timestamp),
      type: String(body.type ?? 'video'),
      location: String(body.location ?? ''),
      notes: String(body.notes ?? ''),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.applicationId !== undefined && {
        applicationId: String(body.applicationId),
      }),
      ...(body.scheduledAt !== undefined && {
        scheduledAt: String(body.scheduledAt),
      }),
      ...(body.type !== undefined && { type: String(body.type) }),
      ...(body.location !== undefined && { location: String(body.location) }),
      ...(body.notes !== undefined && { notes: String(body.notes) }),
      updatedAt: timestamp,
    }),
  });
}

export function documentsRouter(db: Db) {
  return createCrudRouter({
    db,
    table: documents,
    idCol: documents.id,
    userIdCol: documents.userId,
    buildCreate: (body, id, timestamp) => ({
      id,
      applicationId: body.applicationId ? String(body.applicationId) : null,
      name: String(body.name ?? ''),
      type: String(body.type ?? 'other'),
      content: String(body.content ?? ''),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    buildUpdate: (body, timestamp) => ({
      ...(body.applicationId !== undefined && {
        applicationId: body.applicationId ? String(body.applicationId) : null,
      }),
      ...(body.name !== undefined && { name: String(body.name) }),
      ...(body.type !== undefined && { type: String(body.type) }),
      ...(body.content !== undefined && { content: String(body.content) }),
      updatedAt: timestamp,
    }),
  });
}
