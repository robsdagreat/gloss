// UI-side view of the Studio API, plus helpers. `import type` keeps Node code
// out of the bundle. The fixture is used only by `npm run dev` (no server).
import type { ApiItem, ApiSnapshot, StatusDef, StatusKind } from '../../src/api-types';

export type { ApiItem, ApiSnapshot, StatusDef, StatusKind };

export {
  KIND_LABEL, KIND_ORDER, effectiveStatus, displayReporter, displaySummary, countByKind, countByStatus, statusDef, kindOf,
  statusLabel, itemRef, shortDate, mediumDate, longDate, exportColumns, exportTable, cellText, exportItems, reportGroups, reportMeta,
  reportTiles, reportTitle,
} from '../../src/report-model';

export const KIND_HINT: Record<StatusKind, string> = {
  done: 'Finished',
  active: 'Being worked on',
  attention: 'Late or blocked',
  waiting: 'Not started yet',
  dropped: 'Closed without doing',
};

export const BAR_COLOR: Record<StatusKind, string> = {
  done: 'var(--bar-done)',
  active: 'var(--bar-prog)',
  attention: 'var(--bar-late)',
  waiting: 'var(--bar-pend)',
  dropped: 'var(--bar-wont)',
};

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso.slice(0, 10)) - Date.parse(fromIso.slice(0, 10))) / 86_400_000);
}

export function syncTime(iso: string | null): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The PR shown for a row: merged first, then open, then anything. */
export function prLabel(item: ApiItem): string {
  const pr = item.prs.find((p) => p.state === 'MERGED') ?? item.prs.find((p) => p.state === 'OPEN') ?? item.prs[0];
  if (!pr) return item.state === 'CLOSED' ? 'None' : 'None yet';
  const state = pr.state === 'OPEN' ? (pr.isDraft ? 'draft' : 'open') : pr.state.toLowerCase();
  return `#${pr.number} ${state}`;
}

// ---- Placeholder data for `npm run dev`, mirroring the design mockup (not a real repo) ----

const REPO = 'acme/booking-app';
const item = (o: Partial<ApiItem> & Pick<ApiItem, 'number' | 'title' | 'derived'>): ApiItem => ({
  key: `${REPO}#${o.number}`, repo: REPO, displayTitle: o.title, url: '#', state: 'OPEN', prs: [], deadline: null,
  deadlineFromGitHub: false, closedAt: null, reporterFromGitHub: null, summary: '', reporter: '', notes: '', override: null, ...o,
});
const pr = (number: number, state: 'OPEN' | 'MERGED', isDraft = false) => ({ number, state, isDraft, mergedAt: null, url: '#' });

const statuses: StatusDef[] = [
  { id: 'opt:1', label: 'Backlog', kind: 'waiting', optionId: '1', origin: 'detected' },
  { id: 'opt:2', label: 'In progress', kind: 'active', optionId: '2', origin: 'detected' },
  { id: 'opt:3', label: 'In review', kind: 'active', optionId: '3', origin: 'detected' },
  { id: 'opt:4', label: 'Blocked', kind: 'attention', optionId: '4', origin: 'detected' },
  { id: 'opt:5', label: 'Done', kind: 'done', optionId: '5', origin: 'detected' },
  { id: 'delayed', label: 'Delayed', kind: 'attention', origin: 'detected' },
  { id: 'wont_do', label: "Won't do", kind: 'dropped', origin: 'detected' },
];
const columns = { summary: 'Plain-language summary', reporter: 'Reporter', status: 'Status', deadline: 'Deadline', notes: 'Notes' };

export const devFixture: ApiSnapshot = {
  sheet: { kind: 'project', name: 'Booking app', repos: [REPO] },
  project: { number: 4, title: 'Booking app', url: '#' },
  statuses,
  columns,
  setup: {
    deadline: { value: { kind: 'field', id: 'f1', name: 'Due' }, origin: 'detected', reason: 'The Project\'s "Due" date is set on 6 issues.' },
    status: { source: { value: { kind: 'board', fieldId: 's1', fieldName: 'Status' }, origin: 'detected', reason: 'The board\'s "Status" field is set on 8 issues, so its columns are the statuses.' }, list: statuses },
    reporter: { value: { kind: 'manual' }, origin: 'detected', reason: 'Issues are opened by one person, so reporters are typed in Studio.' },
    stripTitlePrefix: { value: false, origin: 'detected', reason: 'Titles are shown as written until you write a summary.' },
    columns,
    newIssueReporter: '',
    available: {
      dateFields: [{ id: 'f1', name: 'Due' }],
      iterationFields: [],
      statusFields: [{ id: 's1', name: 'Status', options: statuses.filter((s) => s.optionId).map((s) => ({ id: s.optionId!, name: s.label })) }],
    },
  },
  style: { title: '', intro: '', accent: '#141413', font: 'sans', paper: 'warm' },
  tips: [
    'The board\'s "Status" field (Backlog, In progress, In review, Blocked, Done) is set on 8 issues, so its columns are the statuses.',
    'The Project\'s "Due" date is set on 6 issues.',
  ],
  lastSync: '2026-12-21T10:41:00',
  today: '2026-12-21',
  items: [
    item({ number: 155, title: 'Invoice PDF is missing the logo', derived: 'opt:3', prs: [pr(160, 'OPEN')], deadline: '2026-12-30', deadlineFromGitHub: true, summary: 'Printed invoices do not show the company logo.', reporter: 'Grace U.' }),
    item({ number: 152, title: 'Rename the Cancel button', derived: 'wont_do', state: 'CLOSED', closedAt: '2026-12-15', summary: 'Clients find "Cancel" unclear on the booking screen.', reporter: 'Eric M.' }),
    item({ number: 150, title: 'Add CSV export to reports', derived: 'opt:1', deadline: '2027-01-08', summary: 'Finance wants to download the monthly report as a spreadsheet.', reporter: 'Eric M.' }),
    item({ number: 148, title: 'Booking reminders arrive late', derived: 'opt:4', deadline: '2027-01-05', deadlineFromGitHub: true, summary: 'Reminders sometimes arrive after the appointment time.', reporter: 'Jean P.', override: { status: 'opt:4', note: 'waiting on client' } }),
    item({ number: 147, title: 'Calendar export has wrong timezone', derived: 'opt:2', prs: [pr(158, 'OPEN')], deadline: '2026-12-24', deadlineFromGitHub: true, summary: 'Exported events show the wrong time for people who travel.', reporter: 'Jean P.' }),
    item({ number: 142, title: 'Fix double charge on payment retry', derived: 'opt:5', state: 'CLOSED', prs: [pr(151, 'MERGED')], deadline: '2026-12-12', deadlineFromGitHub: true, closedAt: '2026-12-12', summary: 'Customers were charged twice when a payment was retried.', reporter: 'Amina K.' }),
    item({ number: 139, title: 'Search ignores accented letters', derived: 'delayed', prs: [pr(149, 'OPEN', true)], deadline: '2026-12-10', deadlineFromGitHub: true, summary: 'Searching "cafe" does not find "café".', reporter: 'Amina K.' }),
    item({ number: 133, title: 'Login page slow on mobile', derived: 'opt:5', state: 'CLOSED', prs: [pr(145, 'MERGED')], deadline: '2026-12-05', deadlineFromGitHub: true, closedAt: '2026-12-05', summary: 'Signing in takes about 8 seconds on slow phones.', reporter: 'Grace U.' }),
  ],
};
