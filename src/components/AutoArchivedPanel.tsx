import { useRef, useState } from 'react';
import { recentlyAutoArchived } from '../lib/autoArchive';
import { useJobSearchStore } from '../store/useJobSearchStore';
import { PIPELINE_STATUS_LABELS } from '../types/application';

/** Today: roles the quiet-days rule archived this week, each with Restore. */
export default function AutoArchivedPanel() {
  const applications = useJobSearchStore((s) => s.applications);
  const undoArchive = useJobSearchStore((s) => s.undoArchive);
  const archived = recentlyAutoArchived(applications);
  const [restored, setRestored] = useState<string | null>(null);
  const status = useRef<HTMLDivElement>(null);
  const restoredApp = applications.find((app) => app.id === restored && app.status !== 'ghosted');

  return (
    <>
      {/* Always present, so screen readers announce the text when it appears. The
          button you pressed is gone by then, so focus comes here. */}
      <div role="status" ref={status} tabIndex={-1} className={restoredApp ? 'text-sm text-gray-600 focus:outline-none' : 'sr-only'}>
        {restoredApp && `Restored ${restoredApp.company} — ${restoredApp.roleTitle}.`}
      </div>
      {archived.length > 0 && (
        <details className="bg-white border rounded-lg px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-gray-800">
            Auto-archived this week ({archived.length})
          </summary>
          <p className="mt-2 text-sm text-gray-500">
            These had no activity for a while. Restore puts one back where it was.
          </p>
          <ul className="mt-2 divide-y" aria-label="Auto-archived applications">
            {archived.map((app) => (
              <li key={app.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                <span className="text-gray-700">
                  {app.company} — {app.roleTitle}{' '}
                  <span className="text-gray-500">(was {PIPELINE_STATUS_LABELS[app.autoArchivedFrom!]})</span>
                </span>
                <button
                  type="button"
                  aria-label={`Restore ${app.company} — ${app.roleTitle}`}
                  onClick={() => {
                    undoArchive(app.id, app.autoArchivedFrom!);
                    setRestored(app.id);
                    status.current?.focus();
                  }}
                  className="px-3 py-1.5 text-sm text-gray-600 bg-white border rounded-lg hover:bg-gray-50"
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
