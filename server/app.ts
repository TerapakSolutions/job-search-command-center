import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import type { Db } from './db/index.js';
import { getDbPath } from './db/index.js';
import { requireAuth } from './lib/authMiddleware.js';
import { applyLoginStructuredData } from './lib/publicPageStructuredData.js';
import { authRouter } from './routes/auth.js';
import { postmarkInboundRouter } from './routes/postmarkInbound.js';
import {
  applicationsRouter,
  contactsRouter,
  communicationsRouter,
  followUpTasksRouter,
  interviewsRouter,
  documentsRouter,
} from './routes/index.js';
import {
  dailyBriefingsCronRouter,
  dailyBriefingsRouter,
} from './routes/dailyBriefings.js';
import { inboundEmailsRouter } from './routes/inboundEmails.js';
import { emailAutomationRouter } from './routes/emailAutomation.js';
import {
  activityRouter,
  jobSearchGoalsRouter,
} from './routes/jobSearchActivity.js';
import { donateRouter } from './routes/donate.js';
import { feedbackRouter } from './routes/feedback.js';
import { userSettingsRouter } from './routes/userSettings.js';
import { autoArchiveRouter } from './routes/autoArchive.js';

/** The public origin, as in public/sitemap.xml. */
const SITE = 'https://jobsearch.terapak.com';
/** Signed-out pages worth indexing. Must match public/sitemap.xml and the Allow lines in robots.txt. */
const PUBLIC_PATHS = new Set(['/login', '/privacy']);

export function createApp(db: Db) {
  const app = express();

  const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';

  app.use(
    cors({
      origin: corsOrigin,
      credentials: true,
    }),
  );
  // Postmark inbound payloads carry base64 attachments (Postmark caps a message
  // at 35MB); the 100kb default 413'd forwarded emails. Mounted first so the
  // global parser below skips the already-parsed body.
  app.use('/webhooks/postmark', express.json({ limit: '35mb' }));
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, dbPath: getDbPath() });
  });

  // Crawlable so Google sees this, not indexable (Search Console, 2026-11-09).
  app.use('/auth', (_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex');
    next();
  });
  app.use('/auth', authRouter(db));
  app.use('/webhooks/postmark', postmarkInboundRouter(db));
  app.use('/api/cron', dailyBriefingsCronRouter(db));

  app.use('/api', requireAuth);
  app.use('/api/applications', applicationsRouter(db));
  app.use('/api/contacts', contactsRouter(db));
  app.use('/api/communications', communicationsRouter(db));
  app.use('/api/follow-up-tasks', followUpTasksRouter(db));
  app.use('/api/interviews', interviewsRouter(db));
  app.use('/api/documents', documentsRouter(db));
  app.use('/api/daily-briefings', dailyBriefingsRouter(db));
  app.use('/api/inbound-emails', inboundEmailsRouter(db));
  app.use('/api/email-automation', emailAutomationRouter(db));
  app.use('/api/job-search-goals', jobSearchGoalsRouter(db));
  app.use('/api/activity', activityRouter(db));
  app.use('/api/donate', donateRouter());
  app.use('/api/feedback', feedbackRouter(db));
  app.use('/api/user-settings', userSettingsRouter(db));
  app.use('/api/auto-archive', autoArchiveRouter(db));

  const distPath = path.join(process.cwd(), 'dist');

  // index.html names the hashed bundle, so it must always be revalidated;
  // hashed /assets/* keep express.static's default caching.
  app.use(
    express.static(distPath, {
      index: false,
      setHeaders: (res, filePath) => {
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
          // Served by name at /index.html: a copy of the shell, never a page to index (2026-12-17).
          res.setHeader('X-Robots-Tag', 'noindex');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/auth') ||
      req.path.startsWith('/webhooks') ||
      // HEAD answers like GET (Express sends the headers without a body). Excluding it made
      // `curl -I` and link checkers see 404 on every page (2026-12-17).
      (req.method !== 'GET' && req.method !== 'HEAD')
    ) {
      next();
      return;
    }
    if (req.path.startsWith('/assets/')) {
      res.status(404).end();
      return;
    }
    if (/\.[a-zA-Z0-9]+$/.test(req.path)) {
      res.status(404).end();
      return;
    }
    // Every route gets the same shell, so headers are the only per-URL signal:
    // public pages name themselves canonical, everything else is noindex.
    const searchHeaders: Record<string, string> = PUBLIC_PATHS.has(req.path)
      ? { Link: `<${SITE}${req.path}>; rel="canonical"` }
      : { 'X-Robots-Tag': 'noindex' };
    // /login also says what the app is, in the raw HTML (Epic TB.3, server/lib/publicPageStructuredData.ts).
    if (req.path === '/login') {
      fs.readFile(path.join(distPath, 'index.html'), 'utf8', (err, html) => {
        if (err) {
          next();
          return;
        }
        res.set({ 'Cache-Control': 'no-cache', ...searchHeaders }).type('html').send(applyLoginStructuredData(html));
      });
      return;
    }
    res.sendFile(path.join(distPath, 'index.html'), { headers: { 'Cache-Control': 'no-cache', ...searchHeaders } }, (err) => {
      if (err) next();
    });
  });

  return app;
}
