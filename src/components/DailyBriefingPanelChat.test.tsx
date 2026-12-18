/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DailyBriefingPanel from './DailyBriefingPanel';
import { fetchBriefingHistory, fetchLatestBriefing, generateBriefing } from '../api/dailyBriefingsClient';
import type { DailyBriefing } from '../types/dailyBriefing';

jest.mock('../api/dailyBriefingsClient', () => ({
  fetchLatestBriefing: jest.fn(),
  fetchBriefingHistory: jest.fn(),
  generateBriefing: jest.fn(),
}));
jest.mock('../api/activityClient', () => ({ fetchJobSearchGoals: jest.fn().mockResolvedValue(null) }));
jest.mock('../api/persistence', () => ({ isDemoMode: () => false }));
jest.mock('../store/useJobSearchStore', () => {
  const state = { applications: [], refreshData: async () => {}, error: null };
  return {
    useJobSearchStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
jest.mock('./BriefingChat', () => ({
  __esModule: true,
  // Remembers the brief it first mounted with, as the real one remembers its conversation.
  default: function MockChat({ briefing }: { briefing: DailyBriefing }) {
    const [startedOn] = useState(briefing.id);
    return <div>chat for {briefing.id}, conversation from {startedOn}</div>;
  },
}));

const brief = (id: string, briefingDate: string) =>
  ({
    id,
    briefingDate,
    aiSummary: `summary of ${id}`,
    data: { recommendations: [], newRecruiterEmails: [], applicationsSubmitted: [], upcomingInterviews: [], followUpNeeded: [], changesSincePrevious: [] },
    updatedAt: `${briefingDate}T14:00:00.000Z`,
  }) as unknown as DailyBriefing;

it('offers chat on the latest brief only', async () => {
  const today = brief('today', '2026-12-18');
  const old = brief('old', '2026-12-17');
  (fetchLatestBriefing as jest.Mock).mockResolvedValue(today);
  (fetchBriefingHistory as jest.Mock).mockResolvedValue([today, old]);
  render(<DailyBriefingPanel />);
  expect(await screen.findByText(/^chat for today/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Past briefings/ }));
  fireEvent.click(screen.getByRole('button', { name: /summary of old/ }));
  expect(screen.queryByText(/^chat for/)).toBeNull();
});

it("starts a fresh conversation when a new day's brief arrives", async () => {
  const yesterday = brief('yesterday', '2026-12-17');
  const today = brief('today', '2026-12-18');
  (fetchLatestBriefing as jest.Mock).mockResolvedValue(yesterday);
  (fetchBriefingHistory as jest.Mock).mockResolvedValueOnce([yesterday]).mockResolvedValue([today, yesterday]);
  (generateBriefing as jest.Mock).mockResolvedValue(today);
  render(<DailyBriefingPanel />);
  await screen.findByText('chat for yesterday, conversation from yesterday');

  fireEvent.click(screen.getByRole('button', { name: /Refresh brief/ }));
  await waitFor(() => expect(screen.getByText('chat for today, conversation from today')).toBeInTheDocument());
});
