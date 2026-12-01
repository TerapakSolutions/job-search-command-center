/** @jest-environment jsdom */
// Control: the page-level "Refresh" reloads the store, and the REAL Daily
// Brief panel's Goal progress follows it. Uses the real zustand store.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TodayPage from './TodayPage';
import { useJobSearchStore } from '../store/useJobSearchStore';
import type { Application } from '../types/application';
import type { DailyBriefing } from '../types/dailyBriefing';
import { fetchLatestBriefing, fetchBriefingHistory } from '../api/dailyBriefingsClient';
import { fetchActivityMetrics, fetchJobSearchGoals } from '../api/activityClient';

jest.mock('../components/AutomationDashboardPanel', () => () => null);
jest.mock('../components/GoalsProgressPanel', () => () => null);
jest.mock('../components/DonationCard', () => () => null);
jest.mock('../api/dailyBriefingsClient', () => ({
  fetchLatestBriefing: jest.fn(),
  fetchBriefingHistory: jest.fn(),
  generateBriefing: jest.fn(),
}));
jest.mock('../api/activityClient', () => ({
  fetchActivityMetrics: jest.fn(),
  fetchJobSearchGoals: jest.fn(),
}));
jest.mock('../api/userSettingsClient', () => ({
  loadFollowUpAfterDays: jest.fn().mockResolvedValue(5),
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

const OLD = new Date(Date.now() - 60 * 60_000).toISOString();
const BRIEF_AT = new Date(Date.now() - 30 * 60_000).toISOString();

function apps(count: number): Application[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `app-${i}`,
    company: 'Example Co',
    roleTitle: 'Engineer',
    jobUrl: '',
    workLocationType: 'remote' as const,
    location: '',
    salaryMin: null,
    salaryMax: null,
    dateApplied: todayKey(),
    status: 'applied' as const,
    notes: '',
    interviewDate: null,
    createdAt: OLD,
    updatedAt: OLD,
  }));
}

function briefing(): DailyBriefing {
  return {
    id: 'brief-1',
    userId: 'user-1',
    briefingDate: todayKey(),
    aiSummary: 'You applied to 3 jobs today.',
    data: {
      windowStart: OLD,
      windowEnd: BRIEF_AT,
      briefingDate: todayKey(),
      pipelineStats: { total: 3, byStatus: {}, active: 3, offers: 0, rejected: 0, ghosted: 0 },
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
    createdAt: BRIEF_AT,
    updatedAt: BRIEF_AT,
  };
}

it('page-level Refresh reloads applications and the brief Goal progress follows', async () => {
  const refreshData = jest.fn(async () => {
    useJobSearchStore.setState({ applications: apps(5) });
  });
  useJobSearchStore.setState({
    applications: apps(3),
    contacts: [],
    interviews: [],
    error: null,
    apiUnreachable: false,
    refreshData,
  });
  (fetchLatestBriefing as jest.Mock).mockResolvedValue(briefing());
  (fetchBriefingHistory as jest.Mock).mockResolvedValue([]);
  (fetchJobSearchGoals as jest.Mock).mockResolvedValue({
    dailyGoal: 10,
    weeklyGoal: 20,
    monthlyGoal: 40,
  });
  (fetchActivityMetrics as jest.Mock).mockRejectedValue(new Error('offline'));

  const { container } = render(
    <MemoryRouter>
      <TodayPage />
    </MemoryRouter>,
  );
  await waitFor(() => expect(container.textContent).toContain('Today: 3/10'));

  fireEvent.click(screen.getByRole('button', { name: /^Refresh$/ }));

  await waitFor(() => expect(container.textContent).toContain('Today: 5/10'));
  expect(refreshData).toHaveBeenCalledTimes(1);
});
