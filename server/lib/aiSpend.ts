import type BetterSqlite3 from 'better-sqlite3';

/**
 * Daily AI spend cap for the Gemini path (AI_DAILY_BUDGET_USD, default $1.00).
 *
 * Gemini bills the same Google Cloud project as the SEO engine, so a runaway
 * loop here could spend the shared credit and stop the engine's nightly.
 * OpenAI has its own monthly budget and is not capped here.
 *
 * The running total lives in SQLite (`ai_spend_daily`, one row per Pacific
 * day, plus the chat rows below), so a restart or crash loop cannot reset it. Money is stored as integer
 * micro-dollars: a price in USD per 1M tokens is exactly micro-dollars per
 * token.
 *
 * Each call RESERVES its worst-case cost in one atomic statement that only
 * succeeds while the day is under the cap, then settles to the real cost from
 * usageMetadata. Inbound emails are classified concurrently, so a plain
 * check-then-record would let a whole burst through at the cap.
 *
 * Chat on the daily brief (#165) has its own smaller cap, so it can never use
 * up the budget the brief and email extraction need. Same table, extra keys:
 *   `2026-12-18`            all Gemini spend, chat included
 *   `2026-12-18:chat`       chat spend only (already counted in the row above)
 *   `2026-12-18:chat:<id>`  one user's chat turns, in `calls`; no money
 *   `2026-12-18:market`       Google Search answers in chat (already counted in both rows above)
 *   `2026-12-18:market:<id>`  one user's market answers, in `calls`; no money
 * So a total over the table must skip keys that contain ':'.
 */

const DEFAULT_BUDGET_USD = 1;
const DEFAULT_CHAT_BUDGET_USD = 0.25;
const DEFAULT_CHAT_TURNS = 50;

/**
 * Market searches stop at this share of the chat cap, so failed ones can't pause chat for the day. An
 * answer costs at least 5 searches and a failed search about $0.09 ($0.10 from 2027), so the default
 * cap allows up to 2 market answers a day, failed ones included.
 */
const MARKET_SHARE_OF_CHAT = 0.45;

/**
 * Google Search: $14 per 1,000 queries after 5,000 free a month. Every one is counted as paid, since
 * the free ones are shared with the rest of the Google Cloud project. One call can run several and
 * Google has no setting to limit them, so 5 is an allowance, not a maximum.
 * https://cloud.google.com/vertex-ai/generative-ai/pricing (read 2026-12-18)
 */
const SEARCH_QUERY_MICROS = 14_000;
const RESERVED_SEARCH_QUERIES = 5;
export const SEARCH_RESERVE_MICROS = RESERVED_SEARCH_QUERIES * SEARCH_QUERY_MICROS;

/**
 * Never less than the reservation. Google says the queries a response lists "are not a billing count"
 * and can leave out ones it billed, so the list can only raise the cost.
 * https://aistudio.google.com/docs/google-search (read 2026-12-19)
 */
export function searchCostMicros(queries: unknown): number {
  const listed = Array.isArray(queries) ? queries.length : 0;
  return Math.max(RESERVED_SEARCH_QUERIES, listed) * SEARCH_QUERY_MICROS;
}

/** USD per 1M tokens; `from` is a UTC instant. Newest period last. */
const GEMINI_PRICES: Record<string, Array<{ from: string; input: number; output: number }>> = {
  'gemini-3.8-flash': [
    { from: '1970-01-01T00:00:00Z', input: 0.75, output: 3.75 },
    { from: '2027-01-01T00:00:00Z', input: 1.5, output: 7.5 },
  ],
};

/** Unknown model: the highest rate anywhere in the table, whatever the date. */
const HIGHEST_RATE = {
  input: Math.max(...Object.values(GEMINI_PRICES).flat().map((p) => p.input)),
  output: Math.max(...Object.values(GEMINI_PRICES).flat().map((p) => p.output)),
};

export function geminiRates(model: string, at: Date): { input: number; output: number } {
  const periods = GEMINI_PRICES[model];
  if (!periods) return { ...HIGHEST_RATE };
  let rate = periods[0];
  for (const p of periods) {
    if (at.getTime() >= Date.parse(p.from)) rate = p;
  }
  return { input: rate.input, output: rate.output };
}

export interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
}

/**
 * Cost of one call in micro-dollars, rounded up. Thoughts are billed as
 * output. With no token counts at all, `estimateMicros` is used, never zero.
 */
export function callCostMicros(
  usage: GeminiUsage | undefined,
  model: string,
  at: Date,
  estimateMicros: number,
): number {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const input = num(usage?.promptTokenCount);
  const candidates = num(usage?.candidatesTokenCount);
  const thoughts = num(usage?.thoughtsTokenCount);
  if (input === undefined && candidates === undefined && thoughts === undefined) {
    return estimateMicros;
  }
  const rate = geminiRates(model, at);
  return Math.ceil((input ?? 0) * rate.input + ((candidates ?? 0) + (thoughts ?? 0)) * rate.output);
}

/** Worst case for a call: prompt at ~2 chars/token, and twice the output cap (thinking overshoot is reported). */
export function estimateCallCostMicros(
  promptChars: number,
  maxOutputTokens: number,
  model: string,
  at: Date,
): number {
  const rate = geminiRates(model, at);
  return Math.ceil(Math.ceil(promptChars / 2) * rate.input + 2 * maxOutputTokens * rate.output);
}

/** Unset, zero, negative or not a number → the default, never unlimited. */
function positiveOr(raw: string | undefined, fallback: number): number {
  const value = raw?.trim() ? Number(raw) : NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** AI_DAILY_BUDGET_USD in micro-dollars (default $1.00). */
export function dailyBudgetMicros(): number {
  return Math.round(positiveOr(process.env.AI_DAILY_BUDGET_USD, DEFAULT_BUDGET_USD) * 1_000_000);
}

const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** YYYY-MM-DD in America/Los_Angeles: the app's day (briefings run on Pacific time). */
export function pacificDay(at: Date): string {
  return pacificDate.format(at);
}

/** AI_CHAT_DAILY_BUDGET_USD in micro-dollars (default $0.25). */
export function chatBudgetMicros(): number {
  return Math.round(positiveOr(process.env.AI_CHAT_DAILY_BUDGET_USD, DEFAULT_CHAT_BUDGET_USD) * 1_000_000);
}

/** Google Search answers in chat: part of the chat cap, not on top of it. */
export function marketBudgetMicros(): number {
  return Math.round(chatBudgetMicros() * MARKET_SHARE_OF_CHAT);
}

/** CHAT_DAILY_TURNS_PER_USER (default 50). */
export function chatTurnsPerDay(): number {
  return Math.ceil(positiveOr(process.env.CHAT_DAILY_TURNS_PER_USER, DEFAULT_CHAT_TURNS));
}

export function chatSpendKey(day: string): string {
  return `${day}:chat`;
}

export function marketSpendKey(day: string): string {
  return `${day}:market`;
}

export function marketTurnsKey(day: string, userId: string): string {
  return `${day}:market:${userId}`;
}

export function chatTurnsKey(day: string, userId: string): string {
  return `${day}:chat:${userId}`;
}

export interface AiSpendLedger {
  /** Reserve on every row or on none; returns the key of the first full row, or null. */
  reserveAll(rows: Array<{ day: string; micros: number; capMicros: number }>): string | null;
  /** Count one chat turn if the row is under `cap`. False = at the limit. */
  takeTurn(key: string, cap: number): boolean;
  returnTurn(key: string): void;
  turnsTaken(key: string): number;
  /** Atomically add `micros` to the day if it is still under `capMicros`. False = at the cap. */
  reserve(day: string, micros: number, capMicros: number): boolean;
  /** Adjust the day by `deltaMicros` (negative to refund) and add the call's tokens. */
  settle(day: string, deltaMicros: number, usage: { calls: number; inputTokens: number; outputTokens: number }): void;
  spentMicros(day: string): number;
}

class RowFull extends Error {
  constructor(readonly key: string) {
    super(`spend row full: ${key}`);
  }
}

function sqliteLedger(sqlite: BetterSqlite3.Database): AiSpendLedger {
  const reserveStmt = sqlite.prepare(
    `INSERT INTO ai_spend_daily (day, cost_micros, calls, input_tokens, output_tokens, updated_at)
     VALUES (@day, @micros, 0, 0, 0, @now)
     ON CONFLICT(day) DO UPDATE SET
       cost_micros = ai_spend_daily.cost_micros + excluded.cost_micros,
       updated_at = excluded.updated_at
     WHERE ai_spend_daily.cost_micros < @cap`,
  );
  const settleStmt = sqlite.prepare(
    `UPDATE ai_spend_daily SET
       cost_micros = MAX(0, cost_micros + @delta),
       calls = calls + @calls,
       input_tokens = input_tokens + @inputTokens,
       output_tokens = output_tokens + @outputTokens,
       updated_at = @now
     WHERE day = @day`,
  );
  const readStmt = sqlite.prepare(`SELECT cost_micros AS micros, calls FROM ai_spend_daily WHERE day = ?`);
  const takeTurnStmt = sqlite.prepare(
    `INSERT INTO ai_spend_daily (day, cost_micros, calls, input_tokens, output_tokens, updated_at)
     VALUES (@key, 0, 1, 0, 0, @now)
     ON CONFLICT(day) DO UPDATE SET calls = ai_spend_daily.calls + 1, updated_at = excluded.updated_at
     WHERE ai_spend_daily.calls < @cap`,
  );
  const returnTurnStmt = sqlite.prepare(
    `UPDATE ai_spend_daily SET calls = MAX(0, calls - 1), updated_at = @now WHERE day = @key`,
  );
  const reserveOne = (day: string, micros: number, capMicros: number): boolean =>
    capMicros > 0 &&
    reserveStmt.run({ day, micros, cap: capMicros, now: new Date().toISOString() }).changes === 1;
  // Throwing rolls back the rows already reserved.
  const reserveEvery = sqlite.transaction((rows: Array<{ day: string; micros: number; capMicros: number }>) => {
    for (const row of rows) {
      if (!reserveOne(row.day, row.micros, row.capMicros)) throw new RowFull(row.day);
    }
  });

  return {
    reserve: reserveOne,
    reserveAll(rows) {
      try {
        reserveEvery(rows);
        return null;
      } catch (err) {
        if (err instanceof RowFull) return err.key;
        throw err;
      }
    },
    takeTurn(key, cap) {
      return cap > 0 && takeTurnStmt.run({ key, cap, now: new Date().toISOString() }).changes === 1;
    },
    returnTurn(key) {
      returnTurnStmt.run({ key, now: new Date().toISOString() });
    },
    turnsTaken(key) {
      const row = readStmt.get(key) as { calls: number } | undefined;
      return row?.calls ?? 0;
    },
    settle(day, deltaMicros, usage) {
      settleStmt.run({ day, delta: deltaMicros, ...usage, now: new Date().toISOString() });
    },
    spentMicros(day) {
      const row = readStmt.get(day) as { micros: number } | undefined;
      return row?.micros ?? 0;
    },
  };
}

let ledger: AiSpendLedger | null = null;

/** Called by createDb(). Without a ledger the Gemini path reports "not configured". */
export function registerAiSpendLedger(db: { $client: BetterSqlite3.Database } | null): void {
  ledger = db ? sqliteLedger(db.$client) : null;
}

export function getAiSpendLedger(): AiSpendLedger | null {
  return ledger;
}
