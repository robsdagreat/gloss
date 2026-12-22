import { mkdtemp, readFile, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import page from './fixtures/issues-page.json' with { type: 'json' };
import { createClient } from '../src/github/client.js';
import { fetchIssues, ISSUES_QUERY } from '../src/github/queries.js';
import { assertReadOnly } from '../src/github/client.js';
import { applySync, describeChanges, effectiveStatus, fingerprint } from '../src/sync.js';
import { DEFAULT_STATUS_LABELS } from '../src/status.js';
import { RepoFiles, type Config, type Store } from '../src/store.js';
import { repoKey } from '../src/paths.js';

const config: Config = {
  version: 1,
  repo: { owner: 'acme', name: 'booking-app', id: 'R_1' },
  project: { id: 'PVT_main', number: 4, title: 'Booking' },
  scope: { kind: 'all' },
  targetField: { id: 'F_1', name: 'Target' },
  statusLabels: DEFAULT_STATUS_LABELS,
  reporter: { kind: 'label', prefix: 'reporter:' },
};
const now = new Date('2026-12-21T10:41:00');
const empty = (): Store => ({ version: 1, repoId: 'R_1', lastSync: null, items: {} });

async function loadFixture() {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(page), { headers: { 'x-oauth-scopes': 'repo' } }));
  const issues = await fetchIssues(createClient('t', fetchImpl), {
    owner: 'acme', name: 'booking-app', scope: config.scope, projectId: 'PVT_main', targetField: 'Target',
  });
  return { issues, fetchImpl };
}

describe('issues query', () => {
  it('is read-only', () => {
    expect(() => assertReadOnly(ISSUES_QUERY)).not.toThrow();
  });
  it('passes the filter and project switches', async () => {
    const { fetchImpl } = await loadFixture();
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.variables).toMatchObject({ withProject: true, withTarget: true, target: 'Target', filter: null });
  });
});

describe('sync merge', () => {
  it('derives status from a GitHub payload', async () => {
    const { issues } = await loadFixture();
    const { store, changes } = applySync(empty(), issues, config, now);
    const s = (n: number) => store.items[n]!.status;
    expect(s(142)).toBe('done');
    expect(s(147)).toBe('in_progress');
    expect(s(139)).toBe('delayed'); // target Dec 10 is past
    expect(s(152)).toBe('wont_do');
    expect(s(160)).toBe('pending'); // reopened: merged PR ignored, closed PR does not count
    expect(changes.added).toHaveLength(5);
  });
  it('reads the target date from the configured Project only', async () => {
    const { issues } = await loadFixture();
    expect(issues.find((i) => i.number === 147)!.target).toBe('2026-12-24');
  });
  it('takes the reporter from the label', async () => {
    const { issues } = await loadFixture();
    const { store } = applySync(empty(), issues, config, now);
    expect(store.items[142]!.github.reporterFromGitHub).toBe('Amina K.');
    expect(store.items[139]!.github.reporterFromGitHub).toBeNull();
  });
  it('never overwrites human columns and keys rows by number', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    first.items[147]!.human = { summary: 'Times are wrong for travellers.', reporter: 'Jean', notes: 'call Fri', override: null };
    const second = applySync(first, issues, config, now);
    expect(second.store.items[147]!.human.summary).toBe('Times are wrong for travellers.');
    expect(Object.keys(second.store.items)).toHaveLength(5);
    expect(second.changes.added).toHaveLength(0);
    expect(describeChanges(second.changes, DEFAULT_STATUS_LABELS)).toEqual([]);
  });
  it('keeps a manual override until GitHub state changes', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    const g = first.items[147]!.github;
    first.items[147]!.human.override = { status: 'delayed', note: 'waiting on client', fingerprint: fingerprint(g) };

    const same = applySync(first, issues, config, now);
    expect(effectiveStatus(same.store.items[147]!)).toBe('delayed');
    expect(same.changes.overridesCleared).toEqual([]);

    const merged = issues.map((i) => i.number === 147
      ? { ...i, prs: [{ ...i.prs[0]!, state: 'MERGED' as const, mergedAt: '2026-12-21T10:00:00Z' }] } : i);
    const changed = applySync(same.store, merged, config, now);
    expect(changed.store.items[147]!.human.override).toBeNull();
    expect(changed.changes.overridesCleared).toEqual([147]);
    expect(changed.changes.statusChanged).toEqual([{ number: 147, from: 'delayed', to: 'done' }]);
  });
  it('keeps rows that leave the scope, flagged', async () => {
    const { issues } = await loadFixture();
    const first = applySync(empty(), issues, config, now).store;
    const next = applySync(first, issues.filter((i) => i.number !== 152), config, now);
    expect(next.store.items[152]!.github.inScope).toBe(false);
    expect(next.changes.leftScope).toEqual([152]);
  });
  it('switches Delayed off without a target field', async () => {
    const { issues } = await loadFixture();
    const { store } = applySync(empty(), issues, { ...config, targetField: null }, now);
    expect(store.items[139]!.status).toBe('in_progress');
  });
});

describe('store files', () => {
  it('writes owner-only files atomically outside the repo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gloss-test-'));
    const files = new RepoFiles('Acme', 'Booking-App', { GLOSS_DATA_DIR: root });
    expect(files.dir).toBe(join(root, repoKey('Acme', 'Booking-App')));
    await files.writeConfig(config);
    await files.writeStore(empty());
    if (process.platform !== 'win32') {
      expect((await stat(files.dir)).mode & 0o777).toBe(0o700);
      expect((await stat(files.configPath)).mode & 0o777).toBe(0o600);
      expect((await stat(files.storePath)).mode & 0o777).toBe(0o600);
    }
    expect((await readdir(files.dir)).sort()).toEqual(['config.json', 'store.json']); // no temp files left
    expect(JSON.parse(await readFile(files.configPath, 'utf8')).repo.owner).toBe('acme');
  });
  it('refuses a store from a different repository', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gloss-test-'));
    const files = new RepoFiles('acme', 'app', { GLOSS_DATA_DIR: root });
    await files.writeStore({ ...empty(), repoId: 'R_other' });
    await expect(files.readStore('R_1')).rejects.toThrow(/different repository/);
  });
});
