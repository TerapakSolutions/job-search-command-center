/** @jest-environment jsdom */
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PrivacyPage from './PrivacyPage';

jest.mock('../components/ContactLine', () => ({ __esModule: true, default: () => null }));

// Production runs AI_PROVIDER=gemini (server/lib/llmClient.ts). OpenAI is the one-setting rollback.
// The page must name who really gets the data, and what each AI feature sends (#173).
function sectionText(heading: string): string {
  const { container, unmount } = render(
    <MemoryRouter>
      <PrivacyPage />
    </MemoryRouter>,
  );
  const section = [...container.querySelectorAll('section')].find(
    (el) => el.querySelector('h3')?.textContent === heading,
  );
  const text = (section?.textContent ?? '').replace(/\s+/g, ' ');
  unmount();
  return text;
}

describe('privacy page: AI processing', () => {
  it('lists Google, not OpenAI, as the AI that handles data now', () => {
    const who = sectionText('Who else handles your data');
    expect(who).toMatch(/Google signs you in and runs the AI/);
    expect(who).not.toMatch(/OpenAI/);
  });

  it('says what email, brief and draft replies send to Google Gemini', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/text of each forwarded email/);
    expect(ai).toMatch(/summary of your job search for the daily brief/);
    expect(ai).toMatch(/Google's Gemini/);
    expect(ai).toMatch(/Draft reply/);
  });

  it('says what chat sends, and that a search gets only a general topic', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/your question, the recent conversation, the brief/);
    expect(ai).toMatch(/Google Search/);
    expect(ai).toMatch(/only a short general topic/);
  });

  it('says OpenAI did this before, and could again', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/Until November 17, 2026, OpenAI/);
    expect(ai).toMatch(/switch back to OpenAI/);
  });

  it('describes the AI budget as daily, not monthly', () => {
    const limit = sectionText('If the AI limit is reached');
    expect(limit).toMatch(/daily budget/);
    expect(limit).not.toMatch(/month/);
  });
});
