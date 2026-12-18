/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import DailyBriefingPanel from './DailyBriefingPanel';
import { fetchBriefingHistory, fetchLatestBriefing } from '../api/dailyBriefingsClient';
import type { DailyBriefing } from '../types/dailyBriefing';

jest.mock('../api/dailyBriefingsClient', () => ({
  fetchLatestBriefing: jest.fn(),
  fetchBriefingHistory: jest.fn(),
  generateBriefing: jest.fn(),
}));
jest.mock('../api/activityClient', () => ({ fetchJobSearchGoals: jest.fn().mockResolvedValue(null) }));
jest.mock('../api/persistence', () => ({ isDemoMode: () => false }));
jest.mock('../store/useJobSearchStore', () => ({
  useJobSearchStore: (selector: (s: { applications: unknown[] }) => unknown) => selector({ applications: [] }),
}));
jest.mock('./BriefingChat', () => ({
  __esModule: true,
  default: ({ briefing }: { briefing: DailyBriefing }) => <div>chat for {briefing.id}</div>,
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
  expect(await screen.findByText('chat for today')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Past briefings/ }));
  fireEvent.click(screen.getByRole('button', { name: /summary of old/ }));
  expect(screen.queryByText(/^chat for/)).toBeNull();
});
