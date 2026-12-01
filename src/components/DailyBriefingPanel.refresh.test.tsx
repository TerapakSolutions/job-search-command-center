/** @jest-environment jsdom */
// Uses the REAL zustand store (not a selector stub) so a store update
// re-renders the panel exactly as it does in the app.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DailyBriefingPanel from './DailyBriefingPanel';
import { useJobSearchStore } from '../store/useJobSearchStore';
import type { Application } from '../types/application';
import type { DailyBriefing } from '../types/dailyBriefing';
import {
  fetchBriefingHistory,
  fetchLatestBriefing,
  generateBriefing,
} from '../api/dailyBriefingsClient';
import { fetchJobSearchGoals } from '../api/activityClient';

jest.mock('../api/dailyBriefingsClient', () => ({
  fetchLatestBriefing: jest.fn(),
  fetchBriefingHistory: jest.fn(),
  generateBriefing: jest.fn(),
}));
jest.mock('../api/activityClient', () => ({
  fetchJobSearchGoals: jest.fn(),
}));
jest.mock('../api/jobSearchClient');
jest.mock('../api/persistence', () => ({
  isDemoMode: () => false,
  getPersistenceMode: () => 'api',
}));

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function minutesFromNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function application(id: string, updatedAt: string): Application {
  return {
    id,
    company: 'Example Co',
    roleTitle: 'Engineer',
    jobUrl: '',
    workLocationType: 'remote',
    location: '',
    salaryMin: null,
    salaryMax: null,
    dateApplied: todayKey(),
    status: 'applied',
    notes: '',
    interviewDate: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

function apps(count: number, updatedAt: string): Application[] {
  return Array.from({ length: count }, (_, i) => application(`app-${i}`, updatedAt));
}

function briefing(aiSummary: string, updatedAt: string): DailyBriefing {
  return {
    id: 'brief-1',
    userId: 'user-1',
    briefingDate: todayKey(),
    aiSummary,
    data: {
      windowStart: minutesFromNow(-24 * 60),
      windowEnd: updatedAt,
      briefingDate: todayKey(),
      pipelineStats: {
        total: 0,
        byStatus: {},
        active: 0,
        offers: 0,
        rejected: 0,
        ghosted: 0,
      },
      newRecruiterEmails: [],
      applicationsSubmitted: [],
      interviewInvitations: [],
      upcomingInterviews: [],
      followUpNeeded: [],
      inactiveApplications: [],
      recruiterResponsesOvernight: [],
      newOpportunities: [],
      recommendations: [],
      changesSincePrevious: [],
    },
    status: 'completed',
    emailSentAt: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

// Settle pending promises/effects so a runaway regenerate loop would show up.
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const OLD = minutesFromNow(-60);
const BRIEF_AT = minutesFromNow(-30);

beforeEach(() => {
  jest.clearAllMocks();
  // Drop any unconsumed mockResolvedValueOnce from a previous test.
  (generateBriefing as jest.Mock).mockReset();
  useJobSearchStore.setState({
    applications: apps(3, OLD),
    error: null,
    apiUnreachable: false,
    refreshData: jest.fn().mockResolvedValue(undefined),
  });
  (fetchLatestBriefing as jest.Mock).mockResolvedValue(
    briefing('You applied to 3 jobs today.', BRIEF_AT),
  );
  (fetchBriefingHistory as jest.Mock).mockResolvedValue([]);
  (fetchJobSearchGoals as jest.Mock).mockResolvedValue({
    dailyGoal: 10,
    weeklyGoal: 20,
    monthlyGoal: 40,
  });
  (generateBriefing as jest.Mock).mockResolvedValue(
    briefing('You applied to 5 jobs today.', minutesFromNow(1)),
  );
});

describe('DailyBriefingPanel — "Refresh brief" reloads applications', () => {
  it('updates Goal progress to match the regenerated brief after one click', async () => {
    const refreshData = jest.fn(async () => {
      useJobSearchStore.setState({ applications: apps(5, OLD) });
    });
    useJobSearchStore.setState({ refreshData });
    const { container } = render(<DailyBriefingPanel />);
    await waitFor(() => expect(container.textContent).toContain('Today: 3/10'));

    fireEvent.click(screen.getByRole('button', { name: /Refresh brief/ }));

    expect(await screen.findByText('You applied to 5 jobs today.')).toBeTruthy();
    await waitFor(() => expect(container.textContent).toContain('Today: 5/10'));
    expect(refreshData).toHaveBeenCalledTimes(1);
    expect(generateBriefing).toHaveBeenCalledTimes(1);
  });

  it('shows a reload error without hiding the regenerated brief', async () => {
    // The real refreshData never rejects: it records the failure on the store.
    useJobSearchStore.setState({
      refreshData: jest.fn(async () => {
        useJobSearchStore.setState({
          error: 'Could not refresh data from the API.',
          apiUnreachable: true,
        });
      }),
    });
    render(<DailyBriefingPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Refresh brief/ }));

    expect(await screen.findByText('You applied to 5 jobs today.')).toBeTruthy();
    expect(await screen.findByText(/Could not refresh data from the API\./)).toBeTruthy();
  });

  it('still reloads applications when regenerating the brief fails', async () => {
    const refreshData = jest.fn().mockResolvedValue(undefined);
    useJobSearchStore.setState({ refreshData });
    (generateBriefing as jest.Mock).mockRejectedValue(new Error('Generation failed'));
    render(<DailyBriefingPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Refresh brief/ }));

    expect(await screen.findByText('Generation failed')).toBeTruthy();
    expect(refreshData).toHaveBeenCalledTimes(1);
    expect(screen.getByText('You applied to 3 jobs today.')).toBeTruthy();
  });

  it('a failed manual refresh that reloads NEWER applications never triggers a second AI call', async () => {
    // Every application starts older than the brief, so the automatic rewrite has not fired. The reload
    // then brings in an application updated after the brief; the manual refresh must count as this
    // visit's one rewrite, or the effect would fire a second generateBriefing once generating ends.
    const refreshData = jest.fn(async () => {
      useJobSearchStore.setState({ applications: [...apps(3, OLD), application('newer', minutesFromNow(5))] });
    });
    useJobSearchStore.setState({ refreshData });
    (generateBriefing as jest.Mock).mockRejectedValue(new Error('Generation failed'));
    render(<DailyBriefingPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Refresh brief/ }));

    expect(await screen.findByText('Generation failed')).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(generateBriefing).toHaveBeenCalledTimes(1);
  });
});

describe('DailyBriefingPanel — auto-rewrite never loops', () => {
  it('does not loop when the rewrite comes back older than the change (clock skew)', async () => {
    useJobSearchStore.setState({ applications: apps(4, minutesFromNow(10)) });
    // Server clock behind the browser's: the rewritten brief is still "older".
    (generateBriefing as jest.Mock).mockResolvedValue(
      briefing('Skewed rewrite.', minutesFromNow(5)),
    );
    render(<DailyBriefingPanel />);

    expect(await screen.findByText('Skewed rewrite.')).toBeTruthy();
    await settle();
    expect(generateBriefing).toHaveBeenCalledTimes(1);
  });

  it('does not loop when the rewrite fails', async () => {
    useJobSearchStore.setState({ applications: apps(4, minutesFromNow(10)) });
    (generateBriefing as jest.Mock).mockRejectedValue(new Error('Generation failed'));
    render(<DailyBriefingPanel />);

    expect(await screen.findByText('Generation failed')).toBeTruthy();
    await settle();
    expect(generateBriefing).toHaveBeenCalledTimes(1);
  });
});
