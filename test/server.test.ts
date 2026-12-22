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
import { boardValues, normalizeIssue, type RepoIssuesPage } from '../src/github/queries.js';
import { NOTHING_AVAILABLE, SheetFiles } from '../src/store.js';
import { saveSync, type SheetRead } from '../src/commands/common.js';
import { repoConfig } from './helpers.js';
import type { ImportTarget } from '../src/github/queries.js';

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

const available = { ...NOTHING_AVAILABLE, dateFields: [{ id: 'F_1', name: 'Target' }] };
const config = repoConfig({ available });
const issues = (page as unknown as { data: RepoIssuesPage }).data.repository!.issues.nodes.map((n) => {
  const item = n.projectItems?.nodes.find((x) => x.project.id === 'PVT_main');
  return normalizeIssue(n, item ? boardValues(item.fieldValues.nodes) : null);
});
const read: SheetRead = { issues, skipped: { pullRequests: 0, drafts: 0, hidden: 0 }, available };
const K = 'acme/booking-app#147';
let files: SheetFiles;
const TARGET: ImportTarget = {
  id: 'R_1', nameWithOwner: 'acme/booking-app', isPrivate: false, imported: new Map(),
  labels: [{ id: 'LA_1', name: 'bug', color: 'd73a4a' }],
  assignees: [{ id: 'U_1', login: 'amina', name: 'Amina K' }],
  milestones: [{ id: 'MI_1', number: 3, title: 'Sprint 3', dueOn: '2027-01-10T00:00:00Z' }],
  issueTypes: [{ id: 'IT_1', name: 'Bug' }],
};

let studio: Studio;
let host: string;
let origin: string;
let cookie: string;
let secret: string;
const linkToken = (url: string) => new URL(url).searchParams.get('token')!;
const ok = () => ({ host, cookie });
const post = () => ({ host, cookie, origin, 'x-gloss': '1', 'content-type': 'application/json' });

beforeAll(async () => {
  files = SheetFiles.forRepo('acme', 'booking-app', { GLOSS_DATA_DIR: await mkdtemp(join(tmpdir(), 'gloss-srv-')) });
  const { config: saved } = await saveSync(files, config, read);
  studio = await startStudio({
    files,
    config: saved,
    staticFiles: new Map([
      ['/index.html', { body: Buffer.from('<!doctype html><title>Studio</title>'), type: 'text/html; charset=utf-8' }],
      ['/assets/app.js', { body: Buffer.from('console.log(1)'), type: 'text/javascript' }],
    ]),
    read: async (_config, log) => { log('5 issues read'); return read; },
    importTarget: async (repo) => ({ ...TARGET, nameWithOwner: repo }),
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
  it('rejects mutations missing any requirement, on every mutating route', async () => {
    const bodies: Record<string, string> = {
      '/api/items': JSON.stringify({ keys: [K], patch: { summary: 'x' } }),
      '/api/override': JSON.stringify({ key: K, override: null }),
      '/api/setup': JSON.stringify({ stripTitlePrefix: true }),
      '/api/sync': '{}',
      '/api/drafts/add': JSON.stringify({ text: 'The page is broken today', single: true }),
      '/api/drafts/update': JSON.stringify({ id: '0123456789abcdef', patch: { state: 'ready' } }),
      '/api/drafts/remove': JSON.stringify({ ids: ['0123456789abcdef'] }),
      '/api/drafts/target': JSON.stringify({ repo: 'acme/booking-app' }),
    };
    const cases: [string, Record<string, string>, number][] = [
      ['no cookie', { host, origin, 'x-gloss': '1', 'content-type': 'application/json' }, 401],
      ['no Origin', { host, cookie, 'x-gloss': '1', 'content-type': 'application/json' }, 403],
      ['no X-Gloss', { host, cookie, origin, 'content-type': 'application/json' }, 403],
      ['form content type', { host, cookie, origin, 'x-gloss': '1', 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['text/plain', { host, cookie, origin, 'x-gloss': '1', 'content-type': 'text/plain' }, 415],
    ];
    for (const [path, body] of Object.entries(bodies)) {
      for (const [name, headers, status] of cases) {
        expect((await call(studio.port, { method: 'POST', path, headers, body })).status, `${path}: ${name}`).toBe(status);
      }
    }
  });
  it('rejects GET on a mutating route', async () => {
    for (const path of ['/api/sync', '/api/items', '/api/override', '/api/setup', '/api/drafts/add', '/api/drafts/update', '/api/drafts/remove', '/api/drafts/target']) {
      expect((await call(studio.port, { path, headers: ok() })).status, path).toBe(405);
    }
  });
});

describe('API', () => {
  const send = (path: string, value: unknown) => call(studio.port, { method: 'POST', path, headers: post(), body: JSON.stringify(value) });
  const row = (snap: { items: { key: string }[] }, key = K) => snap.items.find((i) => i.key === key) as Record<string, unknown>;

  it('edits human columns only, with validation', async () => {
    const res = await send('/api/items', { keys: [K], patch: { summary: '  Times are wrong.  ', reporter: 'Jean' } });
    expect(res.status).toBe(200);
    expect(row(JSON.parse(res.body))).toMatchObject({ number: 147, summary: 'Times are wrong.', reporter: 'Jean' });
    for (const bad of [
      { keys: [K], patch: { title: 'hacked' } }, { keys: [K], patch: { summary: 5 } }, { keys: [K], patch: { summary: 'x'.repeat(501) } },
      { keys: [K], patch: {} }, { keys: [], patch: { reporter: 'x' } }, { keys: [K], patch: { deadline: '2027-02-30' } },
      { keys: [K], patch: { deadline: 'tomorrow' } }, { keys: [K], patch: { reporter: 'x' }, extra: 1 }, [],
    ]) {
      expect((await send('/api/items', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send('/api/items', { keys: ['acme/booking-app#999'], patch: { reporter: 'x' } })).status).toBe(404);
    expect((await call(studio.port, { method: 'POST', path: '/api/items', headers: post(), body: 'x'.repeat(300_000) })).status).toBe(413);
  });
  it('sets a reporter and a deadline on many rows at once, and only those', async () => {
    const all = (await send('/api/items', { keys: ['acme/booking-app#160', 'acme/booking-app#152'], patch: { reporter: 'Acme Ltd', deadline: '2027-01-31' }, useForNewIssues: true }));
    expect(all.status).toBe(200);
    const snap = JSON.parse(all.body);
    expect(row(snap, 'acme/booking-app#160')).toMatchObject({ reporter: 'Acme Ltd', deadline: '2027-01-31', deadlineFromGitHub: false });
    expect(row(snap, 'acme/booking-app#142').reporter).toBe('');
    expect(snap.setup.newIssueReporter).toBe('Acme Ltd');
    expect((await files.readConfig())!.newIssueReporter).toBe('Acme Ltd');
    // A summary is per row: bulk edits refuse it.
    expect((await send('/api/items', { keys: ['acme/booking-app#160', 'acme/booking-app#152'], patch: { summary: 'same' } })).status).toBe(400);
    expect((await send('/api/items', { keys: [K], patch: { notes: 'x' }, useForNewIssues: true })).status).toBe(400);
  });
  it("GitHub's deadline wins over a typed one", async () => {
    const snap = JSON.parse((await send('/api/items', { keys: [K], patch: { deadline: '2030-01-01' } })).body);
    expect(row(snap)).toMatchObject({ deadline: '2026-12-24', deadlineFromGitHub: true });
  });
  it('sets and clears a manual override', async () => {
    const set = await send('/api/override', { key: K, override: { status: 'delayed', note: 'waiting on client' } });
    expect(row(JSON.parse(set.body)).override).toEqual({ status: 'delayed', note: 'waiting on client' });
    expect((await send('/api/override', { key: K, override: { status: 'nope', note: '' } })).status).toBe(400);
    const cleared = await send('/api/override', { key: K, override: null });
    expect(row(JSON.parse(cleared.body)).override).toBeNull();
  });
  it('changes Setup: deadline source, status names, column names, title tags', async () => {
    // Without GitHub's date, the row falls back to the deadline typed in Studio earlier.
    let snap = JSON.parse((await send('/api/setup', { deadline: { kind: 'none' } })).body);
    expect(row(snap)).toMatchObject({ deadline: '2030-01-01', deadlineFromGitHub: false });
    expect(snap.setup.deadline.origin).toBe('user');
    expect((await send('/api/setup', { deadline: { kind: 'field', id: 'F_unknown' } })).status).toBe(400);
    snap = JSON.parse((await send('/api/setup', { deadline: null })).body); // back to detected
    expect(row(snap).deadline).toBe('2026-12-24');

    snap = JSON.parse((await send('/api/setup', { statuses: [{ id: 'done', label: 'Shipped', kind: 'done' }] })).body);
    expect(snap.statuses.find((s: { id: string }) => s.id === 'done').label).toBe('Shipped');
    for (const bad of [{ statuses: [{ id: 'nope', label: 'x', kind: 'done' }] }, { statuses: [{ id: 'done', label: '', kind: 'done' }] },
      { statuses: [{ id: 'done', label: 'x', kind: 'finished' }] }, { columns: { title: 'x' } }, { stripTitlePrefix: 'yes' }, { other: 1 }]) {
      expect((await send('/api/setup', bad)).status, JSON.stringify(bad)).toBe(400);
    }

    await send('/api/setup', { columns: { reporter: 'Client', deadline: 'Due date' } });
    const csv = await call(studio.port, { path: '/api/export/csv', headers: ok() });
    expect(csv.body.split('\r\n')[0]).toBe('\uFEFF"Plain-language summary","Client","Status","Due date"');
    expect(csv.body).toContain('"Shipped"');
  });
  it('streams a sync and keeps human edits and Setup choices', async () => {
    const res = await call(studio.port, { method: 'POST', path: '/api/sync', headers: post(), body: '{}' });
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: log');
    expect(res.body).toContain('5 issues read');
    const done = res.body.split('\n\n').find((e) => e.startsWith('event: done'))!;
    const snap = JSON.parse(done.slice(done.indexOf('data: ') + 6)).snapshot;
    expect(row(snap).summary).toBe('Times are wrong.');
    expect(snap.columns.reporter).toBe('Client');
    expect(snap.statuses.find((s: { id: string }) => s.id === 'done').label).toBe('Shipped');
  });
  it('serves exports as attachments, with the cookie only', async () => {
    for (const kind of ['xlsx', 'csv', 'html']) {
      const res = await call(studio.port, { path: `/api/export/${kind}`, headers: ok() });
      expect(res.status, kind).toBe(200);
      expect(String(res.headers['content-disposition'])).toMatch(new RegExp(`^attachment; filename="booking-progress-\\d{4}-\\d\\d-\\d\\d\\.${kind}"$`));
      expect((await call(studio.port, { path: `/api/export/${kind}`, headers: { host } })).status).toBe(401);
    }
    const html = await call(studio.port, { path: '/api/export/html', headers: ok() });
    expect(html.headers['content-security-policy']).toMatch(/^sandbox;/);
    expect((await call(studio.port, { method: 'POST', path: '/api/export/csv', headers: post(), body: '{}' })).status).toBe(405);
    // Another local port is same-site and would get the Strict cookie: API navigations are refused.
    const nav = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    expect((await call(studio.port, { path: '/api/export/csv', headers: { ...ok(), ...nav } })).status).toBe(403);
  });
  it('exports only a range of issues when asked', async () => {
    const res = await call(studio.port, { path: '/api/export/csv?issues=147', headers: ok() });
    expect(res.status).toBe(200);
    expect(String(res.headers['content-disposition'])).toMatch(/filename="booking-progress-issues-147-\d{4}-\d\d-\d\d\.csv"/);
    expect(res.body.trim().split('\r\n')).toHaveLength(2); // header and issue 147
    const html = await call(studio.port, { path: '/api/export/html?issues=140-150', headers: ok() });
    expect(html.body).toContain('Progress report · Issues 140–150');
    const bad = await call(studio.port, { path: '/api/export/csv?issues=30-1', headers: ok() });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error).toMatch(/backwards/);
  });
  it('previews the HTML report sandboxed, framed only by Studio, with a style that is tried but not saved', async () => {
    const q = new URLSearchParams({ title: '<b>Q4</b> booking', intro: 'Hello team', accent: '#234e8c', font: 'serif', paper: 'white', issues: '140-150' });
    const res = await call(studio.port, { path: `/api/preview/html?${q}`, headers: ok() });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBeUndefined();
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toMatch(/^sandbox; default-src 'none'; style-src 'sha256-[^']+'/);
    expect(csp).toContain("frame-ancestors 'self'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.body).toContain('&lt;b&gt;Q4&lt;/b&gt; booking');
    expect(res.body).toContain('h1,.num{color:#234E8C}');
    expect(res.body).toContain('Issues 140–150');
    expect(JSON.parse((await call(studio.port, { path: '/api/snapshot', headers: ok() })).body).style).toEqual({ title: '', intro: '', accent: '#141413', font: 'sans', paper: 'warm' }); // not saved
    for (const bad of ['accent=red', 'accent=%23123456%3Bx', 'font=comic', 'paper=black', `title=${'x'.repeat(81)}`, 'issues=30-1']) {
      expect((await call(studio.port, { path: `/api/preview/html?${bad}`, headers: ok() })).status, bad).toBe(400);
    }
    expect((await call(studio.port, { path: '/api/preview/html', headers: { host } })).status).toBe(401);
    expect((await call(studio.port, { method: 'POST', path: '/api/preview/html', headers: post(), body: '{}' })).status).toBe(405);
  });
  it('saves the export style, which every export then follows', async () => {
    let snap = JSON.parse((await send('/api/setup', { exportStyle: { title: 'Booking', accent: '#1f5a3a', font: 'mono', paper: 'warm', intro: '' } })).body);
    expect(snap.style).toEqual({ title: 'Booking', intro: '', accent: '#1F5A3A', font: 'mono', paper: 'warm' });
    const html = await call(studio.port, { path: '/api/export/html', headers: ok() });
    expect(html.body).toContain('h1,.num{color:#1F5A3A}');
    for (const exportStyle of [{ accent: 'red' }, { font: 'x' }, { other: 1 }, 'serif', { title: 7 }]) {
      expect((await send('/api/setup', { exportStyle })).status, JSON.stringify(exportStyle)).toBe(400);
    }
    snap = JSON.parse((await send('/api/setup', { exportStyle: null })).body);
    expect(snap.style.accent).toBe('#141413');
  });
  it('serves only allowlisted files', async () => {
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/assets/../../package.json', '/etc/passwd']) {
      expect((await call(studio.port, { path, headers: ok() })).status, path).toBe(404);
    }
  });
});

describe('Import drafts (Studio prepares, the terminal publishes)', () => {
  const send = (path: string, value: unknown) => call(studio.port, { method: 'POST', path, headers: post(), body: JSON.stringify(value) });
  const get = async (path: string) => { const r = await call(studio.port, { path, headers: ok() }); return { status: r.status, body: JSON.parse(r.body) }; };

  it('starts empty, aimed at the sheet repository, with the publish command', async () => {
    const { body } = await get('/api/drafts');
    expect(body).toMatchObject({ repo: 'acme/booking-app', repos: ['acme/booking-app'], command: 'gloss import --drafts --repo acme/booking-app', drafts: [] });
  });
  it('adds one message, or splits many, and says what it left out', async () => {
    let snap = JSON.parse((await send('/api/drafts/add', { text: 'ok', single: true, reporter: 'Eric' })).body);
    expect(snap.added).toBe(1); // one message is kept as typed, however short
    snap = JSON.parse((await send('/api/drafts/add', { text: '- The calendar skips March\n- thanks\n- @eric export fails, call +250 700 000 000', single: false })).body);
    expect(snap.added).toBe(2);
    expect(snap.skipped).toEqual([{ text: 'thanks', reason: 'too short' }]);
    const last = snap.drafts.at(-1);
    expect(last).toMatchObject({ state: 'draft', mentions: true, contact: ['phone'] });
    expect(last.final.body).toContain('`@eric`');
    expect(last.final.body).toMatch(/<!-- gloss-import:[0-9a-f]{12} -->$/);
    expect(last.githubLink).toMatch(/^https:\/\/github\.com\/acme\/booking-app\/issues\/new\?title=/);
    expect(JSON.parse((await send('/api/drafts/add', { text: '- The calendar skips March', single: false })).body).skipped[0].reason).toBe('repeated');
    for (const bad of [{ text: '', single: true }, { text: 'x', single: 'yes' }, { text: 'x'.repeat(200_001), single: true }, { text: 'x', single: true, other: 1 }]) {
      expect((await send('/api/drafts/add', bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
  });
  it('edits drafts with strict validation', async () => {
    const { body } = await get('/api/drafts');
    const id = body.drafts[1].id;
    const snap = JSON.parse((await send('/api/drafts/update', { id, patch: { title: 'Calendar skips March', labels: ['bug', 'bug'], assignees: ['amina'], milestone: 3, issueType: 'Bug', state: 'ready' } })).body);
    expect(snap.drafts[1]).toMatchObject({ title: 'Calendar skips March', labels: ['bug'], assignees: ['amina'], milestone: 3, issueType: 'Bug', state: 'ready' });
    expect(snap.drafts[1].githubLink).toContain('labels=bug');
    for (const patch of [{ title: '' }, { state: 'published' }, { milestone: 'three' }, { assignees: ['not a login!'] }, { labels: Array(11).fill('x') }, {}, { other: 1 }]) {
      expect((await send('/api/drafts/update', { id, patch })).status, JSON.stringify(patch)).toBe(400);
    }
    expect((await send('/api/drafts/update', { id: 'ffffffffffffffff', patch: { state: 'ready' } })).status).toBe(404);
    expect((await send('/api/drafts/update', { id: '../../etc', patch: { state: 'ready' } })).status).toBe(400);
  });
  it('puts drafts under an epic, refusing loops, and frees them when the epic is discarded', async () => {
    const { body } = await get('/api/drafts');
    const [a, b, c] = body.drafts.map((d: { id: string }) => d.id);
    let snap = JSON.parse((await send('/api/drafts/update', { id: b, patch: { parent: { kind: 'draft', id: a } } })).body);
    expect(snap.drafts[0].children).toEqual([b]);
    expect(snap.drafts[1].parent).toEqual({ kind: 'draft', id: a });
    expect((await send('/api/drafts/update', { id: a, patch: { parent: { kind: 'draft', id: b } } })).status).toBe(400); // a loop
    expect((await send('/api/drafts/update', { id: a, patch: { parent: { kind: 'draft', id: a } } })).status).toBe(400); // itself
    expect((await send('/api/drafts/update', { id: a, patch: { parent: { kind: 'draft', id: 'ffffffffffffffff' } } })).status).toBe(400);
    for (const parent of [{ kind: 'issue', number: 0 }, { kind: 'issue', number: '7' }, { kind: 'issue', number: 7, extra: 1 }, { kind: 'other' }, 'a']) {
      expect((await send('/api/drafts/update', { id: c, patch: { parent } })).status, JSON.stringify(parent)).toBe(400);
    }
    snap = JSON.parse((await send('/api/drafts/update', { id: c, patch: { parent: { kind: 'issue', number: 7 } } })).body);
    expect(snap.drafts[2].parent).toEqual({ kind: 'issue', number: 7 });
    snap = JSON.parse((await send('/api/drafts/remove', { ids: [a] })).body);
    expect(snap.drafts.find((d: { id: string }) => d.id === b).parent).toBeNull();
    // Re-add a draft so the later tests keep three.
    await send('/api/drafts/add', { text: 'The booking page loses the chosen date', single: true });
    await send('/api/drafts/update', { id: c, patch: { parent: null } });
  });
  it('reads options with the read token, without leaking GitHub ids', async () => {
    const { status, body } = await get('/api/drafts/options');
    expect(status).toBe(200);
    expect(body).toEqual({
      repo: 'acme/booking-app', isPrivate: false, labels: [{ name: 'bug', color: 'd73a4a' }], assignees: [{ login: 'amina', name: 'Amina K' }],
      milestones: [{ number: 3, title: 'Sprint 3', dueOn: '2027-01-10T00:00:00Z' }], issueTypes: [{ name: 'Bug' }],
    });
  });
  it('only targets repositories on this sheet', async () => {
    expect((await send('/api/drafts/target', { repo: 'evil/elsewhere' })).status).toBe(400);
    expect((await send('/api/drafts/target', { repo: 'ACME/booking-app' })).status).toBe(200);
  });
  it('puts new issues on the board only when switched on', async () => {
    expect((await get('/api/drafts')).body.board).toEqual({ title: 'Booking', on: false });
    const on = JSON.parse((await send('/api/drafts/target', { repo: 'acme/booking-app', board: true })).body);
    expect(on.board).toEqual({ title: 'Booking', on: true });
    expect((await files.readDrafts())!.board).toBe(true);
    expect((await send('/api/drafts/target', { repo: 'acme/booking-app', board: 'yes' })).status).toBe(400);
    const off = JSON.parse((await send('/api/drafts/target', { repo: 'acme/booking-app', board: false })).body);
    expect(off.board.on).toBe(false);
  });
  it('cannot edit a published draft, and discards on request', async () => {
    const file = (await files.readDrafts())!;
    const { published } = await import('../src/import/stored.js');
    await files.writeDrafts({ ...file, drafts: [published(file.drafts[0]!, { number: 9, url: 'https://github.com/acme/booking-app/issues/9' }), ...file.drafts.slice(1)] });
    const { body } = await get('/api/drafts');
    expect(body.drafts[0]).toMatchObject({ state: 'published', body: '', issue: { number: 9 }, githubLink: null });
    expect((await send('/api/drafts/update', { id: body.drafts[0].id, patch: { state: 'draft' } })).status).toBe(409);
    const left = JSON.parse((await send('/api/drafts/remove', { ids: body.drafts.map((d: { id: string }) => d.id) })).body);
    expect(left.drafts).toEqual([]);
    expect((await send('/api/drafts/remove', { ids: [] })).status).toBe(400);
  });
});
