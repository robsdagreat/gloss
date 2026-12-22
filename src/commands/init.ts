// `gloss init`: credentials (detected), repository or Project board (detected),
// a read of the issues, then questions whose answers start on what Gloss
// detected, then the first sync. Saves nothing inside the repository.
import * as p from '@clack/prompts';
import { checkScopes, GitHubError, type GitHubClient } from '../github/client.js';
import {
  fetchProjectIssues, fetchRepoIssues, getProject, listLabelsAndMilestones, listProjects, projectFields, verifyRepo,
  type ProjectSummary,
} from '../github/queries.js';
import { detectSetup, type Detected } from '../detect.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { KIND_LABEL, RULE_STATUSES } from '../status.js';
import {
  DEFAULT_COLUMNS, NOTHING_AVAILABLE, SheetFiles,
  type Choice, type Config, type DeadlineSource, type IssueScope, type ProjectRef, type ReporterSource, type Sheet,
} from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, parseProjectArg, saveSync, UserError, type SheetRead } from './common.js';

export type InitFlags = {
  repo?: string;
  project?: string; // number of a Project linked to the repo, a Project link, owner/number, or "none"
  sheet?: string; // "board" (every repository on the Project) or "repo"
  label?: string;
  milestone?: string; // milestone number
  deadline?: string; // a date field's name, "milestone", "iteration", "iteration:<name>" or "none"
  statuses?: string; // "board" or "rules"
  reporter?: string; // "author" | "manual" | "label:<prefix>"
  yes?: boolean; // accept what Gloss detected for anything not given as a flag
};

function ask<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Setup cancelled. Nothing was saved.');
    process.exit(1);
  }
  return value as Exclude<T, symbol>;
}

const toRef = (pr: ProjectSummary): ProjectRef => ({ id: pr.id, number: pr.number, title: pr.title, owner: pr.owner.login, url: pr.url });

/** An answer equal to the detected value stays "detected", so the sheet keeps adapting. */
function answer<T>(detected: Choice<T>, value: T): Choice<T> {
  return JSON.stringify(value) === JSON.stringify(detected.value) ? detected : { value, origin: 'user', reason: 'Chosen during setup.' };
}

export async function initCommand(flags: InitFlags) {
  p.intro('gloss init');

  // 1. Credentials
  const { client, source } = await connect();
  p.log.step(source === 'env' ? 'Using GLOSS_GITHUB_TOKEN.' : 'Using your GitHub CLI login.');

  // 2. What the sheet covers: a repository, or a whole Project board.
  const direct = flags.project && flags.project !== 'none' && !/^\d+$/.test(flags.project) ? parseProjectArg(flags.project) : null;
  if (flags.project && flags.project !== 'none' && !/^\d+$/.test(flags.project) && !direct) {
    throw new UserError('--project takes a Project number, a Project link (https://github.com/orgs/acme/projects/4), owner/number, or none.');
  }

  let sheet: Sheet;
  let project: ProjectRef | null;
  let repo: { owner: string; name: string; id: string } | null = null;

  if (direct) {
    const found = await getProject(client, direct.owner, direct.number).catch((err) => {
      if (err instanceof GitHubError && err.kind === 'not_found') return null;
      throw err;
    });
    if (!found) throw new UserError(`Cannot see Project ${direct.owner}/${direct.number}. Check the link, and that your GitHub login can read it.`);
    warnScopes(client);
    project = toRef(found);
    sheet = { kind: 'project', owner: project.owner, number: project.number };
    p.log.success(`Found the Project "${project.title}".`);
  } else {
    const r = await pickRepo(client, flags);
    repo = { owner: r.owner, name: r.name, id: r.id };
    p.log.success(`Found ${r.owner}/${r.name}${r.isPrivate ? ' (private)' : ''}.`);
    warnScopes(client);
    project = await pickProject(client, repo, flags);
    sheet = { kind: 'repo', repo };
  }

  // 3. Read the board (or the repository) once: the answers below start on what it shows.
  const s = p.spinner();
  s.start(project ? `Reading "${project.title}"` : 'Reading issues and linked pull requests');
  let read: SheetRead;
  let boardRead: SheetRead | null = null;
  try {
    const available = project ? await projectFields(client, project.id) : NOTHING_AVAILABLE;
    if (project) boardRead = { ...(await fetchProjectIssues(client, { projectId: project.id, onPage: (n) => s.message(`Reading "${project!.title}" · ${n} issues`) })), available };
    read = boardRead ?? { issues: [], skipped: { pullRequests: 0, drafts: 0, hidden: 0 }, available };
    s.stop(project ? `Read ${read.issues.length} issues on "${project.title}"` : 'Connected');
  } catch (err) {
    s.error('Could not read from GitHub');
    throw err;
  }

  // A board that spans several repositories: one sheet for the whole board, or only this repo?
  let scope: IssueScope = { kind: 'all' };
  if (repo && boardRead) {
    const own = `${repo.owner}/${repo.name}`.toLowerCase();
    const repos = [...new Set(boardRead.issues.map((i) => i.repo))];
    const others = repos.filter((r) => r.toLowerCase() !== own);
    if (others.length > 0) {
      const counts = repos.map((r) => `${r.split('/')[1]} ${boardRead!.issues.filter((i) => i.repo === r).length}`).join(', ');
      const whole = flags.sheet ? flags.sheet === 'board' : flags.yes ? true : ask(await p.select({
        message: `"${project!.title}" has issues from ${repos.length} repositories (${counts}). What should the sheet cover?`,
        options: [
          { value: true, label: 'The whole board', hint: 'recommended: what stakeholders see on GitHub' },
          { value: false, label: `Only ${repo.name}` },
        ],
      }));
      if (whole) sheet = { kind: 'project', owner: project!.owner, number: project!.number };
    }
  }
  if (sheet.kind === 'repo') {
    scope = await pickScope(client, repo!, flags);
    s.start('Reading issues and linked pull requests');
    const issues = await fetchRepoIssues(client, {
      owner: repo!.owner, name: repo!.name, scope, projectId: project?.id ?? null,
      onPage: (n) => s.message(`Reading issues · ${n}`),
    });
    read = { ...read!, issues, skipped: { pullRequests: 0, drafts: 0, hidden: 0 } };
    s.stop(`Read ${issues.length} issues`);
  }

  // 4. What Gloss noticed, then the questions, each starting on the detected answer.
  const detected = detectSetup(read!);
  p.note(detected.tips.join('\n'), 'What Gloss noticed');

  const status = await pickStatuses(detected, flags);
  const deadline = await pickDeadline(detected, read!, flags);
  const reporter = await pickReporter(detected, flags);

  const files = sheet.kind === 'repo' ? SheetFiles.forRepo(sheet.repo.owner, sheet.repo.name) : SheetFiles.forProject(sheet.owner, sheet.number);
  const previous = await files.readConfig();
  const config: Config = {
    version: 2,
    sheet,
    project,
    scope,
    deadline,
    status,
    reporter,
    stripTitlePrefix: previous?.stripTitlePrefix.origin === 'user' ? previous.stripTitlePrefix : detected.stripTitlePrefix,
    columns: previous?.columns ?? { ...DEFAULT_COLUMNS },
    newIssueReporter: previous?.newIssueReporter ?? '',
    available: read!.available,
    repos: [],
    detected,
  };

  // 5. First sync, from the read already made.
  const { config: saved, changes } = await saveSync(files, config, read!);
  p.log.success(`Saved settings to ${files.dir}`);
  p.log.info([`Synced ${changes.total} issues`, ...describeChanges(changes, saved)].join('\n'));

  p.outro('Done. Run `gloss studio` to open your progress sheet. Change any of the above under Setup in Studio.');
}

function warnScopes(client: GitHubClient) {
  const scopes = checkScopes(client.scopes, true);
  if ('warning' in scopes) p.log.warn(scopes.warning);
  else if ('note' in scopes && scopes.note) p.log.info(scopes.note);
}

async function pickRepo(client: GitHubClient, flags: InitFlags) {
  let ref = flags.repo ? parseRepoArg(flags.repo) : null;
  if (flags.repo && !ref) throw new UserError(`"${flags.repo}" is not an owner/name repository.`);
  if (!ref) {
    const detected = parseGitHubRemote((await originUrl()) ?? '');
    const typed = flags.yes && detected
      ? `${detected.owner}/${detected.name}`
      : ask(await p.text({
          message: 'Which GitHub repository?',
          placeholder: 'owner/name',
          initialValue: detected ? `${detected.owner}/${detected.name}` : '',
          validate: (v) => (parseRepoArg(v ?? '') ? undefined : 'Use the form owner/name'),
        }));
    ref = parseRepoArg(typed);
    if (!ref) throw new UserError('No repository given.');
  }

  let found;
  try {
    found = await verifyRepo(client, ref.owner, ref.name);
  } catch (err) {
    if (err instanceof GitHubError && err.kind === 'not_found') found = null;
    else throw err;
  }
  if (!found) {
    throw new UserError(
      `Cannot see ${ref.owner}/${ref.name}. Check the name. If it is private, make sure your GitHub login has access; if it belongs to an organization with SSO, authorize your token for it.`,
    );
  }
  const [owner = ref.owner, name = ref.name] = found.nameWithOwner.split('/');
  return { owner, name, id: found.id, isPrivate: found.isPrivate };
}

async function pickProject(client: GitHubClient, repo: { owner: string; name: string }, flags: InitFlags): Promise<ProjectRef | null> {
  if (flags.project === 'none') return null;
  let projects;
  try {
    projects = (await listProjects(client, repo.owner, repo.name)).filter((pr) => !pr.closed);
  } catch (err) {
    if (err instanceof GitHubError && err.kind === 'scope') {
      p.log.warn(`${err.message}\nContinuing with issues only.`);
      return null;
    }
    throw err;
  }
  if (flags.project) {
    const match = projects.find((pr) => String(pr.number) === flags.project);
    if (!match) throw new UserError(`No open Project #${flags.project} is linked to ${repo.owner}/${repo.name}.`);
    return toRef(match);
  }
  if (projects.length === 0) {
    p.log.info('No GitHub Project board is linked to this repository. Using its issues only.');
    return null;
  }
  if (flags.yes) return projects.length === 1 ? toRef(projects[0]!) : null;
  const choice = ask(await p.select({
    message: 'Which Project board does this repository use?',
    options: [
      ...projects.map((pr) => ({ value: pr.id, label: pr.title, hint: `${pr.owner.login} #${pr.number}` })),
      { value: '', label: 'None, use issues only' },
    ],
  }));
  const picked = projects.find((pr) => pr.id === choice);
  return picked ? toRef(picked) : null;
}

async function pickScope(client: GitHubClient, repo: { owner: string; name: string }, flags: InitFlags): Promise<IssueScope> {
  if (flags.label) return { kind: 'label', label: flags.label };
  if (flags.milestone) {
    const n = Number(flags.milestone);
    if (!Number.isInteger(n)) throw new UserError('--milestone takes the milestone number.');
    return { kind: 'milestone', number: n, title: `#${n}` };
  }
  if (flags.yes) return { kind: 'all' };

  const kind = ask(await p.select({
    message: 'Which issues count?',
    options: [
      { value: 'all', label: 'All issues' },
      { value: 'label', label: 'Only issues with a label', hint: 'for example feedback' },
      { value: 'milestone', label: 'One milestone' },
    ],
  }));
  if (kind === 'all') return { kind: 'all' };

  const meta = await listLabelsAndMilestones(client, repo.owner, repo.name);
  if (kind === 'label') {
    if (meta.labels.length === 0) {
      const label = ask(await p.text({ message: 'Label name', validate: (v) => (v?.trim() ? undefined : 'Required') }));
      return { kind: 'label', label: label.trim() };
    }
    const label = ask(await p.select({ message: 'Which label?', options: meta.labels.map((l) => ({ value: l, label: l })) }));
    return { kind: 'label', label };
  }
  if (meta.milestones.length === 0) {
    p.log.warn('This repository has no open milestones. Using all issues.');
    return { kind: 'all' };
  }
  const number = ask(await p.select({
    message: 'Which milestone?',
    options: meta.milestones.map((m) => ({ value: m.number, label: m.title })),
  }));
  const title = meta.milestones.find((m) => m.number === number)?.title ?? `#${number}`;
  return { kind: 'milestone', number, title };
}

async function pickStatuses(detected: Detected, flags: InitFlags): Promise<Config['status']> {
  const board = detected.status.source.value.kind === 'board' ? detected.status : null;
  const rules: Config['status'] = {
    source: { value: { kind: 'rules' }, origin: 'user', reason: 'Chosen during setup.' },
    list: RULE_STATUSES,
  };
  if (flags.statuses === 'rules') return board ? rules : detected.status;
  if (flags.statuses === 'board' && !board) throw new UserError('--statuses board needs a Project with a Status field.');
  if (!board || flags.statuses === 'board' || flags.yes) return detected.status;

  const mapping = board.list.filter((s) => s.optionId).map((s) => `${s.label} (${KIND_LABEL[s.kind].toLowerCase()})`).join(', ');
  const useBoard = ask(await p.confirm({
    message: `Use the board's columns as statuses? ${mapping}`,
    initialValue: true,
  }));
  return useBoard ? detected.status : rules;
}

async function pickDeadline(detected: Detected, read: SheetRead, flags: InitFlags): Promise<Choice<DeadlineSource>> {
  const { available } = read;
  const options: { value: DeadlineSource; label: string; hint?: string }[] = [
    ...available.dateFields.map((f) => ({ value: { kind: 'field', id: f.id, name: f.name } as DeadlineSource, label: `The Project's "${f.name}" date` })),
    ...(read.issues.some((i) => i.milestone?.dueOn) ? [{ value: { kind: 'milestone' } as DeadlineSource, label: "The milestone's due date" }] : []),
    ...available.iterationFields.map((f) => ({ value: { kind: 'iteration', id: f.id, name: f.name } as DeadlineSource, label: `The last day of the "${f.name}"` })),
    { value: { kind: 'none' }, label: 'None on GitHub, I type deadlines in Studio' },
  ];

  if (flags.deadline) {
    const want = flags.deadline.toLowerCase();
    const match = want === 'none' ? options.at(-1)
      : want === 'milestone' ? options.find((o) => o.value.kind === 'milestone')
      : want.startsWith('iteration') ? options.find((o) => o.value.kind === 'iteration' && (want === 'iteration' || o.value.name.toLowerCase() === want.slice(10)))
      : options.find((o) => o.value.kind === 'field' && o.value.name.toLowerCase() === want);
    if (!match) throw new UserError(`No deadline source "${flags.deadline}". Options: ${options.map((o) => o.label).join('; ')}.`);
    return answer(detected.deadline, match.value);
  }
  if (flags.yes || options.length === 1) return detected.deadline;

  const initial = options.findIndex((o) => JSON.stringify(o.value) === JSON.stringify(detected.deadline.value));
  const index = ask(await p.select({
    message: 'Where do deadlines come from?',
    initialValue: Math.max(initial, 0),
    options: options.map((o, i) => ({ value: i, label: o.label, hint: i === initial ? 'detected' : undefined })),
  }));
  return answer(detected.deadline, options[index]!.value);
}

async function pickReporter(detected: Detected, flags: InitFlags): Promise<Choice<ReporterSource>> {
  if (flags.reporter) {
    const r = flags.reporter;
    const value: ReporterSource | null = r === 'author' ? { kind: 'author' } : r === 'manual' ? { kind: 'manual' }
      : r.startsWith('label:') ? { kind: 'label', prefix: r.slice(6) || 'reporter:' } : null;
    if (!value) throw new UserError('--reporter takes author, manual or label:<prefix>.');
    return answer(detected.reporter, value);
  }
  if (flags.yes) return detected.reporter;
  const d = detected.reporter.value;
  const kind = ask(await p.select({
    message: 'Where does the reporter come from? (often a client, not whoever opened the issue)',
    initialValue: d.kind,
    options: [
      { value: 'label', label: 'A label', hint: d.kind === 'label' ? `detected: ${d.prefix}…` : 'for example client:Acme' },
      { value: 'author', label: 'The issue author' },
      { value: 'manual', label: 'I type it in Studio', hint: 'one row or many at once' },
    ],
  }));
  if (kind === 'author') return answer(detected.reporter, { kind: 'author' });
  if (kind === 'manual') return answer(detected.reporter, { kind: 'manual' });
  const prefix = ask(await p.text({ message: 'Label prefix', initialValue: d.kind === 'label' ? d.prefix : 'client:' }));
  return answer(detected.reporter, { kind: 'label', prefix: prefix || 'client:' });
}
