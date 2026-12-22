import { mkdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import * as p from '@clack/prompts';
import { buildExport, EXPORT_KINDS, type ExportKind } from '../export/index.js';
import { toSnapshot } from '../server/server.js';
import type { SheetFiles } from '../store.js';
import { findSheet, UserError } from './common.js';
import { parseIssueRanges } from '../ranges.js';
import { scopeSnapshot } from '../report-model.js';

/**
 * Default folder: ~/Downloads if it exists, else an exports folder in the
 * repo's data directory. Never the current directory: `gloss export` usually
 * runs inside the repository, and Gloss adds no files there.
 */
async function defaultDir(files: SheetFiles): Promise<string> {
  const downloads = join(homedir(), 'Downloads');
  const isDir = await stat(downloads).then((s) => s.isDirectory(), () => false);
  if (isDir) return downloads;
  const dir = join(files.dir, 'exports');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Writes an export from the last sync. Works offline. */
export async function exportCommand(opts: { repo?: string; project?: string; format?: string; out?: string; issues?: string }) {
  const kind = (opts.format ?? 'html').toLowerCase() as ExportKind;
  if (!EXPORT_KINDS.includes(kind)) throw new UserError(`--format takes ${EXPORT_KINDS.join(', ')}.`);
  const { files, config } = await findSheet(opts);
  let snapshot = toSnapshot(await files.readStore(config), config, new Date());
  if (opts.issues !== undefined) {
    const parsed = parseIssueRanges(opts.issues, snapshot.sheet.repos);
    if (!parsed.ok) throw new UserError(`--issues: ${parsed.error}`);
    snapshot = scopeSnapshot(snapshot, parsed.ranges);
    if (!snapshot.items.length) throw new UserError(`No issues on this sheet match ${snapshot.scope!.label}. Run gloss sync if they are new.`);
  }
  const out = buildExport(snapshot, kind);
  const path = opts.out ? resolve(opts.out) : join(await defaultDir(files), out.filename);
  await writeFile(path, out.body, { flag: 'wx', mode: 0o600 }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'EEXIST') throw new UserError(`${path} already exists. Pass --out with another name.`);
    throw err;
  });
  p.log.success(`Wrote ${snapshot.items.length} rows${snapshot.scope ? ` (${snapshot.scope.label})` : ''} to ${path}`);
}
