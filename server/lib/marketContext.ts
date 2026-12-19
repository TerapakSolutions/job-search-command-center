import type { GeminiResponse } from './geminiVertex.js';

export interface MarketSource {
  number: number;
  title: string;
  url: string;
}

export type MarketContext =
  | { status: 'ok'; text: string; sources: MarketSource[] }
  | { status: 'unavailable' };

export function splitMarketTopic(raw: string): { answer: string; topic: string | null } {
  return { answer: raw, topic: null };
}

export function safeMarketTopic(_topic: string, _companies: string[]): string | null {
  return null;
}

export function readMarketContext(_json: GeminiResponse): MarketContext {
  return { status: 'unavailable' };
}

export async function getMarketContext(_input: {
  userId: string;
  topic: string;
  companies: string[];
  now: Date;
}): Promise<MarketContext> {
  return { status: 'unavailable' };
}
