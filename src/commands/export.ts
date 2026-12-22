import { mkdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import * as p from '@clack/prompts';
import { buildExport, EXPORT_KINDS, type ExportKind } from '../export/index.js';
import { originUrl, parseGitHubRemote, parseRepoArg } from '../git.js';
import { toSnapshot } from '../server/server.js';
import { RepoFiles } from '../store.js';
import { UserError } from './common.js';

/**
 * Default folder: ~/Downloads if it exists, else an exports folder in the
 * repo's data directory. Never the current directory: `gloss export` usually
 * runs inside the repository, and Gloss adds no files there.
 */
async function defaultDir(files: RepoFiles): Promise<string> {
  const downloads = join(homedir(), 'Downloads');
  const isDir = await stat(downloads).then((s) => s.isDirectory(), () => false);
  if (isDir) return downloads;
  const dir = join(files.dir, 'exports');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Writes an export from the last sync. Works offline. */
export async function exportCommand(opts: { repo?: string; format?: string; out?: string }) {
  const kind = (opts.format ?? 'html').toLowerCase() as ExportKind;
  if (!EXPORT_KINDS.includes(kind)) throw new UserError(`--format takes ${EXPORT_KINDS.join(', ')}.`);
  const ref = opts.repo ? parseRepoArg(opts.repo) : parseGitHubRemote((await originUrl()) ?? '');
  if (!ref) throw new UserError('Could not tell which repository to export. Run inside the repo folder or pass --repo owner/name.');
  const files = new RepoFiles(ref.owner, ref.name);
  const config = await files.readConfig();
  if (!config) throw new UserError(`${ref.owner}/${ref.name} is not set up yet. Run \`gloss init\` first.`);

  const snapshot = toSnapshot(await files.readStore(config.repo.id), config, new Date());
  const out = buildExport(snapshot, kind);
  const path = opts.out ? resolve(opts.out) : join(await defaultDir(files), out.filename);
  await writeFile(path, out.body, { flag: 'wx', mode: 0o600 }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'EEXIST') throw new UserError(`${path} already exists. Pass --out with another name.`);
    throw err;
  });
  p.log.success(`Wrote ${snapshot.items.length} rows to ${path}`);
}
