import { Router, type Request, type Response } from 'express';
import type { Db } from '../db/index.js';
import {
  analyzeEmailAutomation,
  createApplicationFromEmail,
  createContactFromEmail,
  aiDraftReplyFromEmail,
  markReplySent,
  reopenForYourAction,
  listAuditLogForInboundEmail,
  runEmailAutomation,
  setEmailApplicationLink,
  updatePipelineFromEmail,
} from '../lib/emailAutomationService.js';
import {
  classifyInboundEmailForUser,
  classifyUnprocessedInboundEmailsForUser,
} from '../lib/emailClassificationService.js';
import {
  getInboundEmailDetailForUser,
  listInboundEmailsForUser,
  markInboundEmailProcessedForUser,
  softDeleteInboundEmailForUser,
} from '../lib/inboundEmailService.js';
import { processInboundEmail } from '../lib/inboundEmailProcessingService.js';

function parseLimit(value: unknown, defaultLimit = 50): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return defaultLimit;
  return Math.min(n, 100);
}

function parseOffset(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return 0;
  return n;
}

function parseProcessed(value: unknown): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function parseBatchLimit(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 20;
  return Math.min(n, 50);
}

export function inboundEmailsRouter(db: Db): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    const userId = req.userId!;
    const result = listInboundEmailsForUser(db, userId, {
      limit: parseLimit(req.query.limit),
      offset: parseOffset(req.query.offset),
      processed: parseProcessed(req.query.processed),
      sender: typeof req.query.sender === 'string' ? req.query.sender : undefined,
      subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
      fromDate: typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined,
      toDate: typeof req.query.toDate === 'string' ? req.query.toDate : undefined,
      includeNotJobRelated: req.query.includeHidden === 'true',
    });
    res.json(result);
  });

  router.post('/classify-unprocessed', async (req: Request, res: Response) => {
    const userId = req.userId!;
    try {
      const result = await classifyUnprocessedInboundEmailsForUser(db, userId, {
        limit: parseBatchLimit(req.body?.limit),
      });
      res.json(result);
    } catch (err) {
      console.error('[inbound-emails] batch classification failed', err);
      res.status(500).json({ error: 'Classification batch failed' });
    }
  });

  router.post('/:id/reanalyze', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const email = getInboundEmailDetailForUser(db, userId, id);
    if (!email) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    try {
      const result = await processInboundEmail(db, id, {
        userId,
        reanalysis: true,
        manual: true,
      });
      const updated = getInboundEmailDetailForUser(db, userId, id);
      res.json({ result, email: updated });
    } catch (err) {
      console.error('[inbound-emails] reanalysis failed', err);
      res.status(500).json({ error: 'Re-analysis failed' });
    }
  });

  router.post('/:id/retry-processing', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const email = getInboundEmailDetailForUser(db, userId, id);
    if (!email) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    try {
      const result = await processInboundEmail(db, id, {
        userId,
        reanalysis: email.processingStatus === 'processed',
        manual: true,
      });
      const updated = getInboundEmailDetailForUser(db, userId, id);
      res.json({ result, email: updated });
    } catch (err) {
      console.error('[inbound-emails] retry processing failed', err);
      res.status(500).json({ error: 'Retry processing failed' });
    }
  });

  router.get('/:id/audit', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const email = getInboundEmailDetailForUser(db, userId, id);
    if (!email) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const items = listAuditLogForInboundEmail(db, userId, id, {
      limit: parseLimit(req.query.limit, 50),
    });
    res.json({ items });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const email = getInboundEmailDetailForUser(db, userId, id);
    if (!email) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(email);
  });

  router.post('/:id/classify', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const force = req.body?.force === true;

    try {
      const classification = await classifyInboundEmailForUser(db, userId, id, {
        force,
      });
      if (!classification) {
        res.status(404).json({ error: 'Not found' });
        return;
      }

      const email = getInboundEmailDetailForUser(db, userId, id);
      res.json({ classification, email });
    } catch (err) {
      console.error('[inbound-emails] classification failed', err);
      res.status(500).json({ error: 'Classification failed' });
    }
  });

  router.patch('/:id', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const processed = req.body?.processed;
    if (typeof processed !== 'boolean') {
      res.status(400).json({ error: 'processed must be a boolean' });
      return;
    }
    const updated = markInboundEmailProcessedForUser(db, userId, id, processed);
    if (!updated) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(updated);
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const deleted = softDeleteInboundEmailForUser(db, userId, id);
    if (!deleted) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(204).send();
  });

  // Link this email to one of the user's applications ({ applicationId }), or
  // unlink it ({ applicationId: null }). 404 when the user does not own the
  // email or the application.
  router.put('/:id/link', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const raw = req.body?.applicationId;
    if (raw !== null && typeof raw !== 'string') {
      res.status(400).json({ error: 'applicationId must be a string or null' });
      return;
    }
    if (!setEmailApplicationLink(db, userId, id, raw)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ linkedApplicationId: raw });
  });

  router.get('/:id/automation', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const analysis = analyzeEmailAutomation(db, userId, id);
    if (!analysis) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(analysis);
  });

  router.post('/:id/automation/create-application', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    // Human-confirmed creation: a real company is enough; the role is filled
    // in as "Unknown role" for the user to complete.
    const result = createApplicationFromEmail(db, userId, id, { allowMissingRole: true });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.success ? 201 : 409).json(result);
  });

  router.post('/:id/automation/create-contact', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const applicationId = req.body?.applicationId;
    if (typeof applicationId !== 'string' || !applicationId) {
      res.status(400).json({ error: 'applicationId is required' });
      return;
    }
    reopenForYourAction(db, userId, id, applicationId);
    const result = createContactFromEmail(db, userId, id, applicationId);
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(result);
  });

  router.post('/:id/automation/update-pipeline', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const applicationId = req.body?.applicationId;
    if (typeof applicationId !== 'string' || !applicationId) {
      res.status(400).json({ error: 'applicationId is required' });
      return;
    }
    reopenForYourAction(db, userId, id, applicationId);
    const result = updatePipelineFromEmail(db, userId, id, {
      applicationId,
      status: typeof req.body?.status === 'string' ? req.body.status : undefined,
      force: req.body?.force === true,
      // A person chose this stage, so it may be an earlier one.
      allowBackward: true,
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(result);
  });

  router.post('/:id/automation/draft-reply', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const result = await aiDraftReplyFromEmail(db, userId, id);
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(result);
  });

  // "Mark as sent" (#131): log a drafted reply the user sent from their own
  // mail client. No mailbox access; the click is the record.
  router.post('/:id/automation/mark-sent', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { draftAuditLogId, subject, body: text, to } = body;
    if (
      typeof draftAuditLogId !== 'string' ||
      !draftAuditLogId ||
      typeof subject !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      (to !== undefined && to !== null && typeof to !== 'string')
    ) {
      res.status(400).json({ error: 'draftAuditLogId, subject and body are required' });
      return;
    }
    const result = markReplySent(db, userId, id, {
      draftAuditLogId,
      subject,
      body: text,
      to: typeof to === 'string' ? to : null,
    });
    switch (result.status) {
      case 'not_found':
        res.status(404).json({ error: 'Not found' });
        return;
      case 'invalid_draft':
        res.status(400).json({ error: 'Draft a reply for this email first' });
        return;
      case 'no_application':
        res.status(409).json({ error: 'Link this email to an application first' });
        return;
      default:
        res.json(result);
    }
  });

  router.post('/:id/automation/run', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const result = runEmailAutomation(db, userId, id, {
      applicationId:
        typeof req.body?.applicationId === 'string'
          ? req.body.applicationId
          : undefined,
      force: req.body?.force === true,
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(result);
  });

  return router;
}
