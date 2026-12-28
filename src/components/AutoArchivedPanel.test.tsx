/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import AutoArchivedPanel from './AutoArchivedPanel';
import { computeLocalActivityMetrics } from '../lib/activityMetrics';
import { useJobSearchStore } from '../store/useJobSearchStore';
import { DEFAULT_JOB_SEARCH_GOALS } from '../types/activity';
import type { Application } from '../types/application';
import type { Contact } from '../types/contact';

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

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

function application(id: string, company: string, overrides: Partial<Application> = {}): Application {
  return {
    id,
    company,
    roleTitle: 'Engineer',
    jobUrl: '',
    workLocationType: 'remote',
    location: '',
    salaryMin: null,
    salaryMax: null,
    dateApplied: null,
    status: 'ghosted',
    notes: '',
    interviewDate: null,
    autoArchivedAt: daysAgo(1),
    autoArchivedFrom: 'applied',
    createdAt: daysAgo(90),
    updatedAt: daysAgo(1),
    ...overrides,
  };
}

const show = (applications: Application[]) => {
  useJobSearchStore.setState({ applications, contacts: [], interviews: [], error: null });
  render(<AutoArchivedPanel />);
};

beforeEach(() => {
  mockApiRequest.mockReset();
  mockApiRequest.mockResolvedValue({});
});

it('lists only roles auto-archived in the last 7 days, and restores one', async () => {
  show([
    application('a-1', 'Acme Bank'),
    application('a-2', 'Borealis', { autoArchivedAt: daysAgo(8) }),
    application('a-3', 'Cinder Labs', { autoArchivedAt: null, autoArchivedFrom: null }),
  ]);
  expect(screen.getByText('Auto-archived this week (1)')).not.toBeNull();
  expect(screen.queryByText(/Borealis|Cinder/)).toBeNull();

  await act(async () => void fireEvent.click(screen.getByText('Restore')));
  const [url, init] = mockApiRequest.mock.calls[0] as [string, RequestInit];
  expect([url, JSON.parse(init.body as string)]).toEqual(['/applications/a-1', { status: 'applied', undo: true }]);
  expect(screen.queryByText(/Auto-archived this week/)).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Restored Acme Bank — Engineer.');
  expect(document.activeElement).toBe(screen.getByRole('status'));

  // Archived by hand later in the same session, it must not come back here.
  act(() => useJobSearchStore.getState().moveApplication('a-1', 'ghosted'));
  expect(screen.queryByText(/Auto-archived this week/)).toBeNull();
});

it('shows the real stage when the role moved on before Restore', async () => {
  const listed = application('a-1', 'Acme Bank');
  mockApiRequest.mockResolvedValue({ ...listed, status: 'interviewing', autoArchivedAt: null, autoArchivedFrom: null });
  show([listed]);
  await act(async () => void fireEvent.click(screen.getByText('Restore')));
  expect(useJobSearchStore.getState().applications[0].status).toBe('interviewing');
});

it('brings the role back to the list when the restore is not saved', async () => {
  mockApiRequest.mockRejectedValue(new Error('down'));
  show([application('a-1', 'Acme Bank')]);
  await act(async () => void fireEvent.click(screen.getByText('Restore')));
  expect(screen.getByText('Auto-archived this week (1)')).not.toBeNull();
});

it('logging a reply shows the role reopened, as the server does', async () => {
  show([application('a-1', 'Acme Bank')]);
  const contact = { id: 'c-1', applicationId: 'a-1', name: 'Lena Ortiz', lastContactDate: null };
  await act(async () => {
    useJobSearchStore.setState({ contacts: [contact as unknown as Contact] });
    useJobSearchStore.getState().logReply('c-1');
  });
  expect(useJobSearchStore.getState().applications[0]).toMatchObject({ status: 'applied', autoArchivedFrom: null });
});

it('a Saved role archived for being quiet is not counted as an application', () => {
  const count = (app: Application) =>
    computeLocalActivityMetrics([app], DEFAULT_JOB_SEARCH_GOALS).applicationsToday;
  const today = { createdAt: new Date().toISOString() };
  expect(count(application('a-1', 'Acme Bank', { ...today, autoArchivedFrom: 'saved' }))).toBe(0);
  expect(count(application('a-1', 'Acme Bank', { ...today, autoArchivedFrom: 'applied' }))).toBe(1);
});
