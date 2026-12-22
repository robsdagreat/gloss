// Config and local store: JSON files in the user data folder, written
// atomically (temp file + rename) with owner-only permissions.
import { mkdir, readFile, readdir, rename, writeFile, chmod } from 'node:fs/promises';
import type { DraftsFile } from './import/stored.js';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { RULE_STATUSES, type IssueState, type StatusDef, type StatusSource } from './status.js';
import { dataRoot, projectKey, repoKey } from './paths.js';
import type { Detected } from './detect.js';
import type { BoardValues } from './github/queries.js';
import type { ExportStyle } from './export-style.js';

export type RepoRef = { owner: string; name: string; id: string };

/** One sheet: a repository's issues, or every issue on a Project board (any number of repos). */
export type Sheet =
  | { kind: 'repo'; repo: RepoRef }
  | { kind: 'project'; owner: string; number: number };

export type ProjectRef = { id: string; number: number; title: string; owner: string; url: string };

export type IssueScope =
  | { kind: 'all' }
  | { kind: 'label'; label: string }
  | { kind: 'milestone'; number: number; title: string };

export type ReporterSource =
  | { kind: 'label'; prefix: string } // e.g. "client:" → client:Acme
  | { kind: 'author' }
  | { kind: 'manual' };

export type DeadlineSource =
  | { kind: 'none' }
  | { kind: 'field'; id: string; name: string } // a Project date field
  | { kind: 'milestone' } // the milestone's due date
  | { kind: 'iteration'; id: string; name: string }; // the iteration's last day

/** A setting Gloss proposes and the user may override. Detection never replaces a user choice. */
export type Choice<T> = { value: T; origin: 'detected' | 'user'; reason: string };

export type ColumnKey = 'summary' | 'reporter' | 'status' | 'deadline' | 'notes';
export type ColumnLabels = Record<ColumnKey, string>;

export const DEFAULT_COLUMNS: ColumnLabels = {
  summary: 'Plain-language summary',
  reporter: 'Reporter',
  status: 'Status',
  deadline: 'Deadline',
  notes: 'Notes',
};

/** What the Project offers, refreshed on every sync, so Setup can offer the alternatives. */
export type Available = {
  dateFields: { id: string; name: string }[];
  iterationFields: { id: string; name: string }[];
  statusFields: { id: string; name: string; options: { id: string; name: string }[] }[];
};

export const NOTHING_AVAILABLE: Available = { dateFields: [], iterationFields: [], statusFields: [] };

export type Config = {
  version: 2;
  sheet: Sheet;
  project: ProjectRef | null;
  scope: IssueScope; // repo sheets; a Project sheet takes every issue on the board
  deadline: Choice<DeadlineSource>;
  status: { source: Choice<StatusSource>; list: StatusDef[] };
  reporter: Choice<ReporterSource>;
  stripTitlePrefix: Choice<boolean>; // "[UI] Fix login" → "Fix login" when no summary is written
  columns: ColumnLabels;
  newIssueReporter: string; // filled in for issues that arrive in later syncs; '' for none
  exportStyle?: ExportStyle; // how the exports look (Studio's Preview page); absent = the defaults
  available: Available;
  repos: string[]; // "owner/name" of every repository seen on this sheet
  detected: Detected | null; // the last proposal, for "reset to detected" and the tips
};

/** Columns GitHub owns: overwritten on every sync. */
export type GitHubFields = IssueState & {
  id: string;
  repo: string; // "owner/name"
  number: number;
  title: string;
  body: string;
  labels: string[];
  author: string | null;
  assignees: string[];
  createdAt: string;
  closedAt: string | null;
  url: string;
  milestone: { title: string; dueOn: string | null } | null;
  board: BoardValues | null; // every date, iteration and select value on the Project, so Setup changes apply without a sync
  deadline: string | null; // YYYY-MM-DD from the configured deadline source
  reporterFromGitHub: string | null; // via the configured reporter source
  inScope: boolean; // false once the issue no longer matches the sheet
};

/** Columns the developer owns: sync never touches them. */
export type HumanFields = {
  summary: string;
  reporter: string;
  notes: string;
  deadline: string; // YYYY-MM-DD, used when GitHub has no deadline; '' for none
  override: { status: string; note: string; fingerprint: string } | null;
};

export type StoredItem = { github: GitHubFields; human: HumanFields };

export type Store = {
  version: 2;
  sheetId: string; // the repository or Project node id
  lastSync: string | null;
  items: Record<string, StoredItem>; // keyed by itemKey()
};

/** "owner/name#12": unique across the repositories of a Project. */
export const itemKey = (repo: string, number: number) => `${repo}#${number}`;

export const emptyHuman = (): HumanFields => ({ summary: '', reporter: '', notes: '', deadline: '', override: null });

export const sheetId = (config: Config) => config.sheet.kind === 'repo' ? config.sheet.repo.id : config.project!.id;

export function sheetName(config: Config): string {
  return config.sheet.kind === 'repo' ? `${config.sheet.repo.owner}/${config.sheet.repo.name}` : config.project!.title;
}

// ---- Migration from version 1 (one repository, fixed statuses, "target") ----

type ConfigV1 = {
  version: 1;
  repo: RepoRef;
  project: { id: string; number: number; title: string } | null;
  scope: IssueScope;
  targetField: { id: string; name: string } | null;
  statusLabels: Record<string, string>;
  reporter: ReporterSource;
};

export function migrateConfig(raw: Config | ConfigV1): Config {
  // Sheets made before the Notes column get its default name.
  if (raw.version === 2) return { ...raw, columns: { ...DEFAULT_COLUMNS, ...raw.columns } };
  const repo = raw.repo;
  return {
    version: 2,
    sheet: { kind: 'repo', repo },
    project: raw.project ? { ...raw.project, owner: repo.owner, url: '' } : null,
    scope: raw.scope,
    deadline: raw.targetField
      ? { value: { kind: 'field', ...raw.targetField }, origin: 'user', reason: 'Chosen during setup.' }
      : { value: { kind: 'none' }, origin: 'detected', reason: 'No deadline source was set up.' },
    // Version 1 never offered board columns, so "rules" was not a choice: leave it to
    // detection, which adopts the board's Status field on the next sync. Renamed
    // statuses were a choice, so those pin the rules.
    status: (() => {
      const list = RULE_STATUSES.map((s) => {
        const label = raw.statusLabels[s.id];
        return label && label !== s.label ? { ...s, label, origin: 'user' as const } : s;
      });
      const renamed = list.some((s) => s.origin === 'user');
      return {
        source: { value: { kind: 'rules' as const }, origin: renamed ? 'user' as const : 'detected' as const, reason: renamed ? 'You renamed the statuses during setup.' : '' },
        list,
      };
    })(),
    reporter: { value: raw.reporter, origin: 'user', reason: 'Chosen during setup.' },
    stripTitlePrefix: { value: false, origin: 'detected', reason: '' },
    columns: { ...DEFAULT_COLUMNS },
    newIssueReporter: '',
    available: NOTHING_AVAILABLE,
    repos: [`${repo.owner}/${repo.name}`],
    detected: null,
  };
}

type StoredItemV1 = {
  github: Omit<GitHubFields, 'repo' | 'deadline' | 'boardOption' | 'milestone' | 'board'> & { target: string | null };
  human: Omit<HumanFields, 'deadline'>;
};
type StoreV1 = { version: 1; repoId: string; lastSync: string | null; items: Record<string, StoredItemV1> };

export function migrateStore(raw: Store | StoreV1, repo: string): Store {
  if (raw.version === 2) return raw;
  const items: Record<string, StoredItem> = {};
  for (const old of Object.values(raw.items)) {
    const { target, ...github } = old.github;
    items[itemKey(repo, github.number)] = {
      github: { ...github, repo, deadline: target, boardOption: null, milestone: null, board: null },
      human: { ...old.human, deadline: '' },
    };
  }
  return { version: 2, sheetId: raw.repoId, lastSync: raw.lastSync, items };
}

// ---- Files ----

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

/** The folder of one sheet: config.json and store.json. */
export class SheetFiles {
  constructor(readonly dir: string) {}

  static forRepo(owner: string, name: string, env: NodeJS.ProcessEnv = process.env) {
    return new SheetFiles(join(dataRoot(env), repoKey(owner, name)));
  }
  static forProject(owner: string, number: number, env: NodeJS.ProcessEnv = process.env) {
    return new SheetFiles(join(dataRoot(env), projectKey(owner, number)));
  }
  static forConfig(config: Config, env: NodeJS.ProcessEnv = process.env) {
    return config.sheet.kind === 'repo'
      ? SheetFiles.forRepo(config.sheet.repo.owner, config.sheet.repo.name, env)
      : SheetFiles.forProject(config.sheet.owner, config.sheet.number, env);
  }

  get configPath() { return join(this.dir, 'config.json'); }
  get storePath() { return join(this.dir, 'store.json'); }
  get draftsPath() { return join(this.dir, 'drafts.json'); }

  async readConfig(): Promise<Config | null> {
    const raw = await readJson<Config | ConfigV1>(this.configPath);
    return raw ? migrateConfig(raw) : null;
  }
  async writeConfig(config: Config) { await ensureDir(this.dir); await writeJsonAtomic(this.configPath, config); }

  async readStore(config: Config): Promise<Store> {
    const id = sheetId(config);
    const raw = await readJson<Store | StoreV1>(this.storePath);
    if (!raw) return { version: 2, sheetId: id, lastSync: null, items: {} };
    const store = migrateStore(raw, config.repos[0] ?? '');
    if (store.sheetId !== id) {
      throw new Error(`The stored data in ${this.dir} belongs to a different repository or Project. Move that folder away and run gloss init again.`);
    }
    return store;
  }
  async writeStore(store: Store) { await ensureDir(this.dir); await writeJsonAtomic(this.storePath, store); }

  /** Import drafts from Studio. Only reporters' words: removed once published or discarded. */
  async readDrafts(): Promise<DraftsFile | null> {
    const raw = await readJson<DraftsFile>(this.draftsPath);
    return raw?.version === 1 && Array.isArray(raw.drafts) ? raw : null;
  }
  async writeDrafts(file: DraftsFile) { await ensureDir(this.dir); await writeJsonAtomic(this.draftsPath, file); }
}

/** Every sheet set up on this machine, for finding the one that covers a repository. */
export async function listSheets(env: NodeJS.ProcessEnv = process.env): Promise<{ files: SheetFiles; config: Config }[]> {
  const root = dataRoot(env);
  const names = await readdir(root).catch(() => [] as string[]);
  const out: { files: SheetFiles; config: Config }[] = [];
  for (const name of names) {
    const files = new SheetFiles(join(root, name));
    const config = await files.readConfig().catch(() => null);
    if (config) out.push({ files, config });
  }
  return out;
}
