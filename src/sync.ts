// Merges a GitHub read into the local store. GitHub-owned fields are
// overwritten; human-owned fields are never touched, except that a manual
// override clears once GitHub's state changes.
import { createHash } from 'node:crypto';
import { deriveStatus, localToday, type StatusSource } from './status.js';
import type { RawIssue } from './github/queries.js';
import {
  emptyHuman, itemKey, type Config, type DeadlineSource, type GitHubFields, type ReporterSource, type Store, type StoredItem,
} from './store.js';

export type SyncChanges = {
  added: string[];
  statusChanged: { key: string; from: string; to: string }[];
  overridesCleared: string[];
  leftScope: string[];
  total: number;
};

/** The deadline GitHub gives an issue under the configured source (YYYY-MM-DD). */
export function resolveDeadline(issue: Pick<RawIssue, 'milestone' | 'board'>, source: DeadlineSource): string | null {
  switch (source.kind) {
    case 'none': return null;
    case 'milestone': return issue.milestone?.dueOn ?? null;
    case 'field': return issue.board?.dates[source.id] ?? null;
    case 'iteration': {
      const it = issue.board?.iterations[source.id];
      if (!it) return null;
      const end = new Date(`${it.startDate}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + Math.max(it.duration, 1) - 1);
      return end.toISOString().slice(0, 10);
    }
  }
}

export function resolveBoardOption(issue: Pick<RawIssue, 'board'>, source: StatusSource): string | null {
  return source.kind === 'board' ? issue.board?.selects[source.fieldId] ?? null : null;
}

/** What a manual override is pinned to; when this changes, the override clears. */
export function fingerprint(g: Pick<GitHubFields, 'state' | 'stateReason' | 'prs' | 'deadline' | 'boardOption'>): string {
  const key = JSON.stringify([
    g.state,
    g.stateReason,
    g.deadline,
    g.boardOption,
    [...g.prs].sort((a, b) => a.number - b.number).map((p) => [p.number, p.state, p.isDraft]),
  ]);
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function reporterFrom(issue: Pick<RawIssue, 'labels' | 'author'>, source: ReporterSource): string | null {
  if (source.kind === 'author') return issue.author;
  if (source.kind === 'label') {
    const prefix = source.prefix.toLowerCase();
    const label = issue.labels.find((l) => l.toLowerCase().startsWith(prefix));
    return label ? label.slice(source.prefix.length).trim() || null : null;
  }
  return null;
}

/** GitHub's deadline wins; otherwise the one typed in Studio. */
export const itemDeadline = (item: StoredItem): string | null => item.github.deadline ?? (item.human.deadline || null);

export function derivedStatus(item: StoredItem, config: Config, today: string): string {
  return deriveStatus(item.github, itemDeadline(item), config.status.list, config.status.source.value, today);
}

/** The manual override if it names a status that still exists, else the derived one. */
export function effectiveStatus(item: StoredItem, config: Config, today: string): string {
  const o = item.human.override?.status;
  return o && config.status.list.some((s) => s.id === o) ? o : derivedStatus(item, config, today);
}

/** GitHub fields for an issue under this config. */
export function githubFields(issue: RawIssue, config: Config): GitHubFields {
  return {
    ...issue,
    deadline: resolveDeadline(issue, config.deadline.value),
    boardOption: resolveBoardOption(issue, config.status.source.value),
    reporterFromGitHub: reporterFrom(issue, config.reporter.value),
    inScope: true,
  };
}

export function applySync(
  store: Store,
  issues: RawIssue[],
  config: Config,
  now: Date = new Date(),
): { store: Store; changes: SyncChanges; repos: string[] } {
  const today = localToday(now);
  const changes: SyncChanges = { added: [], statusChanged: [], overridesCleared: [], leftScope: [], total: issues.length };
  const items: Record<string, StoredItem> = { ...store.items };
  const seen = new Set<string>();

  for (const issue of issues) {
    const key = itemKey(issue.repo, issue.number);
    if (seen.has(key)) continue; // an issue listed twice on a board
    seen.add(key);
    const prev = items[key];
    const github = githubFields(issue, config);
    const human = prev ? { ...prev.human } : { ...emptyHuman(), reporter: config.newIssueReporter };

    if (human.override && human.override.fingerprint !== fingerprint(github)) {
      human.override = null;
      changes.overridesCleared.push(key);
    }

    const next: StoredItem = { github, human };
    if (!prev) changes.added.push(key);
    else {
      const from = effectiveStatus(prev, config, today);
      const to = effectiveStatus(next, config, today);
      if (from !== to) changes.statusChanged.push({ key, from, to });
    }
    items[key] = next;
  }

  // Keep rows that left the sheet (their human columns are the developer's work), but flag them.
  for (const [key, item] of Object.entries(items)) {
    if (!seen.has(key) && item.github.inScope) {
      items[key] = { ...item, github: { ...item.github, inScope: false } };
      changes.leftScope.push(key);
    }
  }

  // Every repository seen on the sheet, for finding it from inside any of them.
  const repos = [...new Set([...config.repos, ...issues.map((i) => i.repo)])].sort();
  return { store: { ...store, lastSync: now.toISOString(), items }, changes, repos };
}

/** "#12" on a one-repository sheet, "frontend#12" on a board that spans several. */
export function shortRef(key: string, multiRepo: boolean): string {
  const [repo, n] = key.split('#') as [string, string];
  return multiRepo ? `${repo.split('/')[1]}#${n}` : `#${n}`;
}

/**
 * Re-reads every row's deadline, board column and reporter under a changed
 * config, from the values kept at the last sync. Manual overrides stay: the
 * user changed the setup, not GitHub.
 */
export function reresolve(store: Store, config: Config): Store {
  const items: Record<string, StoredItem> = {};
  for (const [key, item] of Object.entries(store.items)) {
    const g = item.github;
    const github: GitHubFields = {
      ...g,
      deadline: resolveDeadline(g, config.deadline.value),
      boardOption: resolveBoardOption(g, config.status.source.value),
      reporterFromGitHub: reporterFrom(g, config.reporter.value),
    };
    const override = item.human.override ? { ...item.human.override, fingerprint: fingerprint(github) } : null;
    items[key] = { github, human: { ...item.human, override } };
  }
  return { ...store, items };
}

/** One-line summaries of what a sync changed, for the terminal and the Studio sync log. */
export function describeChanges(c: SyncChanges, config: Config): string[] {
  const label = (id: string) => config.status.list.find((s) => s.id === id)?.label ?? id;
  const multi = config.repos.length > 1;
  const lines: string[] = [];
  if (c.added.length) lines.push(`${c.added.length} new ${c.added.length === 1 ? 'row' : 'rows'}`);
  for (const s of c.statusChanged) lines.push(`${shortRef(s.key, multi)}: ${label(s.from)} → ${label(s.to)}`);
  for (const k of c.overridesCleared) lines.push(`${shortRef(k, multi)}: manual status cleared, GitHub state changed`);
  if (c.leftScope.length) lines.push(`${c.leftScope.length} no longer on this sheet (kept, hidden)`);
  return lines;
}
