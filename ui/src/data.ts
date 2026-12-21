// Types shared by Studio and the report, plus placeholder fixture data.
// The fixture mirrors the design mockup (acme/booking-app is not a real repo).
// Milestone 2 replaces it with rows from the local store.

export type Status = 'done' | 'in_progress' | 'delayed' | 'pending' | 'wont_do';

export const STATUS_LABEL: Record<Status, string> = {
  done: 'Done',
  in_progress: 'In progress',
  delayed: 'Delayed',
  pending: 'Pending',
  wont_do: "Won't do",
};

export const STATUS_HINT: Record<Status, string> = {
  done: 'Merged and closed',
  in_progress: 'Open pull request',
  delayed: 'Past target date',
  pending: 'Not started',
  wont_do: 'Closed as not planned',
};

export const STATUS_ORDER: Status[] = ['done', 'in_progress', 'delayed', 'pending', 'wont_do'];

export type PullRequest = { number: number; state: 'open' | 'draft' | 'merged' | 'closed' };

export type Item = {
  // GitHub-owned: overwritten on every sync
  number: number;
  title: string;
  status: Status;
  pr: PullRequest | null;
  target: string | null; // ISO date from the Project target-date field
  closedAt: string | null;
  // Human-owned: never touched by sync
  summary: string;
  reporter: string;
  override: { status: Status; note: string } | null;
};

export type Snapshot = {
  repo: string;
  project: string;
  today: string; // ISO date the snapshot is "as of"
  lastSync: string; // HH:MM
  rowsChanged: number;
  totals: Record<Status, number>;
  items: Item[];
};

export const fixture: Snapshot = {
  repo: 'acme/booking-app',
  project: 'Project 4',
  today: '2026-12-21',
  lastSync: '10:41',
  rowsChanged: 2,
  totals: { done: 14, in_progress: 6, delayed: 2, pending: 8, wont_do: 1 },
  items: [
    {
      number: 142,
      title: 'Fix double charge on payment retry',
      status: 'done',
      pr: { number: 151, state: 'merged' },
      target: '2026-12-12',
      closedAt: '2026-12-12',
      summary: 'Customers were charged twice when a payment was retried.',
      reporter: 'Amina K.',
      override: null,
    },
    {
      number: 147,
      title: 'Calendar export has wrong timezone',
      status: 'in_progress',
      pr: { number: 158, state: 'open' },
      target: '2026-12-24',
      closedAt: null,
      summary: 'Exported events show the wrong time for people who travel.',
      reporter: 'Jean P.',
      override: null,
    },
    {
      number: 139,
      title: 'Search ignores accented letters',
      status: 'delayed',
      pr: { number: 149, state: 'draft' },
      target: '2026-12-10',
      closedAt: null,
      summary: 'Searching "cafe" does not find "café".',
      reporter: 'Amina K.',
      override: null,
    },
    {
      number: 150,
      title: 'Add CSV export to reports',
      status: 'pending',
      pr: null,
      target: '2027-01-08',
      closedAt: null,
      summary: 'Finance wants to download the monthly report as a spreadsheet.',
      reporter: 'Eric M.',
      override: null,
    },
    {
      number: 133,
      title: 'Login page slow on mobile',
      status: 'done',
      pr: { number: 145, state: 'merged' },
      target: '2026-12-05',
      closedAt: '2026-12-05',
      summary: 'Signing in takes about 8 seconds on slow phones.',
      reporter: 'Grace U.',
      override: null,
    },
    {
      number: 148,
      title: 'Booking reminders arrive late',
      status: 'pending',
      pr: null,
      target: '2027-01-05',
      closedAt: null,
      summary: 'Reminders sometimes arrive after the appointment time.',
      reporter: 'Jean P.',
      override: { status: 'delayed', note: 'waiting on client' },
    },
    {
      number: 155,
      title: 'Invoice PDF is missing the logo',
      status: 'in_progress',
      pr: { number: 160, state: 'open' },
      target: '2026-12-30',
      closedAt: null,
      summary: 'Printed invoices do not show the company logo.',
      reporter: 'Grace U.',
      override: null,
    },
    {
      number: 152,
      title: 'Rename the Cancel button',
      status: 'wont_do',
      pr: null,
      target: null,
      closedAt: '2026-12-15',
      summary: 'Clients find "Cancel" unclear on the booking screen.',
      reporter: 'Eric M.',
      override: null,
    },
  ],
};

/** The status shown to people: a manual override beats the derived status. */
export function effectiveStatus(item: Item): Status {
  return item.override?.status ?? item.status;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}`;
}

export function longDate(iso: string): string {
  const full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [y, m, d] = iso.split('-').map(Number);
  return `${full[(m ?? 1) - 1]} ${d}, ${y}`;
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

export function prLabel(item: Item): string {
  if (item.pr) return `#${item.pr.number} ${item.pr.state}`;
  return item.closedAt ? 'None' : 'None yet';
}
