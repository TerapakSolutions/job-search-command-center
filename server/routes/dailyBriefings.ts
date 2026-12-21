import { Router, type Request, type Response } from 'express';
import type { Db } from '../db/index.js';
import { answerBriefingChat, isChatAllowed, parseChatRequest } from '../lib/briefingChat.js';
import { isChatAvailable, LlmSlotWaitError } from '../lib/llmClient.js';
import {
  generateDailyBriefingForUser,
  generateDailyBriefingsForAllUsers,
  getBriefingById,
  getLatestBriefing,
  listBriefings,
} from '../lib/briefingGenerator.js';

function parseLimit(value: unknown, defaultLimit = 30): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return defaultLimit;
  return Math.min(n, 100);
}

const CHAT_UNAVAILABLE = { error: 'Chat could not answer. Try again shortly.', code: 'chat_unavailable' };

export function dailyBriefingsRouter(db: Db): Router {
  const router = Router();

  router.get('/latest', (req: Request, res: Response) => {
    const userId = req.userId!;
    const briefing = getLatestBriefing(db, userId);
    if (!briefing) {
      res.status(404).json({ error: 'No briefing found' });
      return;
    }
    res.json(briefing);
  });

  router.get('/', (req: Request, res: Response) => {
    const userId = req.userId!;
    const limit = parseLimit(req.query.limit);
    res.json(listBriefings(db, userId, limit));
  });

  // Before '/:id', which would read "chat-access" as a brief id.
  router.get('/chat-access', (req: Request, res: Response) => {
    res.json({ enabled: isChatAvailable() && isChatAllowed(db, req.userId!) });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const userId = req.userId!;
    const id = String(req.params.id);
    const briefing = getBriefingById(db, userId, id);
    if (!briefing) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(briefing);
  });

  router.post('/:id/chat', async (req: Request, res: Response) => {
    const userId = req.userId!;
    if (!isChatAllowed(db, userId)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isChatAvailable()) {
      res.status(503).json(CHAT_UNAVAILABLE);
      return;
    }
    const briefing = getBriefingById(db, userId, String(req.params.id));
    if (!briefing) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    if (getLatestBriefing(db, userId)?.id !== briefing.id) {
      res.status(409).json({ error: 'Chat works on the latest brief only.' });
      return;
    }
    const request = parseChatRequest(req.body);
    if (!request) {
      res.status(400).json({ error: 'Ask a question of up to 500 characters.' });
      return;
    }

    try {
      const result = await answerBriefingChat(db, userId, briefing, request);
      switch (result.outcome) {
        case 'answered':
          res.json({ answer: result.answer, marketContext: result.marketContext });
          return;
        case 'paused':
          res.status(429).json({ error: 'Chat is paused until tomorrow.', code: 'chat_paused' });
          return;
        case 'no_answer':
          res.status(503).json({ error: "Chat didn't get a complete answer.", code: 'chat_no_answer' });
          return;
      }
    } catch (err) {
      if (err instanceof LlmSlotWaitError) {
        console.warn('[briefing-chat] Gave up waiting for a free Gemini slot');
      } else {
        console.error('[briefing-chat] Gemini call failed', err);
      }
      res.status(503).json(CHAT_UNAVAILABLE);
    }
  });

  router.post('/generate', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const force = Boolean(req.body?.force);
    try {
      const briefing = await generateDailyBriefingForUser(db, userId, new Date(), {
        force,
        sendEmail: Boolean(req.body?.sendEmail),
      });
      if (!briefing) {
        res.status(500).json({ error: 'Generation failed' });
        return;
      }
      res.status(force ? 200 : 201).json(briefing);
    } catch (err) {
      console.error('[daily-briefings] Manual generation failed', err);
      res.status(500).json({ error: 'Generation failed' });
    }
  });

  return router;
}

function verifyCronSecret(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.authorization;
  if (auth === `Bearer ${secret}`) return true;
  const header = req.headers['x-cron-secret'];
  return header === secret;
}

export function dailyBriefingsCronRouter(db: Db): Router {
  const router = Router();

  router.post('/daily-briefings', async (req: Request, res: Response) => {
    if (!verifyCronSecret(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await generateDailyBriefingsForAllUsers(db);
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('[cron/daily-briefings] Job failed', err);
      res.status(500).json({ error: 'Job failed' });
    }
  });

  return router;
}
