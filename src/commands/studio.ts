import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import type { GitHubClient } from '../github/client.js';
import { startStudio } from '../server/server.js';
import { loadStatic } from '../server/static.js';
import { readImportTarget } from '../github/queries.js';
import { sheetName } from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, explain, findSheet, readSheet, saveSync } from './common.js';

const STALE_MS = 15 * 60 * 1000;

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : ['xdg-open', [url]];
  execFile(cmd, args, { windowsHide: true }, () => {}); // best effort; the URL is printed anyway
}

export async function studioCommand(opts: { repo?: string; project?: string; open?: boolean }) {
  const found = await findSheet(opts);
  const { files } = found;
  let config = found.config;

  // A GitHub client if one is available; Studio still opens offline on the last sync.
  let client: GitHubClient | null = null;
  try {
    client = (await connect()).client;
  } catch (err) {
    p.log.warn(`${explain(err)}\nOpening Studio on the last sync.`);
  }

  const store = await files.readStore(config);
  const age = store.lastSync ? Date.now() - Date.parse(store.lastSync) : Infinity;
  if (client && age > STALE_MS) {
    const s = p.spinner();
    s.start('Data is older than 15 minutes, syncing first');
    try {
      const result = await saveSync(files, config, await readSheet(client, config));
      config = result.config;
      const { changes } = result;
      s.stop(`Synced ${changes.total} issues`);
      const lines = describeChanges(changes, config);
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
    read: async (current, onLog) => {
      if (!client) throw new Error('No GitHub login. Run `gh auth login`, then restart gloss studio.');
      return readSheet(client, current, (n) => onLog(`${n} issues read`));
    },
    importTarget: async (repo) => {
      if (!client) throw new Error('No GitHub login. Run `gh auth login`, then restart gloss studio.');
      const [owner, name] = repo.split('/') as [string, string];
      const target = await readImportTarget(client, owner, name);
      if (!target) throw new Error(`${repo} was not found, or your token cannot see it.`);
      return target;
    },
  });

  p.log.success(`Gloss Studio for ${sheetName(config)}`);
  p.log.message(`Open: ${studio.url}\nLocal only (127.0.0.1). Press Ctrl+C to stop.`);
  if (opts.open !== false) openBrowser(studio.url);

  const stop = () => { void studio.close().then(() => process.exit(0)); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
