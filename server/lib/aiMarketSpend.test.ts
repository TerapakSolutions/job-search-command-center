/** @jest-environment node */
import {
  chatSpendKey,
  getAiSpendLedger,
  marketBudgetMicros,
  marketSpendKey,
  pacificDay,
  registerAiSpendLedger,
} from './aiSpend.js';
import { generateLlmCompletion, generateMarketSearch, LlmNotBilledError, LlmQuotaError } from './llmClient.js';
import { createTestDb } from './testDb.js';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('fake-access-token'),
  })),
}));

const saved = { ...process.env };
let fetchMock: jest.Mock;

const TOKENS = 4500; // 1000 in × 0.75 + 1000 out × 3.75
const SEARCH = 14_000; // $14 per 1,000
const SEARCH_RESERVE = 5 * SEARCH;
const TOKEN_RESERVE = 15_361; // 2 prompt chars and twice 2,048 output tokens
const ok = (webSearchQueries?: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP', groundingMetadata: { webSearchQueries } }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 },
  }),
});

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'setInterval', 'nextTick', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-12-18T20:00:00Z'));
  process.env = {
    ...saved,
    AI_PROVIDER: 'gemini',
    GOOGLE_CLOUD_PROJECT: 'test-project',
    GOOGLE_APPLICATION_CREDENTIALS_JSON: JSON.stringify({ type: 'service_account', private_key: 'not-a-real-key' }),
  };
  for (const k of ['GEMINI_MODEL', 'AI_DAILY_BUDGET_USD', 'AI_CHAT_DAILY_BUDGET_USD']) delete process.env[k];
  fetchMock = jest.fn().mockImplementation(async () => ok(['a', 'b']));
  global.fetch = fetchMock as unknown as typeof fetch;
  registerAiSpendLedger(createTestDb());
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  process.env = { ...saved };
  jest.restoreAllMocks();
});

const search = (signal = new AbortController().signal) =>
  generateMarketSearch({ systemPrompt: 's', userPrompt: 'u', signal });
const chat = () => generateLlmCompletion({ purpose: 'chat', systemPrompt: 's', userPrompt: 'u' });
const spent = () => {
  const day = pacificDay(new Date());
  const ledger = getAiSpendLedger()!;
  return [day, chatSpendKey(day), marketSpendKey(day)].map((key) => ledger.spentMicros(key));
};
const all = (micros: number) => [micros, micros, micros];

describe('what a market search costs', () => {
  it.each([
    // Google's list can leave out searches it billed, so it never lowers the cost.
    ['2 searches reported: keeps the reservation', ['a', 'b'], TOKENS + SEARCH_RESERVE],
    ['8 searches, more than were reserved', Array(8).fill('q'), TOKENS + 8 * SEARCH],
    ['no search reported: keeps the reservation', undefined, TOKENS + SEARCH_RESERVE],
    ['an empty list: keeps the reservation', [], TOKENS + SEARCH_RESERVE],
  ])('%s, on the day, chat and market rows', async (_name, queries, cost) => {
    fetchMock.mockImplementation(async () => ok(queries));
    await search();
    expect(spent()).toEqual(all(cost));
  });

  it('reserves 5 searches and the text before it calls', async () => {
    let during: number[] = [];
    fetchMock.mockImplementation(async () => {
      during = spent();
      return ok(['a']);
    });
    await search();
    expect(during).toEqual(all(TOKEN_RESERVE + SEARCH_RESERVE));
  });

  it('keeps the whole reservation when the call dies after sending or the answer is unreadable', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timed out'));
    await expect(search()).rejects.toThrow('timed out');
    expect(spent()).toEqual(all(TOKEN_RESERVE + SEARCH_RESERVE));

    registerAiSpendLedger(createTestDb());
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } });
    await expect(search()).rejects.toThrow('bad json');
    expect(spent()).toEqual(all(TOKEN_RESERVE + SEARCH_RESERVE));
  });

  it('refunds everything when Google refuses the call', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => 'search not enabled' });
    await expect(search()).rejects.toThrow('400');
    expect(spent()).toEqual(all(0));
  });

  it('chat with no search leaves the market row alone and pays for no search', async () => {
    await chat();
    expect(spent()).toEqual([TOKENS, TOKENS, 0]);
  });
});

describe('the market limit', () => {
  it('stops searches that keep failing while chat still has room for pipeline answers', async () => {
    fetchMock.mockRejectedValue(new Error('timed out'));
    for (let i = 0; i < 5; i++) await search().catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const err = await search().catch((e) => e);
    expect(err).toBeInstanceOf(LlmQuotaError);
    expect(err.limit).toBe('market_cap');

    fetchMock.mockImplementation(async () => ok());
    for (let i = 0; i < 10; i++) await expect(chat()).resolves.toBe('hello');
  });

  // The prompts are as long as the real ones, because their length sets the reservation.
  it.each([
    ['2026', '2026-12-18T20:00:00Z'],
    ['2027, when text costs double', '2027-01-05T20:00:00Z'],
  ])('allows two searches a day, failed or answered, at the prices for %s', async (_name, at) => {
    const real = () => generateMarketSearch({
        systemPrompt: 's'.repeat(900),
        userPrompt: 'u'.repeat(100),
        signal: new AbortController().signal,
      });
    jest.setSystemTime(new Date(at));
    fetchMock.mockRejectedValue(new Error('timed out'));
    for (let i = 0; i < 5; i++) await real().catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockImplementation(async () => ok());
    await expect(chat()).resolves.toBe('hello');

    registerAiSpendLedger(createTestDb());
    fetchMock.mockClear();
    for (let i = 0; i < 5; i++) await real().catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops at 45% of the chat cap', () => {
    expect(marketBudgetMicros()).toBe(112_500);
  });

  it.each([
    ['AI_CHAT_DAILY_BUDGET_USD', 'chat_cap'],
    ['AI_DAILY_BUDGET_USD', 'daily_cap'],
  ])('a full %s stops a search too', async (name, limit) => {
    process.env[name] = '0.004';
    await chat();
    fetchMock.mockClear();
    await expect(search()).rejects.toMatchObject({ limit });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the request', () => {
  it('turns on Google Search, only for a market search', async () => {
    await search();
    await chat();
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body as string));
    expect(bodies[0].tools).toEqual([{ googleSearch: {} }]);
    expect(bodies[0].generationConfig.maxOutputTokens).toBe(2048);
    expect(bodies[1]).not.toHaveProperty('tools');
  });

  it("stops a search at its caller's deadline", async () => {
    const controller = new AbortController();
    await search(controller.signal);
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('never sends, or pays for, a search whose deadline passed while it waited for a slot', async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    fetchMock.mockImplementation(async () => {
      await held;
      return ok();
    });
    const busy = [chat(), chat(), chat(), chat()];
    const controller = new AbortController();
    const waiting = search(controller.signal).catch((err) => err);
    controller.abort();
    finish();
    await Promise.all(busy);
    expect(await waiting).toBeInstanceOf(LlmNotBilledError);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(spent()[2]).toBe(0);
  });

  it('never runs on OpenAI', async () => {
    delete process.env.AI_PROVIDER;
    process.env.OPENAI_API_KEY = 'sk-test';
    await expect(search()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
