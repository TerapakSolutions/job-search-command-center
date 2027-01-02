/** @jest-environment node */
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from './testDb.js';
import {
  createApplicationFromEmail,
  listPendingApprovalsForUser,
  queueProcessingApproval,
  resolvePendingApproval,
} from './emailAutomationService.js';
import { applySafeAutomationRules } from './emailProcessingAutomation.js';
import {
  applications,
  emailAutomationAuditLog,
  emailAutomationPendingApprovals,
  inboundEmails,
} from '../db/schema.js';
import { eq } from 'drizzle-orm';

describe('explainable approval workflow', () => {
  it('stores structured approval details when queueing approval', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      id: 'email-approval',
      classification: 'Offer',
      classificationConfidence: 60,
      companyName: 'Acme',
      positionTitle: 'Engineer',
      suggestedAction: 'Review offer terms',
      processedAt: '2026-07-01T10:00:00.000Z',
    });
    seedApplication(db, userId, { id: 'app-offer', company: 'Acme', roleTitle: 'Engineer' });

    applySafeAutomationRules(db, userId, emailId);

    const pending = listPendingApprovalsForUser(db, userId);
    expect(pending.length).toBeGreaterThan(0);
    const approval = pending[0];
    expect(approval.approvalType).toBe('offer_detected');
    expect(approval.reasonMessage).toBeTruthy();
    expect(approval.suggestedAction).toBeTruthy();
    expect(approval.stopReason).toBeTruthy();
    expect(approval.autoApprovalThreshold).toBe(75);
  });

  it('records user decision trail in audit log on resolve', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      id: 'email-resolve',
      processedAt: '2026-07-01T10:00:00.000Z',
    });
    const appId = seedApplication(db, userId, {
      id: 'app-resolve',
      status: 'interviewing',
    });

    const approvalId = queueProcessingApproval(db, {
      userId,
      inboundEmailId: emailId,
      approvalType: 'pipeline_update',
      applicationId: appId,
      proposedStatus: 'offer',
      currentStatus: 'interviewing',
      confidence: 55,
      reason: 'offer',
      reasonCodes: ['offer'],
      suggestedAction: 'Move pipeline to offer after review',
    });

    resolvePendingApproval(db, userId, approvalId, 'approved');

    const auditRows = db
      .select()
      .from(emailAutomationAuditLog)
      .where(eq(emailAutomationAuditLog.inboundEmailId, emailId))
      .all();
    const decisionEntry = auditRows.find((row) => {
      const details = JSON.parse(row.detailsJson) as Record<string, unknown>;
      return details.userDecision === 'approved';
    });
    expect(decisionEntry).toBeTruthy();
    const details = JSON.parse(decisionEntry!.detailsJson) as Record<string, unknown>;
    expect(details.reasonCode).toBe('offer');
    expect(details.suggestedAction).toMatch(/offer/i);
    expect(details.confidence).toBe(55);
  });

  it('says what approving does: a confirmation with no identifiable company is a create-application suggestion', () => {
    // The dashboard tells this apart from a contact suggestion by actionType;
    // approvalType, reason and reasonCode are the same for both.
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      id: 'email-no-role',
      // A company-only confirmation now creates an "Unknown role" application;
      // the approval remains for one that names no employer at all.
      fromEmail: 'no-reply@us.greenhouse-mail.io',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      companyName: null,
      positionTitle: null,
      subject: 'Thanks for applying!',
      processedAt: '2026-07-01T10:00:00.000Z',
    });

    applySafeAutomationRules(db, userId, emailId);
    queueProcessingApproval(db, {
      userId,
      inboundEmailId: emailId,
      approvalType: 'create_contact',
      proposedStatus: 'saved',
      confidence: 90,
      reason: 'recruiter_without_application',
      reasonCodes: ['recruiter_without_application', 'no_application_match'],
    });

    const pending = listPendingApprovalsForUser(db, userId);
    const create = pending.find((p) => p.actionType === 'create_application_suggestion');
    const contact = pending.find((p) => p.actionType === 'create_contact');
    expect(create).toBeDefined();
    expect(contact).toBeDefined();
    expect(create!.approvalType).toBe(contact!.approvalType);
    expect(create!.reason).toBe(contact!.reason);
  });
});

describe('approving a create-application suggestion that cannot create anything', () => {
  function setup(email: { companyName: string | null; positionTitle: string | null }) {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      id: 'email-create',
      fromEmail: 'no-reply@us.greenhouse-mail.io',
      classification: 'Application Confirmation',
      classificationConfidence: 95,
      subject: 'Thanks for applying!',
      processedAt: '2026-07-01T10:00:00.000Z',
      ...email,
    });
    const approvalId = queueProcessingApproval(db, {
      userId,
      inboundEmailId: emailId,
      approvalType: 'create_application_suggestion',
      proposedStatus: 'applied',
      confidence: 95,
      reason: 'insufficient_company_role_extraction',
      reasonCodes: ['no_application_match'],
    });
    const approvalRow = () =>
      db
        .select()
        .from(emailAutomationPendingApprovals)
        .where(eq(emailAutomationPendingApprovals.id, approvalId))
        .all()[0];
    const auditStatuses = () =>
      db
        .select()
        .from(emailAutomationAuditLog)
        .where(eq(emailAutomationAuditLog.inboundEmailId, emailId))
        .all()
        .filter((row) => row.actionType === 'create_application')
        .map((row) => row.status);
    const apps = () => db.select().from(applications).all();
    return { db, userId, emailId, approvalId, approvalRow, auditStatuses, apps };
  }

  it('stays pending when the email names no company, and is not logged as done', () => {
    const t = setup({ companyName: null, positionTitle: null });

    const result = resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');

    expect(result).toMatchObject({ success: false, actionType: 'create_application' });
    expect(t.apps()).toHaveLength(0);
    expect(t.approvalRow()).toMatchObject({ status: 'pending', resolvedAt: null });
    expect(t.auditStatuses()).toEqual(['rejected']);
  });

  it('stays pending when the application already exists, and names it', () => {
    const t = setup({ companyName: 'Globex', positionTitle: 'Engineer' });
    const appId = seedApplication(t.db, t.userId, {
      id: 'app-existing',
      company: 'Globex',
      roleTitle: 'Engineer',
    });

    const result = resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');

    expect(result).toMatchObject({
      success: false,
      changes: { duplicateApplicationId: appId, duplicateOf: 'Globex / Engineer' },
    });
    expect(t.apps()).toHaveLength(1);
    expect(t.approvalRow().status).toBe('pending');
    expect(t.auditStatuses()).toEqual(['rejected']);
  });

  it('can still be rejected afterwards', () => {
    const t = setup({ companyName: null, positionTitle: null });
    resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');

    resolvePendingApproval(t.db, t.userId, t.approvalId, 'rejected');

    expect(t.approvalRow().status).toBe('rejected');
    expect(listPendingApprovalsForUser(t.db, t.userId)).toHaveLength(0);
  });

  it('creates the application once the company is known, and only once', () => {
    const t = setup({ companyName: null, positionTitle: null });
    resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');
    t.db
      .update(inboundEmails)
      .set({ companyName: 'Globex' })
      .where(eq(inboundEmails.id, t.emailId))
      .run();

    const result = resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');

    expect(result?.success).toBe(true);
    expect(t.approvalRow().status).toBe('approved');
    expect(t.approvalRow().resolvedAt).toBeTruthy();
    expect(resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved')).toBeNull();
    expect(t.apps()).toHaveLength(1);
  });

  it('closes when the email was deleted, because no later try can work', () => {
    const t = setup({ companyName: 'Globex', positionTitle: 'Engineer' });
    t.db
      .update(inboundEmails)
      .set({ deletedAt: '2026-07-02T10:00:00.000Z' })
      .where(eq(inboundEmails.id, t.emailId))
      .run();

    expect(resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved')).toBeNull();

    expect(t.apps()).toHaveLength(0);
    expect(listPendingApprovalsForUser(t.db, t.userId)).toHaveLength(0);
  });

  it('keeps one suggestion, with the newest details, when the email is analyzed again', () => {
    const t = setup({ companyName: null, positionTitle: null });
    resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved');

    applySafeAutomationRules(t.db, t.userId, t.emailId, { skipCompletedActions: true });

    const pending = listPendingApprovalsForUser(t.db, t.userId);
    expect(pending.map((row) => row.id)).toEqual([t.approvalId]);
    expect(pending[0].suggestedAction).toMatch(/Identify the company and role/);
  });

  it('suggests again after the earlier suggestion was rejected', () => {
    const t = setup({ companyName: null, positionTitle: null });
    resolvePendingApproval(t.db, t.userId, t.approvalId, 'rejected');

    applySafeAutomationRules(t.db, t.userId, t.emailId);

    const pending = listPendingApprovalsForUser(t.db, t.userId);
    expect(pending).toHaveLength(1);
    expect(pending[0].id).not.toBe(t.approvalId);
  });

  // Before one suggestion per email was enforced, analyzing again added more.
  // With the company only in originalCompany, the duplicate check cannot help.
  function addOlderSuggestionAndNameCompany(t: ReturnType<typeof setup>) {
    const row = t.approvalRow();
    t.db.insert(emailAutomationPendingApprovals).values({ ...row, id: 'older-approval' }).run();
    t.db
      .update(inboundEmails)
      .set({ originalCompany: 'Globex' })
      .where(eq(inboundEmails.id, t.emailId))
      .run();
  }

  it('closes every suggestion for the email once one is approved', () => {
    const t = setup({ companyName: null, positionTitle: null });
    addOlderSuggestionAndNameCompany(t);

    expect(resolvePendingApproval(t.db, t.userId, t.approvalId, 'approved')?.success).toBe(true);

    expect(listPendingApprovalsForUser(t.db, t.userId)).toHaveLength(0);
    expect(resolvePendingApproval(t.db, t.userId, 'older-approval', 'approved')).toBeNull();
    expect(t.apps()).toHaveLength(1);
  });

  it('closes the suggestions when the application is created from the email page', () => {
    const t = setup({ companyName: null, positionTitle: null });
    addOlderSuggestionAndNameCompany(t);
    const other = queueProcessingApproval(t.db, {
      userId: t.userId,
      inboundEmailId: t.emailId,
      approvalType: 'draft_reply',
      proposedStatus: 'applied',
      confidence: 95,
      reason: 'draft_reply',
    });

    createApplicationFromEmail(t.db, t.userId, t.emailId, { allowMissingRole: true });

    expect(listPendingApprovalsForUser(t.db, t.userId).map((row) => row.id)).toEqual([other]);
    expect(t.apps()).toHaveLength(1);
  });
});

describe('approving a proposed move to Applied saves the applied date (#189)', () => {
  function approveMove(
    dateApplied: string | null,
    originalSentAt: string | null,
    deletedAt: string | null = null,
  ) {
    const db = createTestDb();
    const userId = seedTestUser(db);
    const emailId = seedInboundEmail(db, {
      id: 'email-applied',
      // 03:00 UTC on Dec 11 is still Dec 10 in Pacific, the app's day.
      receivedAt: '2026-12-11T03:00:00.000Z',
    });
    db.update(inboundEmails).set({ originalSentAt, deletedAt }).where(eq(inboundEmails.id, emailId)).run();
    const applicationId = seedApplication(db, userId, {
      id: 'app-applied',
      status: 'saved',
      dateApplied,
    });
    const approvalId = queueProcessingApproval(db, {
      userId,
      inboundEmailId: emailId,
      approvalType: 'pipeline_update',
      applicationId,
      proposedStatus: 'applied',
      currentStatus: 'saved',
      confidence: 60,
      reason: 'pipeline_update_low_confidence',
    });
    expect(resolvePendingApproval(db, userId, approvalId, 'approved')?.success).toBe(true);
    const app = db.select().from(applications).all()[0];
    expect(app.status).toBe('applied');
    return app.dateApplied;
  }

  it('uses the day the email arrived', () => {
    expect(approveMove(null, null)).toBe('2026-12-10');
  });

  it('uses the day a forwarded email was first sent', () => {
    expect(approveMove(null, '2026-12-05T18:00:00.000Z')).toBe('2026-12-05');
  });

  it('still uses it when the email was deleted before approving', () => {
    expect(approveMove(null, null, '2026-12-12T18:00:00.000Z')).toBe('2026-12-10');
  });

  it('never changes a date that is already set', () => {
    expect(approveMove('2026-11-02', null)).toBe('2026-11-02');
  });
});
