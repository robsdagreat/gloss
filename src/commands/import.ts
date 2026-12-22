// `gloss import`: pasted messages from reporters and testers become GitHub
// issues. The only command that writes to GitHub (S15): it reads with the usual
// token, previews everything, and creates issues only with the separate
// GLOSS_GITHUB_WRITE_TOKEN, after a yes in the terminal. Studio never writes.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import { checkWriteScopes, createClient, createIssueWriter, GitHubError, type GitHubClient } from '../github/client.js';
import { readImportTarget, readIssuesByNumber, type ImportTarget } from '../github/queries.js';
import { resolveToken, resolveWriteToken, tokenHelp, WRITE_TOKEN_HELP } from '../github/token.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { makeDrafts, type Draft, type Skipped } from '../import/drafts.js';
import { published, resolveForPublish, type DraftsFile, type PublishItem } from '../import/stored.js';
import { itemKey, type Config, type SheetFiles } from '../store.js';
import { findSheet, runSync, UserError } from './common.js';

export type ImportFlags = {
  repo?: string;
  project?: string;
  label?: string[];
  reporter?: string;
  keepMentions?: boolean;
  max?: string;
  dryRun?: boolean;
  yes?: boolean;
  drafts?: boolean;
  under?: string;
  board?: boolean;
};

const MAX_INPUT = 1024 * 1024;
const DEFAULT_MAX = 25;
const HARD_MAX = 100;
/** GitHub asks for about a second between content-creating requests. */
const PAUSE_MS = 1000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ask<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Import cancelled. Nothing was created.');
    process.exit(1);
  }
  return value as Exclude<T, symbol>;
}

async function readStdin(): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > MAX_INPUT) throw new UserError('The text is over 1 MB. Split it into smaller imports.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Opens $VISUAL or $EDITOR on an empty owner-only file, like `git commit` does. */
async function fromEditor(): Promise<string> {
  const editor = (process.env.VISUAL || process.env.EDITOR || '').trim();
  if (!editor) throw new UserError('Pass a file with the messages (gloss import notes.txt), pipe them in, or set $EDITOR to paste them.');
  const dir = await mkdtemp(join(tmpdir(), 'gloss-import-'));
  const file = join(dir, 'messages.txt');
  try {
    await writeFile(file, '', { mode: 0o600 });
    p.log.info(`Opening ${editor.split(/\s+/)[0]}: paste the messages, save and close it.`);
    const [cmd, ...args] = editor.split(/\s+/);
    const run = spawnSync(cmd!, [...args, file], { stdio: 'inherit' }); // no shell
    if (run.error || run.status !== 0) throw new UserError(`The editor (${cmd}) did not close cleanly. Nothing was created.`);
    return await readFile(file, 'utf8');
  } finally {
    await rm(dir, { recursive: true, force: true }); // reporters' words don't linger on disk
  }
}

async function readInput(file: string | undefined): Promise<{ text: string; piped: boolean }> {
  if (file === '-' || (!file && !process.stdin.isTTY)) return { text: await readStdin(), piped: true };
  if (file) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new UserError(`No such file: ${file}`);
    if (info.size > MAX_INPUT) throw new UserError('The file is over 1 MB. Split it into smaller imports.');
    return { text: await readFile(file, 'utf8'), piped: false };
  }
  return { text: await fromEditor(), piped: false };
}

async function pickRepo(flags: ImportFlags, interactive: boolean): Promise<{ owner: string; name: string }> {
  if (flags.repo) {
    const ref = parseRepoArg(flags.repo);
    if (!ref) throw new UserError('--repo takes owner/name.');
    return ref;
  }
  if (flags.project) {
    const { config } = await findSheet({ project: flags.project });
    const repos = config.repos;
    if (repos.length === 1) return parseRepoArg(repos[0]!)!;
    if (!interactive || repos.length === 0) throw new UserError(`Which repository should the issues go to? Add --repo, one of: ${repos.join(', ') || '(run gloss sync first)'}`);
    return parseRepoArg(ask(await p.select({ message: 'Which repository should the issues go to?', options: repos.map((r) => ({ value: r, label: r })) })))!;
  }
  const ref = parseGitHubRemote((await originUrl()) ?? '');
  if (!ref) throw new UserError('Could not tell which repository to use. Run inside the repo folder, or pass --repo owner/name.');
  return ref;
}

const CONTACT_WORDS = { email: 'an email address', phone: 'a phone number' } as const;

function describeDraft(d: Draft, n: number, more: string[] = []): string {
  const extra = [d.reporter && `from ${d.reporter}`, ...more, ...d.contact.map((c) => `has ${CONTACT_WORDS[c]}`)].filter(Boolean);
  return `${n}. ${d.title}${extra.length ? `\n   ${extra.join(' · ')}` : ''}`;
}

function describeSkipped(skipped: Skipped[]): string | null {
  if (!skipped.length) return null;
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return `Left out: ${[...counts].map(([reason, n]) => `${n} ${reason}`).join(', ')}.`;
}

function labelIdsFor(draft: Draft, target: ImportTarget, fixed: string[], reporterPrefix: string | null): string[] {
  const ids = [...fixed];
  if (reporterPrefix && draft.reporter) {
    const want = `${reporterPrefix}${draft.reporter}`.toLowerCase();
    const label = target.labels.find((l) => l.name.toLowerCase() === want);
    if (label && !ids.includes(label.id)) ids.push(label.id);
  }
  return ids.slice(0, 10);
}

type Published = { item: PublishItem; number: number; url: string };

export async function importCommand(file: string | undefined, flags: ImportFlags): Promise<void> {
  p.intro(flags.drafts ? 'gloss import --drafts' : 'gloss import');
  if (flags.drafts && file) throw new UserError('Use either a file or --drafts, not both.');
  const { text, piped } = flags.drafts ? { text: '', piped: false } : await readInput(file);
  const canAsk = !piped && process.stdin.isTTY === true;
  const interactive = canAsk && !flags.yes;
  // Creating without a yes typed in the terminal needs --yes, always.
  if (!canAsk && !flags.yes && !flags.dryRun) {
    throw new UserError(`${piped ? 'The messages came through a pipe' : 'There is no terminal to answer in'}, so Gloss cannot ask before creating issues. Add --dry-run to preview, or --yes to create them.`);
  }

  const max = flags.max === undefined ? DEFAULT_MAX : Number(flags.max);
  if (!Number.isInteger(max) || max < 1 || max > HARD_MAX) throw new UserError(`--max takes a number from 1 to ${HARD_MAX}.`);

  const under = flags.under === undefined ? null : Number(String(flags.under).replace(/^#/, ''));
  if (under !== null && !(Number.isInteger(under) && under > 0)) throw new UserError('--under takes an issue number, e.g. --under 42.');
  if (under !== null && flags.drafts) throw new UserError('With --drafts, choose each draft\'s epic in Studio instead of --under.');

  const read = await resolveToken();
  if (!read.ok) throw new UserError(tokenHelp(read.reason));
  const reader = createClient(read.token);

  // Where the issues go, and what to create.
  let target: ImportTarget;
  let items: PublishItem[];
  let skippedNote: string | null = null;
  let sheet: Awaited<ReturnType<typeof findSheet>> | null;
  let draftsFile: DraftsFile | null = null;

  if (flags.drafts) {
    sheet = await findSheet({ repo: flags.repo, project: flags.project });
    draftsFile = await sheet.files.readDrafts();
    const ready = draftsFile?.drafts.filter((d) => d.state === 'ready') ?? [];
    const outside = draftsFile?.drafts.filter((d) => d.state === 'outside') ?? [];
    if (!draftsFile?.repo || (!ready.length && !outside.length)) {
      p.outro('No drafts are ready. In Studio, open Import and mark the drafts you want as "Ready".');
      return;
    }
    const [owner, name] = draftsFile.repo.split('/') as [string, string];
    const found = await readImportTarget(reader, owner, name);
    if (!found) throw new UserError(`${draftsFile.repo} was not found, or your token cannot see it.`);
    target = found;
    // Drafts handed to GitHub's own form: once their issue exists, their words leave the disk too.
    const onGitHub = outside.flatMap((d) => (target.imported.has(d.marker) ? [{ id: d.id, ...target.imported.get(d.marker)! }] : []));
    if (onGitHub.length) {
      await markPublished(sheet.files, [], onGitHub);
      p.log.info(`${onGitHub.length} ${onGitHub.length === 1 ? 'draft' : 'drafts'} you opened on GitHub now ${onGitHub.length === 1 ? 'shows' : 'show'} as published.`);
    }
    if (!ready.length) {
      p.outro('No drafts are ready. In Studio, open Import and mark the drafts you want as "Ready".');
      return;
    }
    const reporterSource = sheet.config.reporter.value;
    const resolved = resolveForPublish(draftsFile, target, reporterSource.kind === 'label' ? reporterSource.prefix : null);
    if (resolved.problems.length) {
      throw new UserError(`Nothing was created. Fix these drafts in Studio first:\n${resolved.problems.map((x) => `  ${x}`).join('\n')}`);
    }
    items = resolved.items;
  } else {
    const repo = await pickRepo(flags, interactive);
    const found = await readImportTarget(reader, repo.owner, repo.name);
    if (!found) throw new UserError(`${repo.owner}/${repo.name} was not found, or your token cannot see it.`);
    target = found;
    sheet = await findSheet({ repo: target.nameWithOwner, project: flags.project }).catch(() => null);
    const reporterSource = sheet?.config.reporter.value;
    const reporterPrefix = reporterSource?.kind === 'label' ? reporterSource.prefix : null;
    const fixedLabels = (flags.label ?? []).map((labelName) => {
      const label = target.labels.find((l) => l.name.toLowerCase() === labelName.toLowerCase());
      if (!label) throw new UserError(`${target.nameWithOwner} has no label "${labelName}". Gloss does not create labels; add it on GitHub first.`);
      return label.id;
    });
    const { drafts, skipped } = makeDrafts(text, { keepMentions: flags.keepMentions, reporter: flags.reporter?.trim() || null });
    skippedNote = describeSkipped(skipped);
    items = drafts.map((draft) => ({
      id: draft.marker, draft, labelIds: labelIdsFor(draft, target, fixedLabels, reporterPrefix), assigneeIds: [], milestoneId: null, issueTypeId: null,
      parent: under === null ? null : { kind: 'issue' as const, number: under },
    }));
  }

  const already = items.filter((i) => target.imported.has(i.draft.marker));
  // An epic imported earlier is an existing issue now: its sub-issues go under that.
  const earlier = new Map(already.map((i) => [i.id, target.imported.get(i.draft.marker)!.number]));
  items = items.map((i) => (i.parent?.kind === 'draft' && earlier.has(i.parent.id) ? { ...i, parent: { kind: 'issue', number: earlier.get(i.parent.id)! } } : i));
  const fresh = items.filter((i) => !target.imported.has(i.draft.marker));
  const batch = fresh.slice(0, max);

  // Existing issues the new ones go under: they must exist before anything is created.
  const parentNumbers = batch.flatMap((i) => (i.parent?.kind === 'issue' ? [i.parent.number] : []));
  const parents = await readIssuesByNumber(reader, target.nameWithOwner.split('/')[0]!, target.nameWithOwner.split('/')[1]!, parentNumbers);
  const missing = [...new Set(parentNumbers.filter((n) => !parents.has(n)))];
  if (missing.length) {
    throw new UserError(`Nothing was created. ${target.nameWithOwner} has no issue ${missing.map((n) => `#${n}`).join(', ')} to put sub-issues under.`);
  }
  const afterwards = async (created: Published[]) => {
    if (draftsFile && sheet) {
      await markPublished(sheet.files, created.map((c) => ({ id: c.item.id, number: c.number, url: c.url })),
        already.map((i) => ({ id: i.id, ...target.imported.get(i.draft.marker)! })));
    }
    if (sheet && created.length) await addToSheet(reader, sheet, target, created);
  };

  if (!batch.length) {
    const why = [skippedNote, already.length && `${already.length} already imported.`].filter(Boolean).join(' ');
    if (!flags.dryRun) await afterwards([]);
    p.outro(`Nothing to create.${why ? ` ${why}` : ''}`);
    return;
  }

  // The board: only when asked (--board, or "also on the board" in Studio).
  const wantBoard = flags.drafts ? draftsFile?.board === true : flags.board === true;
  const board = wantBoard ? sheet?.config.project ?? null : null;
  if (wantBoard && !board) {
    throw new UserError(sheet ? 'This sheet has no Project board. Pick one with gloss init, or leave out --board.' : `No Gloss sheet uses ${target.nameWithOwner}, so there is no board to put them on. Run gloss init first, or leave out --board.`);
  }

  const fieldsOf = (id: string): string[] => {
    const item = batch.find((i) => i.id === id);
    const up = item?.parent;
    const parentNote = up?.kind === 'draft' ? `under "${up.title}"` : up?.kind === 'issue' ? `under #${up.number} ${parents.get(up.number)?.title ?? ''}`.trim() : null;
    const d = draftsFile?.drafts.find((x) => x.id === id);
    if (!d) return parentNote ? [parentNote] : [];
    const milestone = d.milestone !== null ? target.milestones.find((m) => m.number === d.milestone)?.title : null;
    return [
      d.issueType && `type ${d.issueType}`,
      d.labels.length && `labels ${d.labels.join(', ')}`,
      d.assignees.length && `assigned to ${d.assignees.join(', ')}`,
      milestone && `milestone ${milestone}`,
      parentNote,
    ].filter((x): x is string => Boolean(x));
  };
  p.note(batch.map((i, n) => describeDraft(i.draft, n + 1, fieldsOf(i.id))).join('\n'), `${batch.length} ${batch.length === 1 ? 'issue' : 'issues'} for ${target.nameWithOwner}`);
  const notes = [
    skippedNote,
    already.length ? `Already on GitHub from an earlier import: ${already.map((i) => `#${target.imported.get(i.draft.marker)!.number}`).join(', ')}.` : null,
    board ? `Each also goes on the board "${board.title}".` : null,
    fresh.length > batch.length ? `${fresh.length - batch.length} more wait for the next run (at most ${max} at a time; --max changes it).` : null,
    !flags.drafts && !flags.keepMentions && items.some((i) => /`@/.test(i.draft.body)) ? '@names are shown as code, so nobody gets notified. --keep-mentions keeps them live.' : null,
  ].filter(Boolean);
  for (const note of notes) p.log.info(note!);

  const exposed = new Set(target.isPrivate ? [] : batch.filter((i) => i.draft.contact.length));
  if (!target.isPrivate) {
    p.log.warn(`${target.nameWithOwner} is public: anyone on the internet can read these issues.${exposed.size ? ` ${exposed.size} contain contact details.` : ''}`);
  }

  if (flags.dryRun) {
    p.outro('Dry run: nothing was created.');
    return;
  }

  const writeToken = resolveWriteToken();
  if (!writeToken) throw new UserError(WRITE_TOKEN_HELP);
  const writer = createIssueWriter(writeToken, target.id);
  const who = await writer.whoAmI();
  if (who.scopes.kind === 'classic') p.log.warn(checkWriteScopes(who.scopes));
  if (board) {
    const access = await writer.boardAccess(board.id);
    if (!access?.canAdd) {
      throw new UserError(`Nothing was created. The write token cannot add to the board "${board.title}". Give it Projects → "Read and write" for ${board.owner}, or leave out the board.`);
    }
  }
  if (writeToken === read.token) p.log.warn('GLOSS_GITHUB_WRITE_TOKEN is the same token Gloss reads with. Use a separate fine-grained token that can only write issues.');

  let chosen: PublishItem[];
  if (interactive) {
    const picked = ask(await p.multiselect({
      message: `Which should become issues? (space to toggle)${exposed.size ? ' Ones with contact details start unticked.' : ''}`,
      options: batch.map((i, n) => ({ value: n, label: i.draft.title, hint: [i.draft.reporter, ...i.draft.contact.map((c) => CONTACT_WORDS[c])].filter(Boolean).join(' · ') || undefined })),
      initialValues: batch.flatMap((i, n) => (exposed.has(i) ? [] : [n])),
      required: false,
    }));
    chosen = picked.map((n) => batch[n]!);
    if (!chosen.length) { p.outro('Nothing selected: nothing was created.'); return; }
    const ok = ask(await p.confirm({
      message: `Create ${chosen.length} ${chosen.length === 1 ? 'issue' : 'issues'} in ${target.nameWithOwner} as ${who.login}? Gloss cannot delete them afterwards.`,
      initialValue: false,
    }));
    if (!ok) { p.outro('Nothing was created.'); return; }
  } else {
    chosen = batch.filter((i) => !exposed.has(i));
    if (exposed.size) p.log.warn(`Left out ${exposed.size} with contact details, because the repository is public. Run without --yes to choose them yourself.`);
    if (!chosen.length) { p.outro('Nothing was created.'); return; }
  }

  // A sub-issue needs its epic created in the same run, or already on GitHub.
  const chosenIds = new Set(chosen.map((i) => i.id));
  const orphans = chosen.filter((i) => i.parent?.kind === 'draft' && !chosenIds.has(i.parent.id));
  if (orphans.length) {
    throw new UserError(`Nothing was created. These go under an epic you left out:\n${orphans.map((i) => `  "${i.draft.title}" (under "${(i.parent as { title: string }).title}")`).join('\n')}\nTick the epic too, or change their epic in Studio.`);
  }

  const created: Published[] = [];
  const createdIds = new Map<string, string>(); // draft id → GitHub node id
  const spin = p.spinner();
  spin.start(`Creating issues in ${target.nameWithOwner}`);
  try {
    for (const item of chosen) {
      if (created.length) await pause(PAUSE_MS);
      const parentIssueId = item.parent?.kind === 'draft' ? createdIds.get(item.parent.id) ?? null
        : item.parent?.kind === 'issue' ? parents.get(item.parent.number)!.id : null;
      const issue = await writer.createIssue({
        title: item.draft.title, body: item.draft.body,
        labelIds: item.labelIds, assigneeIds: item.assigneeIds, milestoneId: item.milestoneId, issueTypeId: item.issueTypeId, parentIssueId,
        projectId: board?.id ?? null,
      });
      createdIds.set(item.id, issue.id);
      created.push({ item, number: issue.number, url: issue.url });
      spin.message(`Created ${created.length} of ${chosen.length}`);
    }
    spin.stop(`Created ${created.length} ${created.length === 1 ? 'issue' : 'issues'}`);
  } catch (err) {
    spin.stop(`Stopped after ${created.length} of ${chosen.length}`);
    await afterwards(created).catch(() => {}); // what was created is recorded either way
    if (created.length) p.log.info(created.map((c) => `#${c.number} ${c.url}`).join('\n'));
    if (err instanceof GitHubError && err.kind === 'rate_limit') {
      throw new UserError(`GitHub asked Gloss to slow down after ${created.length} ${created.length === 1 ? 'issue' : 'issues'}. Wait a few minutes and run the same import again: the ones already created are skipped.`);
    }
    throw err;
  }
  p.log.success(created.map((c) => `#${c.number} ${c.item.draft.title}\n   ${c.url}`).join('\n'));
  await afterwards(created);
  p.outro('Done.');
}

/** Published drafts keep only their title and link; their words leave the disk. */
type Done = { id: string; number: number; url: string };

async function markPublished(files: SheetFiles, created: Done[], earlier: Done[]) {
  const done = new Map([...earlier, ...created].map((c) => [c.id, { number: c.number, url: c.url }]));
  if (!done.size) return;
  const file = await files.readDrafts();
  if (!file) return;
  await files.writeDrafts({ ...file, drafts: file.drafts.map((d) => (done.has(d.id) ? published(d, done.get(d.id)!) : d)) });
  if (created.length) p.log.info('Studio shows these drafts as published, with their links.');
}

/** Brings the new issues into the sheet, with the reporter the message came from. */
async function addToSheet(reader: GitHubClient, sheet: { files: SheetFiles; config: Config }, target: ImportTarget, created: Published[]) {
  const { config } = await runSync(reader, sheet.files, sheet.config);
  const store = await sheet.files.readStore(config);
  let filled = 0;
  for (const c of created) {
    const item = store.items[itemKey(target.nameWithOwner, c.number)];
    const reporter = c.item.draft.reporter;
    // The sender wins over the "also for new issues" default on rows this import made.
    if (item && reporter && (!item.human.reporter || item.human.reporter === config.newIssueReporter)) {
      item.human.reporter = reporter;
      filled++;
    }
  }
  if (filled) await sheet.files.writeStore(store);
  const onSheet = created.filter((c) => store.items[itemKey(target.nameWithOwner, c.number)]).length;
  p.log.info(onSheet === created.length
    ? `Added to your progress sheet${filled ? `, with ${filled} reporters filled in` : ''}.`
    : `${created.length - onSheet} new issues are not on the sheet yet: add them to the Project board (or turn on its auto-add workflow), then run gloss sync.`);
}
