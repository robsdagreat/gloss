import { describe, expect, it, vi } from 'vitest';
import { assertAllowedUrl, assertReadOnly, checkScopes, createClient, GitHubError } from '../src/github/client.js';

const FAKE = 'gho_FAKEtoken1234567890abcdefghijklmn';

function respond(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status: init.status ?? 200, headers: init.headers }));
}

describe('read-only guard (S5)', () => {
  it('allows queries and fragments', () => {
    expect(() => assertReadOnly('query { viewer { login } }')).not.toThrow();
    expect(() => assertReadOnly('{ viewer { ...F } } fragment F on User { login }')).not.toThrow();
  });
  it('rejects a mutation', () => {
    expect(() => assertReadOnly('mutation { addStar(input: {starrableId: "x"}) { clientMutationId } }')).toThrow(GitHubError);
  });
  it('rejects a mutation hidden among queries', () => {
    expect(() => assertReadOnly('query A { viewer { login } } mutation B { x }')).toThrow(/read-only/);
  });
  it('rejects a subscription', () => {
    expect(() => assertReadOnly('subscription { x }')).toThrow(/subscription/);
  });
  it('is not fooled by a comment before the mutation', () => {
    expect(() => assertReadOnly('# query\nmutation { x }')).toThrow(/mutation/);
  });
  it('allows "mutation" as text inside strings or names', () => {
    expect(() => assertReadOnly('query mutationLike { search(query: "mutation { x }", type: ISSUE, first: 1) { issueCount } }')).not.toThrow();
  });
  it('rejects schema definitions and garbage', () => {
    expect(() => assertReadOnly('type Foo { a: Int }')).toThrow(GitHubError);
    expect(() => assertReadOnly('not graphql')).toThrow(GitHubError);
  });
  it('never sends a mutation over the network', async () => {
    const fetchImpl = respond({ data: {} });
    const client = createClient(FAKE, fetchImpl);
    await expect(client.query('mutation { x }')).rejects.toThrow(GitHubError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('network allowlist (S14)', () => {
  it('allows only https://api.github.com', () => {
    expect(() => assertAllowedUrl('https://api.github.com/graphql')).not.toThrow();
    for (const url of ['http://api.github.com/graphql', 'https://evil.example/graphql', 'https://api.github.com.evil.example/', 'https://github.example.com/api/graphql']) {
      expect(() => assertAllowedUrl(url), url).toThrow(GitHubError);
    }
  });
  it('posts to api.github.com and refuses redirects', async () => {
    const fetchImpl = respond({ data: { viewer: { login: 'x' } } });
    await createClient(FAKE, fetchImpl).query('{ viewer { login } }');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/graphql');
    expect(init.redirect).toBe('error');
  });
});

describe('token never leaks (S6)', () => {
  const cases: [string, ReturnType<typeof vi.fn>][] = [
    ['network error', vi.fn(async () => { throw new Error(`connect failed for ${FAKE}`); })],
    ['HTTP error', respond({ message: `bad ${FAKE}` }, { status: 500 })],
    ['GraphQL error', respond({ errors: [{ type: 'SOMETHING', message: `echo ${FAKE}` }] })],
    ['401', respond({ message: 'Bad credentials' }, { status: 401 })],
  ];
  for (const [name, fetchImpl] of cases) {
    it(`scrubs the token from a ${name}`, async () => {
      const err = await createClient(FAKE, fetchImpl).query('{ viewer { login } }').catch((e) => e);
      expect(err).toBeInstanceOf(GitHubError);
      expect(String(err.message)).not.toContain(FAKE);
      expect(JSON.stringify(err)).not.toContain(FAKE);
      expect(String(err.stack)).not.toContain(FAKE);
    });
  }
});

describe('error classification', () => {
  it('maps a missing Projects scope to the refresh hint', async () => {
    const err = await createClient(FAKE, respond({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'needs read:project' }] }))
      .query('{ viewer { login } }').catch((e) => e);
    expect(err.kind).toBe('scope');
    expect(err.message).toContain('gh auth refresh -s read:project');
  });
  it('tells SSO apart from not found', async () => {
    const sso = await createClient(FAKE, respond({ errors: [{ type: 'FORBIDDEN', message: 'Resource protected by organization SAML enforcement.' }] }, { headers: { 'x-github-sso': 'partial-results; organizations=1' } }))
      .query('{ viewer { login } }').catch((e) => e);
    expect(sso.kind).toBe('sso');
    const nf = await createClient(FAKE, respond({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: "Could not resolve to a Repository with the name 'a/b'." }] }))
      .query('{ viewer { login } }').catch((e) => e);
    expect(nf.kind).toBe('not_found');
  });
  it('reads scopes from the response header', async () => {
    const client = createClient(FAKE, respond({ data: {} }, { headers: { 'x-oauth-scopes': 'repo, read:project' } }));
    await client.query('{ viewer { login } }');
    expect(client.scopes).toEqual({ kind: 'classic', scopes: ['repo', 'read:project'] });
  });
});

describe('scope check (S5)', () => {
  it('cannot check fine-grained tokens', () => {
    expect(checkScopes({ kind: 'unknown' }, true)).toMatchObject({ ok: true, note: expect.stringContaining('cannot be checked') });
  });
  it('flags a missing project scope only when a Project is used', () => {
    expect(checkScopes({ kind: 'classic', scopes: ['repo'] }, true)).toEqual({ ok: false, missingProject: true });
    expect(checkScopes({ kind: 'classic', scopes: ['public_repo'] }, false)).toEqual({ ok: true });
  });
  it('warns about broad scopes in one line', () => {
    const r = checkScopes({ kind: 'classic', scopes: ['gist', 'project', 'read:org', 'repo', 'workflow'] }, true);
    expect(r).toMatchObject({ ok: true, warning: expect.stringContaining('GLOSS_GITHUB_TOKEN') });
    expect((r as { warning: string }).warning).not.toContain('\n');
  });
});
