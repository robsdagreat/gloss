// `gloss import`: pasted messages from reporters and testers become GitHub
// issues. The only command that writes to GitHub (S15): it reads with the usual
// token, previews everything, and creates issues only with the separate
// GLOSS_GITHUB_WRITE_TOKEN, after a yes in the terminal. Studio never writes.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import { checkWriteScopes, createClient, createIssueWriter, GitHubError } from '../github/client.js';
import { readImportTarget, type ImportTarget } from '../github/queries.js';
import { resolveToken, resolveWriteToken, tokenHelp, WRITE_TOKEN_HELP } from '../github/token.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { makeDrafts, type Draft, type Skipped } from '../import/drafts.js';
import { itemKey } from '../store.js';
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

function describeDraft(d: Draft, n: number): string {
  const extra = [d.reporter && `from ${d.reporter}`, ...d.contact.map((c) => `has ${CONTACT_WORDS[c]}`)].filter(Boolean);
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

export async function importCommand(file: string | undefined, flags: ImportFlags): Promise<void> {
  p.intro('gloss import');
  const { text, piped } = await readInput(file);
  const canAsk = !piped && process.stdin.isTTY === true;
  const interactive = canAsk && !flags.yes;
  // Creating without a yes typed in the terminal needs --yes, always.
  if (!canAsk && !flags.yes && !flags.dryRun) {
    throw new UserError(`${piped ? 'The messages came through a pipe' : 'There is no terminal to answer in'}, so Gloss cannot ask before creating issues. Add --dry-run to preview, or --yes to create them.`);
  }

  const max = flags.max === undefined ? DEFAULT_MAX : Number(flags.max);
  if (!Number.isInteger(max) || max < 1 || max > HARD_MAX) throw new UserError(`--max takes a number from 1 to ${HARD_MAX}.`);

  const repo = await pickRepo(flags, interactive);
  const read = await resolveToken();
  if (!read.ok) throw new UserError(tokenHelp(read.reason));
  const reader = createClient(read.token);
  const target = await readImportTarget(reader, repo.owner, repo.name);
  if (!target) throw new UserError(`${repo.owner}/${repo.name} was not found, or your token cannot see it.`);

  const sheet = await findSheet({ repo: target.nameWithOwner, project: flags.project }).catch(() => null);
  const reporterSource = sheet?.config.reporter.value;
  const reporterPrefix = reporterSource?.kind === 'label' ? reporterSource.prefix : null;

  const fixedLabels = (flags.label ?? []).map((name) => {
    const label = target.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (!label) throw new UserError(`${target.nameWithOwner} has no label "${name}". Gloss does not create labels; add it on GitHub first.`);
    return label.id;
  });

  const { drafts, skipped } = makeDrafts(text, { keepMentions: flags.keepMentions, reporter: flags.reporter?.trim() || null });
  const already = drafts.filter((d) => target.imported.has(d.marker));
  const fresh = drafts.filter((d) => !target.imported.has(d.marker));
  const batch = fresh.slice(0, max);

  if (!batch.length) {
    const why = [describeSkipped(skipped), already.length && `${already.length} already imported.`].filter(Boolean).join(' ');
    p.outro(`Nothing to create.${why ? ` ${why}` : ''}`);
    return;
  }

  p.note(batch.map((d, i) => describeDraft(d, i + 1)).join('\n'), `${batch.length} ${batch.length === 1 ? 'issue' : 'issues'} for ${target.nameWithOwner}`);
  const notes = [
    describeSkipped(skipped),
    already.length ? `Already on GitHub from an earlier import: ${already.map((d) => `#${target.imported.get(d.marker)!.number}`).join(', ')}.` : null,
    fresh.length > batch.length ? `${fresh.length - batch.length} more wait for the next run (at most ${max} at a time; --max changes it).` : null,
    !flags.keepMentions && drafts.some((d) => /`@/.test(d.body)) ? '@names are shown as code, so nobody gets notified. --keep-mentions keeps them live.' : null,
  ].filter(Boolean);
  for (const note of notes) p.log.info(note!);

  const exposed = new Set(target.isPrivate ? [] : batch.filter((d) => d.contact.length));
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
  if (writeToken === read.token) p.log.warn('GLOSS_GITHUB_WRITE_TOKEN is the same token Gloss reads with. Use a separate fine-grained token that can only write issues.');

  let chosen: Draft[];
  if (interactive) {
    const picked = ask(await p.multiselect({
      message: `Which should become issues? (space to toggle)${exposed.size ? ' Ones with contact details start unticked.' : ''}`,
      options: batch.map((d, i) => ({ value: i, label: d.title, hint: [d.reporter, ...d.contact.map((c) => CONTACT_WORDS[c])].filter(Boolean).join(' · ') || undefined })),
      initialValues: batch.flatMap((d, i) => (exposed.has(d) ? [] : [i])),
      required: false,
    }));
    chosen = picked.map((i) => batch[i]!);
    if (!chosen.length) { p.outro('Nothing selected: nothing was created.'); return; }
    const ok = ask(await p.confirm({
      message: `Create ${chosen.length} ${chosen.length === 1 ? 'issue' : 'issues'} in ${target.nameWithOwner} as ${who.login}? Gloss cannot delete them afterwards.`,
      initialValue: false,
    }));
    if (!ok) { p.outro('Nothing was created.'); return; }
  } else {
    chosen = batch.filter((d) => !exposed.has(d));
    if (exposed.size) p.log.warn(`Left out ${exposed.size} with contact details, because the repository is public. Run without --yes to choose them yourself.`);
    if (!chosen.length) { p.outro('Nothing was created.'); return; }
  }

  const created: { draft: Draft; number: number; url: string }[] = [];
  const spin = p.spinner();
  spin.start(`Creating issues in ${target.nameWithOwner}`);
  try {
    for (const draft of chosen) {
      if (created.length) await pause(PAUSE_MS);
      const issue = await writer.createIssue({ title: draft.title, body: draft.body, labelIds: labelIdsFor(draft, target, fixedLabels, reporterPrefix) });
      created.push({ draft, ...issue });
      spin.message(`Created ${created.length} of ${chosen.length}`);
    }
    spin.stop(`Created ${created.length} ${created.length === 1 ? 'issue' : 'issues'}`);
  } catch (err) {
    spin.stop(`Stopped after ${created.length} of ${chosen.length}`);
    if (created.length) p.log.info(created.map((c) => `#${c.number} ${c.url}`).join('\n'));
    if (err instanceof GitHubError && err.kind === 'rate_limit') {
      throw new UserError(`GitHub asked Gloss to slow down after ${created.length} ${created.length === 1 ? 'issue' : 'issues'}. Wait a few minutes and run the same import again: the ones already created are skipped.`);
    }
    throw err;
  }
  p.log.success(created.map((c) => `#${c.number} ${c.draft.title}\n   ${c.url}`).join('\n'));

  if (sheet) {
    // Bring the new issues into the sheet, with the reporter the message came from.
    const { config } = await runSync(reader, sheet.files, sheet.config);
    const store = await sheet.files.readStore(config);
    let filled = 0;
    for (const c of created) {
      const item = store.items[itemKey(target.nameWithOwner, c.number)];
      // The sender wins over the "also for new issues" default on rows this import made.
      if (item && c.draft.reporter && (!item.human.reporter || item.human.reporter === config.newIssueReporter)) {
        item.human.reporter = c.draft.reporter;
        filled++;
      }
    }
    if (filled) await sheet.files.writeStore(store);
    const onBoard = created.filter((c) => store.items[itemKey(target.nameWithOwner, c.number)]).length;
    p.log.info(onBoard === created.length
      ? `Added to your progress sheet${filled ? `, with ${filled} reporters filled in` : ''}.`
      : `${created.length - onBoard} new issues are not on the sheet yet: add them to the Project board (or turn on its auto-add workflow), then run gloss sync.`);
  }
  p.outro('Done.');
}
