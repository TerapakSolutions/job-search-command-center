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
  mockAsk.mockResolvedValue({ answer: 'Quillmark, Monday.' });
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
      'AI guidance, not advice to rely on. Facts about your search come from your brief and pipeline data. Market context comes from Google Search. Suggestions are the AI\'s own. Any of it can be wrong, so check important details before you act.',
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

it('offers the same two starter questions first, and sends them word for word', async () => {
  const starters = ["What's my next interview?", 'How do you feel about the market signals?'];
  await open();
  const buttons = screen.getAllByRole('button').map((button) => button.textContent);
  expect(buttons).toEqual([...starters, ...ACTIONS.slice(0, 3), 'Send']);
  for (const [index, starter] of starters.entries()) {
    fireEvent.click(screen.getByRole('button', { name: starter }));
    await waitFor(() => expect(screen.getAllByText('Quillmark, Monday.')).toHaveLength(index + 1));
    expect(mockAsk.mock.calls[index][1]).toBe(starter);
  }
});

it('offers the starter questions when the brief has no actions', async () => {
  await open([]);
  expect(screen.getAllByRole('button')).toHaveLength(3);
});

it('sends the question with the last 6 turns, and shows the answer as plain text', async () => {
  mockAsk.mockImplementation(async (_id: string, q: string) => ({ answer: `<b>re ${q}</b>` }));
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

describe('market context', () => {
  const OK = {
    answer: 'From your data: 4 screens are stalled.',
    marketContext: {
      status: 'ok',
      text: '<i>Hiring is up.</i> [1]',
      sources: [{ number: 1, title: 'jobs.example', url: 'https://example.test/jobs' }],
    },
  };

  it('shows it in its own section after the answer, as plain text, with numbered source links', async () => {
    mockAsk.mockResolvedValue(OK);
    await open();
    send('How is the market?');
    const section = await screen.findByRole('region', { name: 'Market context from Google Search' });
    expect(section).toHaveTextContent('<i>Hiring is up.</i> [1]');
    expect(section).not.toHaveTextContent('4 screens are stalled');
    const answer = screen.getByText(OK.answer);
    expect(answer.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const link = screen.getByRole('link', { name: 'jobs.example' });
    expect(link).toHaveAttribute('href', 'https://example.test/jobs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.closest('li')).toHaveTextContent('[1] jobs.example');
  });

  it("says when it isn't available, and shows nothing when it wasn't needed", async () => {
    mockAsk.mockResolvedValue({ answer: 'First.', marketContext: { status: 'unavailable' } });
    await open();
    send('How is the market?');
    expect(await screen.findByText("Market context isn't available right now.")).toBeInTheDocument();
    mockAsk.mockResolvedValue({ answer: 'Second.' });
    send('Next interview?');
    await screen.findByText('Second.');
    expect(screen.getAllByText(/Market context isn't available/)).toHaveLength(1);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('does not send search results back with the next question', async () => {
    mockAsk.mockResolvedValue(OK);
    await open();
    send('How is the market?');
    await screen.findByRole('region');
    send('What next?');
    await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(2));
    expect(mockAsk.mock.calls[1][2]).toEqual([{ question: 'How is the market?', answer: OK.answer }]);
    await waitFor(() => expect(screen.getAllByRole('region')).toHaveLength(2));
  });
});
