import * as p from '@clack/prompts';
import { checkScopes } from '../github/client.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { RepoFiles } from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, runSync, UserError } from './common.js';

export async function syncCommand(opts: { repo?: string }) {
  const ref = opts.repo ? parseRepoArg(opts.repo) : parseGitHubRemote((await originUrl()) ?? '');
  if (!ref) throw new UserError('Could not tell which repository to sync. Run inside the repo folder or pass --repo owner/name.');
  const files = new RepoFiles(ref.owner, ref.name);
  const config = await files.readConfig();
  if (!config) throw new UserError(`${ref.owner}/${ref.name} is not set up yet. Run \`gloss init\` first.`);

  const { client } = await connect();
  const s = p.spinner();
  s.start(`Syncing ${config.repo.owner}/${config.repo.name}`);
  try {
    const changes = await runSync(client, config, files);
    s.stop(`Synced ${changes.total} issues`);
    const lines = describeChanges(changes, config.statusLabels);
    p.log.info(lines.length ? lines.join('\n') : 'No rows changed.');
    const scope = checkScopes(client.scopes, false);
    if ('warning' in scope) p.log.warn(scope.warning);
  } catch (err) {
    s.error('Sync failed');
    throw err;
  }
}
