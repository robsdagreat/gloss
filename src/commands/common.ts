import { createClient, GitHubError, type GitHubClient } from '../github/client.js';
import { resolveToken, tokenHelp } from '../github/token.js';
import { fetchProjectIssues, fetchRepoIssues, projectFields, type ProjectRead } from '../github/queries.js';
import { detectSetup, mergeDetected } from '../detect.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { applySync, type SyncChanges } from '../sync.js';
import { listSheets, NOTHING_AVAILABLE, SheetFiles, type Available, type Config } from '../store.js';

export class UserError extends Error {}

export async function connect(): Promise<{ client: GitHubClient; source: 'env' | 'gh' }> {
  const result = await resolveToken();
  if (!result.ok) throw new UserError(tokenHelp(result.reason));
  return { client: createClient(result.token), source: result.source };
}

export type SheetRead = ProjectRead & { available: Available };

/** Everything one sync reads from GitHub for this sheet. */
export async function readSheet(client: GitHubClient, config: Config, onPage?: (fetched: number) => void): Promise<SheetRead> {
  const available = config.project ? await projectFields(client, config.project.id) : NOTHING_AVAILABLE;
  if (config.sheet.kind === 'project') {
    return { ...(await fetchProjectIssues(client, { projectId: config.project!.id, onPage })), available };
  }
  const issues = await fetchRepoIssues(client, {
    owner: config.sheet.repo.owner,
    name: config.sheet.repo.name,
    scope: config.scope,
    projectId: config.project?.id ?? null,
    onPage,
  });
  return { issues, skipped: { pullRequests: 0, drafts: 0, hidden: 0 }, available };
}

/** Re-detects from a fresh read. The user's own choices are kept. */
export function refreshConfig(config: Config, read: SheetRead): Config {
  const withFields = { ...config, available: read.available };
  return mergeDetected(withFields, detectSetup(read));
}

/** Merges a read into the store and saves both files. Callers that share the files must serialize this. */
export async function saveSync(files: SheetFiles, config: Config, read: SheetRead): Promise<{ config: Config; changes: SyncChanges }> {
  const next = refreshConfig(config, read);
  const store = await files.readStore(next);
  const { store: merged, changes, repos } = applySync(store, read.issues, next);
  const saved = { ...next, repos };
  await files.writeConfig(saved);
  await files.writeStore(merged);
  return { config: saved, changes };
}

export async function runSync(client: GitHubClient, files: SheetFiles, config: Config) {
  return saveSync(files, config, await readSheet(client, config));
}

/** "https://github.com/orgs/acme/projects/4", ".../users/amina/projects/2" or "acme/4". */
export function parseProjectArg(arg: string): { owner: string; number: number } | null {
  const url = /^https?:\/\/github\.com\/(?:orgs|users)\/([A-Za-z0-9-]+)\/projects\/(\d+)/.exec(arg.trim());
  const short = /^([A-Za-z0-9-]+)\/(\d+)$/.exec(arg.trim());
  const m = url ?? short;
  return m ? { owner: m[1]!, number: Number(m[2]) } : null;
}

/**
 * The sheet a command works on: --project, --repo, or the repository in the
 * current folder. A repository that belongs to a Project sheet finds it too.
 */
export async function findSheet(opts: { repo?: string; project?: string }): Promise<{ files: SheetFiles; config: Config }> {
  if (opts.project) {
    const ref = parseProjectArg(opts.project);
    if (!ref) throw new UserError('--project takes a Project link, e.g. https://github.com/orgs/acme/projects/4, or owner/number.');
    const files = SheetFiles.forProject(ref.owner, ref.number);
    const config = await files.readConfig();
    if (!config) throw new UserError(`Project ${ref.owner}/${ref.number} is not set up yet. Run \`gloss init --project ${opts.project}\` first.`);
    return { files, config };
  }
  const ref = opts.repo ? parseRepoArg(opts.repo) : parseGitHubRemote((await originUrl()) ?? '');
  if (!ref) throw new UserError('Could not tell which repository to use. Run inside the repo folder, or pass --repo owner/name or --project <link>.');

  const files = SheetFiles.forRepo(ref.owner, ref.name);
  const config = await files.readConfig();
  if (config) return { files, config };

  const name = `${ref.owner}/${ref.name}`.toLowerCase();
  const boards = (await listSheets()).filter((s) => s.config.sheet.kind === 'project' && s.config.repos.some((r) => r.toLowerCase() === name));
  if (boards.length === 1) return boards[0]!;
  if (boards.length > 1) {
    const links = boards.map((b) => `  --project ${b.config.sheet.kind === 'project' ? `${b.config.sheet.owner}/${b.config.sheet.number}` : ''}  (${b.config.project?.title})`);
    throw new UserError(`${ref.owner}/${ref.name} is on more than one Project sheet. Pick one:\n${links.join('\n')}`);
  }
  throw new UserError(`${ref.owner}/${ref.name} is not set up yet. Run \`gloss init\` first.`);
}

export function explain(err: unknown): string {
  if (err instanceof UserError || err instanceof GitHubError) return err.message;
  return `Unexpected error: ${(err as Error)?.message ?? String(err)}`;
}
