/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import ContactsPage from './ContactsPage';
import type { Contact } from '../types/contact';

// Invented identities.
const base: Omit<Contact, 'id' | 'name' | 'email'> = {
  applicationId: 'app-1',
  linkedIn: '',
  phone: null,
  title: null,
  company: 'Vendor B',
  source: 'email',
  lastContactDate: '2026-11-16',
  messageNotes: '',
  nextAction: '',
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
};

const mockLogReply = jest.fn();
const storeState = {
  contacts: [
    // Followed up, no reply since: Today hides their card, so Contacts offers the way back.
    { ...base, id: 'c1', name: 'Omar Vance', email: 'omar.vance@vendor-b.example', followedUpAt: '2026-11-16T20:00:00.000Z', lastReplyAt: null },
    // Followed up, and they replied after: nothing to do.
    { ...base, id: 'c2', name: 'Rae Moss', email: 'rae.moss@vendor-c.example', followedUpAt: '2026-11-16T20:00:00.000Z', lastReplyAt: '2026-11-18T17:00:00.000Z' },
    // Never followed up.
    { ...base, id: 'c3', name: 'Lena Ortiz', email: 'lena.ortiz@talent-c.example' },
  ] as Contact[],
  applications: [{ id: 'app-1', company: 'Acme Bank', roleTitle: 'Solutions Architect' }],
  addContact: jest.fn(),
  updateContact: jest.fn(),
  deleteContact: jest.fn(),
  logReply: mockLogReply,
};

jest.mock('../store/useJobSearchStore', () => ({
  useJobSearchStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

it('offers "They replied" only while a follow-up waits on their reply', () => {
  render(<ContactsPage />);
  const buttons = screen.getAllByRole('button', { name: 'They replied' });
  expect(buttons).toHaveLength(1);
  expect(screen.queryAllByText(/Followed up .*waiting for their reply/)).toHaveLength(1);
  fireEvent.click(buttons[0]);
  expect(mockLogReply).toHaveBeenCalledWith('c1');
});
