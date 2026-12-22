// Status model. A sheet has a list of statuses. Each has a kind, which says what
// it means to a stakeholder and drives colours, report groups and counts.
// - "rules" sheets use Gloss's five statuses, derived from issues and PRs.
// - "board" sheets use the options of the Project's own Status field.
// Pure: no Node imports (the UI bundles the kind helpers).

export type StatusKind = 'done' | 'active' | 'attention' | 'waiting' | 'dropped';

/** Display order of kinds: the summary strip, the export sort and the report. */
export const KIND_ORDER: StatusKind[] = ['done', 'active', 'attention', 'waiting', 'dropped'];

export const KIND_LABEL: Record<StatusKind, string> = {
  done: 'Done',
  active: 'In progress',
  attention: 'Needs attention',
  waiting: 'Not started',
  dropped: "Won't do",
};

export type StatusDef = {
  id: string; // rule id ("done"…) or "opt:<optionId>" for a board option
  label: string;
  kind: StatusKind;
  optionId?: string; // board option this status mirrors
  origin: 'detected' | 'user'; // user edits survive re-detection
};

export type StatusSource = { kind: 'rules' } | { kind: 'board'; fieldId: string; fieldName: string };

/** Always present: Delayed (a deadline passed) and, unless the board has its own, Won't do. */
export const DELAYED: StatusDef = { id: 'delayed', label: 'Delayed', kind: 'attention', origin: 'detected' };
export const WONT_DO: StatusDef = { id: 'wont_do', label: "Won't do", kind: 'dropped', origin: 'detected' };

export const RULE_STATUSES: StatusDef[] = [
  { id: 'done', label: 'Done', kind: 'done', origin: 'detected' },
  { id: 'in_progress', label: 'In progress', kind: 'active', origin: 'detected' },
  DELAYED,
  { id: 'pending', label: 'Pending', kind: 'waiting', origin: 'detected' },
  WONT_DO,
];

/** Guesses what a board option means from its name. Unknown names count as not started. */
export function guessKind(name: string): StatusKind {
  const n = name.toLowerCase();
  if (/won'?t|wont|not planned|cancel|drop|reject|abandon|obsolete|duplicate|invalid/.test(n)) return 'dropped';
  if (/done|complete|closed|shipped|released|deployed|resolved|fixed|live|merged|finished/.test(n)) return 'done';
  if (/block|stuck|on hold|hold|waiting on|impediment|risk|escalat|overdue|late/.test(n)) return 'attention';
  if (/progress|review|doing|develop|testing|test|qa|verif|wip|working|started|implement|staging/.test(n)) return 'active';
  return 'waiting'; // backlog, todo, ready, new, triage, planned…
}

/** The statuses for a board's options, keeping the user's edits from `previous`. */
export function boardStatuses(options: { id: string; name: string }[], previous: StatusDef[] = []): StatusDef[] {
  const prev = new Map(previous.map((s) => [s.id, s]));
  const fromBoard = options.map((o): StatusDef => {
    const id = `opt:${o.id}`;
    const old = prev.get(id);
    return old?.origin === 'user'
      ? { ...old, optionId: o.id }
      : { id, label: o.name, kind: guessKind(o.name), optionId: o.id, origin: 'detected' };
  });
  const keep = (s: StatusDef) => prev.get(s.id)?.origin === 'user' ? prev.get(s.id)! : s;
  const extra = [keep(DELAYED)];
  if (!fromBoard.some((s) => s.kind === 'dropped')) extra.push(keep(WONT_DO));
  return [...fromBoard, ...extra];
}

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
  boardOption: string | null; // option id of the Project's Status field
};

const firstOf = (statuses: StatusDef[], kind: StatusKind) => statuses.find((s) => s.kind === kind);

/**
 * First matching rule wins. A manual override beats all of these (see effectiveStatus).
 * 1. Closed as not planned or duplicate → the first "dropped" status.
 * 2. Closed, or a linked PR merged (unless reopened) → the first "done" status.
 *    Board sheets: a card in a done or dropped column also stops here.
 * 3. Open and the deadline has passed → Delayed.
 * 4. Board sheets: the board's own column for this item.
 * 5. An open or draft PR → the first "active" status; otherwise the first "waiting" one.
 */
export function deriveStatus(
  issue: IssueState,
  deadline: string | null,
  statuses: StatusDef[],
  source: StatusSource,
  today: string,
): string {
  const board = source.kind === 'board' && issue.boardOption
    ? statuses.find((x) => x.optionId === issue.boardOption) ?? null
    : null;
  // Prefer the board's own column when it agrees on the kind (e.g. "Released" over "Done").
  const pick = (kind: StatusKind, fallback: string) =>
    (board?.kind === kind ? board.id : undefined) ?? firstOf(statuses, kind)?.id ?? fallback;
  const closed = issue.state === 'CLOSED';
  const reopened = !closed && issue.stateReason === 'REOPENED';

  if (closed && (issue.stateReason === 'NOT_PLANNED' || issue.stateReason === 'DUPLICATE')) return pick('dropped', 'wont_do');
  if (closed || (!reopened && issue.prs.some((pr) => pr.state === 'MERGED'))) return pick('done', 'done');
  // A card already in a done or dropped column is finished, even past its deadline.
  if (board && (board.kind === 'done' || board.kind === 'dropped')) return board.id;
  if (deadline && deadline < today && statuses.some((s) => s.id === 'delayed')) return 'delayed';
  if (board) return board.id;
  if (issue.prs.some((pr) => pr.state === 'OPEN')) return pick('active', 'in_progress');
  return pick('waiting', 'pending');
}

export function localToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
