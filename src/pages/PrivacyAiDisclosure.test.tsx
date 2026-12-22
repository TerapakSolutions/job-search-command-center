/** @jest-environment jsdom */
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PrivacyPage from './PrivacyPage';
import { CONSUMER_DOMAINS } from '../lib/outlookCompose';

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
    expect(ai).toMatch(/subject, sender and text of each email the app receives/);
    expect(ai).toMatch(/daily brief: a summary of your job search/);
    expect(ai).toMatch(/subjects and senders of recent recruiter emails/);
    expect(ai).toMatch(/Google's Gemini/);
    expect(ai).toMatch(/Draft reply: that email/);
    expect(ai).toMatch(/your name, and the other person's name and email address/);
    expect(ai).toMatch(/stage, agency, and applied, submitted and interview dates/);
  });

  it('says what chat sends, and what a job market search can send', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/your question, the recent conversation, the brief/);
    expect(ai).toMatch(/companies, roles, stages and dates of your active applications/);
    expect(ai).toMatch(/Google Search/);
    expect(ai).toMatch(/short general topic that the AI writes/);
    expect(ai).toMatch(/question and pipeline are not sent to that search/);
    expect(ai).toMatch(/only if every word of the topic is on its list of everyday job words/);
    expect(ai).toMatch(/checks the topic for companies in your pipeline/);
    expect(ai).toMatch(/Numbers, links and email addresses are never sent/);
    expect(ai).toMatch(/A name or place that is also an everyday job word, such as [“"]Ruby[”"] or [“"]Mobile[”"], could still get through/);
  });

  it('says what Google may do with the data', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/doesn't use this data to train its AI models without our permission/);
    expect(ai).toMatch(/keeps job market searches for up to 3 days/);
    expect(ai).toMatch(/may log some of it to check for abuse/);
  });

  it('says OpenAI did this before, and could again', () => {
    const ai = sectionText('AI processing');
    expect(ai).toMatch(/On November 17, 2026, the app moved from OpenAI to Gemini/);
    expect(ai).toMatch(/switch back to OpenAI/);
  });

  it('describes the AI budget as daily, not monthly', () => {
    const limit = sectionText('If the AI limit is reached');
    expect(limit).toMatch(/daily budget/);
    expect(limit).not.toMatch(/month/);
  });
});

// #178: every vendor that gets data is named, with what it gets.
describe('privacy page: Stripe and brief emails', () => {
  it('names Stripe for donations, what it keeps, and what we can see', () => {
    const who = sectionText('Who else handles your data');
    expect(who).toMatch(/If you donate, Stripe runs the payment page/);
    expect(who).toMatch(/You enter your name, email address and payment details there, and Stripe keeps them/);
    expect(who).toMatch(/The app sends Stripe nothing about you, only the amount/);
    expect(who).toMatch(/We can see your name, email address and the amount in our Stripe account/);
    expect(who).not.toMatch(/gets nothing back about you/);
  });

  it('says brief emails would go through Postmark, with what they carry', () => {
    const who = sectionText('Who else handles your data');
    expect(who).toMatch(/Brief emails are off for now/);
    expect(who).toMatch(
      /Postmark will also deliver your daily brief to your inbox, with your name, email address and the brief's text/,
    );
  });
});

describe('privacy page: Open in Outlook', () => {
  it('says the Outlook link sends the draft to Microsoft, and when your address goes too', () => {
    const who = sectionText('Who else handles your data');
    expect(who).toMatch(
      /If you click Open in Outlook on a draft reply, your browser sends Microsoft the draft, who it's to and its subject/,
    );
    const listed = who.match(
      /Unless your sign-in email address is an (.*?) address, Microsoft also gets your sign-in email address/,
    );
    expect(listed).not.toBeNull();
    // Any domain outside CONSUMER_DOMAINS sends login_hint, so the page must list exactly that set.
    const domains = [...(listed?.[1] ?? '').matchAll(/@([a-z.]+[a-z])/g)].map((m) => m[1]).sort();
    expect(domains).toEqual([...CONSUMER_DOMAINS].sort());
    expect(who).not.toMatch(/work or school address/);
  });
});
