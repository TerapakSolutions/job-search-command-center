/** @jest-environment node */
import http from 'node:http';
import express from 'express';
import { communications } from '../db/schema.js';
import { createCrudRouter } from './crudRouter.js';
import { createTestDb, seedApplication, seedTestUser } from './testDb.js';

// "They replied" must be safe to retry after a failed save: a request the
// server reports as failed leaves nothing behind, including the reply its
// after-create step records. Invented identities.

type Db = ReturnType<typeof createTestDb>;

async function listen(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return { server, port };
}

function communicationsRouter(db: Db, afterCreate?: (row: Record<string, unknown>, userId: string) => void) {
  return createCrudRouter({
    db,
    table: communications,
    idCol: communications.id,
    userIdCol: communications.userId,
    afterCreate,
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
    buildUpdate: (_body, timestamp) => ({ updatedAt: timestamp }),
  });
}

/** The CRUD router alone, with the signed-in user already resolved. */
async function bareRouter(afterCreate?: (row: Record<string, unknown>, userId: string) => void) {
  const db = createTestDb();
  const userId = seedTestUser(db, { email: 'jordan.pike@seeker.example', name: 'Jordan Pike' });
  const appId = seedApplication(db, userId, { id: 'app-1', company: 'Acme Bank', roleTitle: 'Engineer' });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { userId: string }).userId = userId;
    next();
  });
  app.use('/communications', communicationsRouter(db, afterCreate));
  // Quiet 500 instead of Express's default HTML error page.
  // Express knows an error handler by its four arguments.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: 'Internal error' });
  });
  const { server, port } = await listen(app);
  const post = (body: unknown) =>
    fetch(`http://127.0.0.1:${port}/communications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { db, appId, server, post };
}

describe('creating a row whose follow-on step fails', () => {
  it('stores nothing when the after-create step throws, so a retry cannot duplicate it', async () => {
    const ctx = await bareRouter(() => {
      throw new Error('follow-on step failed');
    });
    try {
      const res = await ctx.post({ applicationId: ctx.appId, direction: 'inbound', subject: 'Replied' });
      expect(res.status).toBe(500);
      expect(ctx.db.select().from(communications).all()).toHaveLength(0);
    } finally {
      ctx.server.close();
    }
  });

  it('creates rows as before when there is no after-create step', async () => {
    const ctx = await bareRouter();
    try {
      const res = await ctx.post({ applicationId: ctx.appId, subject: 'Note' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { subject: string }).subject).toBe('Note');
      expect(ctx.db.select().from(communications).all()).toHaveLength(1);
    } finally {
      ctx.server.close();
    }
  });
});
