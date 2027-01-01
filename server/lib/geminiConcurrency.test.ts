/** @jest-environment node */
import { GoogleAuth } from 'google-auth-library';
import { chatSpendKey, estimateCallCostMicros, getAiSpendLedger, pacificDay, registerAiSpendLedger } from './aiSpend.js';
import { GEMINI_MAX_OUTPUT_TOKENS } from './geminiVertex.js';
import { generateDailyBriefingForUser } from './briefingGenerator.js';
import {
  CHAT_SLOT_WAIT_MS,
  generateLlmCompletion,
  generateMarketSearch,
  LlmNotBilledError,
  LlmQuotaError,
} from './llmClient.js';
import { createTestDb, seedTestUser } from './testDb.js';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('fake-access-token'),
  })),
}));

const saved = { ...process.env };
// 1000 in × 0.75 + (100 + 900) out × 3.75 micro-dollars (2026 rate)
const TYPICAL_USAGE = { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 };
const TYPICAL_COST = 4500;

let inFlight = 0;
let maxInFlight = 0;

/** A Vertex that takes a few ms to answer, so concurrent calls overlap. */
function slowVertex(answer: () => unknown) {
  return jest.fn().mockImplementation(async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return answer();
  });
}
const ok = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }],
    usageMetadata: TYPICAL_USAGE,
  }),
});

beforeEach(() => {
  // Expected costs below use the 2026 rate, so "now" is a 2026 day. Only Date is faked.
  jest.useFakeTimers({
    now: new Date('2026-12-18T20:00:00Z'),
    doNotFake: [
      'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
      'nextTick', 'queueMicrotask', 'performance', 'hrtime',
    ],
  });
  process.env = {
    ...saved,
    AI_PROVIDER: 'gemini',
    GOOGLE_CLOUD_PROJECT: 'test-project',
    VERTEX_LOCATION: 'global',
    GOOGLE_APPLICATION_CREDENTIALS_JSON: JSON.stringify({
      type: 'service_account',
      project_id: 'test-project',
      private_key: 'not-a-real-key',
      client_email: 'svc@test-project.iam.gserviceaccount.com',
    }),
  };
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_MODEL;
  delete process.env.AI_DAILY_BUDGET_USD;
  inFlight = 0;
  maxInFlight = 0;
  global.fetch = slowVertex(ok) as unknown as typeof fetch;
  registerAiSpendLedger(createTestDb());
});
afterEach(() => {
  jest.useRealTimers();
  process.env = { ...saved };
  jest.restoreAllMocks();
});

const call = () => generateLlmCompletion({ purpose: 'extract', systemPrompt: 's', userPrompt: 'u' });
/** The worst case one call('s', 'u') reserves before calling. */
const reservation = () => estimateCallCostMicros(2, GEMINI_MAX_OUTPUT_TOKENS, 'gemini-3.8-flash', new Date());
const spent = () => getAiSpendLedger()!.spentMicros(pacificDay(new Date()));

describe('Gemini concurrency limit', () => {
  it('runs a burst of 50 at most 4 at a time, refusing none, and records the real total', async () => {
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => call()));

    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(global.fetch).toHaveBeenCalledTimes(50);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1); // control: calls really do overlap
    expect(spent()).toBe(50 * TYPICAL_COST);
  });

  it('serves waiting calls first come, first served', async () => {
    const prompts = Array.from({ length: 12 }, (_, i) => `email-${i}`);
    await Promise.all(prompts.map((p) => generateLlmCompletion({ purpose: 'extract', systemPrompt: 's', userPrompt: p })));
    const sent = (global.fetch as jest.Mock).mock.calls.map(
      (c) => JSON.parse((c[1] as { body: string }).body).contents[0].parts[0].text as string,
    );
    expect(sent).toEqual(prompts);
  });

  it('gives every Vertex call a timeout, so a hung call cannot hold a slot forever', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    await call();
    const init = (global.fetch as jest.Mock).mock.calls[0][1] as { signal?: unknown };
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(30_000);
  });

  it('a timed-out call frees its slot and keeps its reservation counted (Google may have billed it)', async () => {
    global.fetch = slowVertex(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as unknown as typeof fetch;
    const timedOut = await Promise.allSettled(Array.from({ length: 8 }, () => call()));
    expect(timedOut.every((r) => r.status === 'rejected')).toBe(true);
    expect(spent()).toBe(8 * reservation());

    global.fetch = slowVertex(ok) as unknown as typeof fetch;
    await expect(call()).resolves.toBe('hello');
  });

  it('frees the slot when a call throws, so later calls still run', async () => {
    global.fetch = slowVertex(() => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const failed = await Promise.allSettled(Array.from({ length: 8 }, () => call()));
    expect(failed.every((r) => r.status === 'rejected')).toBe(true);

    global.fetch = slowVertex(ok) as unknown as typeof fetch;
    await expect(call()).resolves.toBe('hello');
    // A network error after sending may still be billed: those 8 stay counted.
    expect(spent()).toBe(8 * reservation() + TYPICAL_COST);
  });

  it('refunds when Vertex answers with an error status (an answered error is not billed)', async () => {
    global.fetch = slowVertex(() => ({ ok: false, status: 500, text: async () => 'boom' })) as unknown as typeof fetch;
    await Promise.allSettled(Array.from({ length: 8 }, () => call()));
    expect(spent()).toBe(0);
  });

  it('keeps the worst case when Vertex answers 2xx with a body that cannot be read (Google billed it)', async () => {
    global.fetch = slowVertex(() => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    })) as unknown as typeof fetch;
    await expect(call()).rejects.toThrow();
    expect(spent()).toBe(reservation());
    expect(spent()).toBeGreaterThan(0);
  });

  it('refunds when the token fetch fails (no Vertex call was made)', async () => {
    (GoogleAuth as unknown as jest.Mock).mockImplementationOnce(() => ({
      getAccessToken: jest.fn().mockRejectedValue(new Error('token endpoint down')),
    }));
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON = JSON.stringify({ type: 'service_account', private_key: 'k', client_email: 'a@test-project.iam.gserviceaccount.com', private_key_id: 'token-fails' });
    await expect(call()).rejects.toThrow('Gemini authentication failed');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(spent()).toBe(0);
  });

  it('gives up on a hung token fetch after 15s, frees the slot and refunds', async () => {
    (GoogleAuth as unknown as jest.Mock).mockImplementationOnce(() => ({
      getAccessToken: jest.fn().mockReturnValue(new Promise(() => {})), // never answers
    }));
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON = JSON.stringify({ type: 'service_account', private_key: 'k', client_email: 'a@test-project.iam.gserviceaccount.com', private_key_id: 'token-hangs' });
    jest.useFakeTimers();
    try {
      const outcomes: string[] = [];
      const hung = Array.from({ length: 4 }, () =>
        call().then(
          () => outcomes.push('ok'),
          (e: Error) => outcomes.push(e.message),
        ),
      );
      await jest.advanceTimersByTimeAsync(14_999);
      expect(outcomes).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(1);
      await Promise.all(hung);
      expect(outcomes.every((m) => m.startsWith('Gemini authentication failed'))).toBe(true);
    } finally {
      jest.useRealTimers();
    }
    expect(global.fetch).not.toHaveBeenCalled();
    expect(spent()).toBe(0);

    await expect(call()).resolves.toBe('hello'); // all 4 slots came back
  });

  it('frees the slot when Vertex answers with an error status', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch = slowVertex(() => ({ ok: false, status: 429, text: async () => 'RESOURCE_EXHAUSTED' })) as unknown as typeof fetch;
    await Promise.allSettled(Array.from({ length: 8 }, () => call()));

    global.fetch = slowVertex(ok) as unknown as typeof fetch;
    await expect(call()).resolves.toBe('hello');
  });

  it('frees the slot when the call is refused at the cap', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const day = pacificDay(new Date());
    getAiSpendLedger()!.reserve(day, 1_000_000, 2_000_000); // $1.00 spent
    await Promise.allSettled(Array.from({ length: 8 }, () => call()));
    expect(global.fetch).not.toHaveBeenCalled();

    process.env.AI_DAILY_BUDGET_USD = '5';
    await expect(call()).resolves.toBe('hello');
  });
});

describe('the daily cap says it is the daily cap', () => {
  it('marks the quota error as the daily cap, still "insufficient_quota"', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    getAiSpendLedger()!.reserve(pacificDay(new Date()), 1_000_000, 2_000_000);
    const err = await call().catch((e) => e);
    expect(err).toBeInstanceOf(LlmQuotaError);
    expect(err.reason).toBe('insufficient_quota');
    expect(err.limit).toBe('daily_cap');
  });

  it('a provider budget error is not the daily cap', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 402, text: async () => 'RESOURCE_EXHAUSTED' }) as unknown as typeof fetch;
    const err = await call().catch((e) => e);
    expect(err.reason).toBe('insufficient_quota');
    expect(err.limit).toBe('provider');
  });

  it('records the daily cap on the brief, which stays "paused"', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    getAiSpendLedger()!.reserve(pacificDay(new Date()), 1_000_000, 2_000_000);
    const db = createTestDb();
    const userId = seedTestUser(db);
    const briefing = await generateDailyBriefingForUser(db, userId, new Date(), { force: true });
    expect(briefing?.data.summarySource).toBe('paused');
    expect(briefing?.data.pausedReason).toBe('daily_cap');
  });

  it('a provider budget error leaves no daily-cap reason on the brief', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 402, text: async () => 'RESOURCE_EXHAUSTED' }) as unknown as typeof fetch;
    const db = createTestDb();
    const userId = seedTestUser(db);
    const briefing = await generateDailyBriefingForUser(db, userId, new Date(), { force: true });
    expect(briefing?.data.summarySource).toBe('paused');
    expect(briefing?.data.pausedReason).toBeUndefined();
  });
});

describe('a chat question waiting for a slot', () => {
  /** Every call a test starts, so cleanup can finish them all even after a failed assertion. */
  let pending: Array<Promise<unknown>>;
  const track = <T>(call: Promise<T>): Promise<T> => {
    pending.push(call.catch(() => {}));
    return call;
  };
  const ask = (purpose: 'chat' | 'extract' | 'brief', userPrompt: string) =>
    track(generateLlmCompletion({ purpose, systemPrompt: 's', userPrompt }));
  const search = (signal: AbortSignal) =>
    track(generateMarketSearch({ systemPrompt: 's', userPrompt: 'topic', signal }));
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const sent = () =>
    (global.fetch as jest.Mock).mock.calls.map(
      (c) => JSON.parse((c[1] as { body: string }).body).contents[0].parts[0].text as string,
    );

  /** Calls waiting on Vertex, oldest first; call one to answer it. */
  let answer: Array<() => void>;
  /** Ends the chat wait limit, in place of 10 real seconds. */
  let waitedTooLong: AbortController;
  let busy: Array<Promise<unknown>>;

  beforeEach(async () => {
    pending = [];
    answer = [];
    waitedTooLong = new AbortController();
    const real = AbortSignal.timeout.bind(AbortSignal);
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === CHAT_SLOT_WAIT_MS ? waitedTooLong.signal : real(ms)));
    global.fetch = jest.fn().mockImplementation(async () => {
      await new Promise<void>((resolve) => answer.push(resolve));
      return ok();
    }) as unknown as typeof fetch;
    busy = [1, 2, 3, 4].map((n) => ask('extract', `busy-${n}`));
    await settle();
    expect(sent()).toHaveLength(4); // control: every slot is taken
  });

  /** Answers every call until all have finished. Fails, rather than hangs, if a slot was lost. */
  const drain = async () => {
    let done = false;
    void Promise.all(pending).then(() => (done = true));
    for (let round = 0; round < 200 && !done; round++) {
      answer.splice(0).forEach((finish) => finish());
      await settle();
    }
    if (!done) throw new Error('calls still waiting after every answer: a slot was lost');
  };
  afterEach(drain);

  const finishAll = async (waiting: Array<Promise<unknown>>) => {
    await drain();
    return Promise.all([...busy, ...waiting]);
  };

  it('gives up at the limit, before it reserves or sends anything', async () => {
    const reservedBefore = spent();
    const chat = ask('chat', 'question').catch((err) => err);
    waitedTooLong.abort();
    // It settles while all 4 slots are still taken.
    expect(await chat).toBeInstanceOf(LlmNotBilledError);
    expect(spent()).toBe(reservedBefore);
    expect(getAiSpendLedger()!.spentMicros(chatSpendKey(pacificDay(new Date())))).toBe(0);

    await finishAll([]);
    expect(sent()).not.toContain('question');
  });

  it('leaves the queue, so the next request gets the one slot that frees up', async () => {
    const first = ask('extract', 'email-1');
    const chat = ask('chat', 'question').catch((err) => err);
    const second = ask('extract', 'email-2');
    waitedTooLong.abort();
    await chat;

    answer.shift()!();
    await settle();
    answer.shift()!();
    await settle();
    expect(sent().slice(4)).toEqual(['email-1', 'email-2']);
    await finishAll([first, second]);
  });

  it('does not lose a slot: 4 calls still run at once afterwards', async () => {
    const chats = [1, 2, 3].map((n) => ask('chat', `question-${n}`).catch((err) => err));
    waitedTooLong.abort();
    await Promise.all(chats);
    await finishAll([]);

    const before = sent().length;
    busy = [1, 2, 3, 4, 5].map((n) => ask('extract', `later-${n}`));
    await settle();
    expect(sent()).toHaveLength(before + 4);
    await finishAll([]);
  });

  it('is sent, and answered, if a slot frees up before the limit', async () => {
    const chat = ask('chat', 'question');
    answer.shift()!();
    await settle();
    expect(sent()).toContain('question');
    waitedTooLong.abort(); // too late to matter
    const results = await finishAll([chat]);
    expect(results[4]).toBe('hello');
  });

  it('email sorting and the brief have no limit: they wait as long as it takes', async () => {
    const waiting = [ask('extract', 'email'), ask('brief', 'brief')];
    waitedTooLong.abort();
    await settle();
    expect(AbortSignal.timeout).not.toHaveBeenCalledWith(CHAT_SLOT_WAIT_MS);
    expect((await finishAll(waiting)).slice(4)).toEqual(['hello', 'hello']);
  });

  it("a market search leaves the queue at its caller's deadline", async () => {
    const deadline = new AbortController();
    const searching = search(deadline.signal).catch((err) => err);
    const email = ask('extract', 'email');
    deadline.abort();
    expect(await searching).toBeInstanceOf(LlmNotBilledError);

    answer.shift()!();
    await settle();
    expect(sent().slice(4)).toEqual(['email']);
    await finishAll([email]);
  });

  it('a market search whose deadline has already passed does not join the queue', async () => {
    await expect(search(AbortSignal.abort())).rejects.toBeInstanceOf(LlmNotBilledError);
    await finishAll([]);
  });
});
