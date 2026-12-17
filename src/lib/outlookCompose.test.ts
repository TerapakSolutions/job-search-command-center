import { outlookComposeUrl } from './outlookCompose';

describe('outlookComposeUrl', () => {
  it('fills To, Subject and body, encoding spaces as %20', () => {
    const url = new URL(
      outlookComposeUrl({
        to: 'nick@quarry-talent.example',
        subject: 'Re: Verdella Interview Request',
        body: 'Hi Nick,\n\nThanks & regards + more\n\nJordan',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://outlook.office.com/mail/deeplink/compose');
    expect(url.searchParams.get('to')).toBe('nick@quarry-talent.example');
    expect(url.searchParams.get('subject')).toBe('Re: Verdella Interview Request');
    expect(url.searchParams.get('body')).toBe('Hi Nick,\n\nThanks & regards + more\n\nJordan');
    expect(url.search).not.toContain('+');
  });

  it('leaves To and Subject out when unknown', () => {
    const url = new URL(outlookComposeUrl({ to: null, subject: '', body: 'Hi' }));
    expect(url.searchParams.has('to')).toBe(false);
    expect(url.searchParams.has('subject')).toBe(false);
    expect(url.searchParams.get('body')).toBe('Hi');
  });

  it('round-trips line breaks, non-ASCII, % and #', () => {
    const body = 'Hi José,\r\n\r\n100% sure — ticket #42?\nJordan';
    const url = new URL(outlookComposeUrl({ to: 'a@b.example', subject: 'Re: Café #1', body }));
    expect(url.hash).toBe('');
    expect(url.searchParams.get('body')).toBe(body);
    expect(url.searchParams.get('subject')).toBe('Re: Café #1');
  });

  it("adds login_hint for the user's work account so Outlook opens that mailbox", () => {
    const url = new URL(
      outlookComposeUrl({ to: 'a@b.example', subject: 'Re: x', body: 'Hi', account: 'Jordan@Seeker.example' }),
    );
    expect(url.searchParams.get('login_hint')).toBe('jordan@seeker.example');
  });

  it('encodes a plus address in login_hint', () => {
    const url = outlookComposeUrl({ to: null, subject: null, body: 'Hi', account: 'jordan+jobs@seeker.example' });
    expect(url).toContain('login_hint=jordan%2Bjobs%40seeker.example');
    expect(new URL(url).searchParams.get('login_hint')).toBe('jordan+jobs@seeker.example');
  });

  it.each([null, undefined, '', '   ', 'me@gmail.com', 'me@outlook.com', 'me@hotmail.com'])(
    'leaves login_hint out for %p',
    (account) => {
      const url = new URL(outlookComposeUrl({ to: null, subject: null, body: 'Hi', account }));
      expect(url.searchParams.has('login_hint')).toBe(false);
    },
  );
});
