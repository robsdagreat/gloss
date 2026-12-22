// Shapes the Studio API sends to the UI. Types only: the UI imports these with
// `import type`, so no Node code reaches the browser bundle.
import type { ExportStyle } from './export-style.js';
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
  /** Set when an export covers only some issues, e.g. "Issues 23–30". */
  scope?: { label: string; slug: string };
  /** How the exports look. */
  style: ExportStyle;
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
  /** null goes back to Gloss's own look. */
  exportStyle?: ExportStyle | null;
};

/** Events streamed by POST /api/sync (text/event-stream body). */
export type SyncEvent =
  | { type: 'log'; line: string }
  | { type: 'done'; snapshot: ApiSnapshot }
  | { type: 'error'; message: string };

// ---- Import drafts (Studio's Import page) ---------------------------------
// Studio only prepares drafts on this machine; `gloss import --drafts` publishes.

export type ApiDraftState = 'draft' | 'ready' | 'outside' | 'published';

export type ApiDraft = {
  id: string;
  state: ApiDraftState;
  title: string;
  body: string;
  reporter: string | null;
  when: string | null;
  senderHidden: boolean;
  keepMentions: boolean;
  labels: string[];
  assignees: string[];
  milestone: number | null;
  issueType: string | null;
  issue: { number: number; url: string } | null;
  /** The epic it goes under: another draft (its id) or an existing issue (its number). */
  parent: ApiDraftParent;
  /** Ids of the drafts that go under this one. */
  children: string[];
  /** Exactly what GitHub will get. */
  final: { title: string; body: string };
  contact: ('email' | 'phone')[];
  /** The words @-mention someone (shown as code unless keepMentions). */
  mentions: boolean;
  /** GitHub's own new-issue form, filled in; null when too long for a link. */
  githubLink: string | null;
};

export type ApiDraftParent = { kind: 'draft'; id: string } | { kind: 'issue'; number: number } | null;

export type ApiDrafts = {
  repo: string | null;
  repos: string[];
  /** The terminal command that publishes the ready drafts. */
  command: string;
  /** The sheet's Project board, and whether new issues also go on it. */
  board: { title: string; on: boolean } | null;
  drafts: ApiDraft[];
  /** Only in the answer to an add. */
  added?: number;
  skipped?: { text: string; reason: string }[];
};

export type ApiImportOptions = {
  repo: string;
  isPrivate: boolean;
  labels: { name: string; color: string }[];
  assignees: { login: string; name: string | null }[];
  milestones: { number: number; title: string; dueOn: string | null }[];
  issueTypes: { name: string }[];
};

export type DraftsAdd = { text: string; single: boolean; reporter?: string };
export type DraftPatch = Partial<{
  title: string;
  body: string;
  reporter: string; // '' clears
  labels: string[];
  assignees: string[];
  milestone: number | null;
  issueType: string | null;
  keepMentions: boolean;
  state: 'draft' | 'ready' | 'outside';
  parent: ApiDraftParent;
}>;
export type DraftsUpdate = { id: string; patch: DraftPatch };
export type DraftsRemove = { ids: string[] };
export type DraftsTarget = { repo: string; board?: boolean };
