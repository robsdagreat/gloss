// Serves the bundled UI from an allowlist built at startup: a request path is
// looked up in a map, never joined onto the filesystem, so traversal is impossible.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep, extname } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export type StaticFile = { body: Buffer; type: string };

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

export async function loadStatic(dir: string): Promise<Map<string, StaticFile>> {
  const files = new Map<string, StaticFile>();
  for (const full of await walk(dir)) {
    const type = TYPES[extname(full).toLowerCase()];
    if (!type) continue;
    const urlPath = '/' + relative(dir, full).split(sep).join('/');
    files.set(urlPath, { body: await readFile(full), type });
  }
  if (!files.has('/index.html')) throw new Error(`Studio UI is not built (no index.html in ${dir}). Run npm run build.`);
  return files;
}
