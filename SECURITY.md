# Security

Gloss runs on your machine, reads from GitHub and serves a page to your own
browser. One command, `gloss import`, also creates issues, with its own token. This file says what it protects against, what it doesn't, and how each
rule is checked.

## Reporting a problem

Please report vulnerabilities privately through GitHub: **Security → Report a
vulnerability** on this repository. Don't open a public issue for them.

## What Gloss protects against

- **Other websites in your browser** reaching Studio's local server: reading your
  data, changing it, or triggering a sync (cross-site requests, DNS rebinding).
- **Text from GitHub** (titles, labels, names: anyone who can open an issue
  writes these) turning into code: script in Studio or the HTML report, or a
  formula in a spreadsheet.
- **Gloss itself** writing to GitHub beyond creating the issues you approve in
  `gloss import`, or contacting anything except the GitHub API.
- **Imported messages** notifying people (`@names`) or putting contact details on a
  public repository without you seeing it first.
- **The supply chain**: packages that run code on install, or a release that
  wasn't built from this repository.

## What it doesn't protect against

- **Programs running as your user.** They can read Gloss's data folder, your
  `gh` login and your browser profile. That's true of every local tool; Gloss's
  files are owner-only (`0700`/`0600`) so other *users* on the machine can't.
- **Other users on the same machine reaching `127.0.0.1`.** The loopback port
  is reachable by them; the session cookie is what keeps them out. The link
  printed in your terminal works once, so a link seen later (in a process list
  or browser history) is useless.
- **Your GitHub tokens' own power.** Gloss's code limits what it sends, but a
  stolen token can do whatever GitHub lets it. Use a fine-grained read-only token
  for reading (S5) and a fine-grained token with only Issues write, on only the
  repositories you import into, for `gloss import` (S15). GitHub has no
  "create only" permission: that token could also edit or close issues if stolen.
- **Issues once created.** Gloss cannot delete them (only repository admins can),
  and GitHub sends notifications at once. The preview and the yes are the guard.

## Checklist

Each rule from the project plan, and what proves it. Tests run with `npm test`;
`npm run release:check` runs everything below that is automated.

| Rule | How it's met | Proof |
|---|---|---|
| **S1** Bind to 127.0.0.1, random port | `server.listen(0, '127.0.0.1')` | `test/server.test.ts` "S1: loopback only" |
| **S2** Per-session token, then an HttpOnly, SameSite=Strict cookie | 256-bit random secret, compared in constant time. The terminal link carries a separate one-time token that is spent on first use; the cookie secret never appears in a URL | `server.test.ts` "S2" (incl. "spends a link on first use", "never accepts the cookie secret as a link") |
| **S3** Host and Origin checked on every request | Exact match on `127.0.0.1:<port>`, else 421/403; `Sec-Fetch-Site` checked too | `server.test.ts` "S3" |
| **S4** No CORS; state changes are POSTs that need the token | No CORS headers anywhere, `OPTIONS` → 405; every change (`/api/items`, `/api/override`, `/api/setup`, `/api/sync`, `/api/drafts/add`, `/api/drafts/update`, `/api/drafts/remove`, `/api/drafts/target`) needs POST + cookie + Origin + `X-Gloss` + JSON | `server.test.ts` "S4", run against every mutating route |
| **S5** Read-only (except S15) | Every read goes through the read client, which parses each document and refuses any mutation or subscription before sending. On start, a classic token with more than read scopes gets a warning. Hard guarantee: a fine-grained token with Issues, Pull requests and Metadata read, plus Projects read, in `GLOSS_GITHUB_TOKEN` | `test/client.test.ts` "read-only guard (S5)", "scope check (S5)" |
| **S6** Token never on disk or in logs | Read at runtime from `GLOSS_GITHUB_TOKEN` or `gh auth token` (the write token for `gloss import` only from `GLOSS_GITHUB_WRITE_TOKEN`, never `gh`); held in memory only; scrubbed from every error message | `client.test.ts` "token never leaks (S6)", `git-token.test.ts` "resolveToken (S6)" |
| **S7** Google credentials in the OS keychain | Not applicable: Gloss has no Google integration | — |
| **S8** Few, pinned dependencies, committed lockfile | 5 runtime dependencies, exact versions (`save-exact`), `package-lock.json` committed; `npm audit --omit=dev` clean | `test/supply-chain.test.ts` "S8"; CI `npm audit` and dependency review |
| **S9** No install scripts, telemetry or auto-update | No install hooks in `package.json`; no runtime dependency has one; `ignore-scripts=true`; no telemetry or update checks in code | `supply-chain.test.ts` "S9" |
| **S10** npm provenance, 2FA, audit and dependency review in CI | `.github/workflows/release.yml` publishes through npm trusted publishing (OIDC, provenance automatic, no stored token); `ci.yml` runs audit and dependency review. Actions pinned to commit SHAs, read-only job token | Workflows in `.github/`; **2FA and the trusted publisher are account settings, see below** |
| **S11** GitHub text is untrusted | Rendered only as text (Preact escapes); no `innerHTML`, `eval` or similar anywhere; every request body is parsed strictly (known fields only, length limits, real dates, status and field ids that exist on this sheet) | `supply-chain.test.ts` "S11"; `server.test.ts` "API" |
| **S12** Formula injection in .xlsx and CSV | Cells starting with `=`, `+`, `-`, `@`, tab or CR are escaped: a `'` prefix in CSV, a `quotePrefix` text cell in .xlsx, which never contains a formula. Header cells too, since teams name their own columns | `test/export.test.ts` "CSV (S12)", "xlsx (S12)"; checked by hand in LibreOffice |
| **S13** HTML report escaped, strict CSP | Every value escaped, including team-chosen status and column names; CSS classes come from a fixed list; no script, links or external resources; CSP allows only the report's own hashed style block and embedded fonts. The export style (Preview page) is checked strictly before it reaches the CSS: a `#rrggbb` accent, a font and paper from fixed lists, and one-line, escaped title and intro; a hand-edited config that fails the checks falls back to the default look. Served from Studio with `sandbox`; the Preview page frames it from a sandboxed frame, and only Studio may frame it | `export.test.ts` "HTML report (S13)" |
| **S14** Network only to the GitHub API, enforced in one place | `src/github/client.ts` is the only code that makes requests, allows only `https://api.github.com`, refuses redirects | `client.test.ts` "network allowlist (S14)"; `supply-chain.test.ts` "S14" scans all code |
| **S15** The one write: `gloss import` creates issues, nothing else | The issue writer in `src/github/client.ts` takes no GraphQL from its caller: it sends one fixed `createIssue` document (checked to be exactly that, aliases and fragments included) to the one repository it was made for, with checked title, body, labels, assignees, milestone, issue type and parent issue (sub-issues: the parent's id is read with the read token, and an issue number that doesn't exist stops the run before anything is created) and, only when asked (`--board` or Studio's switch), the sheet's own Project board: a fixed read-only `GlossBoardAccess` query first checks that the write token may add to it, and nothing is created if not. Its token comes only from `GLOSS_GITHUB_WRITE_TOKEN`, never the `gh` login, and is loaded by `gloss import` alone. Before creating: a preview, `@names` turned into code, contact details flagged (and left unticked, or left out with `--yes`, on public repositories), at most 25 per run (`--max`, up to 100), a second between creates, earlier imports detected by a hidden marker (among the repository's 100 most recent issues), phone numbers used as chat names never published, and a yes typed in the terminal (or `--yes`). Studio never creates issues: its Import page only keeps drafts in the sheet's owner-only folder (`drafts.json`), strictly validated, and `gloss import --drafts` publishes them through the same preview and yes. A published draft keeps only its title (dropped too if it holds contact details) and link | `client.test.ts` "the one write (S15)"; `supply-chain.test.ts` "S15" (only the import command reaches the writer; Studio cannot); `test/import.test.ts` |

## Release (maintainer)

The npm package is `glossly`.

First release (once, by hand, because npm's trusted-publisher settings live on
the package's page, which only exists after a first publish):

1. 2FA on the npm account (done).
2. `npm run release:pack`, check the tarball, then `npm publish` from a clean
   checkout of the tagged commit. npm asks for the 2FA code. This version has no
   provenance: provenance can only be generated in CI.

Every release after that:

1. On npmjs.com, package `glossly` → Settings → Trusted publishing: GitHub
   Actions, repository `robsdagreat/gloss`, workflow `release.yml`, environment
   `npm`. Allow `npm publish`. Use it within 2 days or it expires.
2. Package settings → Publishing access: "Require two-factor authentication and
   disallow tokens".
3. Turn on private vulnerability reporting in the repository settings.
4. Bump the version, tag `vX.Y.Z`, push the tag. The workflow refuses a tag that
   doesn't match `package.json`, and publishes with provenance.
