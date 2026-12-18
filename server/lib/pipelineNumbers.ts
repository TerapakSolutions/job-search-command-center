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

// stub
export function pipelineNumbers(
  roles: PipelineRoleRow[],
  interviews: Array<{ applicationId: string }>,
  now: Date,
): PipelineNumbers {
  void [roles, interviews, now];
  const none = { applied: -1, reachedScreenOrLater: -1, atLeastPercent: -1, tooFewToJudge: false };
  return {
    rolesByStage: {},
    responseRate: { ...none, measures: '' },
    appliedInLast4Weeks: { ...none, from: '', to: '' },
    appliedIn4WeeksBefore: { ...none, from: '', to: '' },
    activeRolesWithNoUpdateFor14Days: {},
    notRecorded: [],
  };
}
