// Drafts prepared in Studio's Import page and published by `gloss import --drafts`.
// Kept in the sheet's owner-only data folder; a published draft keeps only its
// title and link, so reporters' words don't stay on disk once they are on GitHub.
import type { ImportTarget } from '../github/queries.js';
import { contactOf, finalize, findContact, splitPieces, toEditable, type Draft, type Editable, type Skipped } from './drafts.js';

export type DraftState = 'draft' | 'ready' | 'outside' | 'published';

export type StoredDraft = Editable & {
  id: string;
  state: DraftState;
  added: string;
  labels: string[]; // names
  assignees: string[]; // logins
  milestone: number | null; // number
  issueType: string | null; // name
  issue: { number: number; url: string } | null;
  /** The epic this draft goes under: another draft, or an existing issue. */
  parent?: DraftParent;
};

export type DraftParent = { kind: 'draft'; id: string } | { kind: 'issue'; number: number } | null;

/** GitHub nests sub-issues at most 8 levels deep. */
export const MAX_DEPTH = 8;

/** The chain of drafts above this one; null when it loops back on itself. */
export function ancestors(file: DraftsFile, id: string): string[] | null {
  const byId = new Map(file.drafts.map((d) => [d.id, d]));
  const chain: string[] = [];
  let at = byId.get(id)?.parent;
  while (at && at.kind === 'draft') {
    if (at.id === id || chain.includes(at.id)) return null;
    chain.push(at.id);
    at = byId.get(at.id)?.parent;
  }
  return chain;
}

export type DraftsFile = { version: 1; repo: string | null; drafts: StoredDraft[]; /** Put them on the sheet's board too. */ board?: boolean };

export const emptyDrafts = (repo: string | null): DraftsFile => ({ version: 1, repo, drafts: [] });

export const DRAFT_LIMITS = {
  open: 200, // drafts not yet published
  addText: 200_000,
  title: 256,
  body: 60_000,
  reporter: 120,
  labels: 10,
  label: 50,
  assignees: 10,
  login: 39,
  issueType: 50,
} as const;

export type AddOptions = { single: boolean; reporter: string | null };

/** Adds pasted text: one draft, or one per message, list item or paragraph. */
export function addDrafts(file: DraftsFile, text: string, opts: AddOptions, now: Date, newId: () => string): { file: DraftsFile; added: number; skipped: Skipped[] } {
  const trimmed = text.trim();
  const { pieces, skipped } = opts.single
    ? { pieces: trimmed ? [{ text: trimmed, reporter: null, when: null }] : [], skipped: [] }
    : splitPieces(text);
  const known = new Set(file.drafts.map((d) => d.marker));
  const open = file.drafts.filter((d) => d.state !== 'published').length;
  const fresh: StoredDraft[] = [];
  for (const piece of pieces) {
    const editable = toEditable(piece, { reporter: opts.reporter });
    if (known.has(editable.marker)) { skipped.push({ text: piece.text, reason: 'repeated' }); continue; }
    if (open + fresh.length >= DRAFT_LIMITS.open) { skipped.push({ text: piece.text, reason: 'too many drafts' }); continue; }
    known.add(editable.marker);
    fresh.push({
      ...editable, id: newId(), state: 'draft', added: now.toISOString(),
      labels: [], assignees: [], milestone: null, issueType: null, issue: null,
    });
  }
  return { file: { ...file, drafts: [...file.drafts, ...fresh] }, added: fresh.length, skipped };
}

/** Once on GitHub, a draft keeps only what identifies it. */
export function published(d: StoredDraft, issue: { number: number; url: string }): StoredDraft {
  const title = findContact(d.title).length ? `Issue #${issue.number}` : d.title;
  return { ...d, state: 'published', issue, title, body: '', text: '', reporter: null, when: null, labels: [], assignees: [] };
}

const LINK_MAX = 8000; // browsers and GitHub refuse much longer links

/** GitHub's own new-issue form, filled in: for anything Gloss doesn't set. */
export function newIssueLink(repo: string, d: StoredDraft): string | null {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  const { title, body } = finalize(d);
  const params = new URLSearchParams({ title, body });
  if (d.labels.length) params.set('labels', d.labels.join(','));
  if (d.assignees.length) params.set('assignees', d.assignees.join(','));
  const url = `https://github.com/${repo}/issues/new?${params}`;
  return url.length <= LINK_MAX ? url : null;
}

export type PublishItem = {
  id: string;
  draft: Draft;
  labelIds: string[];
  assigneeIds: string[];
  milestoneId: string | null;
  issueTypeId: string | null;
  /** A draft created in the same run (its id), or an existing issue (its number). */
  parent: { kind: 'draft'; id: string; title: string } | { kind: 'issue'; number: number } | null;
};

/** Ready drafts with their names turned into GitHub ids. Any name GitHub doesn't know stops the whole publish. */
export function resolveForPublish(file: DraftsFile, target: ImportTarget, reporterPrefix: string | null = null): { items: PublishItem[]; problems: string[] } {
  const problems: string[] = [];
  const items: PublishItem[] = [];
  for (const d of file.drafts.filter((x) => x.state === 'ready')) {
    const where = `"${d.title}"`;
    const find = <T extends { id: string }>(list: T[], value: string, key: keyof T) =>
      list.find((x) => String(x[key]).toLowerCase() === value.toLowerCase());
    const labelIds = d.labels.flatMap((name) => {
      const l = find(target.labels, name, 'name');
      if (!l) problems.push(`${where}: ${target.nameWithOwner} has no label "${name}".`);
      return l ? [l.id] : [];
    });
    // Sheets that read reporters from labels: the same label the text import adds, when it exists.
    if (reporterPrefix && d.reporter) {
      const l = find(target.labels, `${reporterPrefix}${d.reporter}`, 'name');
      if (l && !labelIds.includes(l.id) && labelIds.length < 10) labelIds.push(l.id);
    }
    const assigneeIds = d.assignees.flatMap((login) => {
      const u = find(target.assignees, login, 'login');
      if (!u) problems.push(`${where}: ${login} cannot be assigned in ${target.nameWithOwner}.`);
      return u ? [u.id] : [];
    });
    let milestoneId: string | null = null;
    if (d.milestone !== null) {
      milestoneId = target.milestones.find((m) => m.number === d.milestone)?.id ?? null;
      if (!milestoneId) problems.push(`${where}: milestone ${d.milestone} is not open in ${target.nameWithOwner}.`);
    }
    let issueTypeId: string | null = null;
    if (d.issueType !== null) {
      issueTypeId = find(target.issueTypes, d.issueType, 'name')?.id ?? null;
      if (!issueTypeId) problems.push(`${where}: ${target.nameWithOwner} has no issue type "${d.issueType}".`);
    }
    let parent: PublishItem['parent'] = null;
    const p = d.parent ?? null;
    if (p?.kind === 'issue') parent = p;
    if (p?.kind === 'draft') {
      const up = file.drafts.find((x) => x.id === p.id);
      const chain = ancestors(file, d.id);
      if (!up) problems.push(`${where}: its epic was discarded. Choose another, or none.`);
      else if (chain === null) problems.push(`${where}: its epics loop back to it. Untangle them in Studio.`);
      else if (chain.length >= MAX_DEPTH) problems.push(`${where}: GitHub nests sub-issues at most ${MAX_DEPTH} levels deep.`);
      else if (up.state === 'published' && up.issue) parent = { kind: 'issue', number: up.issue.number };
      else if (up.state === 'ready') parent = { kind: 'draft', id: up.id, title: up.title };
      else if (up.state === 'outside') problems.push(`${where}: its epic "${up.title}" was opened on GitHub. Put it under that issue's number instead.`);
      else problems.push(`${where}: its epic "${up.title}" is not ready. Mark it Ready too.`);
    }
    items.push({
      id: d.id,
      draft: { ...finalize(d), text: d.text, reporter: d.reporter, marker: d.marker, contact: contactOf(d) },
      labelIds, assigneeIds, milestoneId, issueTypeId, parent,
    });
  }
  return { items: parentsFirst(items), problems };
}

/** Epics before their sub-issues; otherwise the order the drafts were added. */
export function parentsFirst(items: PublishItem[]): PublishItem[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: PublishItem[] = [];
  const placed = new Set<string>();
  const place = (item: PublishItem, depth = 0) => {
    if (placed.has(item.id) || depth > MAX_DEPTH + 1) return;
    if (item.parent?.kind === 'draft') { const up = byId.get(item.parent.id); if (up) place(up, depth + 1); }
    placed.add(item.id);
    out.push(item);
  };
  for (const item of items) place(item);
  return out;
}

