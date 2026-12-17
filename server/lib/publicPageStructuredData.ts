// Epic TB.3 (2026-12-17): structured data for /login, the one public page that says what this app is.
//
// Every route serves the same SPA shell, so per-URL signals are added by the server: the canonical
// as a Link header (server/app.ts), and on /login this JSON-LD in the raw HTML, which crawlers read
// before any script runs.
//
// Only facts this repo can back: no offers, ratings or reviews. The description is the README's own.

const SITE = 'https://jobsearch.terapak.com';

/**
 * The parent company, as camp-scout-ai (`src/utils/pageMeta.js`) and trend-dashboard-ui, which
 * serves seoplatform.ai (`server/structuredData.js`), publish it. Keep it identical: one character different and Google
 * reads two companies. A full node, because terapak.com does not publish it yet.
 */
export const TERAPAK_ORGANIZATION = {
  '@type': 'Organization',
  '@id': 'https://terapak.com/#organization',
  name: 'Terapak Solutions',
  url: 'https://terapak.com/',
} as const;

export function loginStructuredData(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    '@id': `${SITE}/#app`,
    name: 'Job Search Command Center',
    // `/` is noindex (it is the signed-in app); /login is the public page that names the app.
    url: `${SITE}/login`,
    description:
      'Manage your job search pipeline: track applications, communications, pipeline stages, and daily follow-up actions.',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web browser',
    publisher: TERAPAK_ORGANIZATION,
  };
}

/** Insert one ld+json block before `</head>`. `<` is escaped so the JSON can never close the tag. */
export function applyLoginStructuredData(html: string, data: Record<string, unknown> = loginStructuredData()): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return html.replace('</head>', () => `  <script type="application/ld+json">${json}</script>\n</head>`);
}
