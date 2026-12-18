import { pacificDay } from './aiSpend.js';
import { ACTIVE_STATUSES, INACTIVE_DAYS } from './briefingAggregator.js';

/**
 * The figures chat on the daily brief interprets (#168). Worked out here so the AI never does the
 * math. Reads only what it is given: no AI call and no database write.
 */

const KNOWN_STAGES = new Set([...ACTIVE_STATUSES, 'offer', 'rejected', 'ghosted']);
const SCREEN_OR_LATER = new Set(['recruiter_screen', 'interviewing', 'final_round', 'offer']);
const MIN_TO_JUDGE = 10;
const PERIOD_DAYS = 28;

export interface PipelineRoleRow {
  id: string;
  status: string;
  dateApplied: string | null;
  interviewDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResponseRate {
  applied: number;
  reachedScreenOrLater: number;
  /** Null when nothing was applied to. */
  atLeastPercent: number | null;
  tooFewToJudge: boolean;
}

export interface PipelineNumbers {
  rolesByStage: Record<string, number>;
  responseRate: ResponseRate & { measures: string };
  appliedInLast4Weeks: ResponseRate & { from: string; to: string };
  appliedIn4WeeksBefore: ResponseRate & { from: string; to: string };
  activeRolesWithNoUpdateFor14Days: Record<string, number>;
  notRecorded: string[];
}

/** Moves a YYYY-MM-DD day. Works in UTC, so a clock change can't skip or repeat one. */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The applied date is free text in the API; anything that isn't a date falls back to the day added. */
function appliedDay(role: PipelineRoleRow): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(role.dateApplied ?? '')?.[0];
  return day ?? pacificDay(new Date(role.createdAt));
}

/** The API stores a stage as free text, so one the app doesn't know is only counted. */
function countByStage(roles: PipelineRoleRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const role of roles) {
    const stage = KNOWN_STAGES.has(role.status) ? role.status : 'other';
    counts[stage] = (counts[stage] ?? 0) + 1;
  }
  return counts;
}

export function pipelineNumbers(
  roles: PipelineRoleRow[],
  interviews: Array<{ applicationId: string }>,
  now: Date,
): PipelineNumbers {
  const interviewed = new Set(interviews.map((interview) => interview.applicationId));
  const applied = roles.filter((role) => KNOWN_STAGES.has(role.status) && role.status !== 'saved');

  const rate = (group: PipelineRoleRow[]): ResponseRate => {
    const reached = group.filter(
      (role) => SCREEN_OR_LATER.has(role.status) || interviewed.has(role.id) || Boolean(role.interviewDate),
    ).length;
    return {
      applied: group.length,
      reachedScreenOrLater: reached,
      atLeastPercent: group.length > 0 ? Math.round((reached / group.length) * 100) : null,
      tooFewToJudge: group.length < MIN_TO_JUDGE,
    };
  };
  const period = (from: string, to: string) => ({
    from,
    to,
    ...rate(applied.filter((role) => appliedDay(role) >= from && appliedDay(role) <= to)),
  });

  const today = pacificDay(now);
  const recentFrom = addDays(today, 1 - PERIOD_DAYS);
  const quietSince = addDays(today, -INACTIVE_DAYS);
  return {
    rolesByStage: countByStage(roles),
    responseRate: {
      measures:
        'Applied roles that reached a recruiter screen, interview or offer. A minimum: a role closed after only a screen is not counted. The Activity page counts any inbound message as a response, so its rate can differ.',
      ...rate(applied),
    },
    appliedInLast4Weeks: period(recentFrom, today),
    appliedIn4WeeksBefore: period(addDays(recentFrom, -PERIOD_DAYS), addDays(recentFrom, -1)),
    // The brief's own rule for an inactive role, so the two never disagree.
    activeRolesWithNoUpdateFor14Days: countByStage(
      roles.filter(
        (role) => ACTIVE_STATUSES.has(role.status) && pacificDay(new Date(role.updatedAt)) <= quietSince,
      ),
    ),
    notRecorded: [
      'how each application was made, such as cold, referral or recruiter',
      'the earlier stages a role went through',
      'job market data',
    ],
  };
}
