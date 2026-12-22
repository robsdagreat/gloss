// Request checks for the Studio server (S1–S4). Pure functions so every rule
// can be tested without a socket.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export const LOOPBACK = '127.0.0.1';

export type GuardContext = { port: number; token: string };

export type Verdict =
  | { ok: true }
  | { ok: false; status: number; reason: string };

export const newSessionToken = () => randomBytes(32).toString('base64url');

/** Cookies are not scoped by port, so the name carries it: two Studios never clash. */
export const cookieName = (port: number) => `gloss_${port}`;

export function sessionCookie(ctx: GuardContext): string {
  return `${cookieName(ctx.port)}=${ctx.token}; HttpOnly; SameSite=Strict; Path=/`;
}

export function tokensEqual(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const one = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h);

/**
 * Checks every request must pass, before routing:
 * - Host is exactly 127.0.0.1:<port> (blocks DNS rebinding, S3)
 * - Origin, when sent, is exactly http://127.0.0.1:<port> (S3)
 * - Sec-Fetch-Site, when sent, is same-origin or none, except for a top-level
 *   page navigation (the terminal link may be clicked from another app or
 *   page; it still needs the link token or cookie, and a SameSite=Strict
 *   cookie is never sent cross-site)
 * - no OPTIONS: no CORS preflight can ever succeed (S4)
 */
export function checkTransport(method: string, headers: IncomingHttpHeaders, ctx: GuardContext, path: string): Verdict {
  const self = `${LOOPBACK}:${ctx.port}`;
  if (one(headers.host) !== self) return { ok: false, status: 421, reason: 'Unexpected Host header' };
  const origin = one(headers.origin);
  if (origin !== undefined && origin !== `http://${self}`) return { ok: false, status: 403, reason: 'Cross-origin request refused' };
  const site = one(headers['sec-fetch-site']);
  // Never for /api/: a page on another local port is "same-site" and would get the
  // Strict cookie, so it could otherwise navigate to data or force downloads.
  const navigation = method === 'GET' && !path.startsWith('/api/')
    && one(headers['sec-fetch-mode']) === 'navigate' && one(headers['sec-fetch-dest']) === 'document';
  if (site !== undefined && site !== 'same-origin' && site !== 'none' && !navigation) {
    return { ok: false, status: 403, reason: 'Cross-site request refused' };
  }
  if (method === 'OPTIONS') return { ok: false, status: 405, reason: 'Method not allowed' };
  return { ok: true };
}

export function checkSession(headers: IncomingHttpHeaders, ctx: GuardContext): Verdict {
  const value = readCookie(one(headers.cookie), cookieName(ctx.port));
  return tokensEqual(value, ctx.token) ? { ok: true } : { ok: false, status: 401, reason: 'Not signed in to this Studio session' };
}

/**
 * State-changing calls (S4): POST only, same Origin present, JSON body and a
 * custom header. The custom header and JSON content type force a CORS
 * preflight from any other origin, and preflights always fail here.
 */
export function checkMutation(method: string, headers: IncomingHttpHeaders, ctx: GuardContext): Verdict {
  if (method !== 'POST') return { ok: false, status: 405, reason: 'Use POST' };
  if (one(headers.origin) !== `http://${LOOPBACK}:${ctx.port}`) return { ok: false, status: 403, reason: 'Origin header required' };
  if (one(headers['x-gloss']) !== '1') return { ok: false, status: 403, reason: 'Missing X-Gloss header' };
  const type = one(headers['content-type'])?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return { ok: false, status: 415, reason: 'Expected application/json' };
  return { ok: true };
}

/** Sent on every response. No Access-Control-* header is ever sent (S4). */
export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cache-control': 'no-store',
};
