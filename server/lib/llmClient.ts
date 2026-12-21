import {
  callCostMicros,
  chatBudgetMicros,
  chatSpendKey,
  dailyBudgetMicros,
  estimateCallCostMicros,
  getAiSpendLedger,
  marketBudgetMicros,
  marketSpendKey,
  pacificDay,
  SEARCH_RESERVE_MICROS,
  searchCostMicros,
  type GeminiUsage,
} from './aiSpend.js';
import {
  GEMINI_CHAT_MAX_OUTPUT_TOKENS,
  GEMINI_MAX_OUTPUT_TOKENS,
  type GeminiResponse,
  buildGeminiRequestBody,
  geminiQuotaReason,
  geminiResponseText,
  getVertexAccessToken,
  readGeminiConfig,
  vertexGenerateContentUrl,
} from './geminiVertex.js';

/**
 * AI_PROVIDER=gemini sends every call to Gemini on Vertex AI. Anything else,
 * including unset, stays on OpenAI, which is the one-setting rollback.
 */
function aiProvider(): 'openai' | 'gemini' {
  return process.env.AI_PROVIDER?.trim().toLowerCase() === 'gemini' ? 'gemini' : 'openai';
}

/** Which feature is calling, so each can use its own model. */
export type LlmPurpose = 'extract' | 'brief' | 'chat';

// Chat has no entry: it never runs on OpenAI, which has no spend cap here.
const MODEL_ENV: Record<Exclude<LlmPurpose, 'chat'>, string> = {
  extract: 'LLM_MODEL_EXTRACT',
  brief: 'LLM_MODEL_BRIEF',
};

export interface LlmCompletionOptions {
  purpose: LlmPurpose;
  systemPrompt: string;
  userPrompt: string;
  responseFormat?: 'text' | 'json_object';
  /** Gemini only: the shape a json_object reply must have. */
  responseSchema?: Record<string, unknown>;
}

// Copy-pasting a key through Notes/Slack can wrap it in smart quotes
// (‘sk-…’), which makes every request throw before it is sent.
function readApiKey(): string {
  return (process.env.OPENAI_API_KEY ?? '')
    .trim()
    .replace(/^['"\u2018\u2019\u201c\u201d]+|['"\u2018\u2019\u201c\u201d]+$/g, '')
    .trim();
}

/**
 * The provider said no because the monthly budget is spent (insufficient_quota) or
 * we're sending too fast (rate_limited). Callers fall back to rules and say
 * the AI is paused rather than treating it as a failure.
 */
export class LlmQuotaError extends Error {
  constructor(
    readonly reason: 'insufficient_quota' | 'rate_limited',
    // 'daily_cap' = our own AI_DAILY_BUDGET_USD (resets tomorrow, Pacific);
    // 'chat_cap' = AI_CHAT_DAILY_BUDGET_USD (chat only, same reset);
    // 'market_cap' = Google Search's share of the chat cap (same reset);
    // 'provider' = the provider refused (OpenAI's monthly budget, Vertex 402).
    readonly limit: 'provider' | 'daily_cap' | 'chat_cap' | 'market_cap' = 'provider',
  ) {
    super(`AI paused: ${reason}`);
    this.name = 'LlmQuotaError';
  }
}

/** The call was never sent, or Vertex answered with an error status. Either way it was not billed. */
export class LlmNotBilledError extends Error {}

/** A chat question or market search waited too long for a free slot. Expected while the queue is busy. */
export class LlmSlotWaitError extends LlmNotBilledError {}

// One warning per incident: set on the first 429, cleared by the next success.
let quotaIncidentOpen = false;

export function isLlmConfigured(): boolean {
  if (aiProvider() === 'gemini') {
    // No spend ledger means no cap, so Gemini stays off rather than uncapped.
    return readGeminiConfig() !== null && getAiSpendLedger() !== null;
  }
  return Boolean(readApiKey());
}

/** Chat needs the capped Gemini path; OpenAI has no cap here, so chat stays off on it. */
export function isChatAvailable(): boolean {
  return aiProvider() === 'gemini' && isLlmConfigured();
}

function quotaExceeded(reason: LlmQuotaError['reason'], body: string): LlmQuotaError {
  if (!quotaIncidentOpen) {
    quotaIncidentOpen = true;
    console.warn(`[llm] AI paused: budget or rate limit reached: ${body.slice(0, 200)}`);
  }
  return new LlmQuotaError(reason);
}

// One warning per Pacific day (per process) when the daily budget trips.
let budgetWarnedDay: string | null = null;
let chatWarnedDay: string | null = null;
let marketWarnedDay: string | null = null;

function maxOutputTokens(purpose: LlmPurpose): number {
  return purpose === 'chat' ? GEMINI_CHAT_MAX_OUTPUT_TOKENS : GEMINI_MAX_OUTPUT_TOKENS;
}

/**
 * At most this many Gemini calls in flight; the rest wait in FIFO order, and
 * only chat and its market search ever give up. Each in-flight call holds a
 * worst-case reservation against the daily cap, so an unbounded burst (inbound
 * email is processed one setImmediate per email) would fill the cap with
 * reservations and refuse calls on a cheap day. It also keeps bursts under
 * Vertex's rate limit.
 */
const GEMINI_MAX_IN_FLIGHT = 4;
const GEMINI_TIMEOUT_MS = 30_000;
/** Someone is watching a chat question, so it waits only this long for a slot. Email and the brief have no limit. */
export const CHAT_SLOT_WAIT_MS = 10_000;
let geminiInFlight = 0;
const geminiWaiting: Array<() => void> = [];

/** Throws LlmSlotWaitError if the wait runs out. Nothing has been reserved or sent by then. */
async function acquireGeminiSlot({ purpose, signal }: GeminiCallOptions): Promise<void> {
  if (geminiInFlight < GEMINI_MAX_IN_FLIGHT) {
    geminiInFlight++;
    return;
  }
  const giveUp = signal ?? (purpose === 'chat' ? AbortSignal.timeout(CHAT_SLOT_WAIT_MS) : undefined);
  await new Promise<void>((resolve, reject) => {
    const onGiveUp = () => {
      // Leave the queue, or a freed slot would go to a call nobody is waiting for.
      const at = geminiWaiting.indexOf(takeSlot);
      if (at !== -1) geminiWaiting.splice(at, 1);
      reject(new LlmSlotWaitError('gave up waiting for a free Gemini slot'));
    };
    // The releasing call hands its slot straight to the next waiter.
    const takeSlot = () => {
      giveUp?.removeEventListener('abort', onGiveUp);
      resolve();
    };
    if (giveUp?.aborted) {
      onGiveUp();
      return;
    }
    giveUp?.addEventListener('abort', onGiveUp, { once: true });
    geminiWaiting.push(takeSlot);
  });
}

function releaseGeminiSlot(): void {
  const next = geminiWaiting.shift();
  if (next) {
    next();
  } else {
    geminiInFlight--;
  }
}

type GeminiCallOptions = LlmCompletionOptions & {
  googleSearch?: boolean;
  /**
   * Replaces the usual time limit, and is also the deadline for waiting in the queue. Once it has
   * fired, a call that isn't sent yet never is.
   */
  signal?: AbortSignal;
};

async function generateGeminiResponse(
  options: GeminiCallOptions,
): Promise<GeminiResponse | null> {
  const config = readGeminiConfig();
  const ledger = getAiSpendLedger();
  if (!config || !ledger) {
    return null;
  }

  await acquireGeminiSlot(options);
  try {
    return await reserveAndCallGemini(options, config, ledger);
  } finally {
    releaseGeminiSlot();
  }
}

async function reserveAndCallGemini(
  options: GeminiCallOptions,
  config: NonNullable<ReturnType<typeof readGeminiConfig>>,
  ledger: NonNullable<ReturnType<typeof getAiSpendLedger>>,
): Promise<GeminiResponse> {
  // Reserve the worst case before calling (atomic, so a burst cannot all slip
  // under the cap), then settle to the real cost once Vertex says what it was.
  const now = new Date();
  const day = pacificDay(now);
  const budget = dailyBudgetMicros();
  const reservedForTokens = estimateCallCostMicros(
    options.systemPrompt.length + options.userPrompt.length,
    maxOutputTokens(options.purpose),
    config.model,
    now,
  );
  const reserved = reservedForTokens + (options.googleSearch ? SEARCH_RESERVE_MICROS : 0);
  // Chat counts toward its own cap and the daily one; every other call, only the daily one.
  const rows = [{ day, micros: reserved, capMicros: budget }];
  if (options.purpose === 'chat') {
    rows.unshift({ day: chatSpendKey(day), micros: reserved, capMicros: chatBudgetMicros() });
  }
  if (options.googleSearch) {
    rows.unshift({ day: marketSpendKey(day), micros: reserved, capMicros: marketBudgetMicros() });
  }
  const settleRows = (delta: number, usage: { calls: number; inputTokens: number; outputTokens: number }) => {
    for (const row of rows) ledger.settle(row.day, delta, usage);
  };

  const fullRow = ledger.reserveAll(rows);
  if (fullRow === marketSpendKey(day)) {
    if (marketWarnedDay !== day) {
      marketWarnedDay = day;
      console.warn(`[llm] Market search paused: its share of the chat budget is used for ${day} (Pacific)`);
    }
    throw new LlmQuotaError('insufficient_quota', 'market_cap');
  }
  if (fullRow === chatSpendKey(day)) {
    if (chatWarnedDay !== day) {
      chatWarnedDay = day;
      console.warn(`[llm] Chat paused: daily chat budget reached for ${day} (Pacific)`);
    }
    throw new LlmQuotaError('insufficient_quota', 'chat_cap');
  }
  if (fullRow !== null) {
    if (budgetWarnedDay !== day) {
      budgetWarnedDay = day;
      const usd = (budget / 1_000_000).toFixed(2);
      console.warn(`[llm] AI paused: daily AI budget of USD ${usd} reached for ${day} (Pacific)`);
    }
    throw new LlmQuotaError('insufficient_quota', 'daily_cap');
  }

  // Refund ONLY when we know Google did not bill: no request was sent (token
  // fetch failed) or Vertex answered with an error status. A timeout, abort or
  // network error after sending may still be billed, so the worst-case
  // reservation stays counted.
  let phase: 'not_sent' | 'sent' | 'answered_error' | 'billed' = 'not_sent';
  try {
    return await callGemini(options, config, {
      sending: () => {
        phase = 'sent';
      },
      answeredError: () => {
        phase = 'answered_error';
      },
      billed: (usage, searches) => {
        phase = 'billed';
        const actual =
          callCostMicros(usage, config.model, now, reservedForTokens) +
          (options.googleSearch ? searchCostMicros(searches) : 0);
        settleRows(actual - reserved, {
          calls: 1,
          inputTokens: usage?.promptTokenCount ?? 0,
          outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
        });
      },
    });
  } catch (err) {
    if (['sent', 'billed'].includes(phase)) throw err;
    if (err instanceof LlmQuotaError || err instanceof LlmNotBilledError) throw err;
    throw new LlmNotBilledError(err instanceof Error ? err.message : String(err));
  } finally {
    if (phase === 'not_sent' || phase === 'answered_error') {
      settleRows(-reserved, { calls: 0, inputTokens: 0, outputTokens: 0 });
    }
  }
}

async function callGemini(
  options: GeminiCallOptions,
  config: NonNullable<ReturnType<typeof readGeminiConfig>>,
  report: {
    sending: () => void;
    answeredError: () => void;
    /** `searches`: the Google queries the response lists. */
    billed: (usage: GeminiUsage | undefined, searches?: unknown) => void;
  },
): Promise<GeminiResponse> {
  const token = await getVertexAccessToken(config);
  if (options.signal?.aborted) throw new Error('out of time before the call was sent');
  report.sending();
  const res = await fetch(vertexGenerateContentUrl(config), {
    method: 'POST',
    // A hung call would hold one of the 4 slots; the SEO engine measured
    // Vertex hangs in prod and bounds the same call at 30s.
    signal: options.signal ?? AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      buildGeminiRequestBody({
        systemPrompt: options.systemPrompt,
        userPrompt: options.userPrompt,
        json: options.responseFormat === 'json_object',
        responseSchema: options.responseSchema,
        maxOutputTokens: maxOutputTokens(options.purpose),
        googleSearch: options.googleSearch,
      }),
    ),
  });

  if (!res.ok) {
    report.answeredError();
    const body = await res.text();
    const reason = geminiQuotaReason(res.status, body);
    if (reason) {
      throw quotaExceeded(reason, `(${res.status}) ${body}`);
    }
    throw new LlmNotBilledError(`LLM request failed (${res.status}): ${body.slice(0, 200)}`);
  }

  // A 2xx is billed even if the body is unreadable or cut off at MAX_TOKENS;
  // an unreadable body keeps the worst-case reservation.
  let json: GeminiResponse & { usageMetadata?: GeminiUsage };
  try {
    json = (await res.json()) as GeminiResponse & { usageMetadata?: GeminiUsage };
  } catch (err) {
    report.billed(undefined);
    throw err;
  }
  report.billed(json.usageMetadata, json.candidates?.[0]?.groundingMetadata?.webSearchQueries);
  quotaIncidentOpen = false;
  return json;
}

/**
 * One Gemini call that can search Google. It counts as chat, within a smaller cap of its own. Returns
 * the whole response, because the sources sit beside the text. Null = Gemini isn't set up.
 */
export async function generateMarketSearch(options: {
  systemPrompt: string;
  userPrompt: string;
  signal: AbortSignal;
}): Promise<GeminiResponse | null> {
  if (aiProvider() !== 'gemini') return null;
  return generateGeminiResponse({ ...options, purpose: 'chat', googleSearch: true });
}

export async function generateLlmCompletion(
  options: LlmCompletionOptions,
): Promise<string | null> {
  if (aiProvider() === 'gemini') {
    const json = await generateGeminiResponse(options);
    return json && geminiResponseText(json);
  }
  if (options.purpose === 'chat') {
    return null; // no spend cap on OpenAI
  }

  const apiKey = readApiKey();
  if (!apiKey) {
    return null;
  }

  const baseUrl = (
    process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1'
  ).replace(/\/$/, '');
  const model =
    process.env[MODEL_ENV[options.purpose]]?.trim() ||
    process.env.OPENAI_MODEL?.trim() ||
    'gpt-4o-mini';

  const body: Record<string, unknown> = {
    model,
    temperature: 0.4,
    max_tokens: 800,
    messages: [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: options.userPrompt },
    ],
  };

  if (options.responseFormat === 'json_object') {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (res.status === 429) {
    const body = await res.text();
    if (!quotaIncidentOpen) {
      quotaIncidentOpen = true;
      console.warn(`[llm] AI paused: budget or rate limit reached (429): ${body.slice(0, 200)}`);
    }
    throw new LlmQuotaError(body.includes('insufficient_quota') ? 'insufficient_quota' : 'rate_limited');
  }

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LLM request failed (${res.status}): ${body.slice(0, 200)}`);
  }

  quotaIncidentOpen = false;

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content?.trim();
  return content ?? null;
}

export function buildFallbackSummary(data: {
  pipelineStats: { total: number; active: number; offers: number };
  newRecruiterEmails: unknown[];
  applicationsSubmitted: unknown[];
  upcomingInterviews: unknown[];
  followUpNeeded: unknown[];
  recommendations: string[];
  goalProgress?: {
    applicationsToday: number;
    dailyGoal: number;
    currentStreak: number;
    goalMessages: string[];
    goalsSetByUser?: boolean;
  };
}): string {
  const parts: string[] = [];

  if (data.goalProgress) {
    const goal =
      data.goalProgress.goalsSetByUser === false
        ? ''
        : ` Your goal is ${data.goalProgress.dailyGoal}.`;
    parts.push(
      `You applied to ${data.goalProgress.applicationsToday} job${data.goalProgress.applicationsToday === 1 ? '' : 's'} today.${goal}`,
    );
    if (data.goalProgress.currentStreak >= 3) {
      parts.push(
        `You're on a ${data.goalProgress.currentStreak}-day application streak.`,
      );
    }
    if (data.goalProgress.goalMessages[1]) {
      parts.push(data.goalProgress.goalMessages[1]);
    }
  }

  parts.push(
    `Your pipeline has ${data.pipelineStats.total} applications (${data.pipelineStats.active} active, ${data.pipelineStats.offers} offers).`,
  );

  if (data.newRecruiterEmails.length > 0) {
    parts.push(
      `${data.newRecruiterEmails.length} new recruiter email(s) since your last briefing.`,
    );
  }

  if (data.applicationsSubmitted.length > 0) {
    parts.push(
      `You submitted ${data.applicationsSubmitted.length} application(s) in the reporting window.`,
    );
  }

  if (data.upcomingInterviews.length > 0) {
    parts.push(
      `${data.upcomingInterviews.length} interview(s) coming up in the next two weeks.`,
    );
  }

  if (data.followUpNeeded.length > 0) {
    parts.push(`${data.followUpNeeded.length} application(s) need follow-up.`);
  }

  if (data.recommendations.length > 0) {
    parts.push(`Top action: ${data.recommendations[0]}`);
  }

  return parts.join(' ');
}
