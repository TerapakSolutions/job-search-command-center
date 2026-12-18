/** @jest-environment node */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { createTestDb } from './lib/testDb.js';

// Search Console, 2026-11-09, sc-domain:terapak.com:
//  - "Duplicate without user-selected canonical": https://jobsearch.terapak.com/login.
//    Every route answers with the same shell, so /login looked like a copy of /.
//  - "Indexed, though blocked by robots.txt": https://jobsearch.terapak.com/auth/google.
//    Disallow: /auth/ kept Google from ever seeing the redirect, so the bare URL stayed indexed.
// The shell is identical everywhere, so the only per-URL signals are response HEADERS.
const SITE = 'https://jobsearch.terapak.com';
const PUBLIC_PATHS = ['/login', '/privacy'];

describe('search signals on the SPA shell and /auth', () => {
  const originalCwd = process.cwd();
  let tmp: string;
  let db: ReturnType<typeof createTestDb>;

  beforeAll(() => {
    db = createTestDb();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'search-signals-'));
    fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<html><head><title>shell</title></head><body></body></html>');
    fs.mkdirSync(path.join(tmp, 'dist', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'assets', 'app-abc123.js'), 'console.log(1);');
    process.chdir(tmp);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function get(urlPath: string, method = 'GET') {
    const server = http.createServer(createApp(db));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { method, redirect: 'manual' });
    const body = await res.text();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // A Response's `body` is a read-only getter, so the text travels in a plain object.
    return { status: res.status, headers: res.headers, body };
  }

  it.each(PUBLIC_PATHS)('%s declares itself canonical and stays indexable', async (p) => {
    const res = await get(p);
    expect(res.status).toBe(200);
    expect(res.headers.get('link')).toBe(`<${SITE}${p}>; rel="canonical"`);
    expect(res.headers.get('x-robots-tag')).toBeNull();
  });

  it.each(['/', '/today', '/settings', '/no-such-page'])('%s (shell, not public) is noindex with no canonical', async (p) => {
    const res = await get(p);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('link')).toBeNull();
  });

  // Epic TB.3: /login names the app (WebApplication, publisher Terapak) in the raw HTML.
  it('/login carries one WebApplication block, published by Terapak', async () => {
    const res = await get('/login');
    expect(res.status).toBe(200);
    expect(res.headers.get('link')).toBe(`<${SITE}/login>; rel="canonical"`);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const blocks = res.body.match(/<script type="application\/ld\+json">([^<]*)<\/script>/g) ?? [];
    expect(blocks).toHaveLength(1);
    const data = JSON.parse((blocks[0] ?? '').replace(/^<script[^>]*>|<\/script>$/g, ''));
    expect(data['@type']).toBe('WebApplication');
    expect(data.publisher['@id']).toBe('https://terapak.com/#organization');
  });

  it.each(['/privacy', '/', '/today'])('%s carries no structured data', async (p) => {
    const res = await get(p);
    expect(res.status).toBe(200);
    expect(res.body).not.toContain('application/ld+json');
  });

  /**
   * Measured live 2026-12-17: `curl -I` on /login, /privacy and / answered 404 while GET answered
   * 200. The shell handler skipped every method but GET (since 65cd2da, where the check first appears), so HEAD
   * fell through to Express's 404. Google indexes with GET; `curl -I` and link checkers send HEAD.
   *
   * Compared header by header with a GET of the same path (Date aside). Node's HTTP server never
   * sends a body on HEAD (and fetch never reads one), so an empty-body assertion could not fail;
   * equal Content-Length proves the headers describe the same page.
   */
  const COMPARED = ['link', 'x-robots-tag', 'cache-control', 'content-type', 'content-length', 'etag'];

  it.each([...PUBLIC_PATHS, '/', '/today'])('HEAD %s answers with the same status and headers as GET', async (p) => {
    const [head, getRes] = [await get(p, 'HEAD'), await get(p)];
    expect(head.status).toBe(200);
    expect(head.status).toBe(getRes.status);
    for (const h of COMPARED) expect([h, head.headers.get(h)]).toEqual([h, getRes.headers.get(h)]);
    expect(head.headers.get('content-length')).not.toBeNull();
  });

  // '/assets/missing' has no extension, so only the `/assets/` rule can 404 it: '/assets/missing.js'
  // is caught first by the extension rule, and deleting the `/assets/` rule would go unnoticed
  // (Fable re-review of #162). Without the rule it would get the shell, 200.
  it.each(['/assets/missing.js', '/assets/missing', '/foo.png'])('HEAD %s (a missing file) is still 404, like GET', async (p) => {
    expect((await get(p, 'HEAD')).status).toBe(404);
    expect((await get(p)).status).toBe(404);
  });

  it.each(['POST', 'PUT', 'DELETE'])('%s to a shell path still falls through to 404, as before', async (m) => {
    expect((await get('/login', m)).status).toBe(404);
  });

  /**
   * Found by the Opus review of #162; measured live 2026-12-17: GET /index.html answered 200 with
   * no X-Robots-Tag and no canonical. express.static serves the file by name (index: false only
   * stops it answering `/`), so Google could index a copy of the shell at its own URL.
   */
  it.each(['GET', 'HEAD'])('%s /index.html is noindex', async (m) => {
    const res = await get('/index.html', m);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  // Guard (both #163 reviews): the noindex is for index.html only. A hashed asset keeps
  // express.static's default caching and gets no X-Robots-Tag.
  it('a hashed asset gets no X-Robots-Tag and keeps the default caching', async () => {
    const res = await get('/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('public, max-age=0');
  });

  it('/auth/google is noindex on its redirect', async () => {
    const res = await get('/auth/google');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('/auth/google/callback is noindex too', async () => {
    const res = await get('/auth/google/callback');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });
});
