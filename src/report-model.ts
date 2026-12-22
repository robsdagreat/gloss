// What stakeholders see, defined once. Studio's stakeholder preview, the Report
// view and all three exports use these columns and groups, so the preview is
// exactly what the export contains. Pure: no Node imports (the UI bundles it).
import { describeRanges, inRanges, rangeSlug, type IssueRange } from './ranges.js';
import { KIND_LABEL, KIND_ORDER, type StatusDef, type StatusKind } from './status.js';
import type { ApiItem, ApiSnapshot, ColumnLabels } from './api-types.js';

export { KIND_LABEL, KIND_ORDER };

export const effectiveStatus = (item: ApiItem): string => item.override?.status ?? item.derived;
export const displayReporter = (item: ApiItem) => item.reporter || item.reporterFromGitHub || '';
export const displaySummary = (item: ApiItem) => item.summary || item.displayTitle;

const UNKNOWN: StatusDef = { id: '?', label: 'Unknown', kind: 'waiting', origin: 'detected' };

export function statusDef(snapshot: Pick<ApiSnapshot, 'statuses'>, id: string): StatusDef {
  return snapshot.statuses.find((s) => s.id === id) ?? UNKNOWN;
}
export const kindOf = (snapshot: Pick<ApiSnapshot, 'statuses'>, item: ApiItem): StatusKind => statusDef(snapshot, effectiveStatus(item)).kind;
export const statusLabel = (snapshot: Pick<ApiSnapshot, 'statuses'>, item: ApiItem) => statusDef(snapshot, effectiveStatus(item)).label;

export function countByKind(snapshot: Pick<ApiSnapshot, 'statuses' | 'items'>): Record<StatusKind, number> {
  const counts: Record<StatusKind, number> = { done: 0, active: 0, attention: 0, waiting: 0, dropped: 0 };
  for (const item of snapshot.items) counts[kindOf(snapshot, item)]++;
  return counts;
}

export function countByStatus(snapshot: Pick<ApiSnapshot, 'items'>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of snapshot.items) counts[effectiveStatus(item)] = (counts[effectiveStatus(item)] ?? 0) + 1;
  return counts;
}

/** "#12" on a one-repository sheet, "frontend#12" on a board that spans several. */
export function itemRef(snapshot: Pick<ApiSnapshot, 'sheet'>, item: ApiItem): string {
  return snapshot.sheet.repos.length > 1 ? `${item.repo.split('/')[1]}#${item.number}` : `#${item.number}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const parts = (iso: string) => iso.slice(0, 10).split('-').map(Number) as [number, number, number];
export function shortDate(iso: string): string {
  const [, m, d] = parts(iso);
  return `${MONTHS[m - 1]} ${d}`;
}
export function mediumDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
export function longDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${FULL[m - 1]} ${d}, ${y}`;
}

export type ColumnKey = keyof ColumnLabels;
export type ExportColumn = { key: ColumnKey; header: string; width: number };

const WIDTHS: Record<ColumnKey, number> = { summary: 60, reporter: 18, status: 14, deadline: 14, notes: 40 };
const ORDER: ColumnKey[] = ['summary', 'reporter', 'status', 'deadline', 'notes'];

/** The export's columns, with the names this team gave them. Notes only when some row has one. */
export function exportColumns(snapshot: Pick<ApiSnapshot, 'columns' | 'items'>): ExportColumn[] {
  const withNotes = snapshot.items.some((i) => i.notes.trim());
  return ORDER.filter((key) => key !== 'notes' || withNotes).map((key) => ({ key, header: snapshot.columns[key], width: WIDTHS[key] }));
}

export function cellText(snapshot: Pick<ApiSnapshot, 'statuses'>, item: ApiItem, key: ColumnKey): string {
  switch (key) {
    case 'summary': return displaySummary(item);
    case 'reporter': return displayReporter(item);
    case 'status': return statusLabel(snapshot, item);
    case 'deadline': return item.deadline ? mediumDate(item.deadline) : '';
    case 'notes': return item.notes.trim();
  }
}

/** Export order: by kind (done first, as in the summary strip), then board order, then newest issue first. */
export function exportItems(snapshot: Pick<ApiSnapshot, 'statuses' | 'items'>): ApiItem[] {
  const rank = (i: ApiItem) => {
    const id = effectiveStatus(i);
    const index = snapshot.statuses.findIndex((s) => s.id === id);
    return KIND_ORDER.indexOf(statusDef(snapshot, id).kind) * 1000 + (index < 0 ? 999 : index);
  };
  return [...snapshot.items].sort((a, b) => rank(a) - rank(b) || a.repo.localeCompare(b.repo) || b.number - a.number);
}

export function exportTable(snapshot: ApiSnapshot): { headers: string[]; rows: string[][] } {
  const columns = exportColumns(snapshot);
  return {
    headers: columns.map((c) => c.header),
    rows: exportItems(snapshot).map((item) => columns.map((c) => cellText(snapshot, item, c.key))),
  };
}

// ---- Report (Studio Report view and the HTML export) ----

export const RECENT_DONE = 10;

export type ReportGroup = { label: string; items: ApiItem[] };

export function reportTitle(snapshot: ApiSnapshot): string {
  return snapshot.project?.title ?? snapshot.sheet.name.split('/').pop()!;
}

export function reportGroups(snapshot: ApiSnapshot): ReportGroup[] {
  const by = (kind: StatusKind) => exportItems({ ...snapshot, items: snapshot.items.filter((i) => kindOf(snapshot, i) === kind) });
  const done = by('done').sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '')).slice(0, RECENT_DONE);
  return [
    { label: KIND_LABEL.attention, items: by('attention') },
    { label: KIND_LABEL.active, items: by('active') },
    { label: 'Recently done', items: done },
  ].filter((g) => g.items.length > 0);
}

export function reportMeta(snapshot: ApiSnapshot, item: ApiItem): string {
  const reporter = displayReporter(item);
  const out = reporter ? [`Reported by ${reporter}`] : [];
  const kind = kindOf(snapshot, item);
  if (item.override?.note) out.push(item.override.note);
  else if (kind === 'attention' && item.deadline && item.deadline < snapshot.today) out.push(`deadline was ${shortDate(item.deadline)}`);
  else if ((kind === 'active' || kind === 'attention' || kind === 'waiting') && item.deadline) out.push(`due ${shortDate(item.deadline)}`);
  else if (kind === 'done' && item.closedAt) out.push(`done ${shortDate(item.closedAt)}`);
  return out.join(' · ');
}

export type ReportTile = { value: number; label: string; kind: StatusKind | 'rest' };

/** A kind's tile is named after its status when the team has only one of that kind. */
function kindName(snapshot: ApiSnapshot, kind: StatusKind): string {
  const of = snapshot.statuses.filter((s) => s.kind === kind && s.id !== 'delayed');
  return of.length === 1 ? of[0]!.label : KIND_LABEL[kind];
}

export function reportTiles(snapshot: ApiSnapshot): ReportTile[] {
  const t = countByKind(snapshot);
  const attentionKnown = t.attention > 0 || snapshot.items.some((i) => i.deadline) || snapshot.statuses.some((s) => s.kind === 'attention' && s.id !== 'delayed');
  return [
    { value: t.done, label: kindName(snapshot, 'done'), kind: 'done' },
    { value: t.active, label: kindName(snapshot, 'active'), kind: 'active' },
    ...(attentionKnown ? [{ value: t.attention, label: KIND_LABEL.attention, kind: 'attention' as const }] : []),
    { value: t.waiting + t.dropped, label: 'Not started or closed', kind: 'rest' },
  ];
}

/** e.g. "booking-app-progress-2026-12-21.xlsx": safe for any filesystem and header. */
export function exportFilename(snapshot: ApiSnapshot, ext: 'xlsx' | 'csv' | 'html'): string {
  const base = reportTitle(snapshot).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'gloss';
  const scope = snapshot.scope ? `-${snapshot.scope.slug.replace(/[^a-z0-9_-]+/g, '-')}` : '';
  return `${base}-progress${scope}-${snapshot.today}.${ext}`;
}

/** The snapshot an export of only these issues is built from. */
export function scopeSnapshot(snapshot: ApiSnapshot, ranges: IssueRange[]): ApiSnapshot {
  return {
    ...snapshot,
    items: snapshot.items.filter((i) => inRanges(i, ranges)),
    scope: { label: describeRanges(ranges), slug: rangeSlug(ranges) },
  };
}
