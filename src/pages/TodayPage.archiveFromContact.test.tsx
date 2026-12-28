/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TodayPage from './TodayPage';
import { useJobSearchStore } from '../store/useJobSearchStore';
import type { Application, PipelineStatus } from '../types/application';
import type { Contact } from '../types/contact';

// Closing out a dead application from its "Contact next actions" card, through
// the real page and the real store. Invented identities.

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

function application(id: string, company: string, status: PipelineStatus): Application {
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
    status,
    notes: '',
    interviewDate: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

function contact(id: string, name: string, applicationId: string | null): Contact {
  return {
    id,
    applicationId,
    name,
    email: `${id}@example.test`,
    linkedIn: '',
    company: '',
    source: 'email',
    lastContactDate: null,
    messageNotes: '',
    nextAction: `Wait for ${name} to reply`,
    createdAt: '',
    updatedAt: '',
  };
}

const isWrite = (init?: RequestInit) => Boolean(init?.method && init.method !== 'GET');
const writes = () =>
  mockApiRequest.mock.calls
    .filter(([, init]) => isWrite(init as RequestInit))
    .map(([url, init]) => [url, (init as RequestInit).method, JSON.parse((init as RequestInit).body as string)]);
// Reads (goals, settings) are unavailable, so Today falls back to its defaults.
const respond = (write: () => Promise<unknown>) => (_url: string, init?: RequestInit) =>
  isWrite(init) ? write() : Promise.reject(new Error('not in this test'));

beforeEach(() => {
  localStorage.clear();
  mockApiRequest.mockReset();
  mockApiRequest.mockImplementation(respond(() => Promise.resolve({})));
});

async function renderPage(applications: Application[], contacts: Contact[]) {
  useJobSearchStore.setState({ applications, contacts, interviews: [], error: null });
  await act(async () => {
    render(
      <MemoryRouter>
        <TodayPage />
      </MemoryRouter>,
    );
  });
}

const section = () =>
  within(screen.getByRole('heading', { name: /Contact next actions/ }).closest('section')!);
const click = (name: string) =>
  act(async () => {
    fireEvent.click(section().getByRole('button', { name }));
  });
const statusOf = (id: string) =>
  useJobSearchStore.getState().applications.find((a) => a.id === id)?.status;

describe('Contact next actions: archive a dead application', () => {
  it('archives the application and clears every card on it, leaving the others', async () => {
    await renderPage(
      [application('app-1', 'Acme Bank', 'interviewing'), application('app-2', 'Borealis', 'applied')],
      [contact('c-1', 'Lena Ortiz', 'app-1'), contact('c-2', 'Sam Reed', 'app-1'), contact('c-3', 'Ivy Cole', 'app-2')],
    );
    expect(section().getByText('Contact next actions (3)')).not.toBeNull();

    await act(async () => {
      fireEvent.click(section().getAllByRole('button', { name: 'Archive Acme Bank — Engineer' })[0]);
    });

    expect(writes()).toEqual([['/applications/app-1', 'PUT', { status: 'ghosted', archivedByYou: true }]]);
    expect(section().getByText('Contact next actions (1)')).not.toBeNull();
    expect(section().queryByText('Lena Ortiz')).toBeNull();
    expect(section().queryByText('Sam Reed')).toBeNull();
    expect(section().getByText('Ivy Cole')).not.toBeNull();
    expect(statusOf('app-2')).toBe('applied');
  });

  it('Undo puts the application back at the stage it was in', async () => {
    await renderPage([application('app-1', 'Acme Bank', 'interviewing')], [contact('c-1', 'Lena Ortiz', 'app-1')]);
    await click('Archive Acme Bank — Engineer');
    expect(section().getByRole('status').textContent).toContain('Archived Acme Bank — Engineer.');

    await click('Undo');

    expect(statusOf('app-1')).toBe('interviewing');
    expect(writes()[1]).toEqual(['/applications/app-1', 'PUT', { status: 'interviewing', undo: true }]);
    expect(section().getByText('Lena Ortiz')).not.toBeNull();
    expect(section().queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('brings the card back, with no Undo, when the save fails', async () => {
    mockApiRequest.mockImplementation(respond(() => Promise.reject(new Error('down'))));
    await renderPage([application('app-1', 'Acme Bank', 'applied')], [contact('c-1', 'Lena Ortiz', 'app-1')]);
    await click('Archive Acme Bank — Engineer');

    expect(statusOf('app-1')).toBe('applied');
    expect(section().getByText('Lena Ortiz')).not.toBeNull();
    expect(section().queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it.each(['rejected', 'ghosted'] as const)('hides cards for an application already %s', async (status) => {
    await renderPage([application('app-1', 'Acme Bank', status)], [contact('c-1', 'Lena Ortiz', 'app-1')]);
    expect(section().getByText('Contact next actions (0)')).not.toBeNull();
    expect(section().queryByText('Lena Ortiz')).toBeNull();
  });

  it('keeps a contact with no application, without an Archive button', async () => {
    await renderPage([], [contact('c-1', 'Lena Ortiz', null)]);
    expect(section().getByText('Lena Ortiz')).not.toBeNull();
    expect(section().queryByRole('button')).toBeNull();
  });
});
