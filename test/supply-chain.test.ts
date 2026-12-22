// Static checks for S8, S9 and S14: they fail the build if the code or the
// dependency set drifts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function files(dir: string, ext = /\.(ts|tsx)$/): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...files(rel, ext));
    else if (ext.test(name)) out.push(rel);
  }
  return out;
}

// Comments mention these words; only code counts.
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('S14: network access only to the GitHub API, in one place', () => {
  const OUTBOUND = [
    /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/,
    /from ['"]node:(https|net|tls|dgram|http2)['"]/, /\brequire\(['"](node:)?(https?|net|tls|dgram|http2)['"]\)/,
    /\.request\s*\(/, /\bhttps?\.get\s*\(/, /\b(net|tls)\.connect\s*\(/, /\bcreateConnection\s*\(/,
  ];
  it('only src/github/client.ts makes outgoing requests', () => {
    const hits: string[] = [];
    for (const f of files('src')) {
      if (f === join('src', 'github', 'client.ts')) continue;
      const text = code(f).replace(/import type [^;]+;/g, ''); // type-only imports emit nothing
      for (const re of OUTBOUND) if (re.test(text)) hits.push(`${f}: ${re}`);
    }
    expect(hits).toEqual([]);
  });
  it('the Studio server only listens; node:http is used for createServer alone', () => {
    const users = files('src').filter((f) => /from ['"]node:http['"]/.test(code(f).replace(/import type [^;]+;/g, '')));
    expect(users).toEqual([join('src', 'server', 'server.ts')]);
    expect(code(join('src', 'server', 'server.ts'))).toMatch(/import \{ createServer, type IncomingMessage, type Server, type ServerResponse \} from 'node:http'/);
  });
  it('the UI only calls its own server', () => {
    for (const f of files('ui/src')) {
      for (const m of code(f).matchAll(/fetch\(\s*([^,)]+)/g)) {
        const arg = m[1]!.trim();
        // A variable is allowed only where the compiler pins it to /api/ paths.
        if (arg === 'path') expect(code(f)).toContain('path: `/api/${string}`');
        else expect(arg, f).toMatch(/^['`]\/api\//);
      }
    }
  });
});

describe('S15: the only write lives in one command', () => {
  const WRITE = /createIssueWriter|resolveWriteToken|GLOSS_GITHUB_WRITE_TOKEN|commands\/import/;
  it('only the client, the token lookup, the import command and the CLI entry know about writing', () => {
    const users = files('src').filter((f) => WRITE.test(code(f))).sort();
    expect(users).toEqual([join('src', 'cli.ts'), join('src', 'commands', 'import.ts'), join('src', 'github', 'client.ts'), join('src', 'github', 'token.ts')].sort());
  });
  it('Studio (server and UI) cannot reach the write path', () => {
    for (const f of [...files('src/server'), ...files('ui/src')]) {
      expect(code(f), f).not.toMatch(/createIssueWriter|createIssue\b|commands\/import|GLOSS_GITHUB_WRITE_TOKEN/);
    }
  });
  it('no GraphQL mutation text outside the client', () => {
    for (const f of files('src')) {
      if (f === join('src', 'github', 'client.ts')) continue;
      expect(code(f), f).not.toMatch(/['"`]\s*mutation\b/);
    }
  });
});

describe('S8: minimal, pinned dependencies with a committed lockfile', () => {
  const pkg = JSON.parse(read('package.json'));
  it('pins every dependency to an exact version', () => {
    for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      expect(String(v), name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
  it('keeps the runtime dependency list short and known', () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@clack/prompts', '@fontsource/inter', '@fontsource/jetbrains-mono', 'commander', 'graphql']);
  });
  it('has a lockfile', () => {
    expect(JSON.parse(read('package-lock.json')).lockfileVersion).toBeGreaterThanOrEqual(3);
  });
});

describe('S9: no install scripts, telemetry or auto-update', () => {
  const pkg = JSON.parse(read('package.json'));
  it('the package itself has no install-time scripts', () => {
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) expect(pkg.scripts?.[hook], hook).toBeUndefined();
  });
  it('no runtime dependency runs an install script', () => {
    const lock = JSON.parse(read('package-lock.json'));
    const withScripts = Object.entries(lock.packages as Record<string, { hasInstallScript?: boolean; dev?: boolean }>)
      .filter(([, v]) => v.hasInstallScript && !v.dev)
      .map(([k]) => k);
    expect(withScripts).toEqual([]);
  });
  it('npm is told to skip install scripts in this repo', () => {
    expect(read('.npmrc')).toMatch(/^ignore-scripts=true$/m);
  });
  it('no telemetry or update checks in the code', () => {
    for (const f of [...files('src'), ...files('ui/src')]) {
      expect(code(f), relative(ROOT, f)).not.toMatch(/telemetry|analytics|update-notifier|registry\.npmjs/i);
    }
  });
});

describe('S11: GitHub text is never treated as markup or code', () => {
  it('no raw HTML injection or dynamic code anywhere', () => {
    for (const f of [...files('src'), ...files('ui/src')]) {
      expect(code(f), f).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/);
    }
  });
});
