/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import ContactsPage from './ContactsPage';
import { useJobSearchStore } from '../store/useJobSearchStore';
import type { Contact } from '../types/contact';

// "They replied" through the real Contacts row and the real store: a save that
// fails keeps the button with the failure shown, and the retry logs the reply
// once. Invented identities.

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

// Followed up, no reply since: Contacts offers "They replied".
const waiting: Contact = {
  id: 'c-1',
  applicationId: 'app-1',
  name: 'Omar Vance',
  email: 'omar.vance@vendor-b.example',
  linkedIn: '',
  phone: null,
  title: null,
  company: 'Vendor B',
  source: 'email',
  lastContactDate: '2026-11-16',
  messageNotes: '',
  nextAction: '',
  followedUpAt: '2026-11-16T20:00:00.000Z',
  lastReplyAt: null,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
};

const posts = () =>
  mockApiRequest.mock.calls.filter(([url, init]) => url === '/communications' && (init as RequestInit)?.method === 'POST');

beforeEach(() => {
  mockApiRequest.mockReset();
  mockApiRequest.mockResolvedValue({});
  useJobSearchStore.setState({
    contacts: [waiting],
    applications: [{ id: 'app-1', company: 'Acme Bank', roleTitle: 'Solutions Architect' } as never],
    error: null,
  });
});

it('a failed "They replied" keeps the button with the failure, and the retry logs it once', async () => {
  render(<ContactsPage />);
  mockApiRequest.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'They replied' }));
  });
  expect(screen.getByRole('button', { name: 'They replied' })).toBeTruthy();
  expect(useJobSearchStore.getState().error).toBe('Couldn\'t save "They replied". Click it again to retry.');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'They replied' }));
  });
  expect(screen.queryByRole('button', { name: 'They replied' })).toBeNull();
  expect(posts()).toHaveLength(2);
  expect(useJobSearchStore.getState().error).toBeNull();
});
