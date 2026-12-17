/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TodayPage from './TodayPage';
import { useJobSearchStore } from '../store/useJobSearchStore';
import type { Application } from '../types/application';
import type { Contact } from '../types/contact';

// "I followed up" through the real Today card and the real store: a save that
// fails must bring the card back with the failure shown, and the retry must
// log the follow-up once. Invented identities.

jest.mock('../components/DailyBriefingPanel', () => () => null);
jest.mock('../components/AutomationDashboardPanel', () => () => null);
jest.mock('../components/GoalsProgressPanel', () => () => null);

jest.mock('../api/persistence', () => ({
  isDemoMode: () => false,
  getPersistenceMode: () => 'api',
  getApiBaseUrl: () => '/api',
}));

const mockApiRequest = jest.fn();
jest.mock('../api/http', () => ({
  ...jest.requireActual('../api/http'),
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
}));

const screening: Application = {
  id: 'app-1',
  company: 'Acme Bank',
  roleTitle: 'Engineer',
  jobUrl: '',
  workLocationType: 'remote',
  location: '',
  salaryMin: null,
  salaryMax: null,
  dateApplied: null,
  status: 'recruiter_screen',
  notes: '',
  interviewDate: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

// Last heard from long ago, so the nudge shows on any run date.
const recruiter: Contact = {
  id: 'c-1',
  applicationId: 'app-1',
  name: 'Lena Ortiz',
  email: 'lena.ortiz@talent-c.example',
  linkedIn: '',
  company: 'Talent C',
  source: 'email',
  lastContactDate: '2026-01-05',
  messageNotes: '',
  nextAction: '',
  createdAt: '',
  updatedAt: '',
};

const posts = () =>
  mockApiRequest.mock.calls.filter(([url, init]) => url === '/communications' && (init as RequestInit)?.method === 'POST');

// Writes succeed unless a test says otherwise; reads (goals, settings) are
// unavailable, so Today falls back to its defaults.
const writesOnly = (_url: string, init?: RequestInit) =>
  init?.method && init.method !== 'GET' ? Promise.resolve({}) : Promise.reject(new Error('not in this test'));

beforeEach(() => {
  mockApiRequest.mockReset();
  mockApiRequest.mockImplementation(writesOnly);
  useJobSearchStore.setState({
    applications: [screening],
    contacts: [recruiter],
    interviews: [],
    error: null,
    refreshData: jest.fn().mockResolvedValue(undefined),
  });
});

it('a failed "I followed up" brings the card back with the failure, and the retry logs it once', async () => {
  render(
    <MemoryRouter>
      <TodayPage />
    </MemoryRouter>,
  );
  await screen.findByText('Ping recruiter: Acme Bank');

  mockApiRequest.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'I followed up' }));
  });
  expect(await screen.findByText('Ping recruiter: Acme Bank')).toBeTruthy();
  expect(useJobSearchStore.getState().error).toBe('Couldn\'t save "I followed up". Click it again to retry.');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'I followed up' }));
  });
  expect(screen.queryByText('Ping recruiter: Acme Bank')).toBeNull();
  expect(posts()).toHaveLength(2);
  expect(useJobSearchStore.getState().contacts[0].followedUpAt).toBeTruthy();
  expect(useJobSearchStore.getState().error).toBeNull();
});
