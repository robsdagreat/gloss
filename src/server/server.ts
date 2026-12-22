// The Studio server: bundled UI plus a small JSON API, on 127.0.0.1 only.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SyncEvent } from '../api-types.js';
import type { SheetRead } from '../commands/common.js';
import { saveSync } from '../commands/common.js';
import type { Config, SheetFiles, Store } from '../store.js';
import { describeChanges, fingerprint, reresolve } from '../sync.js';
import {
  checkMutation, checkSession, checkTransport, LOOPBACK, newSessionToken,
  SECURITY_HEADERS, sessionCookie, tokensEqual, type GuardContext,
} from './guard.js';
import type { StaticFile } from './static.js';
import { buildExport, type ExportKind } from '../export/index.js';
import { htmlReport } from '../export/html.js';
import { styleFromQuery } from '../export-style.js';
import { parseIssueRanges } from '../ranges.js';
import { scopeSnapshot } from '../report-model.js';
import { applySetup, HttpError, parseItemsPatch, parseOverride, toSnapshot } from './api.js';
import { randomBytes } from 'node:crypto';
import type { ApiImportOptions } from '../api-types.js';
import type { ImportTarget } from '../github/queries.js';
import { addDrafts, emptyDrafts, type DraftsFile } from '../import/stored.js';
import { applyDraftPatch, checkParents, parseAdd, parseRemove, parseTarget, parseUpdate, sheetRepos, toDraftsSnapshot, toImportOptions } from './drafts-api.js';

export { toSnapshot } from './api.js';

const MAX_BODY = 256 * 1024; // a bulk edit lists row keys

export type StudioDeps = {
  files: SheetFiles;
  config: Config;
  staticFiles: Map<string, StaticFile>;
  /** Reads the sheet from GitHub; outside the store lock. Throws with a user-facing message on failure. */
  read: (config: Config, onLog: (line: string) => void) => Promise<SheetRead>;
  /** Reads a repository's labels, people, milestones and issue types for the Import page. Read token only. */
  importTarget?: (repo: string) => Promise<ImportTarget>;
  now?: () => Date;
};

export type Studio = {
  server: Server;
  port: number;
  /** One-time link for the terminal. Using it sets the session cookie. */
  url: string;
  /** Issues another one-time link (the first is spent once opened). */
  newLink: () => string;
  close: () => Promise<void>;
};

/** One in-process lock for every read-modify-write of the config and store. */
function createLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, ...extra });
  res.end(body);
}
const json = (res: ServerResponse, status: number, value: unknown) =>
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');

const BOOTSTRAP_PAGE = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Gloss Studio</title>
<p>Opening Gloss Studio… <a href="/">Continue</a></p>`;

const SIGN_IN_PAGE = `<!doctype html><meta charset="utf-8"><title>Gloss Studio</title>
<p>This Studio session needs the link printed in your terminal. Run <code>gloss studio</code> and open the link it shows.</p>`;

export async function startStudio(deps: StudioDeps): Promise<Studio> {
  // The cookie secret never appears in a URL. Links carry separate one-time
  // tokens: a link left in browser history or seen in a process list is spent.
  const cookieSecret = newSessionToken();
  const linkTokens = new Set<string>();
  const issueLink = () => {
    const t = newSessionToken();
    linkTokens.add(t);
    return `http://${LOOPBACK}:${ctx.port}/?token=${t}`;
  };
  const spendLink = (candidate: string): boolean => {
    for (const t of linkTokens) {
      if (tokensEqual(candidate, t)) {
        linkTokens.delete(t);
        return true;
      }
    }
    return false;
  };
  const lock = createLock();
  const now = deps.now ?? (() => new Date());
  let ctx: GuardContext = { port: 0, token: cookieSecret };
  let syncing = false;

  let config = deps.config;
  const optionsCache = new Map<string, ApiImportOptions>();

  const readDrafts = async (): Promise<DraftsFile> => {
    const file = (await deps.files.readDrafts()) ?? emptyDrafts(null);
    const repos = sheetRepos(config);
    return file.repo && repos.includes(file.repo) ? file : { ...file, repo: repos[0] ?? null };
  };
  /** Changes the drafts under the lock, then answers with all of them. */
  const editDrafts = (change: (file: DraftsFile) => DraftsFile | Promise<DraftsFile>, extra: Record<string, unknown> = {}) =>
    lock(async () => {
      const next = await change(await readDrafts());
      await deps.files.writeDrafts(next);
      return { ...toDraftsSnapshot(next, config), ...extra };
    });
  const snapshot = () => lock(async () => toSnapshot(await deps.files.readStore(config), config, now()));

  /** Edits rows under the lock, then answers with the whole new snapshot. */
  const editItems = (keys: string[], edit: (item: Store['items'][string]) => void) =>
    lock(async () => {
      const store = await deps.files.readStore(config);
      const items = keys.map((k) => store.items[k]);
      if (items.some((it) => !it || !it.github.inScope)) throw new HttpError(404, 'One or more rows are not on this sheet');
      for (const it of items) edit(it!);
      await deps.files.writeStore(store);
      return toSnapshot(store, config, now());
    });

  async function streamSync(res: ServerResponse) {
    if (syncing) return json(res, 409, { error: 'A sync is already running' });
    syncing = true;
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8' });
    const emit = (event: SyncEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const stamp = () => now().toTimeString().slice(0, 5);
    try {
      emit({ type: 'log', line: `${stamp()} reading ${config.sheet.kind === 'project' ? config.project!.title : 'issues'} from GitHub…` });
      const read = await deps.read(config, (line) => emit({ type: 'log', line: `${stamp()} ${line}` }));
      const changes = await lock(async () => {
        const result = await saveSync(deps.files, config, read);
        config = result.config;
        return result.changes;
      });
      const lines = describeChanges(changes, config);
      for (const line of lines) emit({ type: 'log', line: `${stamp()} ${line}` });
      emit({ type: 'log', line: `${stamp()} done · ${changes.total} issues · ${lines.length ? 'rows changed' : 'no rows changed'}` });
      emit({ type: 'done', snapshot: await snapshot() });
    } catch (err) {
      emit({ type: 'error', message: (err as Error).message || 'Sync failed' });
    } finally {
      syncing = false;
      res.end();
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}:${ctx.port}`);
    const transport = checkTransport(method, req.headers, ctx, url.pathname);
    if (!transport.ok) return send(res, transport.status, transport.reason, 'text/plain; charset=utf-8');

    // Bootstrap: a one-time link token is swapped for the session cookie (S2).
    if (url.pathname === '/' && url.searchParams.has('token')) {
      if (method !== 'GET' || !spendLink(url.searchParams.get('token') ?? '')) {
        return send(res, 403, 'This link is not valid or was already used. Run gloss studio again for a new link.', 'text/plain; charset=utf-8');
      }
      // Not a 302: after a cross-site navigation the redirect stays cross-site and
      // the SameSite=Strict cookie would not be sent. A same-origin refresh is.
      return send(res, 200, BOOTSTRAP_PAGE, 'text/html; charset=utf-8', { 'set-cookie': sessionCookie(ctx) });
    }

    const session = checkSession(req.headers, ctx);
    if (!session.ok) {
      if (url.pathname.startsWith('/api/')) return json(res, 401, { error: session.reason });
      return send(res, 401, SIGN_IN_PAGE, 'text/html; charset=utf-8');
    }

    if (url.pathname.startsWith('/api/')) return handleApi(method, url, req, res);

    if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    const file = deps.staticFiles.get(url.pathname === '/' ? '/index.html' : url.pathname);
    if (!file) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    return send(res, 200, method === 'HEAD' ? '' : file.body, file.type);
  }

  async function handleApi(method: string, url: URL, req: IncomingMessage, res: ServerResponse) {
    const path = url.pathname;
    if (path === '/api/snapshot') {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET' });
      return json(res, 200, await snapshot());
    }

    // Downloads only read: GET, cookie required (checked above), always an attachment.
    const exp = /^\/api\/export\/(xlsx|csv|html)$/.exec(path);
    if (exp) {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET' });
      let snap = await snapshot();
      const issues = url.searchParams.get('issues');
      if (issues !== null) {
        const parsed = parseIssueRanges(issues, snap.sheet.repos);
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        snap = scopeSnapshot(snap, parsed.ranges);
      }
      const out = buildExport(snap, exp[1] as ExportKind);
      return send(res, 200, out.body, out.type, {
        'content-disposition': `attachment; filename="${out.filename}"`,
        // If the report were ever rendered on Studio's origin, sandbox it away from the session.
        ...(exp[1] === 'html' ? { 'content-security-policy': `sandbox; ${SECURITY_HEADERS['content-security-policy']}` } : {}),
      });
    }

    // The HTML report as it would download, for the Preview page's frame. Read-only; the style in
    // the query is only tried, never saved. Sandboxed (no scripts, its own origin), and only
    // Studio itself may frame it.
    if (path === '/api/preview/html') {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET' });
      let snap = await snapshot();
      const issues = url.searchParams.get('issues');
      if (issues) {
        const parsed = parseIssueRanges(issues, snap.sheet.repos);
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        snap = scopeSnapshot(snap, parsed.ranges);
      }
      const style = styleFromQuery(url.searchParams);
      if (!style.ok) return json(res, 400, { error: style.error });
      const { html, csp } = htmlReport({ ...snap, style: style.style });
      return send(res, 200, html, 'text/html; charset=utf-8', {
        'content-security-policy': `sandbox; ${csp}; frame-ancestors 'self'`,
        'x-frame-options': 'SAMEORIGIN',
      });
    }

    if (path === '/api/drafts') {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET' });
      return json(res, 200, toDraftsSnapshot(await lock(readDrafts), config));
    }
    if (path === '/api/drafts/options') {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET' });
      const { repo } = await lock(readDrafts);
      if (!repo) return json(res, 404, { error: 'This sheet has no repository yet. Run a sync first.' });
      const cached = url.searchParams.get('refresh') ? undefined : optionsCache.get(repo);
      if (cached) return json(res, 200, cached);
      if (!deps.importTarget) return json(res, 503, { error: 'No GitHub login. Run `gh auth login`, then restart gloss studio.' });
      try {
        const options = toImportOptions(await deps.importTarget(repo));
        optionsCache.set(repo, options);
        return json(res, 200, options);
      } catch (err) {
        return json(res, 502, { error: (err as Error).message || 'Could not read the repository from GitHub' });
      }
    }

    // Everything else changes state.
    const mutation = checkMutation(method, req.headers, ctx);
    if (!mutation.ok) return json(res, mutation.status, { error: mutation.reason });

    if (path === '/api/sync') {
      await readJson(req);
      return streamSync(res);
    }
    if (path === '/api/items') {
      const { keys, patch, useForNewIssues } = parseItemsPatch(await readJson(req));
      if (useForNewIssues) {
        await lock(async () => {
          config = { ...config, newIssueReporter: patch.reporter ?? '' };
          await deps.files.writeConfig(config);
        });
      }
      return json(res, 200, await editItems(keys, (it) => Object.assign(it.human, patch)));
    }
    if (path === '/api/override') {
      const { key, override } = parseOverride(await readJson(req), config);
      return json(res, 200, await editItems([key], (it) => {
        it.human.override = override ? { ...override, fingerprint: fingerprint(it.github) } : null;
      }));
    }
    if (path === '/api/setup') {
      const body = await readJson(req);
      return json(res, 200, await lock(async () => {
        const result = applySetup(config, body);
        config = result.config;
        await deps.files.writeConfig(config);
        let store = await deps.files.readStore(config);
        if (result.reresolve) {
          store = reresolve(store, config);
          await deps.files.writeStore(store);
        }
        return toSnapshot(store, config, now());
      }));
    }
    if (path === '/api/drafts/add') {
      const add = parseAdd(await readJson(req));
      let result: { added: number; skipped: { text: string; reason: string }[] } = { added: 0, skipped: [] };
      const snap = await editDrafts((file) => {
        const out = addDrafts(file, add.text, add, now(), () => randomBytes(8).toString('hex'));
        result = { added: out.added, skipped: out.skipped.map((s) => ({ text: s.text.slice(0, 200), reason: s.reason })) };
        return out.file;
      });
      return json(res, 200, { ...snap, ...result });
    }
    if (path === '/api/drafts/update') {
      const { id, patch } = parseUpdate(await readJson(req));
      return json(res, 200, await editDrafts((file) => {
        const i = file.drafts.findIndex((d) => d.id === id);
        if (i < 0) throw new HttpError(404, 'No such draft');
        const drafts = [...file.drafts];
        drafts[i] = applyDraftPatch(drafts[i]!, patch);
        const next = { ...file, drafts };
        if ('parent' in patch) checkParents(next, id);
        return next;
      }));
    }
    if (path === '/api/drafts/remove') {
      const ids = new Set(parseRemove(await readJson(req)));
      // Sub-issues of a discarded epic stay, with no epic.
      return json(res, 200, await editDrafts((file) => ({
        ...file,
        drafts: file.drafts.filter((d) => !ids.has(d.id))
          .map((d) => (d.parent?.kind === 'draft' && ids.has(d.parent.id) && d.state !== 'published' ? { ...d, parent: null } : d)),
      })));
    }
    if (path === '/api/drafts/target') {
      const { repo, board } = parseTarget(await readJson(req), config);
      // Issue numbers belong to one repository: epics given by number are cleared when it changes.
      return json(res, 200, await editDrafts((file) => ({
        ...file, repo, ...(board !== undefined ? { board } : {}),
        drafts: repo === file.repo ? file.drafts
          : file.drafts.map((d) => (d.parent?.kind === 'issue' && d.state !== 'published' ? { ...d, parent: null } : d)),
      })));
    }
    return json(res, 404, { error: 'Not found' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      json(res, 500, { error: 'Internal error' });
    });
  });
  // Port 0: the OS picks a free random port (S1). Literal loopback address, never "localhost".
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  ctx = { port, token: cookieSecret };

  return {
    server,
    port,
    url: issueLink(),
    newLink: issueLink,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
