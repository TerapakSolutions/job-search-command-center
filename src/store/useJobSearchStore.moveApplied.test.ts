/** @jest-environment jsdom */
import { useJobSearchStore } from './useJobSearchStore';
import { pacificToday } from '../lib/dates';
import type { Application } from '../types/application';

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

const baseApp: Application = {
  id: 'app-1',
  company: 'Acme',
  roleTitle: 'Engineer',
  jobUrl: '',
  workLocationType: 'remote',
  location: '',
  salaryMin: null,
  salaryMax: null,
  payPeriod: null,
  employmentType: null,
  agency: null,
  submittedDate: null,
  dateApplied: null,
  status: 'saved',
  notes: '',
  interviewDate: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

beforeEach(() => {
  mockApiRequest.mockReset();
  mockApiRequest.mockResolvedValue({});
  useJobSearchStore.setState({ applications: [{ ...baseApp }] });
});

describe('moveApplication applied date', () => {
  it('sets today Pacific date when moving to applied with no dateApplied', () => {
    const expected = pacificToday();
    useJobSearchStore.getState().moveApplication('app-1', 'applied');
    const app = useJobSearchStore.getState().applications[0];
    expect(app.status).toBe('applied');
    expect(app.dateApplied).toBe(expected);
  });

  it('preserves an existing dateApplied when moving to applied', () => {
    useJobSearchStore.setState({
      applications: [{ ...baseApp, dateApplied: '2026-11-15' }],
    });
    useJobSearchStore.getState().moveApplication('app-1', 'applied');
    const app = useJobSearchStore.getState().applications[0];
    expect(app.dateApplied).toBe('2026-11-15');
  });

  it('does not set dateApplied when moving to a later stage like recruiter_screen', () => {
    useJobSearchStore.getState().moveApplication('app-1', 'recruiter_screen');
    const app = useJobSearchStore.getState().applications[0];
    expect(app.status).toBe('recruiter_screen');
    expect(app.dateApplied).toBeNull();
  });
});
