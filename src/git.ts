import { execFile } from 'node:child_process';

/** Parses a github.com remote in HTTPS, SSH (scp-style) or ssh:// form. */
export function parseGitHubRemote(url: string): { owner: string; name: string } | null {
  const trimmed = url.trim();
  const patterns = [
    /^https:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
    /^ssh:\/\/git@github\.com(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
  ];
  for (const re of patterns) {
    const m = re.exec(trimmed);
    if (m?.[1] && m[2]) return { owner: m[1], name: m[2] };
  }
  return null;
}

export function parseRepoArg(value: string): { owner: string; name: string } | null {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value.trim());
  return m?.[1] && m[2] ? { owner: m[1], name: m[2] } : (parseGitHubRemote(value));
}

export function originUrl(cwd: string = process.cwd()): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 5_000 }, (err, stdout) => {
      resolve(err ? null : stdout.trim() || null);
    });
  });
}
