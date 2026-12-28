/** @jest-environment node */
import http from 'node:http';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { applications, communications, dailyBriefings, interviews } from '../db/schema.js';
import { chatSpendKey, chatTurnsKey, getAiSpendLedger, marketSpendKey, marketTurnsKey, pacificDay, registerAiSpendLedger } from '../lib/aiSpend.js';
import { CHAT_SLOT_WAIT_MS, generateLlmCompletion } from '../lib/llmClient.js';
import { parseChatReply } from '../lib/briefingChat.js';
import { createSessionToken } from '../lib/session.js';
import { createTestDb, seedApplication, seedInboundEmail, seedTestUser } from '../lib/testDb.js';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: mockGetAccessToken,
  })),
}));
const mockGetAccessToken = jest.fn().mockResolvedValue('fake-access-token');

const savedEnv = { ...process.env };
const realFetch = global.fetch;
const OWNER = 'owner@example.test';

let db: ReturnType<typeof createTestDb>;
let server: http.Server;
let baseUrl: string;
/** Vertex only; requests to the local test server go through the real fetch. */
let vertex: jest.Mock;
/** Calls a test holds on Vertex. afterEach lets them finish, so a failed assertion can't keep a slot. */
let releaseHeld: () => void;
let held: Array<Promise<unknown>>;

/** What chat asks Gemini for: the answer, and a search topic only for a job market question. */
const chatReply = (answer: string, marketTopic = '') => JSON.stringify({ answer, marketTopic });

const vertexOk = (text = chatReply('Quillmark, Monday at 10:30 AM.'), finishReason = 'STOP') => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 },
  }),
});

beforeEach(async () => {
  releaseHeld = () => {};
  held = [];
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
  releaseHeld();
  await Promise.allSettled(held);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  global.fetch = realFetch;
  process.env = { ...savedEnv };
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** Waits for a condition, but fails fast rather than hang the file. */
async function until(condition: () => boolean) {
  const giveUpAt = performance.now() + 3000;
  while (!condition() && performance.now() < giveUpAt) await new Promise((r) => setTimeout(r, 2));
  expect(condition()).toBe(true);
}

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
    expect(system).toMatch(/when you give the overall response rate.*if its leftOutWithNoAppliedDate is above 0, say how many roles it leaves out/i);
    expect(system).toMatch(/lead with the finding that matters most/i);
    expect(system).toMatch(/one likely reason/i);
    expect(system).toMatch(/compare the two 4-week periods only when the question asks about a trend/i);
    expect(system).toMatch(/one plain sentence.*recent applications have had less time.*counts in the period it was added/i);
    expect(system).toMatch(/say "about" with a period's rate/i);
    expect(system).not.toMatch(/each rate is a minimum/i); // not true of one period
    expect(system).toMatch(/too early to call a pattern/i);
    expect(system).toMatch(/two or three next steps/i);
    expect(system).toMatch(/name what's missing, except for market data/i);
    expect(system).toMatch(/make no claims about the job market, not even as a likely reason/i);
    expect(system).toMatch(/when the question is about the job market, don't say market data is missing/i);
    expect(system).not.toMatch(/you have no job market data/i); // the market section may follow
    expect(system).toMatch(/Reply with a JSON object with two text fields, "answer" and then "marketTopic"/);
    expect(system).toMatch(/When the question is about the job market, and only then, also put a search topic/);
    expect(system).toMatch(/"US", not "U\.S\."/);
    expect(system).toMatch(/never put a company.*in the topic/i);
    expect(system).toMatch(/"senior", not "Sr\."/);
    expect(system).toMatch(/call the figures "your pipeline", never by the names of fields in the data, such as pipelineNumbers/i);
    expect(system).not.toMatch(/MARKET_TOPIC/);
  });

  it('asks Gemini for JSON, with no response schema (one made Vertex calls hang for another service)', async () => {
    await ask();
    const config = JSON.parse(vertex.mock.calls[0][1].body as string).generationConfig;
    expect(config.responseMimeType).toBe('application/json');
    expect(config).not.toHaveProperty('responseSchema');
    expect(config).not.toHaveProperty('responseJsonSchema');
  });

  it.each([
    ['plain text instead of JSON', 'Quillmark, Monday.'],
    ['JSON with no answer', JSON.stringify({ marketTopic: '' })],
    ['an answer that is not text', JSON.stringify({ answer: 4, marketTopic: '' })],
    ['a JSON list', JSON.stringify(['Quillmark'])],
  ])('asks for a narrower question when the reply is %s, and keeps the turn (it was billed)', async (_name, text) => {
    vertex.mockResolvedValue(vertexOk(text));
    const res = await ask();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('chat_no_answer');
    expect(turns()).toBe(1);
  });

  it.each(['none', 'None.', 'N/A', 'n/a', 'NA', 'null', 'not applicable', 'No topic', 'None needed', 'N/A - not a market question', 'not a market question', '-', '—', '.', '(none)', 'empty', 'N.A.', 'nothing', 'nil'])(
    'treats a topic of %p as no topic: no search and no market section',
    async (marketTopic) => {
      vertex.mockResolvedValue(vertexOk(chatReply('Quillmark, Monday.', marketTopic)));
      expect(await (await ask()).json()).toEqual({ answer: 'Quillmark, Monday.' });
      expect(vertex).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['```json\n{}\n```', '```JSON {}```', '```\n{}\n```'])('reads a reply wrapped in a code fence: %p', async (fence) => {
    vertex.mockResolvedValue(vertexOk(fence.replace('{}', chatReply('Quillmark, Monday.'))));
    expect(await (await ask()).json()).toEqual({ answer: 'Quillmark, Monday.' });
  });

  it('reads a fence followed by a long run of spaces quickly', () => {
    // The regex this replaced took about 2.5 s on this and blocked the whole server. Real timers:
    // with the fake ones from beforeEach, performance.now() stands still and the limit never fails.
    jest.useRealTimers();
    const started = performance.now();
    expect(parseChatReply('```' + ' '.repeat(2_500) + 'x')).toEqual({ refused: 'not_json' });
    expect(performance.now() - started).toBeLessThan(300);
  });

  it('logs why a reply was refused, and its length, but never its text', async () => {
    vertex.mockResolvedValue(vertexOk(JSON.stringify({ answer: { text: 'Quillmark, Monday.' }, marketTopic: '' })));
    await ask();
    const lines = (console.warn as jest.Mock).mock.calls.map((call) => String(call[0]));
    expect(lines).toContain('[briefing-chat] Reply not in the expected format: answer_not_text, length=57');
    expect(lines.join(' ')).not.toMatch(/Quillmark/);
  });

  it('shows the answer as written, with no field names, quotes or topic in it', async () => {
    vertex.mockResolvedValue(vertexOk(chatReply('  Quillmark, Monday.\nPrepare today.  ')));
    expect(await (await ask()).json()).toEqual({ answer: 'Quillmark, Monday.\nPrepare today.' });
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

  it('does not count a Saved role archived for being quiet as applied to', async () => {
    seedApplication(db, 'owner', { id: 'a-1', status: 'applied', dateApplied: '2026-12-10' });
    seedApplication(db, 'owner', { id: 'a-2', status: 'ghosted' });
    db.update(applications)
      .set({ autoArchivedAt: '2026-12-11T00:00:00.000Z', autoArchivedFrom: 'saved' })
      .where(eq(applications.id, 'a-2'))
      .run();
    await ask();
    expect(JSON.parse(sentPrompt().user).data.pipelineNumbers.responseRate.rolesInRate).toBe(1);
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

  it('a question that waits too long for a free slot is turned away quickly and gives the turn back', async () => {
    const waitedTooLong = new AbortController();
    const real = AbortSignal.timeout.bind(AbortSignal);
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === CHAT_SLOT_WAIT_MS ? waitedTooLong.signal : real(ms)));
    const hold = new Promise<void>((resolve) => (releaseHeld = resolve));
    vertex.mockImplementation(async () => {
      await hold;
      return vertexOk();
    });
    held = [1, 2, 3, 4].map(() => generateLlmCompletion({ purpose: 'extract', systemPrompt: 's', userPrompt: 'u' }));

    const asking = ask();
    await until(() => turns() === 1); // the question is in the queue
    waitedTooLong.abort();
    const res = await asking; // every slot is still taken
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('chat_unavailable');
    expect(turns()).toBe(0);
    expect(console.warn).toHaveBeenCalledWith('[briefing-chat] Gave up waiting for a free Gemini slot');
    expect(console.error).not.toHaveBeenCalled();

    releaseHeld();
    await Promise.all(held);
    expect(vertex).toHaveBeenCalledTimes(4);
  });

  it('an answer cut off at the limit asks for a narrower question, and uses the turn (it was billed)', async () => {
    vertex.mockResolvedValue(vertexOk('Half an ans', 'MAX_TOKENS'));
    const res = await ask();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('chat_no_answer');
    expect(turns()).toBe(1);
  });
});

describe('market context', () => {
  const FROM_DATA = 'From your data: 4 recruiter screens are stalled.';
  const MARKET_QUESTION = { question: 'How do you feel about the market signals?' };
  const grounded = () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'Hiring is up.' }] },
          finishReason: 'STOP',
          groundingMetadata: {
            webSearchQueries: ['platform engineer hiring 2026'],
            groundingChunks: [{ web: { title: 'jobs.example', uri: 'https://example.test/jobs' } }],
            groundingSupports: [{ segment: { endIndex: 13 }, groundingChunkIndices: [0] }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 },
    }),
  });
  const UNAVAILABLE = { answer: FROM_DATA, marketContext: { status: 'unavailable' } };
  const bodies = () => vertex.mock.calls.map((call) => JSON.parse(call[1].body as string));
  const isSearch = (init: RequestInit) => JSON.parse(init.body as string).tools !== undefined;
  const marketTurns = () => getAiSpendLedger()!.turnsTaken(marketTurnsKey(pacificDay(new Date()), 'owner'));
  const marketSpent = () => getAiSpendLedger()!.spentMicros(marketSpendKey(pacificDay(new Date())));
  /** Chat names `topic`; the search call does `search`. */
  const answers = (topic: string, search: () => unknown = grounded) =>
    vertex.mockImplementation(async (_url: string, init: RequestInit) =>
      isSearch(init) ? search() : vertexOk(chatReply(FROM_DATA, topic)),
    );

  it('answers from the data first, then adds cited market context, with no topic in the answer', async () => {
    answers('platform engineer hiring');
    const res = await ask(MARKET_QUESTION);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      answer: FROM_DATA,
      marketContext: {
        status: 'ok',
        text: 'Hiring is up. [1]',
        sources: [{ number: 1, title: 'jobs.example', url: 'https://example.test/jobs' }],
      },
    });
    expect(turns()).toBe(1);
    expect(marketTurns()).toBe(1);
  });

  it('sends the search only the topic and the date: no question, brief, role, number or earlier chat', async () => {
    seedApplication(db, 'owner', { id: 'a-1', company: 'Quillmark', roleTitle: 'Zymurgist', status: 'interviewing' });
    answers('platform engineer hiring');
    await ask({ question: 'PRIVATE-QUESTION about the market', history: [{ question: 'EARLIER-Q', answer: 'EARLIER-A' }] });
    const [chat, search] = bodies();
    for (const text of ['PRIVATE-QUESTION', 'EARLIER-A', 'Quillmark']) expect(JSON.stringify(chat)).toContain(text); // CONTROL
    expect(chat).not.toHaveProperty('tools');
    expect(search.tools).toEqual([{ googleSearch: {} }]);
    expect(JSON.parse(search.contents[0].parts[0].text)).toEqual({
      topic: 'platform engineer hiring',
      today: '2026-12-18',
    });
    expect(JSON.stringify(search)).not.toMatch(/PRIVATE-QUESTION|EARLIER|Quillmark|Zymurgist|Prepare for|pipelineNumbers/);
  });

  it('does not search, or use a market answer, for any other question', async () => {
    const res = await ask();
    expect(await res.json()).not.toHaveProperty('marketContext');
    expect(vertex).toHaveBeenCalledTimes(1);
    expect(marketTurns()).toBe(0);
    expect(marketSpent()).toBe(0);
  });

  it.each(['rejected', 'applied'])("never searches for a company in the user's pipeline, one %s included", async (status) => {
    seedApplication(db, 'owner', { id: 'a-1', company: 'Fernhollow', status });
    answers('Fernhollow engineer hiring');
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
    expect(vertex).toHaveBeenCalledTimes(1);
    expect(marketTurns()).toBe(0);
  });

  it.each([
    ['Google refuses the search', () => ({ ok: false, status: 400, text: async () => 'DETAIL' })],
    ['Google is busy', () => ({ ok: false, status: 429, text: async () => 'DETAIL' })],
    ['the search times out', () => { throw new Error('timed out'); }],
    ['the search finds no sources', () => vertexOk('Hiring is up.')],
  ])('still gives the first answer when %s', async (_name, search) => {
    answers('platform engineer hiring', search);
    const res = await ask(MARKET_QUESTION);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(UNAVAILABLE);
    expect(turns()).toBe(1);
  });

  it('a search that may have been billed uses a market answer; one a limit or Google turned away does not', async () => {
    answers('platform engineer hiring', () => { throw new Error('timed out'); });
    await ask(MARKET_QUESTION);
    expect(marketTurns()).toBe(1);
    for (const status of [400, 403, 429, 500]) {
      answers('platform engineer hiring', () => ({ ok: false, status, text: async () => '' }));
      await ask(MARKET_QUESTION);
      expect(marketTurns()).toBe(1);
    }
  });

  it('sends the cleaned topic, not the one the AI wrote', async () => {
    answers('"Platform/Cloud   engineer hiring?"');
    await ask(MARKET_QUESTION);
    expect(JSON.parse(bodies()[1].contents[0].parts[0].text).topic).toBe('Platform Cloud engineer hiring');
  });

  it('gives the market answer back when no Google token could be had, because nothing was sent', async () => {
    answers('platform engineer hiring');
    mockGetAccessToken.mockResolvedValueOnce('fake-access-token').mockRejectedValueOnce(new Error('no token'));
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
    expect(vertex).toHaveBeenCalledTimes(1);
    expect(marketTurns()).toBe(0);
    expect(marketSpent()).toBe(0);
  });

  it('still gives the first answer when the market answer cannot be given back', async () => {
    const ledger = getAiSpendLedger()!;
    jest.spyOn(ledger, 'returnTurn').mockImplementation(() => { throw new Error('database is locked'); });
    answers('platform engineer hiring', () => ({ ok: false, status: 400, text: async () => '' }));
    const res = await ask(MARKET_QUESTION);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(UNAVAILABLE);
  });

  it('gives the market answer back when Google refuses and its message cannot be read', async () => {
    answers('platform engineer hiring', () => ({ ok: false, status: 503, text: async () => { throw new Error('cut off'); } }));
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
    expect(marketTurns()).toBe(0);
    expect(marketSpent()).toBe(0);
  });

  it('still gives the first answer when the limits cannot be read', async () => {
    const ledger = getAiSpendLedger()!;
    const takeTurn = ledger.takeTurn.bind(ledger);
    jest.spyOn(ledger, 'takeTurn').mockImplementation((key, cap) => {
      if (key.includes(':market:')) throw new Error('database is locked');
      return takeTurn(key, cap);
    });
    answers('platform engineer hiring');
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
  });

  it.each([
    [5, 20_000], // plenty left: the most a search gets
    [35, 10_000], // what is left of 45 seconds
    [42, null], // too little to be worth paying for
  ])('a first answer that took %p seconds leaves the search %p ms', async (seconds, ms) => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    vertex.mockImplementation(async (_url: string, init: RequestInit) => {
      if (isSearch(init)) return grounded();
      jest.setSystemTime(Date.now() + seconds * 1000);
      return vertexOk(chatReply(FROM_DATA, 'platform engineer hiring'));
    });
    const body = await (await ask(MARKET_QUESTION)).json();
    expect(body.marketContext.status).toBe(ms ? 'ok' : 'unavailable');
    expect(timeout.mock.calls.map(([t]) => t)).toEqual(ms ? [30_000, ms] : [30_000]);
    expect(marketTurns()).toBe(ms ? 1 : 0);
  });

  it('sends the first answer at the deadline even if the search never comes back', async () => {
    // Never comes back during the test; afterEach lets it end, so it doesn't keep a slot for later tests.
    answers('platform engineer hiring', () => new Promise((resolve) => (releaseHeld = () => resolve(grounded()))));
    const deadline = new AbortController();
    const real = AbortSignal.timeout.bind(AbortSignal);
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 20_000 ? deadline.signal : real(ms)));
    const res = ask(MARKET_QUESTION);
    while (vertex.mock.calls.length < 2) await new Promise((resolve) => setImmediate(resolve));
    deadline.abort();
    expect(await (await res).json()).toEqual(UNAVAILABLE);
    expect(marketSpent()).toBeGreaterThan(0); // it was sent, so it may be billed
    expect(marketTurns()).toBe(1);
  });

  it('gives the market answer back when the search gives up waiting for a free slot, and still answers', async () => {
    const deadline = new AbortController();
    const real = AbortSignal.timeout.bind(AbortSignal);
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 20_000 ? deadline.signal : real(ms)));
    const hold = new Promise<void>((resolve) => (releaseHeld = resolve));
    vertex.mockImplementation(async (_url: string, init: RequestInit) => {
      if (isSearch(init)) return grounded();
      if (JSON.parse(init.body as string).contents[0].parts[0].text === 'u') {
        await hold;
        return vertexOk();
      }
      await chatMayAnswer;
      return vertexOk(chatReply(FROM_DATA, 'platform engineer hiring'));
    });
    let letChatAnswer = () => {};
    const chatMayAnswer = new Promise<void>((resolve) => (letChatAnswer = resolve));
    const email = () => generateLlmCompletion({ purpose: 'extract', systemPrompt: 's', userPrompt: 'u' });
    held = [email(), email(), email()];
    const res = ask(MARKET_QUESTION); // takes the last slot
    await until(() => vertex.mock.calls.length === 4);
    held.push(email()); // gets the chat call's slot when it ends, so the search must wait
    letChatAnswer();
    await until(() => marketTurns() === 1); // the search is in the queue
    deadline.abort();

    expect(await (await res).json()).toEqual(UNAVAILABLE);
    expect(marketTurns()).toBe(0);
    expect(marketSpent()).toBe(0);
    expect(vertex.mock.calls.some(([, init]) => isSearch(init))).toBe(false);
    expect(console.warn).toHaveBeenCalledWith('[briefing-chat] Market search: not run, no_free_slot');
  });

  it('gives 3 market answers a day, then still answers from the data', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.9'; // so the count stops it, not the money
    answers('platform engineer hiring');
    for (let i = 0; i < 3; i++) {
      expect((await (await ask(MARKET_QUESTION)).json()).marketContext.status).toBe('ok');
    }
    vertex.mockClear();
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
    expect(vertex).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-19T08:00:00Z')); // the next Pacific day
    expect((await (await ask(MARKET_QUESTION)).json()).marketContext.status).toBe('ok');
  });

  it('still answers from the data when the first call fills the chat cap', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.004';
    answers('platform engineer hiring');
    expect(await (await ask(MARKET_QUESTION)).json()).toEqual(UNAVAILABLE);
    expect(vertex).toHaveBeenCalledTimes(1);
  });

  it('asks for a narrower question when the reply has a topic but no answer, and does not search', async () => {
    vertex.mockImplementation(async () => vertexOk(chatReply('  ', 'platform engineer hiring')));
    const res = await ask(MARKET_QUESTION);
    expect((await res.json()).code).toBe('chat_no_answer');
    expect(vertex).toHaveBeenCalledTimes(1);
  });

  it('logs why a search did not help, but no topic, question or search result', async () => {
    const logged = () =>
      JSON.stringify([console.warn, console.error].flatMap((fn) => (fn as jest.Mock).mock.calls.flat().map(String)));
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.9';
    answers('platform engineer hiring', () => { throw new Error('timed out'); });
    await ask(MARKET_QUESTION);
    expect(logged()).toContain('[briefing-chat] Market search failed');
    answers('platform engineer hiring');
    await ask(MARKET_QUESTION);
    expect(logged()).toContain('[briefing-chat] Market search: ok, searches=1, sources=1');
    answers('platform engineer hiring', () => vertexOk('Hiring is up.'));
    await ask(MARKET_QUESTION);
    expect(logged()).toContain('[briefing-chat] Market search: unusable, finish=STOP, searches=0, sources=0');
    answers('platform engineer 2026');
    await ask(MARKET_QUESTION);
    expect(logged()).toContain('[briefing-chat] Market search: not run, topic_refused, has_digit');
    answers('platform engineer zorbish hiring');
    await ask(MARKET_QUESTION);
    expect(logged()).toContain('[briefing-chat] Market search: not run, topic_refused, off_list, 1 of 4 words');
    expect(logged()).not.toMatch(/zorbish/);
    answers('platform engineer hiring');
    await ask(MARKET_QUESTION); // the fourth today
    expect(logged()).toContain('[briefing-chat] Market search: not run, daily_limit');

    jest.setSystemTime(new Date('2026-12-19T08:00:00Z')); // the next Pacific day
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.2';
    for (let i = 0; i < 3; i++) await ask(MARKET_QUESTION); // the money stops the third
    expect(logged()).toContain('[briefing-chat] Market search: not run, market_cap');
    expect(logged()).not.toMatch(/platform engineer|market signals|Hiring is up|example\.test/);
  });
});
