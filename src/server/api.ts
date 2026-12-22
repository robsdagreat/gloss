// The Studio API's data side: the snapshot the UI shows, and strict parsing of
// everything the UI sends. Every request body is treated as untrusted (S11).
import { DEFAULT_STYLE, parseStyle } from '../export-style.js';
import type { ApiItem, ApiSnapshot, HumanPatch, ItemsPatch, OverridePatch, SetupPatch } from '../api-types.js';
import { stripPrefix } from '../detect.js';
import { boardStatuses, KIND_ORDER, localToday, RULE_STATUSES, type StatusDef, type StatusKind, type StatusSource } from '../status.js';
import { DEFAULT_COLUMNS, sheetName, type Choice, type ColumnKey, type Config, type DeadlineSource, type ReporterSource, type Store } from '../store.js';
import { derivedStatus, itemDeadline } from '../sync.js';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const LIMITS = { summary: 500, reporter: 120, notes: 2000, overrideNote: 200, label: 40, keys: 5000, key: 300 };

export function toSnapshot(store: Store, config: Config, now: Date): ApiSnapshot {
  const today = localToday(now);
  const strip = config.stripTitlePrefix.value;
  const items: ApiItem[] = Object.entries(store.items)
    .filter(([, it]) => it.github.inScope)
    .sort(([, a], [, b]) => a.github.repo.localeCompare(b.github.repo) || b.github.number - a.github.number)
    .map(([key, it]): ApiItem => {
      const { github: g, human: h } = it;
      const override = h.override && config.status.list.some((s) => s.id === h.override!.status) ? h.override : null;
      return {
        key,
        repo: g.repo,
        number: g.number,
        title: g.title,
        displayTitle: strip ? stripPrefix(g.title) : g.title,
        url: g.url,
        state: g.state,
        prs: g.prs,
        deadline: itemDeadline(it),
        deadlineFromGitHub: g.deadline !== null,
        closedAt: g.closedAt,
        derived: derivedStatus(it, config, today),
        reporterFromGitHub: g.reporterFromGitHub,
        summary: h.summary,
        reporter: h.reporter,
        notes: h.notes,
        override: override ? { status: override.status, note: override.note } : null,
      };
    });
  return {
    sheet: { kind: config.sheet.kind, name: sheetName(config), repos: config.repos },
    project: config.project ? { number: config.project.number, title: config.project.title, url: config.project.url } : null,
    statuses: config.status.list,
    columns: config.columns,
    setup: {
      deadline: config.deadline,
      status: config.status,
      reporter: config.reporter,
      stripTitlePrefix: config.stripTitlePrefix,
      columns: config.columns,
      newIssueReporter: config.newIssueReporter,
      available: config.available,
    },
    tips: config.detected?.tips ?? [],
    // Checked again on the way out: the config file could have been edited by hand.
    style: (() => { const p = config.exportStyle ? parseStyle(config.exportStyle) : null; return p?.ok ? p.style : DEFAULT_STYLE; })(),
    lastSync: store.lastSync,
    today,
    items,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function only(body: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw new HttpError(400, `Unknown field: ${key}`);
}

function text(value: unknown, name: string, max: number, { required = false } = {}): string {
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be text`);
  const v = value.trim();
  if (v.length > max) throw new HttpError(400, `${name} is longer than ${max} characters`);
  if (required && !v) throw new HttpError(400, `${name} cannot be empty`);
  return v;
}

/** "" or a real calendar date as YYYY-MM-DD. */
function date(value: unknown): string {
  const v = text(value, 'deadline', 10);
  if (v === '') return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.toISOString().slice(0, 10) !== v) throw new HttpError(400, 'deadline must be a date like 2027-01-31');
  return v;
}

export function parseHumanPatch(body: unknown, single: boolean): HumanPatch {
  if (!isRecord(body)) throw new HttpError(400, 'patch must be an object');
  only(body, single ? ['summary', 'reporter', 'notes', 'deadline'] : ['reporter', 'deadline']);
  const patch: HumanPatch = {};
  if ('summary' in body) patch.summary = text(body.summary, 'summary', LIMITS.summary);
  if ('reporter' in body) patch.reporter = text(body.reporter, 'reporter', LIMITS.reporter);
  if ('notes' in body) patch.notes = text(body.notes, 'notes', LIMITS.notes);
  if ('deadline' in body) patch.deadline = date(body.deadline);
  if (Object.keys(patch).length === 0) throw new HttpError(400, 'Nothing to change');
  return patch;
}

/** One patch for one or many rows. Bulk edits may set the reporter and deadline only. */
export function parseItemsPatch(body: unknown): ItemsPatch {
  if (!isRecord(body)) throw new HttpError(400, 'Expected an object');
  only(body, ['keys', 'patch', 'useForNewIssues']);
  const { keys, useForNewIssues } = body;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > LIMITS.keys) throw new HttpError(400, `keys must list 1 to ${LIMITS.keys} rows`);
  for (const k of keys) if (typeof k !== 'string' || k.length > LIMITS.key) throw new HttpError(400, 'Invalid row key');
  const unique = [...new Set(keys as string[])];
  const patch = parseHumanPatch(body.patch, unique.length === 1);
  if (useForNewIssues !== undefined && typeof useForNewIssues !== 'boolean') throw new HttpError(400, 'useForNewIssues must be true or false');
  if (useForNewIssues && patch.reporter === undefined) throw new HttpError(400, 'useForNewIssues needs a reporter');
  return { keys: unique, patch, useForNewIssues: useForNewIssues === true };
}

export function parseOverride(body: unknown, config: Config): OverridePatch {
  if (!isRecord(body)) throw new HttpError(400, 'Expected an object');
  only(body, ['key', 'override']);
  const key = text(body.key, 'key', LIMITS.key, { required: true });
  if (body.override === null) return { key, override: null };
  if (!isRecord(body.override)) throw new HttpError(400, 'override must be an object or null');
  only(body.override, ['status', 'note']);
  const { status, note } = body.override;
  if (typeof status !== 'string' || !config.status.list.some((s) => s.id === status)) throw new HttpError(400, 'Unknown status');
  return { key, override: { status, note: text(note, 'note', LIMITS.overrideNote) } };
}

const user = <T>(value: T): Choice<T> => ({ value, origin: 'user', reason: 'Set in Studio.' });

function parseDeadline(v: unknown, config: Config): DeadlineSource {
  if (!isRecord(v)) throw new HttpError(400, 'deadline must be an object or null');
  const { available } = config;
  if (v.kind === 'none') return { kind: 'none' };
  if (v.kind === 'milestone') return { kind: 'milestone' };
  const list = v.kind === 'field' ? available.dateFields : v.kind === 'iteration' ? available.iterationFields : null;
  if (!list) throw new HttpError(400, 'Unknown deadline source');
  const field = list.find((f) => f.id === v.id);
  if (!field) throw new HttpError(400, 'That field is not on this Project');
  return { kind: v.kind as 'field' | 'iteration', id: field.id, name: field.name };
}

function parseStatusSource(v: unknown, config: Config): StatusSource {
  if (!isRecord(v)) throw new HttpError(400, 'statusSource must be an object or null');
  if (v.kind === 'rules') return { kind: 'rules' };
  if (v.kind !== 'board') throw new HttpError(400, 'Unknown status source');
  const field = config.available.statusFields.find((f) => f.id === v.fieldId);
  if (!field) throw new HttpError(400, 'That field is not on this Project');
  return { kind: 'board', fieldId: field.id, fieldName: field.name };
}

function parseReporter(v: unknown): ReporterSource {
  if (!isRecord(v)) throw new HttpError(400, 'reporter must be an object or null');
  if (v.kind === 'author') return { kind: 'author' };
  if (v.kind === 'manual') return { kind: 'manual' };
  if (v.kind === 'label') return { kind: 'label', prefix: text(v.prefix, 'prefix', LIMITS.label, { required: true }) };
  throw new HttpError(400, 'Unknown reporter source');
}

function statusListFor(source: StatusSource, config: Config, previous: StatusDef[]): StatusDef[] {
  if (source.kind === 'rules') return RULE_STATUSES.map((s) => previous.find((x) => x.id === s.id && x.origin === 'user') ?? s);
  const field = config.available.statusFields.find((f) => f.id === source.fieldId);
  return boardStatuses(field?.options ?? [], previous);
}

/** Applies a Setup change. Each part set here is marked as the user's; `null` hands it back to detection. */
export function applySetup(config: Config, body: unknown): { config: Config; reresolve: boolean } {
  if (!isRecord(body)) throw new HttpError(400, 'Expected an object');
  only(body, ['deadline', 'statusSource', 'statuses', 'reporter', 'stripTitlePrefix', 'columns', 'newIssueReporter', 'exportStyle'] satisfies (keyof SetupPatch)[]);
  const d = config.detected;
  let next = { ...config };
  let reresolve = false;

  if ('deadline' in body) {
    next.deadline = body.deadline === null
      ? d?.deadline ?? { value: { kind: 'none' }, origin: 'detected', reason: '' }
      : user(parseDeadline(body.deadline, config));
    reresolve = true;
  }
  if ('statusSource' in body) {
    if (body.statusSource === null) {
      next.status = d?.status ?? { source: { value: { kind: 'rules' }, origin: 'detected', reason: '' }, list: RULE_STATUSES };
    } else {
      const source = parseStatusSource(body.statusSource, config);
      next.status = { source: user(source), list: statusListFor(source, config, config.status.list) };
    }
    reresolve = true;
  }
  if ('statuses' in body) {
    if (!Array.isArray(body.statuses)) throw new HttpError(400, 'statuses must be a list');
    const list = next.status.list.map((s) => ({ ...s }));
    for (const edit of body.statuses) {
      if (!isRecord(edit)) throw new HttpError(400, 'Invalid status edit');
      only(edit, ['id', 'label', 'kind']);
      const target = list.find((s) => s.id === edit.id);
      if (!target) throw new HttpError(400, 'Unknown status');
      if (!KIND_ORDER.includes(edit.kind as StatusKind)) throw new HttpError(400, 'Unknown status meaning');
      target.label = text(edit.label, 'status name', LIMITS.label, { required: true });
      target.kind = edit.kind as StatusKind;
      target.origin = 'user';
    }
    next.status = { ...next.status, list };
  }
  if ('reporter' in body) {
    next.reporter = body.reporter === null
      ? d?.reporter ?? { value: { kind: 'manual' }, origin: 'detected', reason: '' }
      : user(parseReporter(body.reporter));
    reresolve = true;
  }
  if ('stripTitlePrefix' in body) {
    if (body.stripTitlePrefix !== null && typeof body.stripTitlePrefix !== 'boolean') throw new HttpError(400, 'stripTitlePrefix must be true, false or null');
    next.stripTitlePrefix = body.stripTitlePrefix === null
      ? d?.stripTitlePrefix ?? { value: false, origin: 'detected', reason: '' }
      : user(body.stripTitlePrefix);
  }
  if ('columns' in body) {
    if (!isRecord(body.columns)) throw new HttpError(400, 'columns must be an object');
    only(body.columns, Object.keys(DEFAULT_COLUMNS));
    const columns = { ...next.columns };
    for (const [k, v] of Object.entries(body.columns)) {
      columns[k as ColumnKey] = text(v, 'column name', LIMITS.label) || DEFAULT_COLUMNS[k as ColumnKey];
    }
    next.columns = columns;
  }
  if ('exportStyle' in body) {
    if (body.exportStyle === null) delete next.exportStyle;
    else {
      const parsed = parseStyle(body.exportStyle);
      if (!parsed.ok) throw new HttpError(400, parsed.error);
      next.exportStyle = parsed.style;
    }
  }
  if ('newIssueReporter' in body) next.newIssueReporter = text(body.newIssueReporter, 'newIssueReporter', LIMITS.reporter);
  next = { ...next };
  return { config: next, reresolve };
}
