import { describe, expect, it, vi } from 'vitest';
import { assertAllowedUrl, assertOnlyCreateIssue, assertReadOnly, checkScopes, checkWriteScopes, createClient, createIssueWriter, GitHubError } from '../src/github/client.js';
import { resolveWriteToken } from '../src/github/token.js';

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

describe('the one write: createIssue only, one repository (S15)', () => {
  it('allows exactly one createIssue and nothing else', () => {
    expect(() => assertOnlyCreateIssue('mutation ($i: CreateIssueInput!) { createIssue(input: $i) { issue { number } } }')).not.toThrow();
    const refused = [
      'mutation { deleteIssue(input: {issueId: "x"}) { clientMutationId } }',
      'mutation { createIssue(input: {}) { issue { number } } closeIssue(input: {}) { clientMutationId } }',
      'mutation { createIssue: deleteIssue(input: {issueId: "x"}) { clientMutationId } }', // an alias cannot rename a field
      'mutation { ...F } fragment F on Mutation { deleteIssue(input: {issueId: "x"}) { clientMutationId } }',
      'mutation { ... on Mutation { deleteIssue(input: {issueId: "x"}) { clientMutationId } } }',
      'mutation { createIssue(input: {}) @include(if: true) { issue { number } } }',
      'mutation A { createIssue(input: {}) { issue { number } } } mutation B { createIssue(input: {}) { issue { number } } }',
      'query { viewer { login } }',
      'subscription { x }',
      'not graphql',
    ];
    for (const doc of refused) expect(() => assertOnlyCreateIssue(doc), doc).toThrow(GitHubError);
  });
  it('sends the fixed document, pinned to the repository it was made for', async () => {
    const fetchImpl = respond({ data: { createIssue: { issue: { number: 7, url: 'https://github.com/a/b/issues/7' } } } });
    const writer = createIssueWriter(FAKE, 'R_kgDOabc', fetchImpl);
    expect(await writer.createIssue({ title: 'Login fails', body: 'text', labelIds: ['LA_1'] })).toEqual({ number: 7, url: 'https://github.com/a/b/issues/7' });
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    const sent = JSON.parse(String(init.body));
    expect(() => assertOnlyCreateIssue(sent.query)).not.toThrow();
    expect(sent.variables).toEqual({ input: { repositoryId: 'R_kgDOabc', title: 'Login fails', body: 'text', labelIds: ['LA_1'] } });
    expect(Object.keys(writer).sort()).toEqual(['boardAccess', 'createIssue', 'repositoryId', 'whoAmI']); // no way to pass a document
  });
  it('puts the issue on a board only when given one, and asks about the board read-only', async () => {
    const fetchImpl = respond({ data: { createIssue: { issue: { number: 9, url: 'https://github.com/a/b/issues/9' } } } });
    const writer = createIssueWriter(FAKE, 'R_1', fetchImpl);
    await writer.createIssue({ title: 'x', body: '', projectId: 'PVT_1' });
    const sent = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.variables.input).toEqual({ repositoryId: 'R_1', title: 'x', body: '', projectV2Ids: ['PVT_1'] });
    await expect(writer.createIssue({ title: 'x', body: '', projectId: 'bad id' })).rejects.toThrow(GitHubError);

    const ask = respond({ data: { node: { title: 'Roadmap', viewerCanUpdate: false } } });
    expect(await createIssueWriter(FAKE, 'R_1', ask).boardAccess('PVT_1')).toEqual({ title: 'Roadmap', canAdd: false });
    const q = JSON.parse(String((ask.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(q.query).toMatch(/^query GlossBoardAccess/);
    expect(q.query).not.toMatch(/mutation/);
    expect(await createIssueWriter(FAKE, 'R_1', respond({ data: { node: null } })).boardAccess('PVT_1')).toBeNull();
    await expect(createIssueWriter(FAKE, 'R_1', ask).boardAccess('x"}')).rejects.toThrow(GitHubError);
  });
  it('sends assignees, milestone and issue type only when set, and checks their ids', async () => {
    const fetchImpl = respond({ data: { createIssue: { issue: { number: 8, url: 'https://github.com/a/b/issues/8' } } } });
    const writer = createIssueWriter(FAKE, 'R_1', fetchImpl);
    await writer.createIssue({ title: 'x', body: '', assigneeIds: ['U_1'], milestoneId: 'MI_3', issueTypeId: 'IT_bug' });
    await writer.createIssue({ title: 'y', body: '' });
    const inputs = fetchImpl.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)).variables.input);
    expect(inputs[0]).toEqual({ repositoryId: 'R_1', title: 'x', body: '', assigneeIds: ['U_1'], milestoneId: 'MI_3', issueTypeId: 'IT_bug' });
    expect(inputs[1]).toEqual({ repositoryId: 'R_1', title: 'y', body: '' });
    for (const bad of [{ assigneeIds: ['bad id'] }, { assigneeIds: Array(11).fill('U') }, { milestoneId: 'x"}' }, { issueTypeId: '' }]) {
      await expect(writer.createIssue({ title: 'x', body: '', ...bad })).rejects.toThrow(GitHubError);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('checks what it sends before sending', async () => {
    const fetchImpl = respond({ data: {} });
    const writer = createIssueWriter(FAKE, 'R_1', fetchImpl);
    for (const bad of [{ title: '', body: '' }, { title: ' ', body: '' }, { title: 'x'.repeat(257), body: '' }, { title: 'x', body: 'y'.repeat(60_001) },
      { title: 'x', body: '', labelIds: ['bad id!'] }, { title: 'x', body: '', labelIds: Array(11).fill('L') }]) {
      await expect(writer.createIssue(bad)).rejects.toThrow(GitHubError);
    }
    expect(() => createIssueWriter(FAKE, 'R_1", "x": "y', fetchImpl)).toThrow(GitHubError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('explains a token that cannot write issues, without leaking it', async () => {
    const fetchImpl = respond({ errors: [{ type: 'FORBIDDEN', message: `Resource not accessible by personal access token ${FAKE}` }] });
    const err = await createIssueWriter(FAKE, 'R_1', fetchImpl).createIssue({ title: 'x', body: '' }).catch((e) => e);
    expect(err.message).toMatch(/Issues: Read and write/);
    expect(JSON.stringify(err) + err.message + err.stack).not.toContain(FAKE);
  });
  it('asks who the token belongs to with a query, and reports a classic token', async () => {
    const fetchImpl = respond({ data: { viewer: { login: 'amina' } } }, { headers: { 'x-oauth-scopes': 'repo, workflow' } });
    const who = await createIssueWriter(FAKE, 'R_1', fetchImpl).whoAmI();
    expect(who.login).toBe('amina');
    expect(() => assertReadOnly(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)).query)).not.toThrow();
    expect(checkWriteScopes(who.scopes)).toMatch(/classic token \(repo, workflow\)/);
  });
  it('tells GitHub asking to slow down apart from other refusals', async () => {
    for (const fetchImpl of [
      respond({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }),
      respond({ errors: [{ type: 'UNPROCESSABLE', message: 'was submitted too quickly' }] }),
    ]) {
      const err = await createIssueWriter(FAKE, 'R_1', fetchImpl).createIssue({ title: 'x', body: '' }).catch((e) => e);
      expect(err.kind).toBe('rate_limit');
    }
  });
  it('reads the write token only from GLOSS_GITHUB_WRITE_TOKEN', () => {
    expect(resolveWriteToken({ GLOSS_GITHUB_WRITE_TOKEN: ' w ' })).toBe('w');
    expect(resolveWriteToken({ GLOSS_GITHUB_TOKEN: 'r' })).toBeNull();
    expect(resolveWriteToken({})).toBeNull();
  });
});
