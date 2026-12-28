import type { Db } from '../db/index.js';
import { runAutoArchive } from './autoArchive.js';

const HOUR_MS = 60 * 60 * 1000;
let intervalHandle: ReturnType<typeof setInterval> | null = null;

/**
 * Hourly, separate from the daily brief's schedule and switch. Running again
 * does nothing until another role goes quiet, so it needs no "ran today" state.
 */
export function startAutoArchiveScheduler(db: Db): void {
  if (intervalHandle) return;
  const tick = () => {
    try {
      runAutoArchive(db);
    } catch (err) {
      console.error('[auto-archive] run failed', err instanceof Error ? err.name : 'unknown');
    }
  };
  tick();
  intervalHandle = setInterval(tick, HOUR_MS);
}

export function stopAutoArchiveScheduler(): void {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}
