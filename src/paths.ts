// Where Gloss keeps config and data: the user data folder, never the repository.
import { homedir } from 'node:os';
import { join } from 'node:path';

export function dataRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.GLOSS_DATA_DIR) return env.GLOSS_DATA_DIR;
  const home = homedir();
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'gloss');
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'gloss');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'gloss');
}

/** One folder per repository, e.g. `acme__booking-app`. */
export function repoKey(owner: string, name: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  return `${clean(owner)}__${clean(name)}`;
}

/** One folder per Project board, e.g. `project__acme__4`. */
export function projectKey(owner: string, number: number): string {
  return `project__${owner.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}__${number}`;
}
