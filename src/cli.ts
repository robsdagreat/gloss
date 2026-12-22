#!/usr/bin/env node
import { Command } from 'commander';
import * as p from '@clack/prompts';
import { initCommand } from './commands/init.js';
import { syncCommand } from './commands/sync.js';
import { studioCommand } from './commands/studio.js';
import { exportCommand } from './commands/export.js';
import { importCommand } from './commands/import.js';
import { explain } from './commands/common.js';
import { createRequire } from 'node:module';

// dist/cli/cli.js → ../../package.json, in the repo and in an installed package.
const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };

const program = new Command()
  .name('gloss')
  .description('Turn GitHub issues and pull requests into a progress sheet non-technical people can read.')
  .version(version);

program
  .command('init')
  .description('Set up Gloss for a repository or a Project board, then run the first sync')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--project <number|link|none>', 'a Project linked to the repo (number), or any board by link or owner/number')
  .option('--sheet <board|repo>', 'when the board spans several repositories: all of it, or this repo only')
  .option('--label <name>', 'only issues with this label (repository sheets)')
  .option('--milestone <number>', 'only issues in this milestone (repository sheets)')
  .option('--deadline <source>', 'a Project date field name, milestone, iteration[:name] or none')
  .option('--statuses <board|rules>', "the board's Status columns, or Gloss's own rules")
  .option('--reporter <source>', 'author, manual or label:<prefix>')
  .option('-y, --yes', 'accept what Gloss detects for anything not given as a flag')
  .action((opts) => initCommand(opts));

program
  .command('sync')
  .description('Pull issues, linked pull requests and Project fields from GitHub')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--project <link|owner/number>', 'a Project board sheet')
  .action((opts) => syncCommand(opts));

program
  .command('studio')
  .description('Open Studio in your browser, served locally on 127.0.0.1')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--project <link|owner/number>', 'a Project board sheet')
  .option('--no-open', 'print the link without opening a browser')
  .action((opts) => studioCommand(opts));

program
  .command('export')
  .description('Write a spreadsheet, CSV or one-file HTML report from the last sync')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--project <link|owner/number>', 'a Project board sheet')
  .option('--format <xlsx|csv|html>', 'file type', 'html')
  .option('--out <path>', 'output file (default: ~/Downloads/<name>-progress-<date>.<ext>)')
  .option('--issues <ranges>', 'only these issues, e.g. 23-30, or 23-30,35; on a board with several repos backend#23-30')
  .action((opts) => exportCommand(opts));

program
  .command('import [file]')
  .description('Turn pasted messages from reporters or testers into GitHub issues (the only command that writes)')
  .option('--repo <owner/name>', 'repository to create the issues in (default: detected from git origin)')
  .option('--project <link|owner/number>', "pick the repository from a Project board sheet's repositories")
  .option('--label <name>', 'add an existing label to every issue (repeatable)', (v: string, all: string[] = []) => [...all, v])
  .option('--reporter <name>', 'who reported these, when the text does not say')
  .option('--under <number>', 'make them sub-issues of this existing issue (an epic)')
  .option('--board', "also put them on the sheet's Project board (the write token needs Projects write)")
  .option('--keep-mentions', 'leave @names live, so GitHub notifies those people')
  .option('--max <n>', 'create at most this many issues (default 25, at most 100)')
  .option('--drafts', "publish the drafts marked Ready in Studio's Import page")
  .option('--dry-run', 'preview the issues; needs no write token')
  .option('-y, --yes', 'create without questions (leaves out messages with contact details on public repos)')
  .addHelpText('after', `
Reads the messages from [file], from a pipe, or from your $EDITOR when neither is given.
With --drafts, publishes what you prepared in Studio (Import page) instead.
Splits chat exports (WhatsApp, Slack, Teams copies) per message, lists per item and
other text per paragraph. Creates issues only with GLOSS_GITHUB_WRITE_TOKEN: a
fine-grained token with Issues "Read and write" on the chosen repositories alone.`)
  .action((file, opts) => importCommand(file, opts));

program.parseAsync().catch((err) => {
  p.log.error(explain(err));
  process.exitCode = 1;
});
