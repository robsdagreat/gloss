// Finds the GitHub token at runtime (S6). Never prompts for it, never writes it
// anywhere, never prints it.
import { execFile } from 'node:child_process';

export type TokenSource = 'env' | 'gh';
export type TokenResult =
  | { ok: true; token: string; source: TokenSource }
  | { ok: false; reason: 'no_gh' | 'not_logged_in' };

type Exec = (cmd: string, args: string[]) => Promise<string>;

const execGh: Exec = (cmd, args) =>
  new Promise((resolve, reject) => {
    // execFile, no shell: arguments are never interpreted.
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });

export async function resolveToken(env: NodeJS.ProcessEnv = process.env, exec: Exec = execGh): Promise<TokenResult> {
  const fromEnv = env.GLOSS_GITHUB_TOKEN?.trim();
  if (fromEnv) return { ok: true, token: fromEnv, source: 'env' };

  try {
    // --hostname pins github.com so an Enterprise login is never sent to api.github.com.
    const out = (await exec('gh', ['auth', 'token', '--hostname', 'github.com'])).trim();
    if (out) return { ok: true, token: out, source: 'gh' };
    return { ok: false, reason: 'not_logged_in' };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'no_gh' : 'not_logged_in' };
  }
}

export function tokenHelp(reason: 'no_gh' | 'not_logged_in'): string {
  return reason === 'no_gh'
    ? 'Gloss reads your GitHub login from the GitHub CLI. Install it (https://cli.github.com), run `gh auth login`, then try again. Or set GLOSS_GITHUB_TOKEN.'
    : 'You are not logged in to GitHub. Run `gh auth login`, then try again. Or set GLOSS_GITHUB_TOKEN.';
}

/**
 * The write token for `gloss import` (S15). Only GLOSS_GITHUB_WRITE_TOKEN: never
 * the gh login, so writing is always a deliberate, separate setup.
 */
export function resolveWriteToken(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.GLOSS_GITHUB_WRITE_TOKEN?.trim() || null;
}

export const WRITE_TOKEN_HELP = [
  'Creating issues needs its own token, kept apart from the one Gloss reads with:',
  '  1. Open https://github.com/settings/personal-access-tokens/new',
  '  2. Repository access: "Only select repositories", and pick the repositories you import into',
  '  3. Permissions: Issues → "Read and write" (nothing else)',
  '  4. Run: read -rs GLOSS_GITHUB_WRITE_TOKEN && export GLOSS_GITHUB_WRITE_TOKEN',
  '     then paste the token and press Enter (this keeps it out of your shell history)',
  '  To also put new issues on the Project board (--board): add Projects → "Read and write"',
  '  under the board owner\'s permissions. Gloss checks this before creating anything.',
  'Or add --dry-run to preview the issues without creating them.',
].join('\n');
