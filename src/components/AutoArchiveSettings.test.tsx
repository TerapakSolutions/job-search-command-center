/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import AutoArchiveSettings from './AutoArchiveSettings';
import { useJobSearchStore } from '../store/useJobSearchStore';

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

const quiet = [
  { id: 'a-1', company: 'Acme Bank', roleTitle: 'Engineer', status: 'applied' },
  { id: 'a-2', company: 'Borealis', roleTitle: 'Lead', status: 'saved' },
];
const refreshData = jest.fn().mockResolvedValue(undefined);

let load: () => Promise<unknown>;
let preview: (url: string) => Promise<unknown>;

beforeEach(() => {
  jest.useFakeTimers();
  refreshData.mockClear();
  useJobSearchStore.setState({ refreshData });
  load = () => Promise.resolve({ days: null });
  preview = () => Promise.resolve({ applications: quiet });
  mockApiRequest.mockReset();
  mockApiRequest.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const { days } = JSON.parse(init.body as string) as { days: number | null };
      return Promise.resolve({ days, archived: days === null ? 0 : quiet.length });
    }
    return url === '/auto-archive' ? load() : preview(url);
  });
});

// Each step also lets the preview's short typing delay pass.
const step = async (action: () => void) => {
  await act(async () => action());
  await act(async () => {
    await jest.advanceTimersByTimeAsync(300);
  });
};
afterEach(() => jest.useRealTimers());

const show = () => step(() => void render(<AutoArchiveSettings />));
const toggle = () => step(() => void fireEvent.click(screen.getByRole('checkbox')));
const save = () => screen.getByRole('button', { name: 'Save auto-archive' }) as HTMLButtonElement;
const setDays = (value: string) =>
  step(() => void fireEvent.change(screen.getByRole('spinbutton'), { target: { value } }));
const puts = () =>
  mockApiRequest.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));

describe('AutoArchiveSettings', () => {
  it('starts off, offers 30 days, and lists what saving archives before saving', async () => {
    await show();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    await toggle();
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('30');
    expect(screen.getByText('Saving archives 2 applications now:')).not.toBeNull();
    const list = within(screen.getByRole('list', { name: 'Applications to archive' }));
    expect(list.getByText('(Applied)')).not.toBeNull();
    expect(puts()).toEqual([]);

    await step(() => void fireEvent.click(save()));
    expect(puts()).toEqual([{ days: 30 }]);
    expect(screen.getByRole('status').textContent).toContain('Archived 2 applications.');
    expect(refreshData).toHaveBeenCalledTimes(1);
  });

  it('cannot be saved until the list for the days on screen has loaded', async () => {
    let answer: (v: unknown) => void = () => {};
    await show();
    await toggle();
    preview = () => new Promise((resolve) => (answer = resolve));
    await setDays('60');
    expect(save().disabled).toBe(true);
    await act(async () => answer({ applications: [] }));
    expect(save().disabled).toBe(false);
    expect(screen.getByText('No applications are that quiet right now.')).not.toBeNull();
  });

  it('asks once for the number you finish typing', async () => {
    await show();
    await toggle();
    mockApiRequest.mockClear();
    act(() => void fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '36' } }));
    await setDays('365');
    expect(mockApiRequest.mock.calls.map(([url]) => url)).toEqual(['/auto-archive/preview?days=365']);
  });

  it('cannot be saved when the list fails to load, and offers a retry', async () => {
    preview = () => Promise.reject(new Error('down'));
    await show();
    await toggle();
    expect(save().disabled).toBe(true);
    preview = () => Promise.resolve({ applications: [] });
    await step(() => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    expect(save().disabled).toBe(false);
  });

  it.each(['', '13', '366', '30.5'])('refuses %p days', async (value) => {
    await show();
    await toggle();
    await setDays(value);
    expect(save().disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('from 14 to 365');
  });

  it('never shows a failed load as off', async () => {
    load = () => Promise.reject(new Error('down'));
    await show();
    expect(save().disabled).toBe(true);
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    load = () => Promise.resolve({ days: 45 });
    await step(() => void fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('45');
  });

  it('turns off', async () => {
    load = () => Promise.resolve({ days: 45 });
    await show();
    await toggle();
    await step(() => void fireEvent.click(save()));
    expect(puts()).toEqual([{ days: null }]);
    expect(screen.getByRole('status').textContent).toBe('Auto-archive is off.');
  });
});
