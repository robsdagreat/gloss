// Merges a GitHub read into the local store. GitHub-owned fields are
// overwritten; human-owned fields are never touched, except that a manual
// override clears once GitHub's state changes.
import { createHash } from 'node:crypto';
import { deriveStatus, localToday, type Status } from './status.js';
import type { RawIssue } from './github/queries.js';
import { emptyHuman, type Config, type GitHubFields, type ReporterSource, type Store, type StoredItem } from './store.js';

export type SyncChanges = {
  added: number[];
  statusChanged: { number: number; from: Status; to: Status }[];
  overridesCleared: number[];
  leftScope: number[];
  total: number;
};

/** What a manual override is pinned to; when this changes, the override clears. */
export function fingerprint(g: Pick<GitHubFields, 'state' | 'stateReason' | 'prs' | 'target'>): string {
  const key = JSON.stringify([
    g.state,
    g.stateReason,
    g.target,
    [...g.prs].sort((a, b) => a.number - b.number).map((p) => [p.number, p.state, p.isDraft]),
  ]);
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function reporterFrom(issue: RawIssue, source: ReporterSource): string | null {
  if (source.kind === 'author') return issue.author;
  if (source.kind === 'label') {
    const prefix = source.prefix.toLowerCase();
    const label = issue.labels.find((l) => l.toLowerCase().startsWith(prefix));
    return label ? label.slice(source.prefix.length).trim() || null : null;
  }
  return null;
}

export function effectiveStatus(item: StoredItem): Status {
  return item.human.override?.status ?? item.status;
}

export function applySync(
  store: Store,
  issues: RawIssue[],
  config: Config,
  now: Date = new Date(),
): { store: Store; changes: SyncChanges } {
  const today = localToday(now);
  const changes: SyncChanges = { added: [], statusChanged: [], overridesCleared: [], leftScope: [], total: issues.length };
  const items: Record<string, StoredItem> = { ...store.items };
  const seen = new Set<string>();

  for (const issue of issues) {
    const key = String(issue.number);
    seen.add(key);
    const prev = items[key];
    const github: GitHubFields = { ...issue, reporterFromGitHub: reporterFrom(issue, config.reporter), inScope: true };
    const status = deriveStatus(issue, { delayedEnabled: config.targetField !== null, today });
    const human = prev ? { ...prev.human } : emptyHuman();

    if (human.override && human.override.fingerprint !== fingerprint(github)) {
      human.override = null;
      changes.overridesCleared.push(issue.number);
    }

    const next: StoredItem = { github, human, status };
    if (!prev) changes.added.push(issue.number);
    else if (effectiveStatus(prev) !== effectiveStatus(next)) {
      changes.statusChanged.push({ number: issue.number, from: effectiveStatus(prev), to: effectiveStatus(next) });
    }
    items[key] = next;
  }

  // Keep rows that left the scope (their human columns are the developer's work), but flag them.
  for (const [key, item] of Object.entries(items)) {
    if (!seen.has(key) && item.github.inScope) {
      items[key] = { ...item, github: { ...item.github, inScope: false } };
      changes.leftScope.push(item.github.number);
    }
  }

  return { store: { ...store, lastSync: now.toISOString(), items }, changes };
}

/** One-line summaries of what a sync changed, for the terminal (and later the Studio log). */
export function describeChanges(c: SyncChanges, labels: Record<Status, string>): string[] {
  const lines: string[] = [];
  if (c.added.length) lines.push(`${c.added.length} new ${c.added.length === 1 ? 'row' : 'rows'}`);
  for (const s of c.statusChanged) lines.push(`#${s.number}: ${labels[s.from]} → ${labels[s.to]}`);
  for (const n of c.overridesCleared) lines.push(`#${n}: manual status cleared, GitHub state changed`);
  if (c.leftScope.length) lines.push(`${c.leftScope.length} no longer match the issue filter (kept, hidden)`);
  return lines;
}
