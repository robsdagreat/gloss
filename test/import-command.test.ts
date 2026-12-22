// `gloss import` end to end against a fake GitHub: what is sent, what is kept
// on disk afterwards, and that running again creates nothing (S15). Made-up data.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importCommand } from '../src/commands/import.js';
import { detectSetup } from '../src/detect.js';
import { saveSync } from '../src/commands/common.js';
import { addDrafts, emptyDrafts } from '../src/import/stored.js';
import { NOTHING_AVAILABLE, SheetFiles } from '../src/store.js';
import { detected, repoConfig } from './helpers.js';

type Sent = { op: string; variables: Record<string, unknown> };

/** Answers each GraphQL operation by name, and remembers what was created. */
let boardWritable = true;
function fakeGitHub() {
  const sent: Sent[] = [];
  const issues: { number: number; url: string; body: string; title: string; labels: string[] }[] = [];
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? '?';
    sent.push({ op, variables });
    const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
    switch (op) {
      case 'ImportTarget':
        return ok({ repository: {
          id: 'R_1', nameWithOwner: 'acme/booking-app', isPrivate: true,
          labels: { nodes: [{ id: 'LA_bug', name: 'bug', color: 'd73a4a' }, { id: 'LA_rep', name: 'reporter:Eric', color: 'cccccc' }] },
          assignableUsers: { nodes: [{ id: 'U_1', login: 'amina', name: null }] },
          milestones: { nodes: [{ id: 'MI_3', number: 3, title: 'Sprint 3', dueOn: null }] },
          issueTypes: { nodes: [{ id: 'IT_bug', name: 'Bug' }] },
          issues: { nodes: issues.map(({ number, url, body }) => ({ number, url, body })) },
        } });
      case 'GlossWhoAmI':
        return ok({ viewer: { login: 'amina' } });
      case 'Fields':
        return ok({ node: { fields: { nodes: [] } } });
      case 'ProjectItems': // the board, as it would be after the import put the issues on it
        return ok({ node: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } });
      case 'GlossBoardAccess':
        return ok({ node: variables.id === 'PVT_main' ? { title: 'Booking', viewerCanUpdate: boardWritable } : null });
      case 'GlossCreateIssue': {
        const input = variables.input as { title: string; body: string; labelIds?: string[] };
        const number = 100 + issues.length;
        const issue = { number, url: `https://github.com/acme/booking-app/issues/${number}`, body: input.body, title: input.title, labels: input.labelIds ?? [] };
        issues.push(issue);
        return ok({ createIssue: { issue: { id: `I_${number}`, number, url: issue.url } } });
      }
      case 'GlossIssueIds': {
        // Like GitHub: a number with no issue fails the whole query as NOT_FOUND.
        const asked = [...query.matchAll(/i(\d+): issue\(number: (\d+)\)/g)].map((m) => Number(m[2]));
        const known = [7, ...issues.map((i) => i.number)];
        if (asked.some((n) => !known.includes(n))) {
          return new Response(JSON.stringify({ data: null, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to an Issue.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return ok({ repository: Object.fromEntries(asked.map((n) => [`i${n}`, { id: `I_${n}`, title: n === 7 ? 'Booking epic' : 'x' }])) });
      }
      case 'Issues':
        return ok({ repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: issues.map((i) => ({
          id: `I_${i.number}`, number: i.number, title: i.title, body: i.body, state: 'OPEN', stateReason: null, url: i.url,
          createdAt: '2026-12-22T10:00:00Z', closedAt: null, repository: { nameWithOwner: 'acme/booking-app' }, author: { login: 'amina' },
          labels: { nodes: [] }, assignees: { nodes: [] }, milestone: null, closedByPullRequestsReferences: { nodes: [] },
        })) } } });
      default:
        throw new Error(`unexpected operation ${op}`);
    }
  });
  return { sent, issues, fetchImpl, created: () => sent.filter((s) => s.op === 'GlossCreateIssue').map((s) => s.variables.input as Record<string, unknown>) };
}

let files: SheetFiles;
let gh: ReturnType<typeof fakeGitHub>;
const saved = { ...process.env };

beforeEach(async () => {
  process.env.GLOSS_DATA_DIR = await mkdtemp(join(tmpdir(), 'gloss-import-'));
  process.env.GLOSS_GITHUB_TOKEN = 'read-token-for-tests';
  process.env.GLOSS_GITHUB_WRITE_TOKEN = 'write-token-for-tests';
  gh = fakeGitHub();
  vi.stubGlobal('fetch', gh.fetchImpl);
  files = SheetFiles.forRepo('acme', 'booking-app');
  await files.writeConfig(repoConfig({ project: null, reporter: detected({ kind: 'label', prefix: 'reporter:' }) }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...saved };
});

describe('gloss import --drafts', () => {
  it('publishes only Ready drafts, with their fields, then forgets their words', async () => {
    let n = 0;
    const id = () => (n++).toString(16).padStart(16, '0');
    let { file } = addDrafts(emptyDrafts('acme/booking-app'), '1/12/2026, 09:00 - Eric: The calendar skips March on the booking page\n1/12/2026, 09:05 - Eric: Export fails on Safari every time', { single: false, reporter: null }, new Date(), id);
    file = { ...file, drafts: [
      { ...file.drafts[0]!, state: 'ready', labels: ['bug'], assignees: ['amina'], milestone: 3, issueType: 'Bug' },
      file.drafts[1]!, // still a draft: not sent
    ] };
    await files.writeDrafts(file);

    await importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true });

    expect(gh.created()).toEqual([{
      repositoryId: 'R_1',
      title: 'The calendar skips March on the booking page',
      body: expect.stringContaining('Reported by Eric (message of 1/12/2026 09:00). Imported with Gloss.'),
      labelIds: ['LA_bug', 'LA_rep'], // the reporter label too, as the sheet reads reporters from labels
      assigneeIds: ['U_1'], milestoneId: 'MI_3', issueTypeId: 'IT_bug',
    }]);
    const after = (await files.readDrafts())!;
    expect(after.drafts[0]).toMatchObject({ state: 'published', issue: { number: 100 }, body: '', text: '', reporter: null });
    expect(after.drafts[1]!.state).toBe('draft');
    const store = await files.readStore((await files.readConfig())!);
    expect(store.items['acme/booking-app#100']!.human.reporter).toBe('Eric'); // on the sheet, with its reporter

    // The same message again: GitHub already has it, so nothing is created.
    ({ file } = addDrafts(emptyDrafts('acme/booking-app'), 'The calendar skips March on the booking page', { single: true, reporter: null }, new Date(), id));
    await files.writeDrafts({ ...file, drafts: [{ ...file.drafts[0]!, state: 'ready' }] });
    await importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true });
    expect(gh.created()).toHaveLength(1);
    expect((await files.readDrafts())!.drafts[0]).toMatchObject({ state: 'published', issue: { number: 100 } });
  });

  it('stops before creating anything when a name is unknown', async () => {
    const { file } = addDrafts(emptyDrafts('acme/booking-app'), 'The calendar skips March', { single: true, reporter: null }, new Date(), () => 'a'.repeat(16));
    await files.writeDrafts({ ...file, drafts: [{ ...file.drafts[0]!, state: 'ready', labels: ['nope'] }] });
    await expect(importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true })).rejects.toThrow(/no label "nope"/);
    expect(gh.created()).toEqual([]);
  });

  it('marks a draft opened on GitHub as published once its issue exists', async () => {
    const { file } = addDrafts(emptyDrafts('acme/booking-app'), 'The calendar skips March', { single: true, reporter: null }, new Date(), () => 'b'.repeat(16));
    const d = file.drafts[0]!;
    await files.writeDrafts({ ...file, drafts: [{ ...d, state: 'outside' }] });
    gh.issues.push({ number: 42, url: 'https://github.com/acme/booking-app/issues/42', title: d.title, body: `words\n<!-- gloss-import:${d.marker} -->`, labels: [] });
    await importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true });
    expect((await files.readDrafts())!.drafts[0]).toMatchObject({ state: 'published', issue: { number: 42 }, body: '' });
    expect(gh.created()).toEqual([]);
  });
});

describe('epics and sub-issues', () => {
  const ids = () => { let n = 0; return () => (n++).toString(16).padStart(16, '0'); };

  it('creates an epic before its sub-issues and puts them under it, or under an existing issue', async () => {
    let { file } = addDrafts(emptyDrafts('acme/booking-app'), '- Sub-issue: the calendar skips March\n- Epic: booking calendar fixes\n- Another: export fails on Safari every time', { single: false, reporter: null }, new Date(), ids());
    const [sub, epic, other] = file.drafts;
    file = { ...file, drafts: [
      { ...sub!, state: 'ready', parent: { kind: 'draft', id: epic!.id } }, // added before its epic
      { ...epic!, state: 'ready' },
      { ...other!, state: 'ready', parent: { kind: 'issue', number: 7 } },
    ] };
    await files.writeDrafts(file);

    await importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true });

    const made = gh.created();
    expect(made.map((m) => m.title)).toEqual(['Epic: booking calendar fixes', 'Sub-issue: the calendar skips March', 'Another: export fails on Safari every time']);
    expect(made[0]!.parentIssueId).toBeUndefined();
    expect(made[1]!.parentIssueId).toBe('I_100'); // the epic just created
    expect(made[2]!.parentIssueId).toBe('I_7'); // the existing issue
  });

  it('creates nothing when the epic is not ready or the issue number does not exist', async () => {
    let { file } = addDrafts(emptyDrafts('acme/booking-app'), '- The calendar skips March on the page\n- Booking calendar fixes for this month', { single: false, reporter: null }, new Date(), ids());
    await files.writeDrafts({ ...file, drafts: [{ ...file.drafts[0]!, state: 'ready', parent: { kind: 'draft', id: file.drafts[1]!.id } }, file.drafts[1]!] });
    await expect(importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true })).rejects.toThrow(/is not ready/);

    await files.writeDrafts({ ...file, drafts: [{ ...file.drafts[0]!, state: 'ready', parent: { kind: 'issue', number: 999 } }] });
    await expect(importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true })).rejects.toThrow(/no issue #999/);
    expect(gh.created()).toEqual([]);
  });

  it('--under puts every new issue under an existing one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gloss-under-'));
    const path = join(dir, 'notes.txt');
    await writeFile(path, '- The calendar skips March on the page\n- Export fails on Safari every time');
    await importCommand(path, { repo: 'acme/booking-app', yes: true, under: '#7' });
    expect(gh.created().map((m) => m.parentIssueId)).toEqual(['I_7', 'I_7']);
    await expect(importCommand(path, { repo: 'acme/booking-app', yes: true, under: 'soon' })).rejects.toThrow(/issue number/);
  });
});

describe('putting new issues on the board', () => {
  beforeEach(() => files.writeConfig(repoConfig({ reporter: detected({ kind: 'label', prefix: 'reporter:' }) })));
  it('only when asked, and only after checking the write token can', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gloss-board-'));
    const path = join(dir, 'notes.txt');
    await writeFile(path, 'The calendar skips March on the booking page');
    await importCommand(path, { repo: 'acme/booking-app', yes: true });
    expect(gh.created()[0]!.projectV2Ids).toBeUndefined(); // not asked

    await writeFile(path, 'Export fails on Safari every single time');
    await importCommand(path, { repo: 'acme/booking-app', yes: true, board: true });
    expect(gh.created()[1]!.projectV2Ids).toEqual(['PVT_main']);

    boardWritable = false;
    try {
      await writeFile(path, 'The booking page loses the chosen date');
      await expect(importCommand(path, { repo: 'acme/booking-app', yes: true, board: true })).rejects.toThrow(/cannot add to the board "Booking"/);
      expect(gh.created()).toHaveLength(2);
    } finally { boardWritable = true; }
  });

  it('follows the Studio choice for drafts', async () => {
    const { file } = addDrafts(emptyDrafts('acme/booking-app'), 'The calendar skips March on the page', { single: true, reporter: null }, new Date(), () => 'c'.repeat(16));
    await files.writeDrafts({ ...file, board: true, drafts: [{ ...file.drafts[0]!, state: 'ready' }] });
    await importCommand(undefined, { drafts: true, repo: 'acme/booking-app', yes: true });
    expect(gh.created()[0]!.projectV2Ids).toEqual(['PVT_main']);
  });
});

describe('gloss import <file>', () => {
  it('creates issues with --label and the reporter label, and only with --yes when no terminal can answer', async () => {
    const file = join(process.env.GLOSS_DATA_DIR!, 'msgs.txt');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, '1/12/2026, 09:00 - Eric: The calendar skips March on the booking page');
    await expect(importCommand(file, { repo: 'acme/booking-app' })).rejects.toThrow(/--yes/);
    expect(gh.created()).toEqual([]);
    await importCommand(file, { repo: 'acme/booking-app', label: ['bug'], yes: true });
    expect(gh.created()).toMatchObject([{ labelIds: ['LA_bug', 'LA_rep'] }]);
  });
});

describe('a repository with no issues yet', () => {
  it('sets up without odd tips', async () => {
    const read = { issues: [], skipped: { pullRequests: 0, drafts: 0, hidden: 0 }, available: NOTHING_AVAILABLE };
    const d = detectSetup(read);
    for (const tip of d.tips) expect(tip).not.toMatch(/NaN|undefined|Infinity|one person/);
    await expect(saveSync(files, repoConfig({ project: null }), read)).resolves.toMatchObject({ changes: { total: 0 } });
  });
});
