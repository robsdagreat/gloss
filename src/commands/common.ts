import { createClient, GitHubError, type GitHubClient } from '../github/client.js';
import { resolveToken, tokenHelp } from '../github/token.js';
import { fetchIssues } from '../github/queries.js';
import { applySync, type SyncChanges } from '../sync.js';
import { RepoFiles, type Config } from '../store.js';

export class UserError extends Error {}

export async function connect(): Promise<{ client: GitHubClient; source: 'env' | 'gh' }> {
  const result = await resolveToken();
  if (!result.ok) throw new UserError(tokenHelp(result.reason));
  return { client: createClient(result.token), source: result.source };
}

export async function runSync(client: GitHubClient, config: Config, files: RepoFiles): Promise<SyncChanges> {
  const issues = await fetchIssues(client, {
    owner: config.repo.owner,
    name: config.repo.name,
    scope: config.scope,
    projectId: config.project?.id ?? null,
    targetField: config.targetField?.name ?? null,
  });
  const store = await files.readStore(config.repo.id);
  const { store: next, changes } = applySync(store, issues, config);
  await files.writeStore(next);
  return changes;
}

export function explain(err: unknown): string {
  if (err instanceof UserError || err instanceof GitHubError) return err.message;
  return `Unexpected error: ${(err as Error)?.message ?? String(err)}`;
}
