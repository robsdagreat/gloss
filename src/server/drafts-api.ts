// Studio's Import page: drafts on this machine only. Nothing here talks to
// GitHub's write side (S15); every body is parsed strictly (S11).
import type { ApiDraft, ApiDrafts, ApiImportOptions, DraftPatch } from '../api-types.js';
import type { ImportTarget } from '../github/queries.js';
import { contactOf, finalize, neutralizeMentions } from '../import/drafts.js';
import { ancestors, DRAFT_LIMITS, MAX_DEPTH, newIssueLink, type DraftsFile, type StoredDraft } from '../import/stored.js';
import type { Config } from '../store.js';
import { HttpError } from './api.js';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (msg: string): never => { throw new HttpError(400, msg); };
const ID = /^[0-9a-f]{16}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

function onlyKeys(body: Record<string, unknown>, allowed: string[]) {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) bad(`Unknown field: ${k}`);
}
function text(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string') return bad(`${name} must be text`);
  if (v.length > max) return bad(`${name} is longer than ${max} characters`);
  return v;
}
function names(v: unknown, name: string, max: number, each: number, re?: RegExp): string[] {
  if (!Array.isArray(v) || v.length > max) return bad(`${name} must be a list of at most ${max}`);
  const out = v.map((x) => text(x, name, each).trim()).filter(Boolean);
  if (re && out.some((x) => !re.test(x))) bad(`${name} has an invalid entry`);
  return [...new Set(out)];
}

/** The repositories a sheet can import into. */
export const sheetRepos = (config: Config): string[] =>
  config.sheet.kind === 'repo' ? [`${config.sheet.repo.owner}/${config.sheet.repo.name}`] : config.repos;

export function publishCommand(config: Config): string {
  return config.sheet.kind === 'project'
    ? `gloss import --drafts --project ${config.sheet.owner}/${config.sheet.number}`
    : `gloss import --drafts --repo ${config.sheet.repo.owner}/${config.sheet.repo.name}`;
}

export function toApiDraft(d: StoredDraft, repo: string | null, all: StoredDraft[] = []): ApiDraft {
  const final = finalize(d);
  return {
    id: d.id, state: d.state, title: d.title, body: d.body, reporter: d.reporter, when: d.when,
    senderHidden: d.senderHidden, keepMentions: d.keepMentions,
    labels: d.labels, assignees: d.assignees, milestone: d.milestone, issueType: d.issueType, issue: d.issue,
    parent: d.parent ?? null,
    children: all.filter((x) => x.parent?.kind === 'draft' && x.parent.id === d.id).map((x) => x.id),
    final,
    contact: d.state === 'published' ? [] : contactOf(d),
    mentions: neutralizeMentions(d.body + d.title) !== d.body + d.title,
    githubLink: repo && d.state !== 'published' ? newIssueLink(repo, d) : null,
  };
}

export function toDraftsSnapshot(file: DraftsFile, config: Config): ApiDrafts {
  return {
    repo: file.repo, repos: sheetRepos(config), command: publishCommand(config),
    board: config.project ? { title: config.project.title, on: file.board === true } : null,
    drafts: file.drafts.map((d) => toApiDraft(d, file.repo, file.drafts)) };
}

export function toImportOptions(t: ImportTarget): ApiImportOptions {
  return {
    repo: t.nameWithOwner, isPrivate: t.isPrivate,
    labels: t.labels.map(({ name, color }) => ({ name, color })),
    assignees: t.assignees.map(({ login, name }) => ({ login, name })),
    milestones: t.milestones.map(({ number, title, dueOn }) => ({ number, title, dueOn })),
    issueTypes: t.issueTypes.map(({ name }) => ({ name })),
  };
}

export function parseAdd(body: unknown): { text: string; single: boolean; reporter: string | null } {
  if (!isObject(body)) return bad('Expected an object');
  onlyKeys(body, ['text', 'single', 'reporter']);
  const t = text(body.text, 'text', DRAFT_LIMITS.addText);
  if (!t.trim()) bad('There is no text to add');
  if (typeof body.single !== 'boolean') bad('single must be true or false');
  const reporter = body.reporter === undefined ? '' : text(body.reporter, 'reporter', DRAFT_LIMITS.reporter).trim();
  return { text: t, single: body.single as boolean, reporter: reporter || null };
}

export function parseUpdate(body: unknown): { id: string; patch: DraftPatch } {
  if (!isObject(body)) return bad('Expected an object');
  onlyKeys(body, ['id', 'patch']);
  if (typeof body.id !== 'string' || !ID.test(body.id)) bad('Invalid draft id');
  const raw = body.patch;
  if (!isObject(raw)) return bad('patch must be an object');
  onlyKeys(raw, ['title', 'body', 'reporter', 'labels', 'assignees', 'milestone', 'issueType', 'keepMentions', 'state', 'parent']);
  if (!Object.keys(raw).length) bad('Nothing to change');
  const patch: DraftPatch = {};
  if ('title' in raw) { patch.title = text(raw.title, 'title', DRAFT_LIMITS.title); if (!patch.title.trim()) bad('A title cannot be empty'); }
  if ('body' in raw) patch.body = text(raw.body, 'body', DRAFT_LIMITS.body);
  if ('reporter' in raw) patch.reporter = text(raw.reporter, 'reporter', DRAFT_LIMITS.reporter).trim();
  if ('labels' in raw) patch.labels = names(raw.labels, 'labels', DRAFT_LIMITS.labels, DRAFT_LIMITS.label);
  if ('assignees' in raw) patch.assignees = names(raw.assignees, 'assignees', DRAFT_LIMITS.assignees, DRAFT_LIMITS.login, LOGIN);
  if ('milestone' in raw) {
    if (raw.milestone !== null && !(Number.isInteger(raw.milestone) && (raw.milestone as number) > 0)) bad('milestone must be a number or null');
    patch.milestone = raw.milestone as number | null;
  }
  if ('issueType' in raw) patch.issueType = raw.issueType === null ? null : text(raw.issueType, 'issueType', DRAFT_LIMITS.issueType).trim() || null;
  if ('keepMentions' in raw) { if (typeof raw.keepMentions !== 'boolean') bad('keepMentions must be true or false'); patch.keepMentions = raw.keepMentions as boolean; }
  if ('parent' in raw) patch.parent = parseParent(raw.parent, body.id as string);
  if ('state' in raw) { if (!['draft', 'ready', 'outside'].includes(raw.state as string)) bad('state must be draft, ready or outside'); patch.state = raw.state as DraftPatch['state']; }
  return { id: body.id as string, patch };
}

function parseParent(raw: unknown, self: string): DraftPatch['parent'] {
  if (raw === null) return null;
  if (!isObject(raw)) return bad('parent must be a draft, an issue number or null');
  if (raw.kind === 'draft') {
    onlyKeys(raw, ['kind', 'id']);
    if (typeof raw.id !== 'string' || !ID.test(raw.id)) bad('Invalid parent draft');
    if (raw.id === self) bad('A draft cannot go under itself');
    return { kind: 'draft', id: raw.id as string };
  }
  if (raw.kind === 'issue') {
    onlyKeys(raw, ['kind', 'number']);
    if (!(Number.isInteger(raw.number) && (raw.number as number) > 0 && (raw.number as number) < 10_000_000)) bad('The epic must be an issue number');
    return { kind: 'issue', number: raw.number as number };
  }
  return bad('parent must be a draft, an issue number or null');
}

/** Checks a parent change against the other drafts: it must exist, not loop, and fit GitHub's depth. */
export function checkParents(file: DraftsFile, id: string): void {
  const d = file.drafts.find((x) => x.id === id);
  const p = d?.parent;
  if (!p || p.kind !== 'draft') return;
  if (!file.drafts.some((x) => x.id === p.id)) throw new HttpError(400, 'That epic is not one of the drafts');
  const chain = ancestors(file, id);
  if (chain === null) throw new HttpError(400, 'That would put a draft under one of its own sub-issues');
  const below = (at: string, depth: number): number =>
    Math.max(depth, ...file.drafts.filter((x) => x.parent?.kind === 'draft' && x.parent.id === at).map((x) => below(x.id, depth + 1)));
  if (chain.length + 1 + below(id, 0) > MAX_DEPTH) throw new HttpError(400, `GitHub nests sub-issues at most ${MAX_DEPTH} levels deep`);
}

export function applyDraftPatch(d: StoredDraft, patch: DraftPatch): StoredDraft {
  if (d.state === 'published') throw new HttpError(409, 'This draft is already on GitHub');
  const { reporter, ...rest } = patch;
  return { ...d, ...rest, ...(reporter !== undefined ? { reporter: reporter || null } : {}) };
}

export function parseRemove(body: unknown): string[] {
  if (!isObject(body)) return bad('Expected an object');
  onlyKeys(body, ['ids']);
  if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 500) bad('ids must be a list');
  const ids = (body.ids as unknown[]).map((x) => (typeof x === 'string' && ID.test(x) ? x : bad('Invalid draft id')));
  return ids;
}

export function parseTarget(body: unknown, config: Config): { repo: string; board?: boolean } {
  if (!isObject(body)) return bad('Expected an object');
  onlyKeys(body, ['repo', 'board']);
  if ('board' in body && typeof body.board !== 'boolean') bad('board must be true or false');
  if (body.board === true && !config.project) bad('This sheet has no Project board');
  if (typeof body.repo !== 'string' || !REPO.test(body.repo)) bad('Invalid repository');
  const repo = sheetRepos(config).find((r) => r.toLowerCase() === (body.repo as string).toLowerCase());
  if (!repo) bad('That repository is not on this sheet');
  return { repo: repo!, ...('board' in body ? { board: body.board as boolean } : {}) };
}
