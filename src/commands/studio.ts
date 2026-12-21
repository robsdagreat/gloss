import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import type { GitHubClient } from '../github/client.js';
import { startStudio } from '../server/server.js';
import { loadStatic } from '../server/static.js';
import { RepoFiles } from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, explain, fetchForConfig, mergeIntoStore, UserError } from './common.js';

const STALE_MS = 15 * 60 * 1000;

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : ['xdg-open', [url]];
  execFile(cmd, args, { windowsHide: true }, () => {}); // best effort; the URL is printed anyway
}

export async function studioCommand(opts: { repo?: string; open?: boolean }) {
  const ref = opts.repo ? parseRepoArg(opts.repo) : parseGitHubRemote((await originUrl()) ?? '');
  if (!ref) throw new UserError('Could not tell which repository to open. Run inside the repo folder or pass --repo owner/name.');
  const files = new RepoFiles(ref.owner, ref.name);
  const config = await files.readConfig();
  if (!config) throw new UserError(`${ref.owner}/${ref.name} is not set up yet. Run \`gloss init\` first.`);

  // A GitHub client if one is available; Studio still opens offline on the last sync.
  let client: GitHubClient | null = null;
  try {
    client = (await connect()).client;
  } catch (err) {
    p.log.warn(`${explain(err)}\nOpening Studio on the last sync.`);
  }

  const store = await files.readStore(config.repo.id);
  const age = store.lastSync ? Date.now() - Date.parse(store.lastSync) : Infinity;
  if (client && age > STALE_MS) {
    const s = p.spinner();
    s.start('Data is older than 15 minutes, syncing first');
    try {
      const changes = await mergeIntoStore(files, config, await fetchForConfig(client, config));
      s.stop(`Synced ${changes.total} issues`);
      const lines = describeChanges(changes, config.statusLabels);
      if (lines.length) p.log.info(lines.join('\n'));
    } catch (err) {
      s.error('Sync failed, opening Studio on the last sync');
      p.log.warn(explain(err));
    }
  }

  const staticDir = fileURLToPath(new URL('../../ui/', import.meta.url)); // dist/cli/commands → dist/ui
  const studio = await startStudio({
    files,
    config,
    staticFiles: await loadStatic(staticDir),
    fetchIssues: async (onLog) => {
      if (!client) throw new Error('No GitHub login. Run `gh auth login`, then restart gloss studio.');
      return fetchForConfig(client, config, (n) => onLog(`${n} issues read`));
    },
    merge: (issues) => mergeIntoStore(files, config, issues),
  });

  p.log.success(`Gloss Studio for ${config.repo.owner}/${config.repo.name}`);
  p.log.message(`Open: ${studio.url}\nLocal only (127.0.0.1). Press Ctrl+C to stop.`);
  if (opts.open !== false) openBrowser(studio.url);

  const stop = () => { void studio.close().then(() => process.exit(0)); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
