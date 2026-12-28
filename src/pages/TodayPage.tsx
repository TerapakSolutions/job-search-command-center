import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiAlertCircle, FiCalendar, FiClock, FiRefreshCw } from 'react-icons/fi';
import { computeReminders } from '../lib/reminders';
import { computeGoalReminders } from '../lib/goalReminders';
import { computeLocalActivityMetrics } from '../lib/activityMetrics';
import { fetchActivityMetrics } from '../api/activityClient';
import { loadFollowUpAfterDays } from '../api/userSettingsClient';
import { isDemoMode } from '../api/persistence';
import { useJobSearchStore } from '../store/useJobSearchStore';
import { REMINDER_TYPE_LABELS, type Reminder } from '../types/reminder';
import { DEFAULT_JOB_SEARCH_GOALS } from '../types/activity';
import type { ActivityMetrics } from '../types/activity';
import type { Application } from '../types/application';
import { formatDate, formatDateTime, parseDate } from '../lib/dates';
import { upcomingInterviewAt } from '../lib/interviews';
import {
  currentStatusMap,
  detectNewMilestones,
  topMilestone,
  type LastSeenStatusMap,
  type Milestone,
} from '../lib/milestones';
import {
  contactApplicationLabel,
  isMeaningfulContactNextAction,
  resolveContactCompany,
} from '../lib/contactDisplay';
import { FOLLOW_UP_AFTER_DAYS, followUpFor, type FollowUp } from '../lib/nextActionDates';
import DonationCard from '../components/DonationCard';
import DailyBriefingPanel from '../components/DailyBriefingPanel';
import AutomationDashboardPanel from '../components/AutomationDashboardPanel';
import AutoArchivedPanel from '../components/AutoArchivedPanel';
import GoalsProgressPanel from '../components/GoalsProgressPanel';
import MilestoneCelebration from '../components/MilestoneCelebration';
import QuickStartPanel from '../components/QuickStartPanel';

// v2 values carry the interview date ("interviewing@2026-11-20"). A new key,
// so existing dated interviews don't all celebrate once on upgrade.
const MILESTONE_SEEN_KEY = 'milestone-last-seen-v2';

// Nothing is left to act on once an application is rejected or archived.
const CLOSED_STATUSES = new Set<string>(['rejected', 'ghosted']);

const priorityStyles = {
  high: 'border-red-200 bg-red-50',
  medium: 'border-amber-200 bg-amber-50',
  low: 'border-gray-200 bg-gray-50',
};

export default function TodayPage() {
  const applications = useJobSearchStore((s) => s.applications);
  const contacts = useJobSearchStore((s) => s.contacts);
  const interviews = useJobSearchStore((s) => s.interviews);
  const refreshData = useJobSearchStore((s) => s.refreshData);
  const moveApplication = useJobSearchStore((s) => s.moveApplication);
  const undoArchive = useJobSearchStore((s) => s.undoArchive);
  // The application as it was before the last Archive click below, for Undo.
  const [lastArchived, setLastArchived] = useState<Application | null>(null);
  const demoMode = isDemoMode();
  const [activityMetrics, setActivityMetrics] = useState<ActivityMetrics | null>(
    null,
  );
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [celebration, setCelebration] = useState<Milestone | null>(null);
  // The user's "follow up after a meeting" business days (Settings). Starts at
  // the default and stays there if the setting can't be read.
  const [followUpAfterDays, setFollowUpAfterDays] = useState(FOLLOW_UP_AFTER_DAYS);

  useEffect(() => {
    let cancelled = false;
    loadFollowUpAfterDays()
      .then((days) => {
        if (!cancelled) setFollowUpAfterDays(days);
      })
      .catch(() => {
        // Keep the default: Today must render without the setting.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Celebrate applications that newly advance into interviewing/final_round/
  // offer. On the very first run (no stored baseline) we seed silently so we
  // don't confetti every already-advanced app; only genuine transitions after
  // that fire. Applications-only for v1 (contacts not tracked here).
  useEffect(() => {
    if (applications.length === 0) return;
    const stored = localStorage.getItem(MILESTONE_SEEN_KEY);
    const current = currentStatusMap(applications);

    if (stored === null) {
      localStorage.setItem(MILESTONE_SEEN_KEY, JSON.stringify(current));
      return;
    }

    let lastSeen: LastSeenStatusMap = {};
    try {
      lastSeen = JSON.parse(stored) as LastSeenStatusMap;
    } catch {
      lastSeen = {};
    }

    const top = topMilestone(detectNewMilestones(applications, lastSeen));
    if (top) setCelebration(top);
    // Merge so history for apps not in the current list is preserved.
    localStorage.setItem(
      MILESTONE_SEEN_KEY,
      JSON.stringify({ ...lastSeen, ...current }),
    );
  }, [applications]);

  const loadMetrics = useCallback(
    async (options?: { refreshStore?: boolean }) => {
      setMetricsLoading(true);
      if (demoMode) {
        setMetricsLoading(false);
        return;
      }
      try {
        if (options?.refreshStore) {
          await refreshData();
        }
        const data = await fetchActivityMetrics();
        setActivityMetrics(data);
      } catch {
        setActivityMetrics(null);
      } finally {
        setMetricsLoading(false);
      }
    },
    [demoMode, refreshData],
  );

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  useEffect(() => {
    if (!demoMode) return;
    const stored = localStorage.getItem('job-search-goals');
    const goals = stored
      ? (JSON.parse(stored) as typeof DEFAULT_JOB_SEARCH_GOALS)
      : DEFAULT_JOB_SEARCH_GOALS;
    setActivityMetrics(computeLocalActivityMetrics(applications, goals));
  }, [applications, demoMode]);

  const reminders = useMemo(() => {
    const pipelineReminders = computeReminders(applications, contacts, new Date(), interviews);
    const goalReminders = activityMetrics
      ? computeGoalReminders(activityMetrics)
      : [];
    return [...goalReminders, ...pipelineReminders];
  }, [applications, contacts, interviews, activityMetrics]);

  const upcomingInterviews = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return applications
      .filter((app) => {
        if (app.status !== 'interviewing' && app.status !== 'final_round') {
          return false;
        }
        if (!app.interviewDate) return true;
        const d = parseDate(app.interviewDate);
        if (!d) return true;
        d.setHours(0, 0, 0, 0);
        const diff = (d.getTime() - today.getTime()) / (24 * 60 * 60 * 1000);
        return diff >= 0 && diff <= 14;
      })
      .sort((a, b) => {
        if (a.interviewDate && b.interviewDate) {
          return (
            (parseDate(a.interviewDate)?.getTime() ?? 0) -
            (parseDate(b.interviewDate)?.getTime() ?? 0)
          );
        }
        if (a.interviewDate) return -1;
        if (b.interviewDate) return 1;
        return a.company.localeCompare(b.company);
      });
  }, [applications]);

  // A next action whose explicit dates have ALL passed (e.g. "confirm the call on
  // <last Tuesday>") usually means the meeting HAPPENED and a follow-up is now
  // due. It stays in the live list, goes first, carries a badge saying where the
  // follow-up stands (see FollowUpBadge), and is
  // shown as a follow-up (due the user's follow-up business days after its latest
  // date; see followUpFor) with the
  // stored text underneath as "Was: ...". The stored text is never modified.
  // Past-dated items: most overdue first, then due today, then due later (ties
  // keep contact order; sort is stable). Undated or future-dated text keeps its
  // existing order after them. Contacts on a closed application are left out.
  const contactNextActions = useMemo(() => {
    const now = new Date();
    const closedIds = new Set(
      applications.filter((a) => CLOSED_STATUSES.has(a.status)).map((a) => a.id),
    );
    const past: { contact: (typeof contacts)[number]; followUp: FollowUp | null }[] = [];
    const rest: typeof past = [];
    for (const c of contacts) {
      if (!isMeaningfulContactNextAction(c.nextAction)) continue;
      if (c.applicationId && closedIds.has(c.applicationId)) continue;
      const followUp = followUpFor(c.nextAction, now, followUpAfterDays);
      if (followUp) {
        past.push({ contact: c, followUp });
      } else {
        rest.push({ contact: c, followUp: null });
      }
    }
    past.sort((x, y) => x.followUp!.dueInDays - y.followUp!.dueInDays);
    return [...past, ...rest];
  }, [applications, contacts, followUpAfterDays]);

  // Gone once the application is open again (Undo, or a save that failed).
  const undoable =
    lastArchived &&
    applications.some((a) => a.id === lastArchived.id && a.status === 'ghosted')
      ? lastArchived
      : null;

  const contactLabel = (contact: (typeof contacts)[number]) => {
    const app = contact.applicationId
      ? applications.find((a) => a.id === contact.applicationId)
      : null;
    return contactApplicationLabel({
      applicationId: contact.applicationId,
      company: resolveContactCompany({
        contactCompany: contact.company,
        applicationCompany: app?.company,
      }),
      roleTitle: app?.roleTitle,
      source: contact.source,
      linkedIn: contact.linkedIn,
    });
  };

  return (
    <div className="max-w-5xl mx-auto space-y-8">
      {celebration && (
        <MilestoneCelebration
          milestone={celebration}
          onDismiss={() => setCelebration(null)}
        />
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900">
            What should I do today?
          </h2>
          <p className="mt-1 text-gray-600">
            Follow-ups, interview prep, and applications needing your attention.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMetrics({ refreshStore: true })}
          disabled={metricsLoading}
          className="inline-flex items-center gap-2 px-3 py-2 text-sm border rounded-lg hover:bg-gray-50 disabled:opacity-60"
        >
          <FiRefreshCw size={14} className={metricsLoading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {applications.length === 0 && <QuickStartPanel />}

      <DonationCard />

      <GoalsProgressPanel />

      <section>
        <h3 className="flex items-center gap-2 text-lg font-medium text-gray-800 mb-3">
          <FiAlertCircle className="text-red-500" />
          Due actions ({reminders.length})
        </h3>
        {reminders.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white border rounded-lg p-4">
            No urgent actions right now. Keep logging applications and contacts.
          </p>
        ) : (
          <ul className="space-y-3">
            {reminders.map((reminder) => (
              <ReminderItem key={reminder.id} reminder={reminder} />
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="flex items-center gap-2 text-lg font-medium text-gray-800 mb-3">
          <FiCalendar className="text-purple-500" />
          Upcoming interviews ({upcomingInterviews.length})
        </h3>
        {upcomingInterviews.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white border rounded-lg p-4">
            No interviews scheduled in the next two weeks.
          </p>
        ) : (
          <ul className="space-y-2">
            {upcomingInterviews.map((app) => (
              <li
                key={app.id}
                className="bg-white border border-purple-200 rounded-lg px-4 py-3 flex justify-between items-center"
              >
                <div>
                  <p className="font-medium text-gray-900">
                    {app.company} — {app.roleTitle}
                  </p>
                  <p className="text-sm text-purple-700">
                    {(() => {
                      // Prefer the interview record's full instant (renders a
                      // local time); the application's own interviewDate is
                      // date-only and cannot carry a time.
                      const scheduledAt = upcomingInterviewAt(interviews, app.id);
                      if (scheduledAt) return formatDateTime(scheduledAt);
                      return app.interviewDate
                        ? formatDate(app.interviewDate)
                        : 'Interview scheduled — date pending';
                    })()}
                  </p>
                </div>
                <Link
                  to="/applications"
                  className="text-sm text-blue-600 hover:underline"
                >
                  View
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="flex items-center gap-2 text-lg font-medium text-gray-800 mb-3">
          <FiClock className="text-amber-500" />
          Contact next actions ({contactNextActions.length})
        </h3>
        {/* Always present, so screen readers announce the text when it appears. */}
        <div role="status">
        {undoable && (
          <p className="text-sm text-gray-600 mb-3">
            Archived {undoable.company} — {undoable.roleTitle}.{' '}
            <button
              type="button"
              onClick={() => undoArchive(undoable.id, undoable.status)}
              className="text-blue-600 hover:underline"
            >
              Undo
            </button>
          </p>
        )}
        </div>
        {contactNextActions.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white border rounded-lg p-4">
            No contact follow-ups logged.
          </p>
        ) : (
          <ul className="space-y-2" aria-label="Contact next actions">
            {contactNextActions.map(({ contact, followUp }) => {
              const app = applications.find((a) => a.id === contact.applicationId);
              return (
              <li
                key={contact.id}
                className="bg-white border rounded-lg px-4 py-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium text-gray-900">{contact.name}</p>
                  {followUp && <FollowUpBadge followUp={followUp} />}
                </div>
                <p className="text-sm text-gray-600">{contactLabel(contact)}</p>
                {followUp ? (
                  <>
                    <p
                      className="text-sm text-amber-700 mt-1"
                      data-testid="next-action-lead"
                    >
                      {followUp.lead}
                    </p>
                    <p className="text-sm text-gray-900 mt-1">
                      {followUp.status} —{' '}
                      <Link to="/contacts" className="text-blue-600 hover:underline">
                        update
                      </Link>{' '}
                      the next step.
                    </p>
                    <p className="text-xs text-gray-400 mt-1">Was: {contact.nextAction}</p>
                  </>
                ) : (
                  <p className="text-sm text-amber-700 mt-1">{contact.nextAction}</p>
                )}
                {app && (
                  <button
                    type="button"
                    aria-label={`Archive ${app.company} — ${app.roleTitle}`}
                    onClick={() => {
                      setLastArchived(app);
                      moveApplication(app.id, 'ghosted');
                    }}
                    className="mt-2 px-3 py-1.5 text-sm text-gray-600 bg-white border rounded-lg hover:bg-gray-50"
                  >
                    Archive
                  </button>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </section>

      <AutoArchivedPanel />

      <DailyBriefingPanel />

      <AutomationDashboardPanel />
    </div>
  );
}

const BADGE_BASE =
  'text-xs font-medium uppercase tracking-wide border rounded px-2 py-0.5';
const BADGE_RED = 'text-red-700 bg-red-50 border-red-200';

/**
 * Where the follow-up stands, never just "the date passed": an event whose
 * follow-up is not due yet is not late. Reads followUpFor's kind and dueInDays
 * (whose sign always matches its status line); nothing is re-derived here.
 */
function followUpBadge(followUp: FollowUp): { label: string; tone: string } {
  if (followUp.kind === 'deadline') return { label: 'Overdue', tone: BADGE_RED };
  if (followUp.dueInDays > 0) {
    return { label: 'Follow up soon', tone: 'text-blue-700 bg-blue-50 border-blue-200' };
  }
  if (followUp.dueInDays === 0) {
    return { label: 'Follow up today', tone: 'text-amber-800 bg-amber-50 border-amber-200' };
  }
  return { label: 'Follow-up overdue', tone: BADGE_RED };
}

function FollowUpBadge({ followUp }: { followUp: FollowUp }) {
  const { label, tone } = followUpBadge(followUp);
  return (
    <span data-testid="follow-up-badge" className={`${BADGE_BASE} ${tone}`}>
      {label}
    </span>
  );
}

function ReminderItem({ reminder }: { reminder: Reminder }) {
  const moveApplication = useJobSearchStore((s) => s.moveApplication);
  const logFollowUp = useJobSearchStore((s) => s.logFollowUp);
  const closeContactThread = useJobSearchStore((s) => s.closeContactThread);
  const keepContactThreadOpen = useJobSearchStore((s) => s.keepContactThreadOpen);
  const [dismissed, setDismissed] = useState(false);
  const contactId = reminder.contactId;

  if (dismissed) return null;

  return (
    <li
      className={`border rounded-lg px-4 py-3 ${priorityStyles[reminder.priority]}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
            {REMINDER_TYPE_LABELS[reminder.type]}
          </p>
          <p className="font-medium text-gray-900">{reminder.title}</p>
          <p className="text-sm text-gray-600 mt-1">{reminder.description}</p>
        </div>
        <div className="flex gap-2 shrink-0">
          {reminder.type === 'stale_review' && reminder.applicationId && (
            <button
              type="button"
              onClick={() => {
                moveApplication(reminder.applicationId, 'ghosted');
                setDismissed(true);
              }}
              className="px-3 py-1.5 text-sm bg-gray-700 text-white rounded-lg hover:bg-gray-800"
            >
              Archive
            </button>
          )}
          {reminder.type === 'recruiter_no_reply' && contactId && (
            <button
              type="button"
              onClick={() => {
                setDismissed(true);
                // A save that failed is undone in the store: show the card again to retry.
                void Promise.resolve(logFollowUp(contactId)).then((saved) => {
                  if (saved === false) setDismissed(false);
                });
              }}
              className="px-3 py-1.5 text-sm bg-gray-700 text-white rounded-lg hover:bg-gray-800"
            >
              I followed up
            </button>
          )}
          {reminder.type === 'close_thread' && contactId && (
            <>
              <button
                type="button"
                onClick={() => {
                  closeContactThread(contactId);
                  setDismissed(true);
                }}
                className="px-3 py-1.5 text-sm bg-gray-700 text-white rounded-lg hover:bg-gray-800"
              >
                Close thread
              </button>
              <button
                type="button"
                onClick={() => {
                  keepContactThreadOpen(contactId);
                  setDismissed(true);
                }}
                className="px-3 py-1.5 text-sm text-gray-600 bg-white border rounded-lg hover:bg-gray-50"
              >
                Keep open
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="px-3 py-1.5 text-sm text-gray-600 bg-white border rounded-lg hover:bg-gray-50"
          >
            Dismiss
          </button>
        </div>
      </div>
    </li>
  );
}
