// Shapes the Studio API sends to the UI. Types only: the UI imports these with
// `import type`, so no Node code reaches the browser bundle.
import type { LinkedPR, Status } from './status.js';

export type { Status, LinkedPR };

export type ApiItem = {
  number: number;
  // GitHub-owned, read-only in Studio
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  prs: LinkedPR[];
  target: string | null;
  closedAt: string | null;
  derived: Status; // from the rules
  reporterFromGitHub: string | null;
  // Human-owned, editable in Studio
  summary: string;
  reporter: string;
  notes: string;
  override: { status: Status; note: string } | null;
};

export type ApiSnapshot = {
  repo: { owner: string; name: string };
  project: { number: number; title: string } | null;
  statusLabels: Record<Status, string>;
  delayedEnabled: boolean;
  lastSync: string | null; // ISO timestamp
  today: string; // YYYY-MM-DD on the machine running Gloss
  items: ApiItem[]; // in-scope rows only
};

export type HumanPatch = Partial<Pick<ApiItem, 'summary' | 'reporter' | 'notes'>>;
export type OverridePatch = { status: Status; note: string } | null;

/** Events streamed by POST /api/sync (text/event-stream body). */
export type SyncEvent =
  | { type: 'log'; line: string }
  | { type: 'done'; snapshot: ApiSnapshot }
  | { type: 'error'; message: string };

export const STATUSES: readonly Status[] = ['done', 'in_progress', 'delayed', 'pending', 'wont_do'];
