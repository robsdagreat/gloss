// Config and local store: JSON files in the user data folder, written
// atomically (temp file + rename) with owner-only permissions.
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { IssueState, Status } from './status.js';
import { repoDir } from './paths.js';

export type RepoRef = { owner: string; name: string; id: string };

export type IssueScope =
  | { kind: 'all' }
  | { kind: 'label'; label: string }
  | { kind: 'milestone'; number: number; title: string };

export type ReporterSource =
  | { kind: 'label'; prefix: string } // e.g. "reporter:" → reporter:amina
  | { kind: 'author' }
  | { kind: 'manual' };

export type Config = {
  version: 1;
  repo: RepoRef;
  project: { id: string; number: number; title: string } | null;
  scope: IssueScope;
  targetField: { id: string; name: string } | null; // null → Delayed is off
  statusLabels: Record<Status, string>;
  reporter: ReporterSource;
};

/** Columns GitHub owns: overwritten on every sync. */
export type GitHubFields = IssueState & {
  id: string;
  number: number;
  title: string;
  body: string;
  labels: string[];
  author: string | null;
  assignees: string[];
  createdAt: string;
  closedAt: string | null;
  url: string;
  reporterFromGitHub: string | null; // derived via the configured reporter source
  inScope: boolean; // false once the issue no longer matches the configured scope
};

/** Columns the developer owns: sync never touches them. */
export type HumanFields = {
  summary: string;
  reporter: string;
  notes: string;
  override: { status: Status; note: string; fingerprint: string } | null;
};

export type StoredItem = { github: GitHubFields; human: HumanFields; status: Status };

export type Store = {
  version: 1;
  repoId: string;
  lastSync: string | null;
  items: Record<string, StoredItem>; // keyed by issue number
};

export const emptyHuman = (): HumanFields => ({ summary: '', reporter: '', notes: '', override: null });

async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {}); // tighten if it already existed (no-op on Windows)
}

async function writeJsonAtomic(path: string, value: unknown) {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, path);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export class RepoFiles {
  readonly dir: string;
  constructor(owner: string, name: string, env: NodeJS.ProcessEnv = process.env) {
    this.dir = repoDir(owner, name, env);
  }
  get configPath() { return join(this.dir, 'config.json'); }
  get storePath() { return join(this.dir, 'store.json'); }

  async readConfig() { return readJson<Config>(this.configPath); }
  async writeConfig(config: Config) { await ensureDir(this.dir); await writeJsonAtomic(this.configPath, config); }

  async readStore(repoId: string): Promise<Store> {
    const store = await readJson<Store>(this.storePath);
    if (!store) return { version: 1, repoId, lastSync: null, items: {} };
    if (store.repoId !== repoId) {
      throw new Error(`The stored data in ${this.dir} belongs to a different repository. Move that folder away and run gloss init again.`);
    }
    return store;
  }
  async writeStore(store: Store) { await ensureDir(this.dir); await writeJsonAtomic(this.storePath, store); }
}
