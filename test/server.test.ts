// Exit check for milestone 3: requests without the session token, or from a
// foreign Origin, are rejected (S1–S4). Uses raw http.request so Host can be forged.
import { request } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import page from './fixtures/issues-page.json' with { type: 'json' };
import { startStudio, type Studio } from '../src/server/server.js';
import { cookieName } from '../src/server/guard.js';
import { normalizeIssue, type IssuesPage } from '../src/github/queries.js';
import { DEFAULT_STATUS_LABELS } from '../src/status.js';
import { RepoFiles, type Config } from '../src/store.js';
import { mergeIntoStore } from '../src/commands/common.js';

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

function call(port: number, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: opts.headers ?? {}, setHost: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

const config: Config = {
  version: 1,
  repo: { owner: 'acme', name: 'booking-app', id: 'R_1' },
  project: { id: 'PVT_main', number: 4, title: 'Booking' },
  scope: { kind: 'all' },
  targetField: { id: 'F_1', name: 'Target' },
  statusLabels: DEFAULT_STATUS_LABELS,
  reporter: { kind: 'label', prefix: 'reporter:' },
};
const issues = (page as unknown as { data: IssuesPage }).data.repository!.issues.nodes.map((n) => normalizeIssue(n, 'PVT_main'));

let studio: Studio;
let host: string;
let origin: string;
let cookie: string;
let secret: string;
const linkToken = (url: string) => new URL(url).searchParams.get('token')!;
const ok = () => ({ host, cookie });
const post = () => ({ host, cookie, origin, 'x-gloss': '1', 'content-type': 'application/json' });

beforeAll(async () => {
  const files = new RepoFiles('acme', 'booking-app', { GLOSS_DATA_DIR: await mkdtemp(join(tmpdir(), 'gloss-srv-')) });
  await mergeIntoStore(files, config, issues);
  studio = await startStudio({
    files,
    config,
    staticFiles: new Map([
      ['/index.html', { body: Buffer.from('<!doctype html><title>Studio</title>'), type: 'text/html; charset=utf-8' }],
      ['/assets/app.js', { body: Buffer.from('console.log(1)'), type: 'text/javascript' }],
    ]),
    fetchIssues: async (log) => { log('5 issues read'); return issues; },
    merge: (next) => mergeIntoStore(files, config, next),
  });
  host = `127.0.0.1:${studio.port}`;
  origin = `http://${host}`;
  const boot = await call(studio.port, { path: `/?token=${linkToken(studio.url)}`, headers: { host } });
  cookie = String(boot.headers['set-cookie']).split(';')[0]!;
  secret = cookie.slice(cookie.indexOf('=') + 1);
});
afterAll(() => studio.close());

describe('S1: loopback only, random port', () => {
  it('listens on 127.0.0.1 and a non-fixed port', () => {
    const addr = studio.server.address() as { address: string; port: number };
    expect(addr.address).toBe('127.0.0.1');
    expect(addr.port).toBeGreaterThan(1024);
    expect(studio.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]{43}$/);
  });
});

describe('S2: per-session token in an HttpOnly, SameSite=Strict cookie', () => {
  it('swaps a valid link token for a cookie and strips it from the URL', async () => {
    const link = linkToken(studio.newLink());
    const res = await call(studio.port, { path: `/?token=${link}`, headers: { host } });
    expect(res.status).toBe(200);
    expect(res.body).toContain('http-equiv="refresh" content="0;url=/"');
    expect(res.body).not.toContain(link);
    const set = String(res.headers['set-cookie']);
    expect(set).toContain(`${cookieName(studio.port)}=${secret}`);
    expect(secret).not.toBe(link); // the cookie secret never travels in a URL
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
  });
  it('spends a link on first use', async () => {
    const link = linkToken(studio.newLink());
    expect((await call(studio.port, { path: `/?token=${link}`, headers: { host } })).status).toBe(200);
    const again = await call(studio.port, { path: `/?token=${link}`, headers: { host } });
    expect(again.status).toBe(403);
    expect(again.headers['set-cookie']).toBeUndefined();
    expect((await call(studio.port, { path: '/api/snapshot', headers: ok() })).status).toBe(200); // session unaffected
  });
  it('never accepts the cookie secret as a link', async () => {
    expect((await call(studio.port, { path: `/?token=${secret}`, headers: { host } })).status).toBe(403);
  });
  it('gives no cookie for a wrong link token', async () => {
    const res = await call(studio.port, { path: '/?token=wrong', headers: { host } });
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
  it('rejects every route without the cookie', async () => {
    for (const path of ['/', '/index.html', '/assets/app.js', '/api/snapshot']) {
      const res = await call(studio.port, { path, headers: { host } });
      expect(res.status, path).toBe(401);
      expect(res.body).not.toContain('<title>Studio</title>');
    }
  });
  it('rejects a wrong cookie, or one for another port', async () => {
    for (const c of [`${cookieName(studio.port)}=nope`, `${cookieName(studio.port + 1)}=${secret}`]) {
      expect((await call(studio.port, { path: '/api/snapshot', headers: { host, cookie: c } })).status).toBe(401);
    }
  });
  it('serves the UI and API with the cookie', async () => {
    expect((await call(studio.port, { path: '/', headers: ok() })).status).toBe(200);
    const snap = await call(studio.port, { path: '/api/snapshot', headers: ok() });
    expect(snap.status).toBe(200);
    expect(JSON.parse(snap.body).items).toHaveLength(5);
  });
});

describe('S3: Host and Origin checked on every request', () => {
  it('rejects a DNS-rebinding Host', async () => {
    for (const h of ['evil.example', `localhost:${studio.port}`, `evil.example:${studio.port}`, '127.0.0.1']) {
      expect((await call(studio.port, { path: '/api/snapshot', headers: { ...ok(), host: h } })).status, h).toBe(421);
    }
  });
  it('rejects a foreign Origin, even with a valid cookie', async () => {
    for (const o of ['https://evil.example', `http://127.0.0.1:${studio.port + 1}`, `http://localhost:${studio.port}`, 'null']) {
      expect((await call(studio.port, { path: '/api/snapshot', headers: { ...ok(), origin: o } })).status, o).toBe(403);
      expect((await call(studio.port, { method: 'POST', path: '/api/items/147', headers: { ...post(), origin: o }, body: '{}' })).status, o).toBe(403);
    }
  });
  it('rejects cross-site fetch metadata', async () => {
    for (const site of ['cross-site', 'same-site']) {
      expect((await call(studio.port, { path: '/api/snapshot', headers: { ...ok(), 'sec-fetch-site': site } })).status).toBe(403);
    }
    expect((await call(studio.port, { path: '/', headers: { ...ok(), 'sec-fetch-site': 'none' } })).status).toBe(200);
  });
  it('lets the terminal link open from another page, but nothing else cross-site', async () => {
    const nav = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    const boot = await call(studio.port, { path: `/?token=${linkToken(studio.newLink())}`, headers: { host, ...nav } });
    expect(boot.status).toBe(200);
    expect(String(boot.headers['set-cookie'])).toContain(cookieName(studio.port));
    // A cross-site navigation without the token still gets nothing (Strict cookie is not sent).
    expect((await call(studio.port, { path: '/', headers: { host, ...nav } })).status).toBe(401);
    // Cross-site fetches, iframes and POSTs stay refused even with a cookie.
    for (const extra of [{ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }]) {
      expect((await call(studio.port, { path: '/api/snapshot', headers: { ...ok(), 'sec-fetch-site': 'cross-site', ...extra } })).status).toBe(403);
    }
    expect((await call(studio.port, { method: 'POST', path: '/api/items/147', headers: { ...post(), ...nav }, body: '{}' })).status).toBe(403);
  });
});

describe('S4: no CORS, state changes need POST + token + Origin', () => {
  it('answers OPTIONS with 405 and no CORS headers', async () => {
    const res = await call(studio.port, {
      method: 'OPTIONS', path: '/api/items/147',
      headers: { host, origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(res.status).toBe(403);
    const same = await call(studio.port, { method: 'OPTIONS', path: '/api/items/147', headers: { host, origin } });
    expect(same.status).toBe(405);
    for (const r of [res, same]) expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control'))).toEqual([]);
  });
  it('never sends CORS headers on normal responses', async () => {
    const res = await call(studio.port, { path: '/api/snapshot', headers: ok() });
    expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control'))).toEqual([]);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });
  it('rejects mutations missing any requirement', async () => {
    const body = JSON.stringify({ summary: 'x' });
    const cases: [string, Record<string, string>, number][] = [
      ['no cookie', { host, origin, 'x-gloss': '1', 'content-type': 'application/json' }, 401],
      ['no Origin', { host, cookie, 'x-gloss': '1', 'content-type': 'application/json' }, 403],
      ['no X-Gloss', { host, cookie, origin, 'content-type': 'application/json' }, 403],
      ['form content type', { host, cookie, origin, 'x-gloss': '1', 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['text/plain', { host, cookie, origin, 'x-gloss': '1', 'content-type': 'text/plain' }, 415],
    ];
    for (const [name, headers, status] of cases) {
      expect((await call(studio.port, { method: 'POST', path: '/api/items/147', headers, body })).status, name).toBe(status);
    }
  });
  it('rejects GET on a mutating route', async () => {
    expect((await call(studio.port, { path: '/api/sync', headers: ok() })).status).toBe(405);
    expect((await call(studio.port, { path: '/api/items/147', headers: ok() })).status).toBe(405);
  });
});

describe('API', () => {
  it('edits human columns only, with validation', async () => {
    const res = await call(studio.port, { method: 'POST', path: '/api/items/147', headers: post(), body: JSON.stringify({ summary: '  Times are wrong.  ', reporter: 'Jean' }) });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ number: 147, summary: 'Times are wrong.', reporter: 'Jean' });
    for (const bad of [{ title: 'hacked' }, { summary: 5 }, { summary: 'x'.repeat(501) }, []]) {
      expect((await call(studio.port, { method: 'POST', path: '/api/items/147', headers: post(), body: JSON.stringify(bad) })).status).toBe(400);
    }
    expect((await call(studio.port, { method: 'POST', path: '/api/items/999', headers: post(), body: '{}' })).status).toBe(404);
    expect((await call(studio.port, { method: 'POST', path: '/api/items/147', headers: post(), body: 'x'.repeat(70_000) })).status).toBe(413);
  });
  it('sets and clears a manual override', async () => {
    const set = await call(studio.port, { method: 'POST', path: '/api/items/147/override', headers: post(), body: JSON.stringify({ status: 'delayed', note: 'waiting on client' }) });
    expect(JSON.parse(set.body).override).toEqual({ status: 'delayed', note: 'waiting on client' });
    expect((await call(studio.port, { method: 'POST', path: '/api/items/147/override', headers: post(), body: JSON.stringify({ status: 'nope', note: '' }) })).status).toBe(400);
    const cleared = await call(studio.port, { method: 'POST', path: '/api/items/147/override', headers: post(), body: 'null' });
    expect(JSON.parse(cleared.body).override).toBeNull();
  });
  it('streams a sync and keeps human edits', async () => {
    const res = await call(studio.port, { method: 'POST', path: '/api/sync', headers: post(), body: '{}' });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: log');
    expect(res.body).toContain('5 issues read');
    const done = res.body.split('\n\n').find((e) => e.startsWith('event: done'))!;
    const snap = JSON.parse(done.slice(done.indexOf('data: ') + 6)).snapshot;
    expect(snap.items.find((i: { number: number }) => i.number === 147).summary).toBe('Times are wrong.');
  });
  it('serves exports as attachments, with the cookie only', async () => {
    for (const kind of ['xlsx', 'csv', 'html']) {
      const res = await call(studio.port, { path: `/api/export/${kind}`, headers: ok() });
      expect(res.status, kind).toBe(200);
      expect(String(res.headers['content-disposition'])).toMatch(new RegExp(`^attachment; filename="booking-app-progress-\\d{4}-\\d\\d-\\d\\d\\.${kind}"$`));
      expect((await call(studio.port, { path: `/api/export/${kind}`, headers: { host } })).status).toBe(401);
    }
    const html = await call(studio.port, { path: '/api/export/html', headers: ok() });
    expect(html.headers['content-security-policy']).toMatch(/^sandbox;/);
    expect((await call(studio.port, { method: 'POST', path: '/api/export/csv', headers: post(), body: '{}' })).status).toBe(405);
    // Another local port is same-site and would get the Strict cookie: API navigations are refused.
    const nav = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    expect((await call(studio.port, { path: '/api/export/csv', headers: { ...ok(), ...nav } })).status).toBe(403);
  });
  it('serves only allowlisted files', async () => {
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/assets/../../package.json', '/etc/passwd']) {
      expect((await call(studio.port, { path, headers: ok() })).status, path).toBe(404);
    }
  });
});
