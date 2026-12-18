/** @jest-environment node */
import {
  chatBudgetMicros,
  chatSpendKey,
  chatTurnsKey,
  chatTurnsPerDay,
  getAiSpendLedger,
  pacificDay,
  registerAiSpendLedger,
} from './aiSpend.js';
import { generateLlmCompletion, isChatAvailable, LlmQuotaError, type LlmPurpose } from './llmClient.js';
import { createTestDb } from './testDb.js';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('fake-access-token'),
  })),
}));

const saved = { ...process.env };
let fetchMock: jest.Mock;

// 1000 in × 0.75 + 1000 out × 3.75 = 4500 micro-dollars at 2026 rates.
const USAGE = { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 };
const COST = 4500;
const vertexOk = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { role: 'model', parts: [{ text: 'hello' }] }, finishReason: 'STOP' }],
    usageMetadata: USAGE,
  }),
});

beforeEach(() => {
  // Date only: the code under test also uses real timers (AbortSignal).
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'setInterval', 'nextTick', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-12-18T20:00:00Z'));
  process.env = {
    ...saved,
    AI_PROVIDER: 'gemini',
    GOOGLE_CLOUD_PROJECT: 'test-project',
    GOOGLE_APPLICATION_CREDENTIALS_JSON: JSON.stringify({ type: 'service_account', private_key: 'not-a-real-key' }),
  };
  for (const k of ['GEMINI_MODEL', 'AI_DAILY_BUDGET_USD', 'AI_CHAT_DAILY_BUDGET_USD', 'CHAT_DAILY_TURNS_PER_USER']) {
    delete process.env[k];
  }
  fetchMock = jest.fn().mockImplementation(async () => vertexOk());
  global.fetch = fetchMock as unknown as typeof fetch;
  registerAiSpendLedger(createTestDb());
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  process.env = { ...saved };
  jest.restoreAllMocks();
});

const call = (purpose: LlmPurpose) => generateLlmCompletion({ purpose, systemPrompt: 's', userPrompt: 'u' });
const day = () => pacificDay(new Date());
const dailySpent = () => getAiSpendLedger()!.spentMicros(day());
const chatSpent = () => getAiSpendLedger()!.spentMicros(chatSpendKey(day()));

describe('chat settings', () => {
  it('defaults to $0.25 and 50 turns', () => {
    expect(chatBudgetMicros()).toBe(250_000);
    expect(chatTurnsPerDay()).toBe(50);
  });

  it('honours positive values', () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.5';
    process.env.CHAT_DAILY_TURNS_PER_USER = '7';
    expect(chatBudgetMicros()).toBe(500_000);
    expect(chatTurnsPerDay()).toBe(7);
  });

  it.each(['', '0', '-1', 'abc', 'Infinity', 'NaN'])('treats %p as the default, never unlimited', (value) => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = value;
    process.env.CHAT_DAILY_TURNS_PER_USER = value;
    expect(chatBudgetMicros()).toBe(250_000);
    expect(chatTurnsPerDay()).toBe(50);
  });
});

describe('chat spend counts toward both caps', () => {
  it('settles the daily row and the chat row to the real cost', async () => {
    await expect(call('chat')).resolves.toBe('hello');
    expect(dailySpent()).toBe(COST);
    expect(chatSpent()).toBe(COST);
  });

  it('refunds both rows when Vertex refuses the call', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => 'boom' });
    await expect(call('chat')).rejects.toThrow('500');
    expect(dailySpent()).toBe(0);
    expect(chatSpent()).toBe(0);
  });

  it('keeps the worst case on both rows when the call dies after sending (it may be billed)', async () => {
    fetchMock.mockRejectedValue(new Error('socket hang up'));
    await expect(call('chat')).rejects.toThrow('socket hang up');
    expect(chatSpent()).toBeGreaterThan(0);
    expect(dailySpent()).toBe(chatSpent());
  });

  it('other AI calls leave the chat row alone', async () => {
    await call('extract');
    expect(dailySpent()).toBe(COST);
    expect(chatSpent()).toBe(0);
  });

  it('asks for at most 2,048 output tokens and reserves for that, not for 4,096', async () => {
    let reservedDuringCall = 0;
    fetchMock.mockImplementation(async () => {
      reservedDuringCall = chatSpent();
      return vertexOk();
    });
    await call('chat');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.generationConfig.maxOutputTokens).toBe(2048);
    // 2 prompt chars → 1 token × 0.75, plus 2 × 2048 × 3.75, rounded up.
    expect(reservedDuringCall).toBe(15361);
  });
});

describe('the chat cap', () => {
  it('stops chat with no Gemini call, while the brief and email extraction still work', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.004';
    await call('chat'); // 4500, over the 4000 chat cap
    fetchMock.mockClear();

    const err = await call('chat').catch((e) => e);
    expect(err).toBeInstanceOf(LlmQuotaError);
    expect(err.reason).toBe('insufficient_quota');
    expect(err.limit).toBe('chat_cap');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dailySpent()).toBe(COST); // the refused call left nothing on the daily row

    await expect(call('extract')).resolves.toBe('hello');
    await expect(call('brief')).resolves.toBe('hello');
  });

  it('a full daily cap also stops chat, and leaves nothing on the chat row', async () => {
    process.env.AI_DAILY_BUDGET_USD = '0.004';
    await call('extract');
    fetchMock.mockClear();

    const err = await call('chat').catch((e) => e);
    expect(err).toBeInstanceOf(LlmQuotaError);
    expect(err.limit).toBe('daily_cap');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chatSpent()).toBe(0);
  });

  it('lets only one of a burst through near the cap', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.005';
    await call('chat'); // 4500 of 5000
    fetchMock.mockClear();
    const results = await Promise.allSettled([call('chat'), call('chat'), call('chat')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
  });

  it('starts again on the next Pacific day', async () => {
    process.env.AI_CHAT_DAILY_BUDGET_USD = '0.004';
    await call('chat');
    await expect(call('chat')).rejects.toBeInstanceOf(LlmQuotaError);
    jest.setSystemTime(new Date('2026-12-19T08:00:00Z')); // 00:00 PST
    await expect(call('chat')).resolves.toBe('hello');
  });
});

describe('turns per user per day', () => {
  const ledger = () => getAiSpendLedger()!;

  it('counts up to the limit, per user, and gives a returned turn back', () => {
    const a = chatTurnsKey(day(), 'user-a');
    const b = chatTurnsKey(day(), 'user-b');
    expect(ledger().turnsTaken(a)).toBe(0);
    expect(ledger().takeTurn(a, 2)).toBe(true);
    expect(ledger().takeTurn(a, 2)).toBe(true);
    expect(ledger().takeTurn(a, 2)).toBe(false);
    expect(ledger().turnsTaken(a)).toBe(2);
    expect(ledger().takeTurn(b, 2)).toBe(true);
    ledger().returnTurn(a);
    expect(ledger().takeTurn(a, 2)).toBe(true);
    expect(ledger().takeTurn(a, 2)).toBe(false);
  });

  it('counts turns without touching money', () => {
    ledger().takeTurn(chatTurnsKey(day(), 'user-a'), 5);
    expect(dailySpent()).toBe(0);
    expect(chatSpent()).toBe(0);
    expect(ledger().turnsTaken(chatTurnsKey(day(), 'user-a'))).toBe(1);
  });
});

describe('chat runs only on capped Gemini', () => {
  it('is available on Gemini with a ledger', () => {
    expect(isChatAvailable()).toBe(true);
  });

  it('is off on OpenAI, which has no spend cap, and never calls it', async () => {
    delete process.env.AI_PROVIDER;
    process.env.OPENAI_API_KEY = 'sk-test';
    expect(isChatAvailable()).toBe(false);
    await expect(call('chat')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is off without a ledger', () => {
    registerAiSpendLedger(null);
    expect(isChatAvailable()).toBe(false);
  });
});
