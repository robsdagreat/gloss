// What stakeholders see, defined once. Studio's stakeholder preview, the Report
// view and all three exports use these columns and groups, so the preview is
// exactly what the export contains. Pure: no Node imports (the UI bundles it).
import type { ApiItem, ApiSnapshot, Status } from './api-types.js';

export const STATUS_ORDER: Status[] = ['done', 'in_progress', 'delayed', 'pending', 'wont_do'];

export const effectiveStatus = (item: ApiItem): Status => item.override?.status ?? item.derived;
export const displayReporter = (item: ApiItem) => item.reporter || item.reporterFromGitHub || '';
export const displaySummary = (item: ApiItem) => item.summary || item.title;

export function countByStatus(items: ApiItem[]): Record<Status, number> {
  const counts: Record<Status, number> = { done: 0, in_progress: 0, delayed: 0, pending: 0, wont_do: 0 };
  for (const item of items) counts[effectiveStatus(item)]++;
  return counts;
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

export type ExportColumn = { key: 'summary' | 'reporter' | 'status' | 'target'; header: string; width: number };

export const EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'summary', header: 'Plain-language summary', width: 60 },
  { key: 'reporter', header: 'Reporter', width: 18 },
  { key: 'status', header: 'Status', width: 14 },
  { key: 'target', header: 'Target', width: 14 },
];

export function cellText(item: ApiItem, key: ExportColumn['key'], labels: Record<Status, string>): string {
  switch (key) {
    case 'summary': return displaySummary(item);
    case 'reporter': return displayReporter(item);
    case 'status': return labels[effectiveStatus(item)];
    case 'target': return item.target ? mediumDate(item.target) : '';
  }
}

/** Export order: by status (done first, as in the summary strip), then newest issue first. */
export function exportItems(snapshot: ApiSnapshot): ApiItem[] {
  const rank = (i: ApiItem) => STATUS_ORDER.indexOf(effectiveStatus(i));
  return [...snapshot.items].sort((a, b) => rank(a) - rank(b) || b.number - a.number);
}

export function exportTable(snapshot: ApiSnapshot): { headers: string[]; rows: string[][] } {
  return {
    headers: EXPORT_COLUMNS.map((c) => c.header),
    rows: exportItems(snapshot).map((item) => EXPORT_COLUMNS.map((c) => cellText(item, c.key, snapshot.statusLabels))),
  };
}

// ---- Report (Studio Report view and the HTML export) ----

export const RECENT_DONE = 10;

export type ReportGroup = { label: string; items: ApiItem[] };

export function reportTitle(snapshot: ApiSnapshot): string {
  return snapshot.project?.title ?? snapshot.repo.name;
}

export function reportGroups(snapshot: ApiSnapshot): ReportGroup[] {
  const by = (s: Status) => snapshot.items.filter((i) => effectiveStatus(i) === s).sort((a, b) => b.number - a.number);
  const done = by('done').sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '')).slice(0, RECENT_DONE);
  return [
    { label: 'Needs attention', items: by('delayed') },
    { label: 'In progress', items: by('in_progress') },
    { label: 'Recently done', items: done },
  ].filter((g) => g.items.length > 0);
}

export function reportMeta(item: ApiItem): string {
  const reporter = displayReporter(item);
  const out = reporter ? [`Reported by ${reporter}`] : [];
  const status = effectiveStatus(item);
  if (item.override?.note) out.push(item.override.note);
  else if (status === 'delayed' && item.target) out.push(`target was ${shortDate(item.target)}`);
  else if (status === 'in_progress' && item.target) out.push(`expected ${shortDate(item.target)}`);
  else if (status === 'done' && item.closedAt) out.push(`fixed ${shortDate(item.closedAt)}`);
  return out.join(' · ');
}

export type ReportTile = { value: number; label: string };

export function reportTiles(snapshot: ApiSnapshot): ReportTile[] {
  const t = countByStatus(snapshot.items);
  const l = snapshot.statusLabels;
  return [
    { value: t.done, label: l.done },
    { value: t.in_progress, label: l.in_progress },
    ...(snapshot.delayedEnabled || t.delayed > 0 ? [{ value: t.delayed, label: l.delayed }] : []),
    { value: t.pending + t.wont_do, label: 'Not started or closed' },
  ];
}

/** e.g. "booking-app-progress-2026-12-21.xlsx": safe for any filesystem and header. */
export function exportFilename(snapshot: ApiSnapshot, ext: 'xlsx' | 'csv' | 'html'): string {
  const base = snapshot.repo.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'gloss';
  return `${base}-progress-${snapshot.today}.${ext}`;
}
