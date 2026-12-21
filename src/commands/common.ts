import { createClient, GitHubError, type GitHubClient } from '../github/client.js';
import { resolveToken, tokenHelp } from '../github/token.js';
import { fetchIssues, type RawIssue } from '../github/queries.js';
import { applySync, type SyncChanges } from '../sync.js';
import { RepoFiles, type Config } from '../store.js';

export class UserError extends Error {}

export async function connect(): Promise<{ client: GitHubClient; source: 'env' | 'gh' }> {
  const result = await resolveToken();
  if (!result.ok) throw new UserError(tokenHelp(result.reason));
  return { client: createClient(result.token), source: result.source };
}

export function fetchForConfig(client: GitHubClient, config: Config, onPage?: (fetched: number) => void): Promise<RawIssue[]> {
  return fetchIssues(client, {
    owner: config.repo.owner,
    name: config.repo.name,
    scope: config.scope,
    projectId: config.project?.id ?? null,
    targetField: config.targetField?.name ?? null,
    onPage,
  });
}

/** Reads the store, merges the GitHub read and writes it back. Callers that share the store must serialize this. */
export async function mergeIntoStore(files: RepoFiles, config: Config, issues: RawIssue[]): Promise<SyncChanges> {
  const store = await files.readStore(config.repo.id);
  const { store: next, changes } = applySync(store, issues, config);
  await files.writeStore(next);
  return changes;
}

export async function runSync(client: GitHubClient, config: Config, files: RepoFiles): Promise<SyncChanges> {
  return mergeIntoStore(files, config, await fetchForConfig(client, config));
}

export function explain(err: unknown): string {
  if (err instanceof UserError || err instanceof GitHubError) return err.message;
  return `Unexpected error: ${(err as Error)?.message ?? String(err)}`;
}
