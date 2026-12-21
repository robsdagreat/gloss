// UI-side view of the Studio API, plus helpers. `import type` keeps Node code
// out of the bundle. The fixture is used only by `npm run dev` (no server).
import type { ApiItem, ApiSnapshot, Status } from '../../src/api-types';

export type { ApiItem, ApiSnapshot, Status };

export const STATUS_ORDER: Status[] = ['done', 'in_progress', 'delayed', 'pending', 'wont_do'];

export const STATUS_HINT: Record<Status, string> = {
  done: 'Merged and closed',
  in_progress: 'Open pull request',
  delayed: 'Past target date',
  pending: 'Not started',
  wont_do: 'Closed as not planned',
};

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

export function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}`;
}

export function longDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${FULL[(m ?? 1) - 1]} ${d}, ${y}`;
}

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

const item = (o: Partial<ApiItem> & Pick<ApiItem, 'number' | 'title' | 'derived'>): ApiItem => ({
  url: '#', state: 'OPEN', prs: [], target: null, closedAt: null, reporterFromGitHub: null,
  summary: '', reporter: '', notes: '', override: null, ...o,
});
const pr = (number: number, state: 'OPEN' | 'MERGED', isDraft = false) => ({ number, state, isDraft, mergedAt: null, url: '#' });

/** Placeholder data for `npm run dev`, mirroring the design mockup (not a real repo). */
export const devFixture: ApiSnapshot = {
  repo: { owner: 'acme', name: 'booking-app' },
  project: { number: 4, title: 'Booking app' },
  statusLabels: { done: 'Done', in_progress: 'In progress', delayed: 'Delayed', pending: 'Pending', wont_do: "Won't do" },
  delayedEnabled: true,
  lastSync: '2026-12-21T10:41:00',
  today: '2026-12-21',
  items: [
    item({ number: 155, title: 'Invoice PDF is missing the logo', derived: 'in_progress', prs: [pr(160, 'OPEN')], target: '2026-12-30', summary: 'Printed invoices do not show the company logo.', reporter: 'Grace U.' }),
    item({ number: 152, title: 'Rename the Cancel button', derived: 'wont_do', state: 'CLOSED', closedAt: '2026-12-15', summary: 'Clients find "Cancel" unclear on the booking screen.', reporter: 'Eric M.' }),
    item({ number: 150, title: 'Add CSV export to reports', derived: 'pending', target: '2027-01-08', summary: 'Finance wants to download the monthly report as a spreadsheet.', reporter: 'Eric M.' }),
    item({ number: 148, title: 'Booking reminders arrive late', derived: 'pending', target: '2027-01-05', summary: 'Reminders sometimes arrive after the appointment time.', reporter: 'Jean P.', override: { status: 'delayed', note: 'waiting on client' } }),
    item({ number: 147, title: 'Calendar export has wrong timezone', derived: 'in_progress', prs: [pr(158, 'OPEN')], target: '2026-12-24', summary: 'Exported events show the wrong time for people who travel.', reporter: 'Jean P.' }),
    item({ number: 142, title: 'Fix double charge on payment retry', derived: 'done', state: 'CLOSED', prs: [pr(151, 'MERGED')], target: '2026-12-12', closedAt: '2026-12-12', summary: 'Customers were charged twice when a payment was retried.', reporter: 'Amina K.' }),
    item({ number: 139, title: 'Search ignores accented letters', derived: 'delayed', prs: [pr(149, 'OPEN', true)], target: '2026-12-10', summary: 'Searching "cafe" does not find "café".', reporter: 'Amina K.' }),
    item({ number: 133, title: 'Login page slow on mobile', derived: 'done', state: 'CLOSED', prs: [pr(145, 'MERGED')], target: '2026-12-05', closedAt: '2026-12-05', summary: 'Signing in takes about 8 seconds on slow phones.', reporter: 'Grace U.' }),
  ],
};
