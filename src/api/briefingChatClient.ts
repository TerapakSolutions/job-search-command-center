import { apiRequest } from './http';

export interface ChatTurn {
  question: string;
  answer: string;
}

export interface MarketSource {
  number: number;
  title: string;
  url: string;
}

export type MarketContext =
  | { status: 'ok'; text: string; sources: MarketSource[] }
  | { status: 'unavailable' };

export interface ChatAnswer {
  answer: string;
  /** Only on an answer to a question about the job market. */
  marketContext?: MarketContext;
}

export async function fetchChatAccess(): Promise<boolean> {
  const { enabled } = await apiRequest<{ enabled: boolean }>('/daily-briefings/chat-access');
  return enabled === true;
}

export async function askAboutBrief(
  briefingId: string,
  question: string,
  history: ChatTurn[],
): Promise<ChatAnswer> {
  return apiRequest<ChatAnswer>(
    `/daily-briefings/${encodeURIComponent(briefingId)}/chat`,
    { method: 'POST', body: JSON.stringify({ question, history }) },
  );
}
