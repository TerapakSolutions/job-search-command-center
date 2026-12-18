import { apiRequest } from './http';

export interface ChatTurn {
  question: string;
  answer: string;
}

export async function fetchChatAccess(): Promise<boolean> {
  const { enabled } = await apiRequest<{ enabled: boolean }>('/daily-briefings/chat-access');
  return enabled === true;
}

export async function askAboutBrief(
  briefingId: string,
  question: string,
  history: ChatTurn[],
): Promise<string> {
  const { answer } = await apiRequest<{ answer: string }>(
    `/daily-briefings/${encodeURIComponent(briefingId)}/chat`,
    { method: 'POST', body: JSON.stringify({ question, history }) },
  );
  return answer;
}
