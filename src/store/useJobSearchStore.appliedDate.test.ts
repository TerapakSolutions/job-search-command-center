/** @jest-environment jsdom */
import { useJobSearchStore } from './useJobSearchStore';
import type { Application } from '../types/application';

// API mode: every write goes through apiRequest, captured here.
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

const role = {
  id: 'app-1',
  company: 'Client Co',
  roleTitle: 'Solution Architect',
  status: 'saved',
  dateApplied: null,
} as unknown as Application;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const stored = () => useJobSearchStore.getState().applications[0];

beforeEach(() => {
  mockApiRequest.mockReset();
  useJobSearchStore.setState({ applications: [role], contacts: [], interviews: [], error: null });
});

describe('moving a card into Applied (#170)', () => {
  it('takes the applied date the server saved, so a later form save keeps it', async () => {
    mockApiRequest.mockResolvedValue({ ...role, status: 'applied', dateApplied: '2026-12-20' });
    useJobSearchStore.getState().moveApplication('app-1', 'applied');
    await flush();
    expect(stored().status).toBe('applied');
    expect(stored().dateApplied).toBe('2026-12-20');
    // Only the stage is sent: the server picks the date.
    expect(JSON.parse(mockApiRequest.mock.calls[0][1].body)).toEqual({ status: 'applied' });
  });

  it('never replaces a date the card already has', async () => {
    useJobSearchStore.setState({ applications: [{ ...role, dateApplied: '2026-11-02' }] });
    mockApiRequest.mockResolvedValue({ ...role, status: 'applied', dateApplied: '2026-12-20' });
    useJobSearchStore.getState().moveApplication('app-1', 'applied');
    await flush();
    expect(stored().dateApplied).toBe('2026-11-02');
  });

  it('leaves the date empty when the server saved none', async () => {
    mockApiRequest.mockResolvedValue({ ...role, status: 'recruiter_screen', dateApplied: null });
    useJobSearchStore.getState().moveApplication('app-1', 'recruiter_screen');
    await flush();
    expect(stored().dateApplied).toBeNull();
    expect(useJobSearchStore.getState().error).toBeNull();
  });
});

describe('restoring a backup (#187)', () => {
  it('marks each role as imported, so the server dates no undated Applied role today', async () => {
    mockApiRequest.mockResolvedValue([]);
    useJobSearchStore
      .getState()
      .importData(JSON.stringify({ applications: [{ ...role, status: 'applied' }], contacts: [] }));
    await flush();
    const created = mockApiRequest.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(created?.[0]).toBe('/applications');
    expect(JSON.parse(created![1].body)).toMatchObject({
      status: 'applied',
      dateApplied: null,
      imported: true,
    });
  });
});
