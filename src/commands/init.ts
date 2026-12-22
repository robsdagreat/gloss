// `gloss init`: credentials (detected), repository (detected), five questions,
// then the first sync. Saves nothing inside the repository.
import * as p from '@clack/prompts';
import { checkScopes, GitHubError, type GitHubClient } from '../github/client.js';
import { listDateFields, listLabelsAndMilestones, listProjects, verifyRepo } from '../github/queries.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { DEFAULT_STATUS_LABELS, STATUS_ORDER, type Status } from '../status.js';
import { RepoFiles, type Config, type IssueScope, type ReporterSource } from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, runSync, UserError } from './common.js';

export type InitFlags = {
  repo?: string;
  project?: string; // project number, or "none"
  label?: string;
  milestone?: string; // milestone number
  targetField?: string; // date field name, or "none"
  reporter?: string; // "author" | "manual" | "label:<prefix>"
  yes?: boolean; // accept defaults for anything not given as a flag
};

function ask<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Setup cancelled. Nothing was saved.');
    process.exit(1);
  }
  return value as Exclude<T, symbol>;
}

export async function initCommand(flags: InitFlags) {
  p.intro('gloss init');

  // 1. Credentials
  const { client, source } = await connect();
  p.log.step(source === 'env' ? 'Using GLOSS_GITHUB_TOKEN.' : 'Using your GitHub CLI login.');

  // 2. Repository
  const repo = await pickRepo(client, flags);
  p.log.success(`Found ${repo.owner}/${repo.name}${repo.isPrivate ? ' (private)' : ''}.`);

  // 3. Questions
  const project = await pickProject(client, repo, flags);
  const scope = await pickScope(client, repo, flags);
  const targetField = project ? await pickTargetField(client, project.id, flags) : null;
  if (!targetField) p.log.info('No target date field, so the Delayed status is switched off.');
  const statusLabels = await pickStatusLabels(flags);
  const reporter = await pickReporter(flags);

  const config: Config = {
    version: 1,
    repo: { owner: repo.owner, name: repo.name, id: repo.id },
    project,
    scope,
    targetField,
    statusLabels,
    reporter,
  };

  const files = new RepoFiles(repo.owner, repo.name);
  await files.writeConfig(config);
  p.log.success(`Saved settings to ${files.dir}`);

  // 4. First sync
  const s = p.spinner();
  s.start('Reading issues, linked pull requests and Project fields');
  try {
    const changes = await runSync(client, config, files);
    s.stop(`Synced ${changes.total} issues`);
    const lines = describeChanges(changes, statusLabels);
    if (lines.length) p.log.info(lines.join('\n'));
  } catch (err) {
    s.error('First sync failed');
    throw err;
  }

  const scopes = checkScopes(client.scopes, project !== null);
  if ('warning' in scopes) p.log.warn(scopes.warning);
  else if ('note' in scopes && scopes.note) p.log.info(scopes.note);

  p.outro('Done. Run `gloss sync` to refresh. Studio (`gloss studio`) arrives in the next milestone.');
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

async function pickProject(client: GitHubClient, repo: { owner: string; name: string }, flags: InitFlags) {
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
    return { id: match.id, number: match.number, title: match.title };
  }
  if (projects.length === 0) {
    p.log.info('No GitHub Projects are linked to this repository. Using issues only.');
    return null;
  }
  if (flags.yes) return null;
  const choice = ask(await p.select({
    message: 'Which Project holds the target dates?',
    options: [
      ...projects.map((pr) => ({ value: pr.id, label: pr.title, hint: `#${pr.number}` })),
      { value: '', label: 'None, use issues only' },
    ],
  }));
  const picked = projects.find((pr) => pr.id === choice);
  return picked ? { id: picked.id, number: picked.number, title: picked.title } : null;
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

async function pickTargetField(client: GitHubClient, projectId: string, flags: InitFlags) {
  if (flags.targetField === 'none') return null;
  const fields = await listDateFields(client, projectId);
  if (flags.targetField) {
    const match = fields.find((f) => f.name.toLowerCase() === flags.targetField!.toLowerCase());
    if (!match) throw new UserError(`The Project has no date field named "${flags.targetField}".`);
    return match;
  }
  if (fields.length === 0) return null;
  if (fields.length === 1 || flags.yes) {
    const guess = fields.find((f) => /target|due|deadline/i.test(f.name)) ?? fields[0]!;
    p.log.info(`Target date field: ${guess.name}`);
    return guess;
  }
  const id = ask(await p.select({
    message: 'Which date field is the target date?',
    options: [...fields.map((f) => ({ value: f.id, label: f.name })), { value: '', label: 'None, switch Delayed off' }],
  }));
  return fields.find((f) => f.id === id) ?? null;
}

async function pickStatusLabels(flags: InitFlags): Promise<Record<Status, string>> {
  const labels = { ...DEFAULT_STATUS_LABELS };
  if (flags.yes) return labels;
  const keep = ask(await p.confirm({
    message: `Use the default status names? (${STATUS_ORDER.map((s) => labels[s]).join(', ')})`,
    initialValue: true,
  }));
  if (keep) return labels;
  for (const s of STATUS_ORDER) {
    const v = ask(await p.text({ message: `Name for "${labels[s]}"`, initialValue: labels[s] }));
    labels[s] = v.trim() || labels[s];
  }
  return labels;
}

async function pickReporter(flags: InitFlags): Promise<ReporterSource> {
  if (flags.reporter) {
    if (flags.reporter === 'author') return { kind: 'author' };
    if (flags.reporter === 'manual') return { kind: 'manual' };
    if (flags.reporter.startsWith('label:')) return { kind: 'label', prefix: flags.reporter.slice(6) || 'reporter:' };
    throw new UserError('--reporter takes author, manual or label:<prefix>.');
  }
  if (flags.yes) return { kind: 'manual' };
  const kind = ask(await p.select({
    message: 'Where does the reporter come from? (often a client, not whoever opened the issue)',
    options: [
      { value: 'label', label: 'A label', hint: 'for example reporter:amina' },
      { value: 'author', label: 'The issue author' },
      { value: 'manual', label: 'I type it in Studio' },
    ],
  }));
  if (kind === 'author') return { kind: 'author' };
  if (kind === 'manual') return { kind: 'manual' };
  const prefix = ask(await p.text({ message: 'Label prefix', initialValue: 'reporter:' }));
  return { kind: 'label', prefix: prefix || 'reporter:' };
}
