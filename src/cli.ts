#!/usr/bin/env node
import { Command } from 'commander';
import * as p from '@clack/prompts';
import { initCommand } from './commands/init.js';
import { syncCommand } from './commands/sync.js';
import { studioCommand } from './commands/studio.js';
import { explain } from './commands/common.js';

const program = new Command()
  .name('gloss')
  .description('Turn GitHub issues and pull requests into a progress sheet non-technical people can read.')
  .version('0.0.0');

program
  .command('init')
  .description('Set up Gloss for a repository, then run the first sync')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--project <number|none>', 'GitHub Project number, or none')
  .option('--label <name>', 'only issues with this label')
  .option('--milestone <number>', 'only issues in this milestone')
  .option('--target-field <name|none>', 'Project date field used for Delayed')
  .option('--reporter <source>', 'author, manual or label:<prefix>')
  .option('-y, --yes', 'accept defaults for anything not given as a flag')
  .action((opts) => initCommand(opts));

program
  .command('sync')
  .description('Pull issues, linked pull requests and Project fields from GitHub')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .action((opts) => syncCommand(opts));

program
  .command('studio')
  .description('Open Studio in your browser, served locally on 127.0.0.1')
  .option('--repo <owner/name>', 'repository (default: detected from git origin)')
  .option('--no-open', 'print the link without opening a browser')
  .action((opts) => studioCommand(opts));

program.parseAsync().catch((err) => {
  p.log.error(explain(err));
  process.exitCode = 1;
});
