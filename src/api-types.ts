// Shapes the Studio API sends to the UI. Types only: the UI imports these with
// `import type`, so no Node code reaches the browser bundle.
import type { LinkedPR, StatusDef, StatusKind, StatusSource } from './status.js';
import type { Available, Choice, ColumnLabels, DeadlineSource, ReporterSource } from './store.js';

export type { LinkedPR, StatusDef, StatusKind, StatusSource, Available, Choice, ColumnLabels, DeadlineSource, ReporterSource };

export type ApiItem = {
  key: string; // "owner/name#12"
  repo: string;
  number: number;
  // GitHub-owned, read-only in Studio
  title: string;
  displayTitle: string; // the title with a leading "[UI]"-style tag removed, if Setup says so
  url: string;
  state: 'OPEN' | 'CLOSED';
  prs: LinkedPR[];
  deadline: string | null; // effective: GitHub's, else the one typed in Studio
  deadlineFromGitHub: boolean;
  closedAt: string | null;
  derived: string; // status id from the rules or the board
  reporterFromGitHub: string | null;
  // Human-owned, editable in Studio
  summary: string;
  reporter: string;
  notes: string;
  override: { status: string; note: string } | null;
};

export type ApiSetup = {
  deadline: Choice<DeadlineSource>;
  status: { source: Choice<StatusSource>; list: StatusDef[] };
  reporter: Choice<ReporterSource>;
  stripTitlePrefix: Choice<boolean>;
  columns: ColumnLabels;
  newIssueReporter: string;
  available: Available;
};

export type ApiSnapshot = {
  sheet: { kind: 'repo' | 'project'; name: string; repos: string[] };
  project: { number: number; title: string; url: string } | null;
  statuses: StatusDef[]; // in board order; each has a kind
  columns: ColumnLabels;
  setup: ApiSetup;
  tips: string[]; // what Gloss noticed about how this team uses GitHub
  lastSync: string | null; // ISO timestamp
  today: string; // YYYY-MM-DD on the machine running Gloss
  items: ApiItem[]; // rows still on the sheet
};

export type HumanPatch = { summary?: string; reporter?: string; notes?: string; deadline?: string };

/** POST /api/items: one patch for one or many rows. Bulk edits take reporter and deadline only. */
export type ItemsPatch = { keys: string[]; patch: HumanPatch; useForNewIssues?: boolean };

export type OverridePatch = { key: string; override: { status: string; note: string } | null };

/** POST /api/setup. `null` resets a part to what Gloss detected. */
export type SetupPatch = {
  deadline?: DeadlineSource | null;
  statusSource?: StatusSource | null;
  statuses?: { id: string; label: string; kind: StatusKind }[];
  reporter?: ReporterSource | null;
  stripTitlePrefix?: boolean | null;
  columns?: Partial<ColumnLabels>;
  newIssueReporter?: string;
};

/** Events streamed by POST /api/sync (text/event-stream body). */
export type SyncEvent =
  | { type: 'log'; line: string }
  | { type: 'done'; snapshot: ApiSnapshot }
  | { type: 'error'; message: string };
