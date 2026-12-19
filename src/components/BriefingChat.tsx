import { useEffect, useState, type FormEvent } from 'react';
import {
  askAboutBrief,
  fetchChatAccess,
  type ChatAnswer,
  type ChatTurn,
  type MarketContext,
} from '../api/briefingChatClient';
import { ApiError } from '../api/http';
import type { DailyBriefing } from '../types/dailyBriefing';

const HISTORY_TURNS = 6;
const MAX_QUESTION_CHARS = 500;
const STARTER_QUESTIONS = ["What's my next interview?", 'How do you feel about the market signals?'];

// http.ts gives every 429 and 5xx one generic message, so chat reads its own code.
const MESSAGES: Record<string, string> = {
  chat_paused: 'Chat is paused until tomorrow (daily limit reached).',
  chat_unavailable: 'Chat could not answer. Try again shortly.',
  chat_no_answer: "Chat didn't get a complete answer. Try a narrower question.",
};

function errorText(err: unknown): string {
  if (!(err instanceof ApiError)) return MESSAGES.chat_unavailable;
  try {
    const { code } = JSON.parse(err.body) as { code?: string };
    if (code && MESSAGES[code]) return MESSAGES[code];
  } catch {
    // Not our JSON: use the client's own message.
  }
  return err.message;
}

function MarketSection({ context }: { context: MarketContext }) {
  if (context.status !== 'ok') {
    return <p className="text-gray-500">Market context isn&apos;t available right now.</p>;
  }
  return (
    <section
      aria-label="Market context from Google Search"
      className="space-y-1 rounded border border-gray-200 bg-white px-3 py-2"
    >
      <h5 className="font-medium">Market context from Google Search</h5>
      <p className="whitespace-pre-wrap">{context.text}</p>
      <ol className="text-xs">
        {context.sources.map((source) => (
          <li key={source.number}>
            [{source.number}]{' '}
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className="break-words text-indigo-700 underline"
            >
              {source.title}
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function BriefingChat({ briefing }: { briefing: DailyBriefing }) {
  const [enabled, setEnabled] = useState(false);
  const [turns, setTurns] = useState<Array<{ question: string } & ChatAnswer>>([]);
  const [draft, setDraft] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    fetchChatAccess().then(
      (allowed) => {
        if (current && allowed) setEnabled(true);
      },
      () => {}, // can't tell: stay hidden
    );
    return () => {
      current = false;
    };
  }, []);

  if (!enabled) return null;

  const goalMessages = new Set(briefing.data.goalProgress?.goalMessages ?? []);
  const actions = briefing.data.recommendations.filter((rec) => !goalMessages.has(rec)).slice(0, 3);
  const suggestions = [
    ...STARTER_QUESTIONS.map((question) => ({ label: question, question })),
    ...actions.map((action) => ({ label: action, question: `How should I approach this: ${action}` })),
  ];

  const ask = async (text: string) => {
    const question = text.trim().slice(0, MAX_QUESTION_CHARS);
    if (!question || asking) return;
    setAsking(question);
    setError(null);
    try {
      // Google's terms: search results don't go back to the AI.
      const history: ChatTurn[] = turns
        .slice(-HISTORY_TURNS)
        .map((turn) => ({ question: turn.question, answer: turn.answer }));
      const { answer, marketContext } = await askAboutBrief(briefing.id, question, history);
      setTurns((past) => [...past, { question, answer, marketContext }]);
      setDraft('');
    } catch (err) {
      setError(errorText(err));
      setDraft(question);
    } finally {
      setAsking(null);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask(draft);
  };

  return (
    <div className="bg-white/80 rounded-lg p-4 space-y-3 text-sm text-gray-800">
      <h4 className="font-medium text-indigo-900">Ask about this brief</h4>
      <p role="note" className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <strong>AI guidance, not advice to rely on.</strong> Facts about your search come from
        your brief and pipeline data. Market context comes from Google Search. Suggestions are the
        AI&apos;s own. Any of it can be wrong, so check important details before you act.
      </p>

      <div className="flex flex-wrap gap-2">
        {suggestions.map(({ label, question }) => (
          <button
            key={label}
            type="button"
            disabled={asking !== null}
            onClick={() => void ask(question)}
            className="rounded-full border border-indigo-200 bg-white px-3 py-1 text-left text-xs text-indigo-800 hover:bg-indigo-50 disabled:opacity-60"
          >
            {label}
          </button>
        ))}
      </div>

      <div aria-live="polite" className="space-y-3">
        {turns.map((turn, index) => (
          <div key={index} className="space-y-1">
            <p className="font-medium">{turn.question}</p>
            <p className="whitespace-pre-wrap">{turn.answer}</p>
            {turn.marketContext && <MarketSection context={turn.marketContext} />}
          </div>
        ))}
        {asking && <p className="text-gray-500">Thinking about “{asking}”…</p>}
      </div>

      {error && (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-red-700">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="flex gap-2">
        <input
          type="text"
          aria-label="Your question"
          value={draft}
          maxLength={MAX_QUESTION_CHARS}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="What should I prepare first?"
          className="min-w-0 flex-1 rounded-lg border border-indigo-200 px-3 py-1.5"
        />
        <button
          type="submit"
          disabled={asking !== null || !draft.trim()}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          Send
        </button>
      </form>
    </div>
  );
}
