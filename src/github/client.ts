// The single place Gloss talks to the network (S14), the read-only guard (S5),
// the one write Gloss can make (S15) and the tokens' only use (S6). Nothing
// else in the codebase calls fetch.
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

type Sent<T> = { data: T; scopes: Scopes };

/** Posts one GraphQL document. Callers run their guard first. */
async function send<T>(token: string, fetchImpl: FetchLike, document: string, variables: Record<string, unknown>): Promise<Sent<T>> {
  // Scrub the token from any text that might surface in an error (S6).
  const scrub = (text: string) => (token ? text.split(token).join('[token]') : text);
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
  const scopes: Scopes = header === null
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
    if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429 || SLOW_DOWN.test(body.message ?? '')) {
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
  return { data: body.data, scopes };
}

export function createClient(token: string, fetchImpl: FetchLike = fetch): GitHubClient {
  let scopes: Scopes | null = null;
  return {
    get scopes() {
      return scopes;
    },
    async query<T>(document: string, variables: Record<string, unknown> = {}): Promise<T> {
      assertReadOnly(document);
      const sent = await send<T>(token, fetchImpl, document, variables);
      scopes = sent.scopes;
      return sent.data;
    },
  };
}

// ---- The one write (S15) -------------------------------------------------
// `gloss import` creates issues. Nothing else in Gloss writes to GitHub, and
// this writer cannot be handed a document: it sends one of the three fixed
// documents below, to the one repository it was made for.

const CREATE_ISSUE = `mutation GlossCreateIssue($input: CreateIssueInput!) {
  createIssue(input: $input) { issue { id number url } }
}`;
const WHO_AM_I = 'query GlossWhoAmI { viewer { login } }';
/** Read-only: can the write token add items to this board? Asked before anything is created. */
const BOARD_ACCESS = 'query GlossBoardAccess($id: ID!) { node(id: $id) { ... on ProjectV2 { title viewerCanUpdate } } }';

/** S15: a document is allowed to write only if it is exactly one createIssue and nothing else. */
export function assertOnlyCreateIssue(document: string): DocumentNode {
  let ast: DocumentNode;
  try {
    ast = parse(document);
  } catch (err) {
    throw new GitHubError(`Invalid GraphQL document: ${(err as Error).message}`, 'blocked');
  }
  const [op, ...rest] = ast.definitions;
  if (rest.length || !op || op.kind !== Kind.OPERATION_DEFINITION || op.operation !== 'mutation') {
    throw new GitHubError('Gloss only writes one thing: a single createIssue.', 'blocked');
  }
  const roots = op.selectionSet.selections;
  const only = roots[0];
  if (roots.length !== 1 || !only || only.kind !== Kind.FIELD || only.name.value !== 'createIssue' || only.directives?.length) {
    throw new GitHubError('Gloss only writes one thing: a single createIssue.', 'blocked');
  }
  return ast;
}
assertOnlyCreateIssue(CREATE_ISSUE);

export const ISSUE_LIMITS = { title: 256, body: 60_000, labels: 10, assignees: 10 } as const;

export type NewIssue = {
  title: string;
  body: string;
  labelIds?: string[];
  assigneeIds?: string[];
  milestoneId?: string | null;
  issueTypeId?: string | null;
  /** Makes it a sub-issue of this issue (an epic). */
  parentIssueId?: string | null;
  /** Puts it on this Project board too. */
  projectId?: string | null;
};

const NODE_ID = /^[A-Za-z0-9_=-]{1,100}$/;

export type IssueWriter = {
  readonly repositoryId: string;
  /** The account the write token belongs to, and the token's scopes when GitHub reports them. */
  whoAmI(): Promise<{ login: string; scopes: Scopes }>;
  createIssue(issue: NewIssue): Promise<{ id: string; number: number; url: string }>;
  /** Whether the write token can put issues on this board: null when it cannot even see it. */
  boardAccess(projectId: string): Promise<{ title: string; canAdd: boolean } | null>;
};

/** A writer pinned to one repository. Its token is used for nothing else. */
export function createIssueWriter(token: string, repositoryId: string, fetchImpl: FetchLike = fetch): IssueWriter {
  if (!/^[A-Za-z0-9_=-]{1,100}$/.test(repositoryId)) throw new GitHubError('Invalid repository id.', 'blocked');
  return {
    repositoryId,
    async whoAmI() {
      assertReadOnly(WHO_AM_I);
      const sent = await send<{ viewer: { login: string } }>(token, fetchImpl, WHO_AM_I, {});
      return { login: sent.data.viewer.login, scopes: sent.scopes };
    },
    async boardAccess(projectId) {
      if (!NODE_ID.test(projectId)) throw new GitHubError('Invalid board.', 'blocked');
      assertReadOnly(BOARD_ACCESS);
      const sent = await send<{ node: { title?: string; viewerCanUpdate?: boolean } | null }>(token, fetchImpl, BOARD_ACCESS, { id: projectId })
        .catch((err) => { if (err instanceof GitHubError && (err.kind === 'not_found' || err.kind === 'scope')) return null; throw err; });
      const node = sent?.data.node;
      return node && typeof node.title === 'string' ? { title: node.title, canAdd: node.viewerCanUpdate === true } : null;
    },
    async createIssue({ title, body, labelIds = [], assigneeIds = [], milestoneId = null, issueTypeId = null, parentIssueId = null, projectId = null }) {
      if (typeof title !== 'string' || !title.trim() || title.length > ISSUE_LIMITS.title) throw new GitHubError(`An issue title must be 1 to ${ISSUE_LIMITS.title} characters.`, 'blocked');
      if (typeof body !== 'string' || body.length > ISSUE_LIMITS.body) throw new GitHubError(`An issue body must be at most ${ISSUE_LIMITS.body} characters.`, 'blocked');
      if (labelIds.length > ISSUE_LIMITS.labels || labelIds.some((id) => !NODE_ID.test(id))) throw new GitHubError('Invalid labels.', 'blocked');
      if (assigneeIds.length > ISSUE_LIMITS.assignees || assigneeIds.some((id) => !NODE_ID.test(id))) throw new GitHubError('Invalid assignees.', 'blocked');
      for (const id of [milestoneId, issueTypeId, parentIssueId, projectId]) if (id !== null && !NODE_ID.test(id)) throw new GitHubError('Invalid milestone, issue type, parent issue or board.', 'blocked');
      assertOnlyCreateIssue(CREATE_ISSUE);
      const input = {
        repositoryId, title, body,
        ...(labelIds.length ? { labelIds } : {}),
        ...(assigneeIds.length ? { assigneeIds } : {}),
        ...(milestoneId ? { milestoneId } : {}),
        ...(issueTypeId ? { issueTypeId } : {}),
        ...(parentIssueId ? { parentIssueId } : {}),
        ...(projectId ? { projectV2Ids: [projectId] } : {}),
      };
      try {
        const sent = await send<{ createIssue: { issue: { id: string; number: number; url: string } } }>(token, fetchImpl, CREATE_ISSUE, { input });
        return sent.data.createIssue.issue;
      } catch (err) {
        if (err instanceof GitHubError && /not accessible|permission|FORBIDDEN/i.test(err.message)) {
          throw new GitHubError('The write token cannot create issues in this repository. Give it "Issues: Read and write" on this repository only.', 'scope');
        }
        throw err;
      }
    },
  };
}

/** S15: what the write token can do, as far as GitHub tells. */
export function checkWriteScopes(scopes: Scopes): string {
  return scopes.kind === 'unknown'
    ? 'Make sure this token has only "Issues: Read and write", on only the repositories you import into.'
    : `This is a classic token (${scopes.scopes.join(', ') || 'no scopes'}): it can do far more than create issues. Use a fine-grained token with only "Issues: Read and write" on this repository.`;
}

/** GitHub's secondary limits, including the one on creating content too quickly. */
const SLOW_DOWN = /secondary rate limit|submitted too quickly|abuse detection/i;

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
  if (errors.some((e) => e.type === 'RATE_LIMITED' || SLOW_DOWN.test(e.message ?? ''))) {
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
