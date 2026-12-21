// Status model: derived from GitHub state, first matching rule wins.
// A manual override beats all rules (applied by the caller, see effectiveStatus).

export type Status = 'wont_do' | 'done' | 'delayed' | 'in_progress' | 'pending';

export const STATUS_ORDER: Status[] = ['done', 'in_progress', 'delayed', 'pending', 'wont_do'];

export const DEFAULT_STATUS_LABELS: Record<Status, string> = {
  done: 'Done',
  in_progress: 'In progress',
  delayed: 'Delayed',
  pending: 'Pending',
  wont_do: "Won't do",
};

export type LinkedPR = {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  mergedAt: string | null;
  url: string;
};

export type IssueState = {
  state: 'OPEN' | 'CLOSED';
  stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE' | 'REOPENED' | null;
  prs: LinkedPR[];
  target: string | null; // YYYY-MM-DD from the Project date field
};

export type StatusOptions = {
  delayedEnabled: boolean; // off when the Project has no date field
  today: string; // YYYY-MM-DD, local date
};

export function deriveStatus(issue: IssueState, opts: StatusOptions): Status {
  const closed = issue.state === 'CLOSED';
  // A reopened issue's earlier merged PR did not finish the work.
  const reopened = !closed && issue.stateReason === 'REOPENED';

  // 1. Won't do: closed as not planned. A duplicate is tracked elsewhere, so it counts too.
  if (closed && (issue.stateReason === 'NOT_PLANNED' || issue.stateReason === 'DUPLICATE')) return 'wont_do';
  // 2. Done: closed, or a linked PR merged.
  if (closed) return 'done';
  if (!reopened && issue.prs.some((pr) => pr.state === 'MERGED')) return 'done';
  // 3. Delayed: open and the target date is in the past.
  if (opts.delayedEnabled && issue.target && issue.target < opts.today) return 'delayed';
  // 4. In progress: an open or draft PR. A closed, unmerged PR does not count.
  if (issue.prs.some((pr) => pr.state === 'OPEN')) return 'in_progress';
  // 5. Pending.
  return 'pending';
}

export function localToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
