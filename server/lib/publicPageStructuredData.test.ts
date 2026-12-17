/** @jest-environment node */
// Epic TB.3: /login is the one public page that says what this app is. Every route serves the same
// shell, so the structured data goes into the raw HTML here, the way the canonical goes into a header.
import fs from 'node:fs';
import path from 'node:path';
import { applyLoginStructuredData, loginStructuredData } from './publicPageStructuredData.js';

const SHELL = '<html><head><title>Job Search Command Center</title></head><body><div id="root"></div></body></html>';

describe('loginStructuredData', () => {
  const app = loginStructuredData();

  it('describes the app as a WebApplication at /login, the public page', () => {
    expect(app['@type']).toBe('WebApplication');
    expect(app['@id']).toBe('https://jobsearch.terapak.com/#app');
    expect(app.url).toBe('https://jobsearch.terapak.com/login');
    expect(app.name).toBe('Job Search Command Center');
  });

  // The same full node camp-scout-ai and seoplatform.ai publish: one character different and
  // Google reads two companies. Full, because terapak.com does not publish it yet.
  it('names Terapak Solutions as the publisher, by the shared id', () => {
    expect(app.publisher).toEqual({
      '@type': 'Organization',
      '@id': 'https://terapak.com/#organization',
      name: 'Terapak Solutions',
      url: 'https://terapak.com/',
    });
  });

  it('makes no claim it cannot back: no offers, ratings or reviews', () => {
    for (const key of ['offers', 'aggregateRating', 'review']) expect(app).not.toHaveProperty(key);
  });
});

describe('applyLoginStructuredData', () => {
  it('puts one ld+json block before </head>', () => {
    const html = applyLoginStructuredData(SHELL);
    expect(html.match(/application\/ld\+json/g)).toHaveLength(1);
    expect(html.indexOf('application/ld+json')).toBeLessThan(html.indexOf('</head>'));
    const json = html.match(/<script type="application\/ld\+json">([^<]*)<\/script>/);
    expect(json && JSON.parse(json[1])).toEqual(loginStructuredData());
  });

  it('escapes < so the JSON can never close the script tag', () => {
    const html = applyLoginStructuredData(SHELL, { ...loginStructuredData(), name: '</script><b>' });
    expect(html).not.toContain('</script><b>');
    expect(html).toContain('\\u003c/script>');
  });

  it('returns a shell with no </head> unchanged', () => {
    expect(applyLoginStructuredData('<div id="root"></div>')).toBe('<div id="root"></div>');
  });
});

// Fable review on #160 (S2): the helper does nothing to HTML with no `</head>`, and every other test
// uses a hand-written shell. This one uses the real index.html, which the build turns into
// dist/index.html, so a template change that loses `</head>` fails here, not silently in prod.
describe('against the real index.html', () => {
  it('inserts exactly one block into the shell the build ships', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    expect(applyLoginStructuredData(html).match(/application\/ld\+json/g)).toHaveLength(1);
  });
});
