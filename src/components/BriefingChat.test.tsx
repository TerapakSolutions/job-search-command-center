/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BriefingChat from './BriefingChat';
import { askAboutBrief, fetchChatAccess } from '../api/briefingChatClient';
import { ApiError } from '../api/http';
import type { DailyBriefing } from '../types/dailyBriefing';

jest.mock('../api/briefingChatClient', () => ({ askAboutBrief: jest.fn(), fetchChatAccess: jest.fn() }));
const mockAsk = askAboutBrief as jest.Mock;
const mockAccess = fetchChatAccess as jest.Mock;

const GOAL_MESSAGE = 'You need 2 more applications today.';
function briefing(recommendations: string[]): DailyBriefing {
  return {
    id: 'brief-1',
    briefingDate: '2026-12-18',
    data: { recommendations, goalProgress: { goalMessages: [GOAL_MESSAGE] } },
  } as unknown as DailyBriefing;
}
const ACTIONS = ['Prepare for Quillmark interview', 'Follow up with Fernhollow', 'Review 2 inactive roles', 'A fourth action'];

async function open(recs = [GOAL_MESSAGE, ...ACTIONS]) {
  render(<BriefingChat briefing={briefing(recs)} />);
  await screen.findByText('Ask about this brief');
}
function send(text: string) {
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.mockResolvedValue(true);
  mockAsk.mockResolvedValue('Quillmark, Monday.');
});

it.each([
  ['is not allowed', () => mockAccess.mockResolvedValue(false)],
  ['cannot be checked', () => mockAccess.mockRejectedValue(new Error('offline'))],
])('shows nothing when the user %s', async (_name, arrange) => {
  arrange();
  const { container } = render(<BriefingChat briefing={briefing(ACTIONS)} />);
  await waitFor(() => expect(mockAccess).toHaveBeenCalled());
  await Promise.resolve();
  expect(container).toBeEmptyDOMElement();
});

it('always shows the AI guidance notice: before a question, after an answer and after an error', async () => {
  const notice = () =>
    expect(screen.getByRole('note')).toHaveTextContent(
      'AI guidance, not advice to rely on. Facts come from your brief and pipeline data; suggestions are the AI\'s own. Both can be wrong, so check important details before you act.',
    );
  await open();
  notice();
  send('Next interview?');
  await screen.findByText('Quillmark, Monday.');
  notice();
  mockAsk.mockRejectedValue(new ApiError(503, '', 'x'));
  send('And after that?');
  await screen.findByRole('alert');
  notice();
});

it("suggests the brief's first 3 actions, not its goal messages", async () => {
  await open();
  expect(screen.queryByRole('button', { name: GOAL_MESSAGE })).toBeNull();
  for (const a of ACTIONS.slice(0, 3)) expect(screen.getByRole('button', { name: a })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: ACTIONS[3] })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: ACTIONS[0] }));
  await screen.findByText('Quillmark, Monday.');
  expect(mockAsk).toHaveBeenCalledWith('brief-1', `How should I approach this: ${ACTIONS[0]}`, []);
});

it('sends the question with the last 6 turns, and shows the answer as plain text', async () => {
  mockAsk.mockImplementation(async (_id: string, q: string) => `<b>re ${q}</b>`);
  await open();
  for (let i = 1; i <= 8; i++) {
    send(`q${i}`);
    await screen.findByText(`<b>re q${i}</b>`);
  }
  const history = mockAsk.mock.calls[7][2] as Array<{ question: string }>;
  expect(history.map((t) => t.question)).toEqual(['q2', 'q3', 'q4', 'q5', 'q6', 'q7']);
});

it('cannot send twice while waiting, or send a blank question', async () => {
  mockAsk.mockReturnValue(new Promise(() => {}));
  await open();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  send('q');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.submit(screen.getByLabelText('Your question').closest('form')!);
  expect(mockAsk).toHaveBeenCalledTimes(1);
});

it.each([
  [429, 'chat_paused', 'Chat is paused until tomorrow (daily limit reached).'],
  [503, 'chat_unavailable', 'Chat could not answer. Try again shortly.'],
  [503, 'chat_no_answer', "Chat didn't get a complete answer. Try a narrower question."],
])('a %i %s says so and keeps the question', async (status, code, text) => {
  mockAsk.mockRejectedValue(new ApiError(status, JSON.stringify({ code }), 'generic'));
  await open();
  send('What next?');
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
  expect(screen.getByLabelText('Your question')).toHaveValue('What next?');
});
