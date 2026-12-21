# gloss

Local-first CLI with a browser UI that turns one developer's GitHub issues and pull
requests into a progress sheet non-technical people can read.

Status: milestone 2 (setup, sync and status engine). Studio (milestone 1 UI) still
runs on fixture data in `ui/src/data.ts`; `gloss studio` arrives in milestone 3.

## Use

```sh
npm install && npm run build
node dist/cli/cli.js init     # run inside your project folder
node dist/cli/cli.js sync
```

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
- For a hard read-only guarantee, set `GLOSS_GITHUB_TOKEN` to a fine-grained token with
  Issues, Pull requests and Metadata read, plus Projects read.

## Develop

```sh
npm run dev        # Studio UI with hot reload on 127.0.0.1
npm test           # vitest: read-only guard, status rules, sync merge, store
npm run typecheck
```

`.npmrc` pins exact versions and disables install scripts. The UI bundles its fonts
and makes no third-party requests.
