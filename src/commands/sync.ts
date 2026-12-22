import * as p from '@clack/prompts';
import { checkScopes } from '../github/client.js';
import { sheetName } from '../store.js';
import { describeChanges } from '../sync.js';
import { connect, findSheet, readSheet, saveSync } from './common.js';

export async function syncCommand(opts: { repo?: string; project?: string }) {
  const { files, config } = await findSheet(opts);
  const { client } = await connect();
  const s = p.spinner();
  s.start(`Syncing ${sheetName(config)}`);
  try {
    const read = await readSheet(client, config, (n) => s.message(`Syncing ${sheetName(config)} · ${n} issues`));
    const { config: next, changes } = await saveSync(files, config, read);
    s.stop(`Synced ${changes.total} issues`);
    const lines = describeChanges(changes, next);
    p.log.info(lines.length ? lines.join('\n') : 'No rows changed.');
    const scope = checkScopes(client.scopes, false);
    if ('warning' in scope) p.log.warn(scope.warning);
  } catch (err) {
    s.error('Sync failed');
    throw err;
  }
}
