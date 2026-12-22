# glossly

Local-first CLI with a browser UI that turns one developer's GitHub issues and pull
requests into a progress sheet non-technical people can read.

Status: milestone 5 (hardening and release). npm package: `glossly` (not yet published).
The command is `gloss` (or `glossly`); with npm: `npx glossly init`.

## Use

```sh
npm install && npm run build
node dist/cli/cli.js init     # inside your project folder, or: init --project <board link>
node dist/cli/cli.js sync
node dist/cli/cli.js studio   # syncs if older than 15 min, then opens the browser
node dist/cli/cli.js export --format xlsx|csv|html [--out file]
```

**A sheet** is one repository's issues, or every issue on a GitHub Project board,
across all the repositories on it. When a repository's board spans several
repositories, `gloss init` asks which you want. Commands run inside any of those
repositories find the board's sheet; `--project <link|owner/number>` picks one directly.

**Gloss adapts to how the team uses GitHub.** `init` reads the board and issues, then
proposes, with a reason for each:

- **Statuses:** the board's own Status columns (Backlog, In review, Blocked…), each
  with a meaning (not started, in progress, needs attention, done, won't do) that sets
  its colour, report group and count. Without a board Status field, Gloss's rules:
  closed is Done, an open pull request is In progress. A closed issue is always Done
  or Won't do, whatever column its card sits in.
- **Deadline:** a Project date field, else the milestone's due date, else the
  iteration's last day. When GitHub has none, type deadlines in Studio. A deadline
  that passes makes the row Delayed.
- **Reporter:** labels like `client:Acme` when they exist, else typed in Studio.
- **Titles:** tags like `[UI]` or `feat:` are left out of what stakeholders see.

Every proposal can be changed in `init` or under **Setup** in Studio, along with the
status names and the column names. Your choices are kept on every sync; anything
still marked "detected" keeps adapting as the board changes.

`gloss studio` serves the UI on `127.0.0.1` at a random port and prints a one-time
link (it works once; run `gloss studio` again for a new one). Edit summaries,
reporters and deadlines inline; tick rows (or every row a filter shows) to set a
reporter or deadline for all of them, optionally also for issues that arrive later;
set a manual status (it clears when GitHub's state changes); toggle the stakeholder
preview; sync with a live log. Without a GitHub login it opens on the last sync.

Exports (from Studio's Share list or `gloss export`) contain exactly the stakeholder
preview's columns: summary, reporter, status, deadline and notes, with your column names.
Notes are yours to write in Studio, for what stakeholders should know ("waiting on the
client's logo"); the column is left out of an export when no row has a note.
Studio's **Preview** page shows each export as it will look, with your data, and lets
you style them: the report's title and intro, an accent colour, the font and the paper.
The HTML report and the spreadsheet both follow the saved style, from Studio and from
`gloss export`.
For a report on some issues only, give a range: `gloss export --issues 23-30` (or
`23-30,35`; on a board with several repositories `backend#23-30`). In Studio, type it
in the Issues box on Items: the table, the preview and the exports follow it, and
the file name and report heading say which issues they cover.

**Import messages as issues.** `gloss import notes.txt` (or a pipe, or your
`$EDITOR` when no file is given) turns messages from reporters and testers into
GitHub issues: one per chat message (WhatsApp exports, Slack or Teams copies), list
item or paragraph. You see every draft first and tick the ones to create. The
reporter is credited in the issue and filled in on your sheet. `@names` are shown
as code so nobody is pinged (`--keep-mentions` to keep them), contact details are
flagged, and running the same import again creates nothing new (Gloss checks the
repository's 100 most recent issues for earlier imports). `--dry-run` previews
without any write token. `--under 42` makes every new issue a sub-issue of issue #42, and `--board` also puts
them on the sheet's Project board (Studio's Import page has the same switch).

**Or prepare them in Studio.** Studio's **Import** page takes one message at a
time, a whole pasted chat, or a text file (choose one or drop it in). Each draft can
be edited there: title, words, reporter, labels, assignees, milestone and issue type,
with a preview of exactly what GitHub will get. "Open on GitHub" hands a draft to
GitHub's own form instead. "Goes under" makes a draft a sub-issue: of another
draft (an epic, created first in the same run) or of an issue already on GitHub, by
its number. Mark drafts "Ready", then publish them from the terminal
with `gloss import --drafts`, which shows a final preview and asks before creating
anything. Studio itself never creates issues. Drafts stay in the sheet's data folder
until published or discarded; once published, only their title and link are kept.

This is the only command that writes to GitHub, and it needs its own token in
`GLOSS_GITHUB_WRITE_TOKEN`: a fine-grained token with Issues "Read and write" on only
the repositories you import into. Gloss never uses your `gh` login to write. Putting
issues on the board also needs Projects "Read and write" for the board's owner; Gloss
checks that with a read-only question before creating anything.

Non-interactive setup: `init --yes [--repo owner/name] [--project N|<link>|none]
[--sheet board|repo] [--label L | --milestone N] [--deadline <field>|milestone|iteration|none]
[--statuses board|rules] [--reporter author|manual|label:PREFIX]`.

Config and data live in the user data folder (`~/.local/share/gloss/<owner>__<repo>/` or `project__<owner>__<number>/`,
`~/Library/Application Support/gloss/…` on macOS, `%LOCALAPPDATA%\gloss\…` on
Windows), owner-only. Nothing is written inside the repository. `GLOSS_DATA_DIR`
overrides the location.

## Security notes

- Every GitHub request goes through `src/github/client.ts`: only
  `https://api.github.com` is contacted, redirects are refused, and any GraphQL
  document containing a mutation or subscription is rejected before sending. The
  only write, creating an issue for `gloss import`, is one fixed document sent by a
  separate writer that accepts no GraphQL from its callers.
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
- `gloss import` is the one exception: it creates issues, and nothing else, with a
  separate `GLOSS_GITHUB_WRITE_TOKEN` (S15 in SECURITY.md).

See [SECURITY.md](SECURITY.md) for the threat model and the S1–S15 checklist.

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
