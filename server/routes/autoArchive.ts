import { Router, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';
import {
  MAX_AUTO_ARCHIVE_DAYS,
  MIN_AUTO_ARCHIVE_DAYS,
  autoArchiveForUser,
  isValidAutoArchiveDays,
  quietApplications,
} from '../lib/autoArchive.js';

const INVALID_DAYS = `Days must be a whole number from ${MIN_AUTO_ARCHIVE_DAYS} to ${MAX_AUTO_ARCHIVE_DAYS}.`;

/**
 * The signed-in user's auto-archive setting. Mounted behind requireAuth: every
 * read and write is scoped to the session's user id.
 */
export function autoArchiveRouter(db: Db): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    const user = db
      .select({ days: users.autoArchiveDays })
      .from(users)
      .where(eq(users.id, req.userId!))
      .get();
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.json({ days: user.days });
  });

  // What would be archived now at this many days. Changes nothing.
  router.get('/preview', (req: Request, res: Response) => {
    const days = Number(req.query.days);
    if (!isValidAutoArchiveDays(days)) {
      res.status(422).json({ error: INVALID_DAYS });
      return;
    }
    res.json({ days, applications: quietApplications(db, req.userId!, days) });
  });

  // days: null turns it off. Turning it on archives the previewed roles at once.
  router.put('/', (req: Request, res: Response) => {
    const days: unknown = req.body?.days;
    if (days !== null && !isValidAutoArchiveDays(days)) {
      res.status(422).json({ error: INVALID_DAYS });
      return;
    }
    const userId = req.userId!;
    // Together, so an archive that fails does not leave the setting on.
    const archived = db.transaction((tx) => {
      const result = tx
        .update(users)
        .set({ autoArchiveDays: days, updatedAt: new Date().toISOString() })
        .where(eq(users.id, userId))
        .run();
      if (result.changes === 0) return null;
      return days === null ? 0 : autoArchiveForUser(db, userId, days);
    });
    if (archived === null) {
      // A valid session for a deleted user: nothing was saved, so don't say it was.
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.json({ days, archived });
  });

  return router;
}
