/** @jest-environment node */
import { buildChatContext, parseChatRequest, type ChatInterviewRow, type ChatRoleRow } from './briefingChat.js';
import type { BriefingGoalProgress, DailyBriefingRecord } from './briefingTypes.js';
import { parseBriefingData } from './briefingTypes.js';

// Invented people and companies throughout.
const NOW = new Date('2026-12-18T20:00:00Z'); // Friday 12:00 PST

const GOALS: BriefingGoalProgress = {
  applicationsToday: 1,
  applicationsThisWeek: 4,
  applicationsThisMonth: 9,
  currentStreak: 2,
  longestStreak: 5,
  dailyGoal: 3,
  weeklyGoal: 15,
  monthlyGoal: 60,
  dailyMet: false,
  weeklyMet: false,
  monthlyMet: false,
  goalMessages: ['Two to go today'],
  goalsSetByUser: true,
};

function brief(goalProgress: BriefingGoalProgress = GOALS): DailyBriefingRecord {
  return {
    id: 'brief-1',
    userId: 'u-1',
    briefingDate: '2026-12-18',
    aiSummary: 'Prepare for the Quillmark interview.',
    data: {
      ...parseBriefingData('not json'),
      goalProgress,
      newRecruiterEmails: [
        { id: 'e-1', subject: 'SECRET-SUBJECT', fromEmail: 'secret-sender@example.test', receivedAt: NOW.toISOString(), source: 'inbound_email' },
      ],
    },
    status: 'completed',
    emailSentAt: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

const role = (over: Partial<ChatRoleRow> = {}): ChatRoleRow => ({
  id: 'a-1',
  company: 'Quillmark',
  roleTitle: 'Platform Engineer',
  status: 'interviewing',
  dateApplied: '2026-12-01',
  interviewDate: null,
  createdAt: '2026-12-01T18:00:00.000Z',
  updatedAt: '2026-12-10T18:00:00.000Z',
  ...over,
});
const interview = (over: Partial<ChatInterviewRow> = {}): ChatInterviewRow => ({
  applicationId: 'a-1',
  scheduledAt: '2026-12-21T18:30:00.000Z',
  type: 'video',
  ...over,
});
const build = (roles: ChatRoleRow[], interviews: ChatInterviewRow[], goals?: BriefingGoalProgress) =>
  buildChatContext({ briefing: brief(goals), roles, interviews, now: NOW });

describe('buildChatContext', () => {
  it('carries the brief, the goal numbers and the active roles', () => {
    const ctx = build([role()], []);
    expect(ctx.brief).toEqual({ date: '2026-12-18', text: 'Prepare for the Quillmark interview.' });
    expect(ctx.goalProgress).toMatchObject({ applicationsToday: 1, dailyGoal: 3, currentStreak: 2 });
    expect(ctx.activeRoles).toEqual([
      { company: 'Quillmark', role: 'Platform Engineer', status: 'interviewing', lastActivity: '2026-12-10' },
    ]);
    expect(String(ctx.now)).toContain('Friday, December 18, 2026');
  });

  it('leaves out rejected and ghosted roles', () => {
    const ctx = build([role({ id: 'x', status: 'rejected' }), role({ id: 'y', status: 'ghosted' })], []);
    expect(ctx.activeRoles).toEqual([]);
  });

  it('lists interviews still ahead, soonest first, in Pacific time; one earlier today is gone', () => {
    const ctx = build(
      [role(), role({ id: 'a-2', company: 'Fernhollow', roleTitle: 'SRE' })],
      [
        interview({ scheduledAt: '2027-01-20T18:00:00.000Z' }), // beyond the brief's 14-day window
        interview({ applicationId: 'a-2', scheduledAt: '2026-12-21T18:30:00.000Z', type: 'phone' }),
        interview({ scheduledAt: '2026-12-18T17:00:00.000Z' }), // 9:00 this morning
      ],
    );
    expect(ctx.upcomingInterviews).toEqual([
      { company: 'Fernhollow', role: 'SRE', type: 'phone', when: 'Mon, Dec 21, 2026, 10:30 AM Pacific' },
      { company: 'Quillmark', role: 'Platform Engineer', type: 'video', when: 'Wed, Jan 20, 2027, 10:00 AM Pacific' },
    ]);
  });

  it('includes a role\'s interview date when no interview is scheduled for it', () => {
    const ctx = build([role({ interviewDate: '2026-12-22' }), role({ id: 'old', interviewDate: '2026-12-01' })], []);
    expect(ctx.upcomingInterviews).toEqual([
      { company: 'Quillmark', role: 'Platform Engineer', type: 'unknown', when: '2026-12-22 (no time set)' },
    ]);
  });

  // The email automation copies an interview's UTC date onto the role, so a role normally has both.
  it.each([
    ['this morning', '2026-12-18T17:00:00.000Z'],
    ['yesterday at 5 PM Pacific, which is today in UTC', '2026-12-18T01:00:00.000Z'],
  ])('does not bring back an interview that happened %s through the date on its role', (_name, scheduledAt) => {
    const ctx = build(
      [role({ interviewDate: '2026-12-18' }), role({ id: 'a-2', company: 'Fernhollow', interviewDate: '2026-12-21' })],
      [interview({ scheduledAt }), interview({ applicationId: 'a-2' })],
    );
    expect(ctx.upcomingInterviews).toEqual([
      { company: 'Fernhollow', role: 'Platform Engineer', type: 'video', when: 'Mon, Dec 21, 2026, 10:30 AM Pacific' },
    ]);
  });

  it('still shows a second-round date typed on a role whose first interview is over', () => {
    const ctx = build([role({ interviewDate: '2026-12-29' })], [interview({ scheduledAt: '2026-12-15T18:00:00.000Z' })]);
    expect(ctx.upcomingInterviews).toEqual([
      { company: 'Quillmark', role: 'Platform Engineer', type: 'unknown', when: '2026-12-29 (no time set)' },
    ]);
  });

  it.each(['rejected', 'ghosted'])('leaves out an interview for a %s role', (status) => {
    expect(build([role({ status })], [interview()]).upcomingInterviews).toEqual([]);
  });

  it('keeps the day of an interview saved without a time, today included, in date order', () => {
    const ctx = build(
      [role(), role({ id: 'a-2', company: 'Fernhollow' }), role({ id: 'a-3', company: 'Saltmere', interviewDate: '2026-12-18' })],
      [interview({ scheduledAt: '2026-12-22' }), interview({ applicationId: 'a-2' }), interview({ scheduledAt: '2026-12-17' })],
    );
    expect((ctx.upcomingInterviews as Array<{ company: string; when: string }>).map((i) => `${i.company}: ${i.when}`)).toEqual([
      'Saltmere: 2026-12-18 (no time set)',
      'Fernhollow: Mon, Dec 21, 2026, 10:30 AM Pacific',
      'Quillmark: 2026-12-22 (no time set)',
    ]);
  });

  it('lists a timed interview before one with no time on the same day', () => {
    const ctx = build(
      [role(), role({ id: 'a-2', company: 'Fernhollow' })],
      [interview({ scheduledAt: '2026-12-21' }), interview({ applicationId: 'a-2' })],
    );
    expect((ctx.upcomingInterviews as Array<{ company: string }>).map((i) => i.company)).toEqual(['Fernhollow', 'Quillmark']);
  });

  it('keeps an interview record saved as today with no time', () => {
    expect(build([role()], [interview({ scheduledAt: '2026-12-18' })]).upcomingInterviews).toEqual([
      { company: 'Quillmark', role: 'Platform Engineer', type: 'video', when: '2026-12-18 (no time set)' },
    ]);
  });

  it('treats an offer as an active role', () => {
    const ctx = build([role({ status: 'offer' })], [interview()]);
    expect(ctx.activeRoles).toHaveLength(1);
    expect(ctx.upcomingInterviews).toHaveLength(1);
  });

  it('works out the pipeline numbers from every role, closed ones included', () => {
    const closed = Array.from({ length: 10 }, (_, i) => role({ id: `x${i}`, status: 'rejected' }));
    const ctx = build([role(), ...closed], [interview({ applicationId: 'x0', scheduledAt: '2026-12-05T18:00:00.000Z' })]);
    expect(ctx.activeRoles).toHaveLength(1);
    expect(ctx.pipelineNumbers).toMatchObject({
      rolesByStage: { interviewing: 1, rejected: 10 },
      responseRate: { rolesInRate: 11, reachedScreenOrLater: 2, atLeastPercent: 18, tooFewToJudge: false },
    });
  });

  it('lists at most 20 interviews, and the most recently active roles first', () => {
    const ctx = build(
      [role({ id: 'old', company: 'Old', updatedAt: '2026-11-01T18:00:00.000Z' }), role()],
      Array.from({ length: 25 }, () => interview()),
    );
    expect(ctx.upcomingInterviews).toHaveLength(20);
    expect((ctx.activeRoles as Array<{ company: string }>).map((r) => r.company)).toEqual(['Quillmark', 'Old']);
  });

  it('shortens every free-text field, so one saved value cannot make a call expensive', () => {
    const sizeWith = (text: string) =>
      JSON.stringify(build([role({ company: text, roleTitle: text, status: text })], [interview({ type: text })])).length;
    expect(sizeWith('x'.repeat(100_000))).toBe(sizeWith('x'.repeat(80)));
  });

  it('drops targets the user never chose', () => {
    const ctx = build([role()], [], { ...GOALS, goalsSetByUser: false });
    expect(ctx.goalProgress).toMatchObject({ applicationsToday: 1 });
    expect(JSON.stringify(ctx.goalProgress)).not.toMatch(/dailyGoal|weeklyGoal|monthlyGoal|Met/);
  });

  it('sends no email subjects or senders from the brief data', () => {
    const text = JSON.stringify(build([role()], [interview()]));
    expect(text).toContain('Quillmark'); // CONTROL: the context really was built
    expect(text).not.toContain('SECRET-SUBJECT');
    expect(text).not.toContain('secret-sender');
  });

  it('caps a huge pipeline and says how many roles were left out', () => {
    const many = Array.from({ length: 130 }, (_, i) => role({ id: `r${i}`, company: 'C'.repeat(500) }));
    const ctx = build(many, []);
    expect((ctx.activeRoles as unknown[]).length).toBe(100);
    expect(ctx.activeRolesNotShown).toBe(30);
    expect(JSON.stringify(ctx).length).toBeLessThan(30_000);
  });
});

describe('parseChatRequest', () => {
  const turn = (n: number) => ({ question: `q${n}`, answer: `a${n}` });

  it('accepts a question with no history', () => {
    expect(parseChatRequest({ question: '  What next?  ' })).toEqual({ question: 'What next?', history: [] });
  });

  it('keeps the last 6 turns', () => {
    const parsed = parseChatRequest({ question: 'q', history: [1, 2, 3, 4, 5, 6, 7, 8].map(turn) });
    expect(parsed?.history).toEqual([3, 4, 5, 6, 7, 8].map(turn));
  });

  it('shortens long past answers, so the client cannot set the prompt size', () => {
    const parsed = parseChatRequest({ question: 'q', history: [{ question: 'q', answer: 'x'.repeat(50_000) }] });
    expect(parsed?.history[0].answer).toHaveLength(2000);
  });

  it.each([
    ['no body', undefined],
    ['no question', {}],
    ['a blank question', { question: '   ' }],
    ['a question that is not text', { question: 5 }],
    ['a question over 500 characters', { question: 'x'.repeat(501) }],
    ['history that is not a list', { question: 'q', history: 'hi' }],
    ['a malformed turn', { question: 'q', history: [{ question: 'q' }] }],
    ['a past question over 500 characters', { question: 'q', history: [{ question: 'x'.repeat(501), answer: 'a' }] }],
  ])('rejects %s', (_name, body) => {
    expect(parseChatRequest(body)).toBeNull();
  });
});
