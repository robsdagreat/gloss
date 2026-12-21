import { describe, expect, it, vi } from 'vitest';
import { parseGitHubRemote, parseRepoArg } from '../src/git.js';
import { resolveToken } from '../src/github/token.js';

describe('parseGitHubRemote', () => {
  it.each([
    ['https://github.com/acme/booking-app.git', 'acme', 'booking-app'],
    ['https://github.com/acme/booking-app', 'acme', 'booking-app'],
    ['https://user@github.com/acme/booking.app.git', 'acme', 'booking.app'],
    ['git@github.com:acme/booking-app.git', 'acme', 'booking-app'],
    ['ssh://git@github.com/acme/booking-app.git', 'acme', 'booking-app'],
    ['ssh://git@github.com:22/acme/booking-app', 'acme', 'booking-app'],
  ])('%s', (url, owner, name) => {
    expect(parseGitHubRemote(url)).toEqual({ owner, name });
  });
  it('ignores other hosts', () => {
    expect(parseGitHubRemote('https://gitlab.com/acme/app.git')).toBeNull();
    expect(parseGitHubRemote('git@github.example.com:acme/app.git')).toBeNull();
  });
  it('accepts owner/name directly', () => {
    expect(parseRepoArg('acme/app')).toEqual({ owner: 'acme', name: 'app' });
    expect(parseRepoArg('not a repo')).toBeNull();
  });
});

describe('resolveToken (S6)', () => {
  it('prefers GLOSS_GITHUB_TOKEN', async () => {
    const exec = vi.fn();
    expect(await resolveToken({ GLOSS_GITHUB_TOKEN: ' abc ' }, exec)).toEqual({ ok: true, token: 'abc', source: 'env' });
    expect(exec).not.toHaveBeenCalled();
  });
  it('falls back to gh, pinned to github.com', async () => {
    const exec = vi.fn(async () => 'gho_x\n');
    expect(await resolveToken({}, exec)).toEqual({ ok: true, token: 'gho_x', source: 'gh' });
    expect(exec).toHaveBeenCalledWith('gh', ['auth', 'token', '--hostname', 'github.com']);
  });
  it('reports a missing gh', async () => {
    const exec = vi.fn(async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); });
    expect(await resolveToken({}, exec)).toEqual({ ok: false, reason: 'no_gh' });
  });
  it('reports a missing login', async () => {
    const exec = vi.fn(async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); });
    expect(await resolveToken({}, exec)).toEqual({ ok: false, reason: 'not_logged_in' });
  });
});
