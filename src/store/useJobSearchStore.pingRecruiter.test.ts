/** @jest-environment jsdom */
import { useJobSearchStore } from './useJobSearchStore';
import type { Application } from '../types/application';
import type { Contact } from '../types/contact';
import { awaitingReplyAfterFollowUp, computeReminders } from '../lib/reminders';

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

const recruiter: Contact = {
  id: 'c-1',
  applicationId: 'app-1',
  name: 'Lena Ortiz',
  email: 'lena.ortiz@talent-c.example',
  linkedIn: '',
  company: 'Talent C',
  source: 'email',
  lastContactDate: '2026-11-10',
  messageNotes: '',
  nextAction: '',
  declineDetectedAt: null,
  threadClosedAt: null,
  createdAt: '',
  updatedAt: '',
};

function calls() {
  return mockApiRequest.mock.calls.map(([url, init]) => [
    url,
    (init as RequestInit | undefined)?.method,
    JSON.parse(((init as RequestInit | undefined)?.body as string) ?? 'null'),
  ]);
}

beforeEach(() => {
  mockApiRequest.mockReset();
  mockApiRequest.mockResolvedValue({});
  useJobSearchStore.setState({ contacts: [recruiter], applications: [], interviews: [], error: null });
});

describe('"I followed up"', () => {
  const followUpPost = (now: Date) => [
    '/communications',
    'POST',
    {
      applicationId: 'app-1',
      contactId: 'c-1',
      channel: 'email',
      direction: 'outbound',
      subject: 'Followed up (logged from Today)',
      body: '',
      occurredAt: now.toISOString(),
    },
  ];
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('logs an outbound touch now, then moves the contact date to today', async () => {
    const now = new Date('2026-11-24T12:00:00');
    useJobSearchStore.getState().logFollowUp('c-1', now);

    // The activity is saved first, so a failed save leaves the server untouched.
    expect(calls()).toEqual([followUpPost(now)]);
    await flush();
    expect(useJobSearchStore.getState().contacts[0].lastContactDate).toBe('2026-11-24');
    expect(calls()).toEqual([followUpPost(now), ['/contacts/c-1', 'PUT', { lastContactDate: '2026-11-24' }]]);
  });

  it('puts the card back and shows the failure when the follow-up does not save', async () => {
    mockApiRequest.mockRejectedValue(new Error('offline'));
    const screening = { id: 'app-1', company: 'Acme Bank', status: 'recruiter_screen', createdAt: '2026-10-01T00:00:00.000Z' } as Application;
    useJobSearchStore.setState({ applications: [screening] });
    const now = new Date('2026-11-24T12:00:00');
    useJobSearchStore.getState().logFollowUp('c-1', now);
    await flush();

    const [c] = useJobSearchStore.getState().contacts;
    expect(c.followedUpAt).toBeUndefined();
    expect(c.lastContactDate).toBe('2026-11-10');
    expect(calls()).toEqual([followUpPost(now)]);
    expect(useJobSearchStore.getState().error).toBe('Couldn\'t save "I followed up". Click it again to retry.');
    const pings = computeReminders([screening], useJobSearchStore.getState().contacts, now).map((r) => r.type);
    expect(pings).toEqual(['recruiter_no_reply']);
  });

  it('a retry after a failed save logs the follow-up once and clears the error', async () => {
    mockApiRequest.mockRejectedValueOnce(new Error('offline'));
    const failedAt = new Date('2026-11-24T12:00:00');
    useJobSearchStore.getState().logFollowUp('c-1', failedAt);
    await flush();
    const retryAt = new Date('2026-11-24T12:05:00');
    useJobSearchStore.getState().logFollowUp('c-1', retryAt);
    await flush();

    expect(calls()).toEqual([
      followUpPost(failedAt),
      followUpPost(retryAt),
      ['/contacts/c-1', 'PUT', { lastContactDate: '2026-11-24' }],
    ]);
    expect(useJobSearchStore.getState().contacts[0].followedUpAt).toBe(retryAt.toISOString());
    expect(useJobSearchStore.getState().error).toBeNull();
  });

  it('keeps the card cleared in the open tab, past 3 business days, without a reload', () => {
    const screening = { id: 'app-1', company: 'Acme Bank', status: 'recruiter_screen', createdAt: '2026-10-01T00:00:00.000Z' } as Application;
    useJobSearchStore.setState({ applications: [screening] });
    const before = computeReminders([screening], useJobSearchStore.getState().contacts, new Date('2026-11-24T12:00:00'));
    expect(before.map((r) => r.type)).toEqual(['recruiter_no_reply']);

    const now = new Date('2026-11-24T12:00:00');
    useJobSearchStore.getState().logFollowUp('c-1', now);
    expect(useJobSearchStore.getState().contacts[0].followedUpAt).toBe(now.toISOString());
    const later = computeReminders([screening], useJobSearchStore.getState().contacts, new Date('2026-12-15T12:00:00'));
    expect(later).toEqual([]);
  });

  it('keeps the local follow-up when the contact save fails', async () => {
    mockApiRequest.mockImplementation((url: string) =>
      url.startsWith('/contacts') ? Promise.reject(new Error('offline')) : Promise.resolve({}),
    );
    const now = new Date('2026-11-24T12:00:00');
    useJobSearchStore.getState().logFollowUp('c-1', now);
    await new Promise((r) => setTimeout(r, 0));
    expect(useJobSearchStore.getState().contacts[0].followedUpAt).toBe(now.toISOString());
    // The date save failed, so the open tab shows the date the server kept.
    expect(useJobSearchStore.getState().contacts[0].lastContactDate).toBe('2026-11-10');
  });
});

describe('"They replied" (Contacts)', () => {
  const screening = { id: 'app-1', company: 'Acme Bank', status: 'recruiter_screen', createdAt: '2026-10-01T00:00:00.000Z' } as Application;

  it('logs their reply as an inbound activity and records it locally', () => {
    useJobSearchStore.setState({ contacts: [{ ...recruiter, followedUpAt: '2026-11-16T20:00:00.000Z' }] });
    const now = new Date('2026-11-23T12:00:00');
    useJobSearchStore.getState().logReply('c-1', now);
    expect(useJobSearchStore.getState().contacts[0]).toMatchObject({
      lastReplyAt: now.toISOString(),
      lastContactDate: '2026-11-23',
    });
    expect(calls()).toEqual([
      [
        '/communications',
        'POST',
        {
          applicationId: 'app-1',
          contactId: 'c-1',
          channel: 'other',
          direction: 'inbound',
          subject: 'Replied (logged from Contacts)',
          body: '',
          occurredAt: now.toISOString(),
        },
      ],
    ]);
  });

  it('brings the cleared card back 3 business days later, without a reload', () => {
    useJobSearchStore.setState({ applications: [screening] });
    useJobSearchStore.getState().logFollowUp('c-1', new Date('2026-11-16T12:00:00'));
    const pings = (day: string) =>
      computeReminders([screening], useJobSearchStore.getState().contacts, new Date(`${day}T12:00:00`)).map((r) => r.type);
    expect(pings('2026-11-20')).toEqual([]);
    useJobSearchStore.getState().logReply('c-1', new Date('2026-11-20T12:00:00'));
    expect(pings('2026-11-24')).toEqual([]);
    // Fri 11-20 reply: Mon, Tue, Wed = 3 business days.
    expect(pings('2026-11-25')).toEqual(['recruiter_no_reply']);
  });

  const REPLY_FAILED = 'Couldn\'t save "They replied". Click it again to retry.';

  it('undoes the reply and shows the failure when saving fails', async () => {
    useJobSearchStore.setState({ contacts: [{ ...recruiter, followedUpAt: '2026-11-16T20:00:00.000Z' }] });
    mockApiRequest.mockRejectedValue(new Error('offline'));
    useJobSearchStore.getState().logReply('c-1', new Date('2026-11-23T12:00:00'));
    await new Promise((r) => setTimeout(r, 0));
    const [c] = useJobSearchStore.getState().contacts;
    expect(c.lastReplyAt).toBeUndefined();
    expect(c.lastContactDate).toBe('2026-11-10');
    // Still waiting on their reply, so Contacts offers "They replied" again.
    expect(awaitingReplyAfterFollowUp(c)).toBe(true);
    expect(useJobSearchStore.getState().error).toBe(REPLY_FAILED);
  });

  it('a retry after a failed save logs the reply once and clears the failure', async () => {
    useJobSearchStore.setState({ contacts: [{ ...recruiter, followedUpAt: '2026-11-16T20:00:00.000Z' }] });
    mockApiRequest.mockRejectedValueOnce(new Error('offline'));
    useJobSearchStore.getState().logReply('c-1', new Date('2026-11-23T12:00:00'));
    await new Promise((r) => setTimeout(r, 0));
    const retryAt = new Date('2026-11-23T12:05:00');
    useJobSearchStore.getState().logReply('c-1', retryAt);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls().filter(([url]) => url === '/communications')).toHaveLength(2);
    expect(useJobSearchStore.getState().contacts[0].lastReplyAt).toBe(retryAt.toISOString());
    expect(useJobSearchStore.getState().error).toBeNull();
  });

  it("a saved reply leaves another action's failure message alone", async () => {
    useJobSearchStore.setState({ error: 'Couldn\'t save "I followed up". Click it again to retry.' });
    useJobSearchStore.getState().logReply('c-1', new Date('2026-11-23T12:00:00'));
    await new Promise((r) => setTimeout(r, 0));
    expect(useJobSearchStore.getState().error).toBe('Couldn\'t save "I followed up". Click it again to retry.');
  });
});

describe('"Close thread"', () => {
  it('confirming stores the close time', () => {
    useJobSearchStore.getState().closeContactThread('c-1', new Date('2026-11-24T20:00:00.000Z'));
    expect(useJobSearchStore.getState().contacts[0].threadClosedAt).toBe('2026-11-24T20:00:00.000Z');
    expect(calls()).toEqual([['/contacts/c-1', 'PUT', { threadClosedAt: '2026-11-24T20:00:00.000Z' }]]);
  });

  it('"Keep open" clears the suggestion and records your choice', () => {
    useJobSearchStore.setState({ contacts: [{ ...recruiter, declineDetectedAt: '2026-11-10T23:18:37.000Z' }] });
    const now = new Date('2026-11-24T20:00:00.000Z');
    useJobSearchStore.getState().keepContactThreadOpen('c-1', now);
    const change = { declineDetectedAt: null, threadKeptOpenAt: now.toISOString() };
    expect(useJobSearchStore.getState().contacts[0]).toMatchObject({ ...change, threadClosedAt: null });
    expect(calls()).toEqual([['/contacts/c-1', 'PUT', change]]);
  });
});
