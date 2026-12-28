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
  autoArchivedFrom?: string | null;
}

export interface ResponseRate {
  /** Not every role applied to: see leftOutWithNoAppliedDate. */
  rolesInRate: number;
  reachedScreenOrLater: number;
  /** Null when no role is in the rate. */
  atLeastPercent: number | null;
  /** Reached a screen, but nothing shows the user applied. */
  leftOutWithNoAppliedDate: number;
  tooFewToJudge: boolean;
}

export interface PipelineNumbers {
  rolesByStage: Record<string, number>;
  responseRate: ResponseRate & { measures: string };
  appliedInLast4Weeks: ResponseRate & { from: string; to: string };
  appliedIn4WeeksBefore: ResponseRate & { from: string; to: string };
  noUpdateFor14DaysExcludingOffers: Record<string, number>;
  notRecorded: string[];
}

/** Moves a YYYY-MM-DD day. Works in UTC, so a clock change can't skip or repeat one. */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Both dates on a role are free text in the API. */
function savedDay(value: string | null): string | undefined {
  return /^\d{4}-\d{2}-\d{2}/.exec(value ?? '')?.[0];
}

/** Moving a card to Applied sets no date, so a role without one falls back to the day it was added. */
function appliedDay(role: PipelineRoleRow): string {
  return savedDay(role.dateApplied) ?? pacificDay(new Date(role.createdAt));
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
  const reachedScreen = (role: PipelineRoleRow) =>
    SCREEN_OR_LATER.has(role.status) || interviewed.has(role.id) || savedDay(role.interviewDate) !== undefined;
  // A Saved role archived only for being quiet was never applied to.
  const pastSaved = roles.filter(
    (role) =>
      KNOWN_STAGES.has(role.status) &&
      role.status !== 'saved' &&
      !(role.status === 'ghosted' && role.autoArchivedFrom === 'saved'),
  );
  // A role made from a recruiter's email starts at a later stage with no applied date. Counting it as
  // an application that got a response would push the rate above the true one.
  const notKnownApplied = (role: PipelineRoleRow) => reachedScreen(role) && !savedDay(role.dateApplied);

  const rate = (group: PipelineRoleRow[]): ResponseRate => {
    const inRate = group.filter((role) => !notKnownApplied(role));
    const reached = inRate.filter(reachedScreen).length;
    return {
      rolesInRate: inRate.length,
      reachedScreenOrLater: reached,
      atLeastPercent: inRate.length > 0 ? Math.floor((reached * 100) / inRate.length) : null,
      leftOutWithNoAppliedDate: group.length - inRate.length,
      tooFewToJudge: inRate.length < MIN_TO_JUDGE,
    };
  };
  const period = (from: string, to: string) => ({
    from,
    to,
    ...rate(pastSaved.filter((role) => appliedDay(role) >= from && appliedDay(role) <= to)),
  });

  const today = pacificDay(now);
  const recentFrom = addDays(today, 1 - PERIOD_DAYS);
  const quietSince = addDays(today, -INACTIVE_DAYS);
  return {
    rolesByStage: countByStage(roles),
    responseRate: {
      measures:
        'Applied roles that reached, or have scheduled, a recruiter screen, interview or offer. It is a minimum, because a role closed after only a screen does not count as reached. leftOutWithNoAppliedDate counts roles that reached a screen with no applied date: they are not in the rate, since a recruiter may have made contact first. So rolesInRate is not every role applied to, and it can include a closed role the user never applied to. The Activity page counts any inbound message as a response, so its rate can differ.',
      ...rate(pastSaved),
    },
    appliedInLast4Weeks: period(recentFrom, today),
    appliedIn4WeeksBefore: period(addDays(recentFrom, -PERIOD_DAYS), addDays(recentFrom, -1)),
    // The brief's own rule for an inactive role. They can differ only in the 14 days after the March
    // clock change, when the brief is a day late.
    noUpdateFor14DaysExcludingOffers: countByStage(
      roles.filter(
        (role) => ACTIVE_STATUSES.has(role.status) && pacificDay(new Date(role.updatedAt)) <= quietSince,
      ),
    ),
    notRecorded: [
      'how each application was made, such as cold, referral or recruiter',
      'the earlier stages a role went through',
    ],
  };
}
