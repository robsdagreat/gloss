// The single place Gloss talks to the network (S14), the read-only guard (S5)
// and the token's only use (S6). Nothing else in the codebase calls fetch.
import { Kind, parse, type DocumentNode } from 'graphql';

export const GITHUB_API_ORIGIN = 'https://api.github.com';
const GRAPHQL_URL = `${GITHUB_API_ORIGIN}/graphql`;

export type GitHubErrorKind =
  | 'auth' // token missing, expired or revoked
  | 'scope' // token lacks a needed permission (e.g. read:project)
  | 'sso' // organization requires SAML SSO authorization for this token
  | 'not_found' // repo or project not visible to this token
  | 'rate_limit'
  | 'network'
  | 'blocked' // Gloss refused to send the request (mutation, foreign host)
  | 'other';

export class GitHubError extends Error {
  constructor(message: string, readonly kind: GitHubErrorKind) {
    super(message);
    this.name = 'GitHubError';
  }
}

/** Rejects any document that is not purely queries (S5). Parsed, not pattern-matched. */
export function assertReadOnly(document: string): DocumentNode {
  let ast: DocumentNode;
  try {
    ast = parse(document);
  } catch (err) {
    throw new GitHubError(`Invalid GraphQL document: ${(err as Error).message}`, 'blocked');
  }
  let operations = 0;
  for (const def of ast.definitions) {
    if (def.kind === Kind.OPERATION_DEFINITION) {
      operations++;
      if (def.operation !== 'query') {
        throw new GitHubError(`Gloss is read-only and refuses to send a ${def.operation}.`, 'blocked');
      }
    } else if (def.kind !== Kind.FRAGMENT_DEFINITION) {
      throw new GitHubError('Gloss only sends queries and fragments.', 'blocked');
    }
  }
  if (operations === 0) throw new GitHubError('GraphQL document has no query.', 'blocked');
  return ast;
}

/** Only https://api.github.com is ever contacted (S14). */
export function assertAllowedUrl(url: string): URL {
  const parsed = new URL(url);
  if (parsed.origin !== GITHUB_API_ORIGIN) {
    throw new GitHubError(`Gloss only contacts ${GITHUB_API_ORIGIN}, refused ${parsed.origin}.`, 'blocked');
  }
  return parsed;
}

type GraphQLErrorItem = { type?: string; message?: string };

export type Scopes =
  | { kind: 'classic'; scopes: string[] } // classic OAuth or PAT: header present
  | { kind: 'unknown' }; // fine-grained PAT or app token: no header

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type GitHubClient = {
  query<T>(document: string, variables?: Record<string, unknown>): Promise<T>;
  /** Scopes reported by the last response, if any. */
  readonly scopes: Scopes | null;
};

export function createClient(token: string, fetchImpl: FetchLike = fetch): GitHubClient {
  // Scrub the token from any text that might surface in an error (S6).
  const scrub = (text: string) => (token ? text.split(token).join('[token]') : text);
  let scopes: Scopes | null = null;

  return {
    get scopes() {
      return scopes;
    },
    async query<T>(document: string, variables: Record<string, unknown> = {}): Promise<T> {
      assertReadOnly(document);
      assertAllowedUrl(GRAPHQL_URL);

      let res: Response;
      try {
        res = await fetchImpl(GRAPHQL_URL, {
          method: 'POST',
          redirect: 'error', // a redirect could carry the token to another host
          headers: {
            authorization: `bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/vnd.github+json',
            'user-agent': 'gloss-cli',
          },
          body: JSON.stringify({ query: document, variables }),
        });
      } catch (err) {
        throw new GitHubError(scrub(`Could not reach GitHub: ${(err as Error).message}`), 'network');
      }

      const header = res.headers.get('x-oauth-scopes');
      scopes = header === null
        ? { kind: 'unknown' }
        : { kind: 'classic', scopes: header.split(',').map((s) => s.trim()).filter(Boolean) };

      const sso = res.headers.get('x-github-sso');
      let body: { data?: T; errors?: GraphQLErrorItem[]; message?: string } = {};
      try {
        body = (await res.json()) as typeof body;
      } catch {
        // non-JSON body: fall through to status handling
      }

      if (res.status === 401) {
        throw new GitHubError('GitHub rejected the token. Run `gh auth login` again.', 'auth');
      }
      if (res.status === 403 || res.status === 429) {
        if (sso) throw new GitHubError(ssoMessage(), 'sso');
        if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) {
          throw new GitHubError('GitHub rate limit reached. Try again in a few minutes.', 'rate_limit');
        }
        throw new GitHubError(scrub(`GitHub refused the request: ${body.message ?? res.status}`), 'other');
      }
      if (!res.ok) {
        throw new GitHubError(scrub(`GitHub returned HTTP ${res.status}: ${body.message ?? ''}`.trim()), 'other');
      }

      if (body.errors?.length) {
        throw classifyGraphQLErrors(body.errors, sso, scrub);
      }
      if (body.data === undefined) throw new GitHubError('GitHub returned no data.', 'other');
      return body.data;
    },
  };
}

function ssoMessage() {
  return 'This organization requires SSO. Authorize your token for it: run `gh auth refresh`, or open github.com/settings/tokens and choose "Configure SSO".';
}

function classifyGraphQLErrors(errors: GraphQLErrorItem[], sso: string | null, scrub: (s: string) => string): GitHubError {
  const first = errors[0] ?? {};
  const message = scrub(first.message ?? 'Unknown GitHub error');
  if (errors.some((e) => e.type === 'INSUFFICIENT_SCOPES')) {
    return new GitHubError(
      'Your token cannot read GitHub Projects. Run `gh auth refresh -s read:project`, then try again.',
      'scope',
    );
  }
  if (sso || errors.some((e) => /SAML|SSO/i.test(e.message ?? ''))) {
    return new GitHubError(ssoMessage(), 'sso');
  }
  if (errors.some((e) => e.type === 'NOT_FOUND')) return new GitHubError(message, 'not_found');
  if (errors.some((e) => e.type === 'RATE_LIMITED')) {
    return new GitHubError('GitHub rate limit reached. Try again in a few minutes.', 'rate_limit');
  }
  return new GitHubError(message, 'other');
}

// Scopes Gloss can use. Classic tokens have no read-only scope for private
// repos, so `repo` is needed there; everything else is broader than needed.
const NEEDED = new Set(['repo', 'public_repo', 'read:project', 'read:org']);

export type ScopeReport =
  | { ok: true; note?: string }
  | { ok: true; warning: string }
  | { ok: false; missingProject: true };

/** S5: warn when the token can do more than read, and spot a missing Projects scope. */
export function checkScopes(scopes: Scopes | null, needProjects: boolean): ScopeReport {
  if (!scopes || scopes.kind === 'unknown') {
    return { ok: true, note: 'Token scopes cannot be checked (fine-grained or app token). Gloss still only reads.' };
  }
  const has = new Set(scopes.scopes);
  if (needProjects && !has.has('read:project') && !has.has('project')) return { ok: false, missingProject: true };
  const extra = scopes.scopes.filter((s) => !NEEDED.has(s));
  if (extra.length > 0 || has.has('repo')) {
    const list = [...extra, ...(has.has('repo') ? ['repo (write)'] : [])].join(', ');
    return {
      ok: true,
      warning: `Your token can do more than read (${list}). Gloss only reads; for a hard guarantee set GLOSS_GITHUB_TOKEN to a fine-grained read-only token.`,
    };
  }
  return { ok: true };
}
