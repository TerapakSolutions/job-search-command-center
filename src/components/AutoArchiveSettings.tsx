import { useEffect, useState } from 'react';
import {
  loadAutoArchiveDays,
  previewAutoArchive,
  saveAutoArchiveDays,
  type QuietApplication,
} from '../api/autoArchiveClient';
import {
  DEFAULT_AUTO_ARCHIVE_DAYS,
  MAX_AUTO_ARCHIVE_DAYS,
  MIN_AUTO_ARCHIVE_DAYS,
  isValidAutoArchiveDays,
} from '../lib/autoArchive';
import { useJobSearchStore } from '../store/useJobSearchStore';
import { PIPELINE_STATUS_LABELS } from '../types/application';

const plural = (n: number) => `${n} application${n === 1 ? '' : 's'}`;

/**
 * Settings section: archive Saved and Applied roles that go quiet. Turning it on
 * archives existing quiet roles at once, so Save waits for the list of them.
 */
export default function AutoArchiveSettings() {
  const refreshData = useJobSearchStore((s) => s.refreshData);
  // Unsaveable until loaded: a value the user did not see must never replace theirs.
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [on, setOn] = useState(false);
  const [value, setValue] = useState(String(DEFAULT_AUTO_ARCHIVE_DAYS));
  // The list and the days it is for, so a slow reply never stands for another number.
  const [preview, setPreview] = useState<{ days: number; list: QuietApplication[] | null } | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    loadAutoArchiveDays()
      .then((days) => {
        if (cancelled) return;
        setOn(days !== null);
        if (days !== null) setValue(String(days));
        setLoadState('loaded');
      })
      .catch(() => {
        if (!cancelled) setLoadState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const loaded = loadState === 'loaded';
  const days = value.trim() === '' ? Number.NaN : Number(value);
  const valid = isValidAutoArchiveDays(days);
  const needsPreview = loaded && on && valid;

  useEffect(() => {
    if (!needsPreview) return;
    let cancelled = false;
    setPreview(null);
    previewAutoArchive(days)
      .then((list) => {
        if (!cancelled) setPreview({ days, list });
      })
      .catch(() => {
        if (!cancelled) setPreview({ days, list: null });
      });
    return () => {
      cancelled = true;
    };
  }, [needsPreview, days, previewAttempt]);

  const current = needsPreview && preview?.days === days ? preview : null;
  const list = current?.list ?? null;
  const canSave = loaded && !saving && (!on || list !== null);

  const handleSave = async () => {
    if (!canSave) return;
    setMessage(null);
    setError(null);
    setSaving(true);
    try {
      const saved = await saveAutoArchiveDays(on ? days : null);
      setMessage(
        saved.days === null
          ? 'Auto-archive is off.'
          : saved.archived > 0
            ? `Auto-archive is on. Archived ${plural(saved.archived)}. You can restore them from Today for 7 days.`
            : 'Auto-archive is on.',
      );
      if (saved.archived > 0) await refreshData();
      setPreviewAttempt((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save auto-archive.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-white border rounded-lg p-6 space-y-4">
      <div>
        <h3 className="font-medium text-gray-900">Auto-archive</h3>
        <p className="text-sm text-gray-500 mt-1">
          Archive Saved and Applied roles after this many days with no activity. Later stages are
          never archived for you. Nothing is deleted, and a new email about an archived role
          reopens it.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            setMessage(null);
          }}
          disabled={!loaded}
          className="rounded border-gray-300"
        />
        Archive quiet applications automatically
      </label>
      {on && (
        <label className="block max-w-xs">
          <span className="text-sm font-medium text-gray-700">Days with no activity</span>
          <input
            type="number"
            min={MIN_AUTO_ARCHIVE_DAYS}
            max={MAX_AUTO_ARCHIVE_DAYS}
            step={1}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setMessage(null);
            }}
            disabled={!loaded}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
        </label>
      )}
      {loaded && on && !valid && (
        <p className="text-sm text-red-600" role="alert">
          Enter a whole number from {MIN_AUTO_ARCHIVE_DAYS} to {MAX_AUTO_ARCHIVE_DAYS}.
        </p>
      )}
      {/* Always present, so screen readers announce the result when it arrives. */}
      <div aria-live="polite">
        {needsPreview && !current && (
          <p className="text-sm text-gray-500">Checking which applications are quiet…</p>
        )}
        {current && !list && (
          <p className="text-sm text-red-600" role="alert">
            Couldn&apos;t check which applications are quiet.{' '}
            <button
              type="button"
              onClick={() => setPreviewAttempt((n) => n + 1)}
              className="text-blue-600 hover:underline"
            >
              Try again
            </button>
          </p>
        )}
        {list && list.length === 0 && (
          <p className="text-sm text-gray-600">No applications are that quiet right now.</p>
        )}
        {list && list.length > 0 && (
          <div className="text-sm text-gray-700">
            <p>Saving archives {plural(list.length)} now:</p>
            <ul
              aria-label="Applications to archive"
              className="mt-2 max-h-60 overflow-y-auto border rounded-lg divide-y"
            >
              {list.map((app) => (
                <li key={app.id} className="px-3 py-2">
                  {app.company} — {app.roleTitle}{' '}
                  <span className="text-gray-500">
                    ({PIPELINE_STATUS_LABELS[app.status]}, quiet {app.quietDays} days)
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!canSave}
          aria-label="Save auto-archive"
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {loadState === 'loading' && (
          <p className="text-sm text-gray-500">Loading your auto-archive setting…</p>
        )}
        {loadState === 'failed' && (
          <>
            <p className="text-sm text-red-600" role="alert">
              Couldn&apos;t load your auto-archive setting.
            </p>
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="px-3 py-2 text-sm font-medium text-blue-700 border border-blue-600 rounded-lg hover:bg-blue-50"
            >
              Retry
            </button>
          </>
        )}
        <p className="text-sm text-green-700" role="status">
          {message}
        </p>
        {error && (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
