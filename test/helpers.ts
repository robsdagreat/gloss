// Shared builders for tests. Titles and names are made up; the shapes follow
// real boards (a Status single-select, label prefixes, bracket title tags).
import { RULE_STATUSES, boardStatuses } from '../src/status.js';
import { DEFAULT_COLUMNS, NOTHING_AVAILABLE, type Available, type Config } from '../src/store.js';
import type { RawIssue } from '../src/github/queries.js';

export const detected = <T>(value: T) => ({ value, origin: 'detected' as const, reason: '' });

export function repoConfig(over: Partial<Config> = {}): Config {
  return {
    version: 2,
    sheet: { kind: 'repo', repo: { owner: 'acme', name: 'booking-app', id: 'R_1' } },
    project: { id: 'PVT_main', number: 4, title: 'Booking', owner: 'acme', url: 'https://github.com/orgs/acme/projects/4' },
    scope: { kind: 'all' },
    deadline: detected({ kind: 'field', id: 'F_1', name: 'Target' }),
    status: { source: detected({ kind: 'rules' }), list: RULE_STATUSES },
    reporter: detected({ kind: 'label', prefix: 'reporter:' }),
    stripTitlePrefix: detected(false),
    columns: { ...DEFAULT_COLUMNS },
    newIssueReporter: '',
    available: NOTHING_AVAILABLE,
    repos: ['acme/booking-app'],
    detected: null,
    ...over,
  };
}

/** A board like a real team's: Backlog, Ready, In progress, In review, Done, Blocked. */
export const BOARD: Available = {
  dateFields: [],
  iterationFields: [{ id: 'IT_1', name: 'Iteration' }],
  statusFields: [
    {
      id: 'S_1',
      name: 'Status',
      options: [
        { id: 'o1', name: 'Backlog' }, { id: 'o2', name: 'Ready' }, { id: 'o3', name: 'In progress' },
        { id: 'o4', name: 'In review' }, { id: 'o5', name: 'Done' }, { id: 'o6', name: 'Blocked' },
      ],
    },
    { id: 'S_2', name: 'Size', options: [{ id: 'x1', name: 'S' }, { id: 'x2', name: 'L' }] },
  ],
};

export function boardConfig(over: Partial<Config> = {}): Config {
  return repoConfig({
    sheet: { kind: 'project', owner: 'acme', number: 40 },
    project: { id: 'PVT_board', number: 40, title: 'Platform', owner: 'acme', url: 'https://github.com/orgs/acme/projects/40' },
    deadline: detected({ kind: 'none' }),
    status: { source: detected({ kind: 'board', fieldId: 'S_1', fieldName: 'Status' }), list: boardStatuses(BOARD.statusFields[0]!.options) },
    reporter: detected({ kind: 'manual' }),
    available: BOARD,
    repos: ['acme/api', 'acme/web'],
    ...over,
  });
}

export function raw(over: Partial<RawIssue> & Pick<RawIssue, 'number'>): RawIssue {
  return {
    id: `I_${over.number}`,
    repo: 'acme/api',
    title: `Issue ${over.number}`,
    body: '',
    state: 'OPEN',
    stateReason: null,
    url: `https://github.com/${over.repo ?? 'acme/api'}/issues/${over.number}`,
    createdAt: '2026-11-01T00:00:00Z',
    closedAt: null,
    author: 'dev',
    labels: [],
    assignees: [],
    milestone: null,
    prs: [],
    board: null,
    ...over,
  };
}

export const column = (optionId: string) => ({ dates: {}, iterations: {}, selects: { S_1: optionId } });
