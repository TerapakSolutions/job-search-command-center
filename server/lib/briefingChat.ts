/* eslint-disable @typescript-eslint/no-unused-vars -- stubs for the red commit; removed with the implementation */
import type { Db } from '../db/index.js';
import type { DailyBriefingRecord } from './briefingTypes.js';

export interface ChatTurn {
  question: string;
  answer: string;
}

export interface ChatRoleRow {
  id: string;
  company: string;
  roleTitle: string;
  status: string;
  interviewDate: string | null;
  updatedAt: string;
}

export interface ChatInterviewRow {
  applicationId: string;
  scheduledAt: string;
  type: string;
}

export function isChatAllowed(_db: Db, _userId: string): boolean {
  return true; // stub
}

export function parseChatRequest(_body: unknown): { question: string; history: ChatTurn[] } | null {
  return { question: '', history: [] }; // stub
}

export function buildChatContext(_input: {
  briefing: DailyBriefingRecord;
  roles: ChatRoleRow[];
  interviews: ChatInterviewRow[];
  now: Date;
}): Record<string, unknown> {
  return {}; // stub
}
