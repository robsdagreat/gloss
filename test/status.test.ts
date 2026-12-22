import { describe, expect, it } from 'vitest';
import {
  boardStatuses, deriveStatus, guessKind, RULE_STATUSES, type IssueState, type LinkedPR, type StatusSource,
} from '../src/status.js';
import { BOARD } from './helpers.js';

const today = '2026-12-21';
const rules: StatusSource = { kind: 'rules' };
const pr = (state: LinkedPR['state'], isDraft = false): LinkedPR => ({
  number: 1, state, isDraft, mergedAt: state === 'MERGED' ? '2026-12-01T00:00:00Z' : null, url: '',
});
const issue = (over: Partial<IssueState>): IssueState => ({ state: 'OPEN', stateReason: null, prs: [], boardOption: null, ...over });
const r = (i: IssueState, deadline: string | null = null) => deriveStatus(i, deadline, RULE_STATUSES, rules, today);

describe('status rules (no board), first match wins', () => {
  it("1. closed as not planned or duplicate is Won't do", () => {
    expect(r(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED' }))).toBe('wont_do');
    expect(r(issue({ state: 'CLOSED', stateReason: 'DUPLICATE' }))).toBe('wont_do');
  });
  it('1 beats 2: not planned wins over a merged PR', () => {
    expect(r(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED', prs: [pr('MERGED')] }))).toBe('wont_do');
  });
  it('2. closed, or a merged PR, is Done', () => {
    expect(r(issue({ state: 'CLOSED', stateReason: 'COMPLETED' }))).toBe('done');
    expect(r(issue({ prs: [pr('MERGED')] }))).toBe('done');
  });
  it('2 beats 3: a merged PR wins over a past deadline', () => {
    expect(r(issue({ prs: [pr('MERGED')] }), '2026-12-01')).toBe('done');
  });
  it('3. open with a past deadline is Delayed; today is not late yet', () => {
    expect(r(issue({ prs: [pr('OPEN')] }), '2026-12-10')).toBe('delayed');
    expect(r(issue({}), today)).toBe('pending');
  });
  it('4. an open or draft PR is In progress; a closed unmerged one does not count', () => {
    expect(r(issue({ prs: [pr('OPEN')] }))).toBe('in_progress');
    expect(r(issue({ prs: [pr('OPEN', true)] }))).toBe('in_progress');
    expect(r(issue({ prs: [pr('CLOSED')] }))).toBe('pending');
  });
  it('a reopened issue ignores its earlier merged PR', () => {
    expect(r(issue({ stateReason: 'REOPENED', prs: [pr('MERGED')] }))).toBe('pending');
    expect(r(issue({ stateReason: 'REOPENED', prs: [pr('MERGED'), pr('OPEN')] }))).toBe('in_progress');
  });
});

describe('board statuses', () => {
  const list = boardStatuses(BOARD.statusFields[0]!.options);
  const board: StatusSource = { kind: 'board', fieldId: 'S_1', fieldName: 'Status' };
  const b = (i: IssueState, deadline: string | null = null) => deriveStatus(i, deadline, list, board, today);

  it("guesses what each column means from its name", () => {
    expect(list.map((s) => [s.label, s.kind])).toEqual([
      ['Backlog', 'waiting'], ['Ready', 'waiting'], ['In progress', 'active'], ['In review', 'active'],
      ['Done', 'done'], ['Blocked', 'attention'], ['Delayed', 'attention'], ["Won't do", 'dropped'],
    ]);
    expect(guessKind("Won't fix")).toBe('dropped');
    expect(guessKind('Shipped')).toBe('done');
    expect(guessKind('On hold')).toBe('attention');
    expect(guessKind('QA')).toBe('active');
    expect(guessKind('Triage')).toBe('waiting');
  });
  it("uses the card's column for open issues", () => {
    expect(b(issue({ boardOption: 'o4' }))).toBe('opt:o4');
    expect(b(issue({ boardOption: 'o6' }))).toBe('opt:o6');
  });
  it('a closed issue is done whatever column its card is in', () => {
    expect(b(issue({ state: 'CLOSED', boardOption: 'o3' }))).toBe('opt:o5');
    expect(b(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED', boardOption: 'o3' }))).toBe('wont_do');
  });
  it('prefers the card\'s own done column when there are several', () => {
    const two = boardStatuses([{ id: 'a', name: 'Done' }, { id: 'b', name: 'Released' }]);
    expect(deriveStatus(issue({ state: 'CLOSED', boardOption: 'b' }), null, two, board, today)).toBe('opt:b');
  });
  it('a card in Done is finished even past its deadline; others become Delayed', () => {
    expect(b(issue({ boardOption: 'o5' }), '2026-12-01')).toBe('opt:o5');
    expect(b(issue({ boardOption: 'o3' }), '2026-12-01')).toBe('delayed');
  });
  it('an issue with no column falls back to the rules', () => {
    expect(b(issue({ prs: [pr('OPEN')] }))).toBe('opt:o3');
    expect(b(issue({}))).toBe('opt:o1');
  });
  it("keeps the user's edits when the board changes", () => {
    const edited = list.map((s) => s.id === 'opt:o6' ? { ...s, label: 'Waiting on client', origin: 'user' as const } : s);
    const next = boardStatuses([...BOARD.statusFields[0]!.options, { id: 'o7', name: 'Released' }], edited);
    expect(next.find((s) => s.id === 'opt:o6')!.label).toBe('Waiting on client');
    expect(next.find((s) => s.id === 'opt:o7')!.kind).toBe('done');
  });
});
