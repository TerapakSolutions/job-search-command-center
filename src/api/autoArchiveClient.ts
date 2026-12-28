import { apiRequest as request } from './http';
import type { PipelineStatus } from '../types/application';

export interface QuietApplication {
  id: string;
  company: string;
  roleTitle: string;
  status: PipelineStatus;
  quietDays: number;
}

/** The saved number of days, or null when it is off. Throws if the reply doesn't say. */
export async function loadAutoArchiveDays(): Promise<number | null> {
  const data = await request<{ days: number | null }>('/auto-archive');
  if (data?.days !== null && typeof data?.days !== 'number') {
    throw new Error('The server returned an invalid auto-archive setting.');
  }
  return data.days;
}

/** What would be archived now at this many days. Changes nothing. */
export async function previewAutoArchive(days: number): Promise<QuietApplication[]> {
  const data = await request<{ applications: QuietApplication[] }>(`/auto-archive/preview?days=${days}`);
  if (!Array.isArray(data?.applications)) throw new Error('The server returned an invalid preview.');
  return data.applications;
}

/** null turns it off. Turning it on archives the previewed roles right away. */
export function saveAutoArchiveDays(days: number | null): Promise<{ days: number | null; archived: number }> {
  return request('/auto-archive', { method: 'PUT', body: JSON.stringify({ days }) });
}
