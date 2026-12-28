import type { Application } from '../types/application';

/** Must match server/lib/autoArchive.ts. */
export const DEFAULT_AUTO_ARCHIVE_DAYS = 30;
export const MIN_AUTO_ARCHIVE_DAYS = 14;
export const MAX_AUTO_ARCHIVE_DAYS = 365;
/** How long Today lists a role after it was auto-archived. */
export const RECENTLY_ARCHIVED_DAYS = 7;

export function isValidAutoArchiveDays(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_AUTO_ARCHIVE_DAYS && value <= MAX_AUTO_ARCHIVE_DAYS;
}

/** Roles the quiet-days rule archived in the last week, newest first. */
export function recentlyAutoArchived(applications: Application[], now = new Date()): Application[] {
  const since = now.getTime() - RECENTLY_ARCHIVED_DAYS * 24 * 60 * 60 * 1000;
  return applications
    .filter(
      (app) =>
        app.status === 'ghosted' &&
        app.autoArchivedFrom &&
        Date.parse(app.autoArchivedAt ?? '') >= since,
    )
    .sort((a, b) => Date.parse(b.autoArchivedAt!) - Date.parse(a.autoArchivedAt!));
}
