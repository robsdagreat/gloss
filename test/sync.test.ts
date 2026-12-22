import { mkdtemp, readFile, stat, readdir, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import page from './fixtures/issues-page.json' with { type: 'json' };
import { assertReadOnly, createClient } from '../src/github/client.js';
import { fetchRepoIssues, PROJECT_ITEMS_QUERY, REPO_ISSUES_QUERY } from '../src/github/queries.js';
import { applySync, describeChanges, effectiveStatus, fingerprint, reresolve, resolveDeadline } from '../src/sync.js';
import { emptyHuman, SheetFiles, type Store } from '../src/store.js';
import { repoKey } from '../src/paths.js';
import { boardConfig, column, raw, repoConfig } from './helpers.js';

const config = repoConfig();
const now = new Date('2026-12-21T10:41:00');
const today = '2026-12-21';
const empty = (): Store => ({ version: 2, sheetId: 'R_1', lastSync: null, items: {} });
const k = (n: number) => `acme/booking-app#${n}`;

async function loadFixture() {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(page), { headers: { 'x-oauth-scopes': 'repo' } }));
  const issues = await fetchRepoIssues(createClient('t', fetchImpl), {
    owner: 'acme', name: 'booking-app', scope: config.scope, projectId: 'PVT_main',
  });
  return { issues, fetchImpl };
}

describe('queries', () => {
  it('are read-only', () => {
    expect(() => assertReadOnly(REPO_ISSUES_QUERY)).not.toThrow();
    expect(() => assertReadOnly(PROJECT_ITEMS_QUERY)).not.toThrow();
  });
  it('pass the filter and project switch', async () => {
    const { fetchImpl } = await loadFixture();
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.variables).toMatchObject({ withProject: true, filter: null });
  });
  it('keep only the configured Project\'s values', async () => {
    const { issues } = await loadFixture();
    expect(issues.find((i) => i.number === 147)!.board!.dates).toEqual({ F_1: '2026-12-24' });
  });
});

describe('sync merge', () => {
  it('derives status from a GitHub payload', async () => {
    const { issues } = await loadFixture();
    const { store, changes } = applySync(empty(), issues, config, now);
    const s = (n: number) => effectiveStatus(store.items[k(n)]!, config, today);
    expect(s(142)).toBe('done');
    expect(s(147)).toBe('in_progress');
    expect(s(139)).toBe('delayed'); // deadline Dec 10 is past
    expect(s(152)).toBe('wont_do');
    expect(s(160)).toBe('pending'); // reopened: merged PR ignored, closed PR does not count
    expect(changes.added).toHaveLength(5);
  });
  it('takes the reporter from the label', async () => {
    const { issues } = await loadFixture();
    const { store } = applySync(empty(), issues, config, now);
    expect(store.items[k(142)]!.github.reporterFromGitHub).toBe('Amina K.');
    expect(store.items[k(139)]!.github.reporterFromGitHub).toBeNull();
  });
  it('never overwrites human columns', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    first.items[k(147)]!.human = { ...emptyHuman(), summary: 'Times are wrong for travellers.', reporter: 'Jean', deadline: '2027-01-02' };
    const second = applySync(first, issues, config, now);
    expect(second.store.items[k(147)]!.human.summary).toBe('Times are wrong for travellers.');
    expect(Object.keys(second.store.items)).toHaveLength(5);
    expect(describeChanges(second.changes, config)).toEqual([]);
  });
  it('keeps a manual override until GitHub state changes', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    first.items[k(147)]!.human.override = { status: 'delayed', note: 'waiting on client', fingerprint: fingerprint(first.items[k(147)]!.github) };

    const same = applySync(first, issues, config, now);
    expect(effectiveStatus(same.store.items[k(147)]!, config, today)).toBe('delayed');
    expect(same.changes.overridesCleared).toEqual([]);

    const merged = issues.map((i) => i.number === 147
      ? { ...i, prs: [{ ...i.prs[0]!, state: 'MERGED' as const, mergedAt: '2026-12-21T10:00:00Z' }] } : i);
    const changed = applySync(same.store, merged, config, now);
    expect(changed.store.items[k(147)]!.human.override).toBeNull();
    expect(changed.changes.overridesCleared).toEqual([k(147)]);
    expect(changed.changes.statusChanged).toEqual([{ key: k(147), from: 'delayed', to: 'done' }]);
  });
  it('keeps rows that leave the sheet, flagged', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    const next = applySync(first, issues.filter((i) => i.number !== 152), config, now);
    expect(next.store.items[k(152)]!.github.inScope).toBe(false);
    expect(next.changes.leftScope).toEqual([k(152)]);
  });
  it('fills in the reporter for new issues, if one is set', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues.slice(0, 2), { ...config, newIssueReporter: 'Acme Ltd' }, now).store;
    first.items[k(142)]!.human.reporter = 'Someone else';
    const next = applySync(first, issues, { ...config, newIssueReporter: 'Acme Ltd' }, now).store;
    expect(next.items[k(142)]!.human.reporter).toBe('Someone else');
    expect(next.items[k(160)]!.human.reporter).toBe('Acme Ltd');
  });
});

describe('Project boards across repositories', () => {
  const cfg = boardConfig();
  it('keys rows by repository and number, so equal numbers do not collide', () => {
    const issues = [raw({ number: 12, repo: 'acme/api', board: column('o3') }), raw({ number: 12, repo: 'acme/web', board: column('o6') })];
    const { store, repos } = applySync({ ...empty(), sheetId: 'PVT_board' }, issues, cfg, now);
    expect(Object.keys(store.items).sort()).toEqual(['acme/api#12', 'acme/web#12']);
    expect(effectiveStatus(store.items['acme/api#12']!, cfg, today)).toBe('opt:o3');
    expect(effectiveStatus(store.items['acme/web#12']!, cfg, today)).toBe('opt:o6');
    expect(repos).toEqual(['acme/api', 'acme/web']);
  });
  it('clears an override when the card moves to another column', () => {
    const before = applySync(empty(), [raw({ number: 1, board: column('o1') })], cfg, now).store;
    before.items['acme/api#1']!.human.override = { status: 'opt:o6', note: '', fingerprint: fingerprint(before.items['acme/api#1']!.github) };
    const moved = applySync(before, [raw({ number: 1, board: column('o3') })], cfg, now);
    expect(moved.changes.overridesCleared).toEqual(['acme/api#1']);
  });
  it('names rows with the repository in the log', () => {
    const before = applySync(empty(), [raw({ number: 1, repo: 'acme/web', board: column('o1') })], cfg, now).store;
    const after = applySync(before, [raw({ number: 1, repo: 'acme/web', board: column('o5') })], cfg, now);
    expect(describeChanges(after.changes, cfg)).toEqual(['web#1: Backlog → Done']);
  });
});

describe('deadlines', () => {
  it('come from a date field, a milestone or an iteration', () => {
    const issue = raw({
      number: 1,
      milestone: { title: 'v1', dueOn: '2027-02-01' },
      board: { dates: { D_1: '2027-01-15' }, iterations: { IT_1: { startDate: '2027-01-04', duration: 14 } }, selects: {} },
    });
    expect(resolveDeadline(issue, { kind: 'field', id: 'D_1', name: 'Due' })).toBe('2027-01-15');
    expect(resolveDeadline(issue, { kind: 'milestone' })).toBe('2027-02-01');
    expect(resolveDeadline(issue, { kind: 'iteration', id: 'IT_1', name: 'Sprint' })).toBe('2027-01-17');
    expect(resolveDeadline(issue, { kind: 'none' })).toBeNull();
  });
  it("GitHub's deadline wins over a typed one; a typed one counts when GitHub has none", () => {
    const cfg = repoConfig({ deadline: { value: { kind: 'milestone' }, origin: 'detected', reason: '' } });
    const { store } = applySync(empty(), [
      raw({ number: 1, repo: 'acme/booking-app', milestone: { title: 'v1', dueOn: '2027-03-01' } }),
      raw({ number: 2, repo: 'acme/booking-app' }),
    ], cfg, now);
    store.items[k(1)]!.human.deadline = '2026-12-01';
    store.items[k(2)]!.human.deadline = '2026-12-01';
    expect(effectiveStatus(store.items[k(1)]!, cfg, today)).toBe('pending');
    expect(effectiveStatus(store.items[k(2)]!, cfg, today)).toBe('delayed');
  });
  it('switching the source re-reads stored values, no sync needed, and keeps overrides', () => {
    const issue = raw({ number: 1, repo: 'acme/booking-app', milestone: { title: 'v1', dueOn: '2027-02-01' } });
    const { store } = applySync(empty(), [issue], repoConfig({ deadline: { value: { kind: 'none' }, origin: 'detected', reason: '' } }), now);
    store.items[k(1)]!.human.override = { status: 'done', note: '', fingerprint: fingerprint(store.items[k(1)]!.github) };
    const cfg = repoConfig({ deadline: { value: { kind: 'milestone' }, origin: 'user', reason: '' } });
    const next = reresolve(store, cfg);
    expect(next.items[k(1)]!.github.deadline).toBe('2027-02-01');
    expect(applySync(next, [issue], cfg, now).changes.overridesCleared).toEqual([]);
  });
});

describe('store files', () => {
  it('writes owner-only files atomically outside the repo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gloss-test-'));
    const files = SheetFiles.forRepo('Acme', 'Booking-App', { GLOSS_DATA_DIR: root });
    expect(files.dir).toBe(join(root, repoKey('Acme', 'Booking-App')));
    await files.writeConfig(config);
    await files.writeStore(empty());
    if (process.platform !== 'win32') {
      expect((await stat(files.dir)).mode & 0o777).toBe(0o700);
      expect((await stat(files.configPath)).mode & 0o777).toBe(0o600);
      expect((await stat(files.storePath)).mode & 0o777).toBe(0o600);
    }
    expect((await readdir(files.dir)).sort()).toEqual(['config.json', 'store.json']); // no temp files left
  });
  it('refuses a store from a different sheet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gloss-test-'));
    const files = SheetFiles.forRepo('acme', 'app', { GLOSS_DATA_DIR: root });
    await files.writeStore({ ...empty(), sheetId: 'R_other' });
    await expect(files.readStore(config)).rejects.toThrow(/different repository or Project/);
  });
  it('reads version 1 files from earlier releases', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gloss-test-'));
    const dir = join(root, repoKey('acme', 'booking-app'));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'config.json'), JSON.stringify({
      version: 1, repo: { owner: 'acme', name: 'booking-app', id: 'R_1' }, project: { id: 'PVT_main', number: 4, title: 'Booking' },
      scope: { kind: 'all' }, targetField: { id: 'F_1', name: 'Target' },
      statusLabels: { done: 'Shipped', in_progress: 'In progress', delayed: 'Delayed', pending: 'Pending', wont_do: "Won't do" },
      reporter: { kind: 'manual' },
    }));
    await writeFile(join(dir, 'store.json'), JSON.stringify({
      version: 1, repoId: 'R_1', lastSync: null,
      items: { 7: { status: 'pending', human: { summary: 'Keep me', reporter: 'Amina', notes: '', override: null },
        github: { ...raw({ number: 7 }), target: '2027-01-01', inScope: true, reporterFromGitHub: null } } },
    }));
    const files = SheetFiles.forRepo('acme', 'booking-app', { GLOSS_DATA_DIR: root });
    const cfg = (await files.readConfig())!;
    expect(cfg.version).toBe(2);
    expect(cfg.deadline.value).toEqual({ kind: 'field', id: 'F_1', name: 'Target' });
    expect(cfg.status.list.find((s) => s.id === 'done')!.label).toBe('Shipped');
    const store = await files.readStore(cfg);
    expect(store.items['acme/booking-app#7']!.human.summary).toBe('Keep me');
    expect(store.items['acme/booking-app#7']!.github.deadline).toBe('2027-01-01');
    expect(cfg.status.source.origin).toBe('user'); // renamed statuses were a choice
    expect(JSON.parse(await readFile(files.configPath, 'utf8')).version).toBe(1); // reading never rewrites
  });
  it('lets an old sheet with default status names adopt the board on the next sync', async () => {
    const { migrateConfig } = await import('../src/store.js');
    const { mergeDetected, detectSetup } = await import('../src/detect.js');
    const { BOARD } = await import('./helpers.js');
    const cfg = migrateConfig({
      version: 1, repo: { owner: 'acme', name: 'app', id: 'R_1' }, project: null, scope: { kind: 'all' }, targetField: null,
      statusLabels: { done: 'Done', in_progress: 'In progress', delayed: 'Delayed', pending: 'Pending', wont_do: "Won't do" },
      reporter: { kind: 'manual' },
    } as never);
    expect(cfg.status.source.origin).toBe('detected');
    const next = mergeDetected({ ...cfg, available: BOARD }, detectSetup({ available: BOARD, issues: [raw({ number: 1, board: column('o3') })] }));
    expect(next.status.source.value.kind).toBe('board');
  });
});
