// Reads how a team uses GitHub and proposes a setup, with the reason for each
// choice. Pure: the same issues and fields always give the same proposal.
// Whatever it proposes is marked "detected"; the user's own choices are marked
// "user" and are never replaced (see mergeDetected).
import { RULE_STATUSES, boardStatuses, type StatusDef, type StatusSource } from './status.js';
import type { RawIssue } from './github/queries.js';
import type { Available, Choice, Config, DeadlineSource, ReporterSource } from './store.js';

export type Detected = {
  deadline: Choice<DeadlineSource>;
  status: { source: Choice<StatusSource>; list: StatusDef[] };
  reporter: Choice<ReporterSource>;
  stripTitlePrefix: Choice<boolean>;
  tips: string[]; // one line each, shown at the end of init and in Studio's Setup
};

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
const list = (names: string[], max = 6) => names.length > max ? `${names.slice(0, max).join(', ')}…` : names.join(', ');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Title prefixes: "[UI] Fix login", "feat(auth): add SSO", "S4: Permissions" ----

const PREFIX = /^\s*(?:\[[^\]\n]{1,30}\]|\((?:[^)\n]{1,30})\)|(?:feat|fix|chore|docs|refactor|perf|test|build|ci|style|bug|task|story|spike|epic)(?:\([^)\n]{0,30}\))?!?:|[A-Z][A-Za-z0-9]{0,11}\s*:(?=\s))\s*/i;

/** Removes up to two leading tags, keeping the title if nothing would be left. */
export function stripPrefix(title: string): string {
  let out = title;
  for (let i = 0; i < 2; i++) {
    const m = PREFIX.exec(out);
    if (!m || m[0].length >= out.length) break;
    out = out.slice(m[0].length);
  }
  out = out.trim();
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : title;
}

const hasPrefix = (title: string) => stripPrefix(title) !== title.trim();

// ---- Reporter labels: "client:Acme", "reported-by: Amina", "from/finance" ----

const REPORTER_LABEL = /^((?:client|customer|reporter|reported[ -]?by|requester|requested[ -]?by|from|stakeholder|source|company|org|department|dept|team)\s*[:/]\s*)\S/i;

function detectReporter(issues: RawIssue[]): Choice<ReporterSource> {
  const prefixes = new Map<string, number>();
  for (const issue of issues) {
    for (const label of issue.labels) {
      const m = REPORTER_LABEL.exec(label);
      if (m) prefixes.set(m[1]!, (prefixes.get(m[1]!) ?? 0) + 1);
    }
  }
  const best = [...prefixes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) {
    return {
      value: { kind: 'label', prefix: best[0] },
      origin: 'detected',
      reason: `${plural(best[1], 'issue')} carry a "${best[0]}…" label, so the reporter is read from it.`,
    };
  }
  const authors = new Set(issues.map((i) => i.author).filter(Boolean));
  return {
    value: { kind: 'manual' },
    origin: 'detected',
    reason: issues.length === 0
      ? 'There are no issues yet, so reporters are typed in Studio. Issues made with gloss import credit the person who sent the message.'
      : authors.size <= 1
      ? 'Issues are opened by one person, so reporters are typed in Studio. Select several rows to set one reporter for all of them.'
      : `No reporter labels found. Type reporters in Studio, or use labels like "client:Acme" and Gloss reads them.`,
  };
}

// ---- Deadlines: a Project date field, then milestone due dates, then iterations ----

const DEADLINE_NAME = /deadline|due|target|end|finish|eta|launch|release|deliver/i;

function detectDeadline(available: Available, issues: RawIssue[]): Choice<DeadlineSource> {
  const used = (fieldId: string, kind: 'dates' | 'iterations') => issues.filter((i) => i.board?.[kind][fieldId]).length;

  if (available.dateFields.length) {
    const ranked = available.dateFields
      .map((f) => ({ f, n: used(f.id, 'dates'), named: DEADLINE_NAME.test(f.name) }))
      .sort((a, b) => b.n - a.n || Number(b.named) - Number(a.named));
    const { f, n } = ranked[0]!;
    return {
      value: { kind: 'field', id: f.id, name: f.name },
      origin: 'detected',
      reason: n
        ? `The Project's "${f.name}" date is set on ${plural(n, 'issue')}.`
        : `The Project has a "${f.name}" date field (not filled in yet).`,
    };
  }
  const withMilestoneDate = issues.filter((i) => i.milestone?.dueOn).length;
  if (withMilestoneDate) {
    return {
      value: { kind: 'milestone' },
      origin: 'detected',
      reason: `${plural(withMilestoneDate, 'issue')} belong to a milestone with a due date.`,
    };
  }
  const iteration = available.iterationFields
    .map((f) => ({ f, n: used(f.id, 'iterations') }))
    .sort((a, b) => b.n - a.n)[0];
  if (iteration && iteration.n) {
    return {
      value: { kind: 'iteration', id: iteration.f.id, name: iteration.f.name },
      origin: 'detected',
      reason: `${plural(iteration.n, 'issue')} are planned in a "${iteration.f.name}"; the deadline is its last day.`,
    };
  }
  return {
    value: { kind: 'none' },
    origin: 'detected',
    reason: 'GitHub has no deadlines here (no Project date field, milestone due dates or iterations). Type them in Studio, or add a "Deadline" date field to the Project.',
  };
}

// ---- Statuses: the board's Status field, else Gloss's rules ----

function detectStatus(available: Available, issues: RawIssue[]): Detected['status'] {
  const fields = available.statusFields
    .map((f) => ({ f, n: issues.filter((i) => i.board?.selects[f.id]).length, named: /^status$/i.test(f.name.trim()) }))
    .filter((x) => x.named || x.n > 0)
    .sort((a, b) => Number(b.named) - Number(a.named) || b.n - a.n);
  const best = fields[0];
  if (best && (best.n > 0 || best.named)) {
    const list = boardStatuses(best.f.options);
    return {
      source: {
        value: { kind: 'board', fieldId: best.f.id, fieldName: best.f.name },
        origin: 'detected',
        reason: `The board's "${best.f.name}" field (${best.f.options.map((o) => o.name).join(', ')}) is set on ${plural(best.n, 'issue')}, so its columns are the statuses.`,
      },
      list,
    };
  }
  return {
    source: {
      value: { kind: 'rules' },
      origin: 'detected',
      reason: 'No board Status field in use, so status comes from issues and pull requests: closed is Done, an open pull request is In progress.',
    },
    list: RULE_STATUSES,
  };
}

export function detectSetup(input: {
  available: Available;
  issues: RawIssue[];
  skipped?: { pullRequests: number; drafts: number; hidden: number };
}): Detected {
  const { available, issues } = input;
  const status = detectStatus(available, issues);
  const deadline = detectDeadline(available, issues);
  const reporter = detectReporter(issues);

  const prefixed = issues.filter((i) => hasPrefix(i.title)).length;
  const strip = pct(prefixed, issues.length) >= 30;
  const stripTitlePrefix: Choice<boolean> = {
    value: strip,
    origin: 'detected',
    reason: strip
      ? `${pct(prefixed, issues.length)}% of titles start with a tag like "[UI]" or "feat:"; it is left out of the summary stakeholders see until you write one.`
      : 'Titles are shown as written until you write a summary.',
  };

  const tips = [status.source.reason, deadline.reason, reporter.reason];
  if (strip) tips.push(stripTitlePrefix.reason);
  const repos = [...new Set(issues.map((i) => i.repo))];
  if (repos.length > 1) {
    const counts = repos.map((r) => `${r} (${issues.filter((i) => i.repo === r).length})`);
    tips.push(`This board covers ${plural(repos.length, 'repository', 'repositories')}: ${list(counts)}.`);
  }
  const s = input.skipped;
  if (s && s.pullRequests + s.drafts + s.hidden > 0) {
    const parts = [
      s.pullRequests && plural(s.pullRequests, 'pull request'),
      s.drafts && plural(s.drafts, 'draft item'),
      s.hidden && `${plural(s.hidden, 'item')} this login can't read`,
    ].filter(Boolean);
    tips.push(`Left out: ${parts.join(', ')}. The sheet lists issues only.`);
  }
  return { deadline, status, reporter, stripTitlePrefix, tips };
}

/**
 * Applies a fresh detection to a config. Parts the user chose stay as they are.
 * Status options added to the board appear; renamed or re-kinded ones the user
 * edited keep their edits.
 */
export function mergeDetected(config: Config, detected: Detected): Config {
  const keep = <T>(current: Choice<T>, fresh: Choice<T>) => (current.origin === 'user' ? current : fresh);
  const source = keep(config.status.source, detected.status.source);
  const statusList = source.value.kind === 'board'
    ? boardStatuses(
        config.available.statusFields.find((f) => f.id === (source.value as { fieldId: string }).fieldId)?.options ?? [],
        config.status.list,
      )
    : RULE_STATUSES.map((s) => config.status.list.find((x) => x.id === s.id && x.origin === 'user') ?? s);
  return {
    ...config,
    deadline: keep(config.deadline, detected.deadline),
    status: { source, list: statusList },
    reporter: keep(config.reporter, detected.reporter),
    stripTitlePrefix: keep(config.stripTitlePrefix, detected.stripTitlePrefix),
    detected,
  };
}
