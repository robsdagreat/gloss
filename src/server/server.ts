// The Studio server: bundled UI plus a small JSON API, on 127.0.0.1 only.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApiItem, ApiSnapshot, HumanPatch, OverridePatch, SyncEvent } from '../api-types.js';
import { STATUSES } from '../api-types.js';
import type { RawIssue } from '../github/queries.js';
import { localToday, type Status } from '../status.js';
import type { Config, RepoFiles, Store } from '../store.js';
import { describeChanges, fingerprint, type SyncChanges } from '../sync.js';
import {
  checkMutation, checkSession, checkTransport, LOOPBACK, newSessionToken,
  SECURITY_HEADERS, sessionCookie, tokensEqual, type GuardContext,
} from './guard.js';
import type { StaticFile } from './static.js';
import { buildExport, type ExportKind } from '../export/index.js';

const MAX_BODY = 64 * 1024;
const LIMITS = { summary: 500, reporter: 120, notes: 2000, overrideNote: 200 };

export type StudioDeps = {
  files: RepoFiles;
  config: Config;
  staticFiles: Map<string, StaticFile>;
  /** Fetches from GitHub; outside the store lock. Throws with a user-facing message on failure. */
  fetchIssues: (onLog: (line: string) => void) => Promise<RawIssue[]>;
  /** Merges into the store; always run under the lock. */
  merge: (issues: RawIssue[]) => Promise<SyncChanges>;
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

/** One in-process lock for every read-modify-write of the store. */
function createLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

export function toSnapshot(store: Store, config: Config, now: Date): ApiSnapshot {
  const items: ApiItem[] = Object.values(store.items)
    .filter((it) => it.github.inScope)
    .sort((a, b) => b.github.number - a.github.number)
    .map(({ github: g, human: h, status }) => ({
      number: g.number,
      title: g.title,
      url: g.url,
      state: g.state,
      prs: g.prs,
      target: g.target,
      closedAt: g.closedAt,
      derived: status,
      reporterFromGitHub: g.reporterFromGitHub,
      summary: h.summary,
      reporter: h.reporter,
      notes: h.notes,
      override: h.override ? { status: h.override.status, note: h.override.note } : null,
    }));
  return {
    repo: { owner: config.repo.owner, name: config.repo.name },
    project: config.project ? { number: config.project.number, title: config.project.title } : null,
    statusLabels: config.statusLabels,
    delayedEnabled: config.targetField !== null,
    lastSync: store.lastSync,
    today: localToday(now),
    items,
  };
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseHumanPatch(body: unknown): HumanPatch {
  if (!isRecord(body)) throw new HttpError(400, 'Expected an object');
  const patch: HumanPatch = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'summary' && key !== 'reporter' && key !== 'notes') throw new HttpError(400, `Unknown field: ${key}`);
    if (typeof value !== 'string') throw new HttpError(400, `${key} must be text`);
    if (value.length > LIMITS[key]) throw new HttpError(400, `${key} is longer than ${LIMITS[key]} characters`);
    patch[key] = value.trim();
  }
  return patch;
}

export function parseOverride(body: unknown): OverridePatch {
  if (body === null) return null;
  if (!isRecord(body)) throw new HttpError(400, 'Expected an object or null');
  const { status, note, ...rest } = body;
  if (Object.keys(rest).length) throw new HttpError(400, 'Unknown fields');
  if (typeof status !== 'string' || !STATUSES.includes(status as Status)) throw new HttpError(400, 'Unknown status');
  if (typeof note !== 'string' || note.length > LIMITS.overrideNote) throw new HttpError(400, 'note must be short text');
  return { status: status as Status, note: note.trim() };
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

  const snapshot = () => lock(async () => toSnapshot(await deps.files.readStore(deps.config.repo.id), deps.config, now()));

  const editItem = (n: number, edit: (item: Store['items'][string]) => void) =>
    lock(async () => {
      const store = await deps.files.readStore(deps.config.repo.id);
      const item = store.items[String(n)];
      if (!item || !item.github.inScope) throw new HttpError(404, `No issue #${n}`);
      edit(item);
      await deps.files.writeStore(store);
      return toSnapshot(store, deps.config, now()).items.find((i) => i.number === n)!;
    });

  async function streamSync(res: ServerResponse) {
    if (syncing) return json(res, 409, { error: 'A sync is already running' });
    syncing = true;
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8' });
    const emit = (event: SyncEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const stamp = () => now().toTimeString().slice(0, 5);
    try {
      emit({ type: 'log', line: `${stamp()} reading ${deps.config.repo.owner}/${deps.config.repo.name} from GitHub…` });
      const issues = await deps.fetchIssues((line) => emit({ type: 'log', line: `${stamp()} ${line}` }));
      const changes = await lock(() => deps.merge(issues));
      const lines = describeChanges(changes, deps.config.statusLabels);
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
      const out = buildExport(await snapshot(), exp[1] as ExportKind);
      return send(res, 200, out.body, out.type, {
        'content-disposition': `attachment; filename="${out.filename}"`,
        // If the report were ever rendered on Studio's origin, sandbox it away from the session.
        ...(exp[1] === 'html' ? { 'content-security-policy': `sandbox; ${SECURITY_HEADERS['content-security-policy']}` } : {}),
      });
    }

    // Everything else changes state.
    const mutation = checkMutation(method, req.headers, ctx);
    if (!mutation.ok) return json(res, mutation.status, { error: mutation.reason });

    if (path === '/api/sync') {
      await readJson(req);
      return streamSync(res);
    }
    const item = /^\/api\/items\/(\d{1,9})$/.exec(path);
    if (item) {
      const patch = parseHumanPatch(await readJson(req));
      return json(res, 200, await editItem(Number(item[1]), (it) => Object.assign(it.human, patch)));
    }
    const override = /^\/api\/items\/(\d{1,9})\/override$/.exec(path);
    if (override) {
      const patch = parseOverride(await readJson(req));
      return json(res, 200, await editItem(Number(override[1]), (it) => {
        it.human.override = patch ? { ...patch, fingerprint: fingerprint(it.github) } : null;
      }));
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
