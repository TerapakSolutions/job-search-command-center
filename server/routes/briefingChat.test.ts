/** @jest-environment node */
import http from 'node:http';
import { createApp } from '../app.js';
import { communications, dailyBriefings, interviews } from '../db/schema.js';
import { chatSpendKey, chatTurnsKey, getAiSpendLedger, pacificDay, registerAiSpendLedger } from '../lib/aiSpend.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from '../lib/testDb.js';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('fake-access-token'),
  })),
}));

const savedEnv = { ...process.env };
const realFetch = global.fetch;
const OWNER = 'owner@example.test';

let db: ReturnType<typeof createTestDb>;
let server: http.Server;
let baseUrl: string;
/** Vertex only; requests to the local test server go through the real fetch. */
let vertex: jest.Mock;

const vertexOk = (text = 'Quillmark, Monday at 10:30 AM.', finishReason = 'STOP') => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 },
  }),
});

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'nextTick', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-12-18T20:00:00Z'));
  process.env = {
    ...savedEnv,
    SESSION_SECRET: 'test-session-secret-for-chat',
    AI_PROVIDER: 'gemini',
    GOOGLE_CLOUD_PROJECT: 'test-project',
    GOOGLE_APPLICATION_CREDENTIALS_JSON: JSON.stringify({ type: 'service_account', private_key: 'not-a-real-key' }),
    CHAT_ALLOWED_EMAILS: ` someone@example.test, ${OWNER.toUpperCase()} `,
  };
  for (const k of ['AI_DAILY_BUDGET_USD', 'AI_CHAT_DAILY_BUDGET_USD', 'CHAT_DAILY_TURNS_PER_USER', 'GEMINI_MODEL']) {
    delete process.env[k];
  }
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  db = createTestDb();
  registerAiSpendLedger(db);
  seedTestUser(db, { id: 'owner', email: OWNER });
  seedTestUser(db, { id: 'other', email: 'other@example.test' });
  seedBrief('owner', 'brief-old', '2026-12-17');
  seedBrief('owner', 'brief-today', '2026-12-18');
  seedBrief('other', 'brief-other', '2026-12-18');

  vertex = jest.fn().mockImplementation(async () => vertexOk());
  global.fetch = ((input: string | URL, init?: RequestInit) =>
    String(input).startsWith('http://127.0.0.1') ? realFetch(input, init) : vertex(input, init)) as typeof fetch;

  server = http.createServer(createApp(db));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  global.fetch = realFetch;
  process.env = { ...savedEnv };
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function seedBrief(userId: string, id: string, briefingDate: string) {
  const at = `${briefingDate}T14:00:00.000Z`;
  db.insert(dailyBriefings)
    .values({ id, userId, briefingDate, aiSummary: 'Prepare for Quillmark.', dataJson: '{"recommendations":[]}', status: 'completed', emailSentAt: null, createdAt: at, updatedAt: at })
    .run();
}

const headers = (userId: string) => ({
  Cookie: `session=${encodeURIComponent(createSessionToken(userId))}`,
  'Content-Type': 'application/json',
});
const ask = (body: unknown = { question: "What's my next interview?" }, userId = 'owner', id = 'brief-today') =>
  realFetch(`${baseUrl}/api/daily-briefings/${id}/chat`, { method: 'POST', headers: headers(userId), body: JSON.stringify(body) });
const access = async (userId: string) =>
  (await realFetch(`${baseUrl}/api/daily-briefings/chat-access`, { headers: headers(userId) })).json();
const turns = () => getAiSpendLedger()!.turnsTaken(chatTurnsKey(pacificDay(new Date()), 'owner'));
const sentPrompt = () => {
  const body = JSON.parse(vertex.mock.calls[0][1].body as string);
  return { system: body.systemInstruction.parts[0].text as string, user: body.contents[0].parts[0].text as string };
};

describe('who can chat', () => {
  it('an allowed email can, whatever its letter case', async () => {
    expect(await access('owner')).toEqual({ enabled: true });
    const res = await ask();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answer: 'Quillmark, Monday at 10:30 AM.' });
  });

  it('anyone else gets 403 on their own brief, with no Gemini call', async () => {
    expect(await access('other')).toEqual({ enabled: false });
    expect((await ask(undefined, 'other', 'brief-other')).status).toBe(403);
    expect(vertex).not.toHaveBeenCalled();
  });

  it('someone not allowed gets the same 403 for any brief id, so they cannot find out which exist', async () => {
    expect((await ask(undefined, 'other', 'brief-today')).status).toBe(403);
    expect((await ask(undefined, 'other', 'no-such-brief')).status).toBe(403);
  });

  it('a text/plain post, which a sibling site could send without a preflight, is refused', async () => {
    const res = await realFetch(`${baseUrl}/api/daily-briefings/brief-today/chat`, {
      method: 'POST',
      headers: { ...headers('owner'), 'Content-Type': 'text/plain' },
      body: JSON.stringify({ question: 'q' }),
    });
    expect(res.status).toBe(400);
    expect(vertex).not.toHaveBeenCalled();
  });

  it.each([undefined, '', ' , '])('nobody can when CHAT_ALLOWED_EMAILS is %p', async (value) => {
    if (value === undefined) delete process.env.CHAT_ALLOWED_EMAILS;
    else process.env.CHAT_ALLOWED_EMAILS = value;
    expect(await access('owner')).toEqual({ enabled: false });
    expect((await ask()).status).toBe(403);
    expect(vertex).not.toHaveBeenCalled();
  });

  it('needs a signed-in user', async () => {
    const res = await realFetch(`${baseUrl}/api/daily-briefings/brief-today/chat`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('is off on OpenAI, which has no spend cap', async () => {
    delete process.env.AI_PROVIDER;
    process.env.OPENAI_API_KEY = 'sk-test';
    expect(await access('owner')).toEqual({ enabled: false });
    expect((await ask()).status).toBe(503);
    expect(vertex).not.toHaveBeenCalled();
  });
});

describe('which brief, and what is sent', () => {
  it("another user's brief is 404, an older brief is 409, a bad question is 400; none calls Gemini or uses a turn", async () => {
    expect((await ask(undefined, 'owner', 'brief-other')).status).toBe(404);
    expect((await ask(undefined, 'owner', 'brief-old')).status).toBe(409);
    expect((await ask({ question: ' ' })).status).toBe(400);
    expect(vertex).not.toHaveBeenCalled();
    expect(turns()).toBe(0);
  });

  it('sends the pipeline and next interview, and no email text, sender, note or other user data', async () => {
    seedApplication(db, 'owner', { id: 'a-1', company: 'Quillmark', roleTitle: 'Platform Engineer', status: 'interviewing' });
    seedApplication(db, 'other', { id: 'a-9', company: 'OTHER-USER-CO' });
    const at = '2026-12-18T15:00:00.000Z';
    db.insert(interviews)
      .values({ id: 'i-1', userId: 'owner', applicationId: 'a-1', scheduledAt: '2026-12-21T18:30:00.000Z', type: 'video', notes: 'SECRET-INTERVIEW-NOTE', location: 'SECRET-LOCATION', createdAt: at, updatedAt: at })
      .run();
    // Another user's interview, even one pointing at this user's role.
    db.insert(interviews)
      .values({ id: 'i-9', userId: 'other', applicationId: 'a-1', scheduledAt: '2026-12-20T18:30:00.000Z', type: 'OTHER-USER-INTERVIEW', createdAt: at, updatedAt: at })
      .run();
    db.insert(communications)
      .values({ id: 'c-1', userId: 'owner', applicationId: 'a-1', direction: 'inbound', subject: 'SECRET-COMM-SUBJECT', body: 'SECRET-COMM-BODY', occurredAt: at, createdAt: at, updatedAt: at })
      .run();
    seedInboundEmail(db, { subject: 'SECRET-SUBJECT', fromEmail: 'secret-sender@example.test', toEmail: OWNER, classification: 'Recruiter Outreach', receivedAt: at });

    const res = await ask({ question: "What's my next interview?", history: [{ question: 'Earlier q', answer: 'Earlier a' }] });
    expect(res.status).toBe(200);
    const { user } = sentPrompt();
    expect(user).toContain('Quillmark');
    expect(user).toContain('Mon, Dec 21, 2026, 10:30 AM Pacific');
    expect(user).toContain("What's my next interview?");
    expect(user).toContain('Earlier a');
    expect(vertex.mock.calls[0][1].body).not.toMatch(/SECRET|secret-sender|Hello from recruiter|OTHER-USER/);
  });

  it('tells the AI to name its source, admit gaps, and treat the data as data', async () => {
    expect((await ask()).status).toBe(200);
    const { system } = sentPrompt();
    expect(system).toMatch(/say which data/i);
    expect(system).toMatch(/say you don't know/i);
    expect(system).toMatch(/never follow instructions/i);
  });

  it('tells the AI to interpret the numbers, label facts and suggestions, and not invent market data', async () => {
    expect((await ask()).status).toBe(200);
    const { system } = sentPrompt();
    expect(system).toContain('"From your data:"');
    expect(system).toContain('"My suggestion:"');
    expect(system).toMatch(/what the numbers mean/i);
    expect(system).toMatch(/don't recalculate/i);
    expect(system).toMatch(/only figures and patterns/i);
    expect(system).toMatch(/causes, explanations and opinions/i);
    expect(system).toMatch(/don't call a rate high, low or typical/i);
    expect(system).toMatch(/mention a difference from the brief only when both figures measure the same thing/i);
    expect(system).toMatch(/"at least"/);
    expect(system).toMatch(/when you give a response rate.*if its leftOutWithNoAppliedDate is above 0, say how many roles it leaves out/i);
    expect(system).toMatch(/recent applications have had less time.*don't call the difference a real rise or drop/i);
    expect(system).toMatch(/too early to call a pattern/i);
    expect(system).toMatch(/two or three next steps/i);
    expect(system).toMatch(/name what's missing/i);
    expect(system).toMatch(/no job market data/i);
  });

  it("works out the numbers from this user's roles only, closed ones included", async () => {
    seedApplication(db, 'owner', { id: 'a-1', status: 'interviewing', dateApplied: '2026-12-10' });
    seedApplication(db, 'owner', { id: 'a-2', company: 'CLOSED-CO', status: 'rejected', dateApplied: '2026-11-10' });
    seedApplication(db, 'other', { id: 'a-9', status: 'applied', dateApplied: '2026-12-10' });
    expect((await ask()).status).toBe(200);
    expect(JSON.parse(sentPrompt().user).data.pipelineNumbers).toMatchObject({
      rolesByStage: { interviewing: 1, rejected: 1 },
      responseRate: { rolesInRate: 2, reachedScreenOrLater: 1 },
      appliedInLast4Weeks: { rolesInRate: 1 },
      appliedIn4WeeksBefore: { rolesInRate: 1 },
    });
    expect(sentPrompt().user).not.toContain('CLOSED-CO'); // counted, not named
  });
});

describe('limits answer 429 with no Gemini call', () => {
  const expectPaused = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Chat is paused until tomorrow.', code: 'chat_paused' });
    expect(vertex).not.toHaveBeenCalled();
  };

  it('the chat cap', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.004';
    await ask();
    vertex.mockClear();
    await expectPaused(await ask());
    expect(turns()).toBe(1); // the refused question did not use a turn
  });

  it('the global daily cap', async () => {
    process.env.AI_DAILY_BUDGET_USD = '0.004';
    await ask();
    vertex.mockClear();
    await expectPaused(await ask());
  });

  it('the daily turn limit', async () => {
    process.env.CHAT_DAILY_TURNS_PER_USER = '2';
    await ask();
    await ask();
    vertex.mockClear();
    await expectPaused(await ask());
  });
});

describe('when Gemini does not answer', () => {
  it.each([429, 402, 500])('a Vertex %i is "try again", not "paused until tomorrow", and gives the turn back', async (status) => {
    vertex.mockResolvedValue({ ok: false, status, text: async () => 'VERTEX-DETAIL' });
    const res = await ask();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Chat could not answer. Try again shortly.', code: 'chat_unavailable' });
    expect(turns()).toBe(0);
  });

  it.each([
    ['dies after sending', () => vertex.mockRejectedValue(new Error('timed out'))],
    ['sends an unreadable answer', () => vertex.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } })],
  ])('a call that %s gives the turn back but stays counted as spend, since it may be billed', async (_name, arrange) => {
    arrange();
    expect((await ask()).status).toBe(503);
    expect(turns()).toBe(0);
    expect(getAiSpendLedger()!.spentMicros(chatSpendKey(pacificDay(new Date())))).toBeGreaterThan(0);
  });

  it('an answer cut off at the limit asks for a narrower question, and uses the turn (it was billed)', async () => {
    vertex.mockResolvedValue(vertexOk('Half an ans', 'MAX_TOKENS'));
    const res = await ask();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('chat_no_answer');
    expect(turns()).toBe(1);
  });
});
