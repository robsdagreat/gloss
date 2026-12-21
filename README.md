# glossly

Local-first CLI with a browser UI that turns one developer's GitHub issues and pull
requests into a progress sheet non-technical people can read.

Status: milestone 5 (hardening and release). npm package: `glossly` (not yet published).
The command is `gloss` (or `glossly`); with npm: `npx glossly init`.

## Use

```sh
npm install && npm run build
node dist/cli/cli.js init     # run inside your project folder
node dist/cli/cli.js sync
node dist/cli/cli.js studio   # syncs if older than 15 min, then opens the browser
node dist/cli/cli.js export --format xlsx|csv|html [--out file]
```

`gloss studio` serves the UI on `127.0.0.1` at a random port and prints a one-time
link (it works once; run `gloss studio` again for a new one). Edit the summary and reporter columns inline, set a manual status (it clears
when GitHub's state changes), toggle the stakeholder preview, and sync with a live
log. Without a GitHub login it opens on the last sync. `--no-open` prints the link only.

Exports (from Studio's Share list or `gloss export`) contain exactly the stakeholder
preview's columns: plain-language summary, reporter, status and target date.

`gloss init` finds your GitHub login (`GLOSS_GITHUB_TOKEN`, else `gh auth token`),
detects the repo from `git remote get-url origin`, asks five questions (Project,
which issues count, target date field, status names, reporter source) and runs the
first sync. Non-interactive: `init --yes --repo owner/name [--project N|none]
[--label L | --milestone N] [--target-field NAME|none] [--reporter author|manual|label:PREFIX]`.

Config and data live in the user data folder (`~/.local/share/gloss/<owner>__<repo>/`,
`~/Library/Application Support/gloss/…` on macOS, `%LOCALAPPDATA%\gloss\…` on
Windows), owner-only. Nothing is written inside the repository. `GLOSS_DATA_DIR`
overrides the location.

## Security notes

- Every GitHub request goes through `src/github/client.ts`: only
  `https://api.github.com` is contacted, redirects are refused, and any GraphQL
  document containing a mutation or subscription is rejected before sending.
- The token is read at runtime and never written to disk or logs; errors are scrubbed.
- Studio server (`src/server/guard.ts`): binds `127.0.0.1` on a random port; a
  per-session token is swapped for an `HttpOnly; SameSite=Strict` cookie; `Host` and
  `Origin` are checked on every request; no CORS headers; every state change is a
  JSON POST with an `X-Gloss` header; strict `self`-only Content-Security-Policy.
- Exports (`src/export/`): cells starting with `= + - @`, tab or CR are escaped
  (`'` prefix in CSV, `quotePrefix` text cells in .xlsx, which never contains a
  formula). The HTML report escapes every value, has no script or link, and carries
  a CSP that allows only its own hashed style block and embedded fonts.
- For a hard read-only guarantee, set `GLOSS_GITHUB_TOKEN` to a fine-grained token with
  Issues, Pull requests and Metadata read, plus Projects read.

See [SECURITY.md](SECURITY.md) for the threat model and the S1–S14 checklist.

## Develop

```sh
npm run dev        # Studio UI with hot reload on 127.0.0.1
npm test           # vitest: read-only guard, status rules, sync merge, store
npm run typecheck
npm run release:check   # typecheck, tests, build, npm audit
npm run release:pack    # the above, then npm pack
```

`.npmrc` pins exact versions and disables install scripts. The UI bundles its fonts
and makes no third-party requests.
