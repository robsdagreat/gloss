import { describe, expect, it } from 'vitest';
import { deriveStatus, type IssueState, type LinkedPR } from '../src/status.js';

const today = '2026-12-21';
const on = { delayedEnabled: true, today };
const pr = (state: LinkedPR['state'], isDraft = false): LinkedPR => ({
  number: 1, state, isDraft, mergedAt: state === 'MERGED' ? '2026-12-01T00:00:00Z' : null, url: '',
});
const issue = (over: Partial<IssueState>): IssueState => ({ state: 'OPEN', stateReason: null, prs: [], target: null, ...over });

describe('status rules, first match wins', () => {
  it('1. closed as not planned is Won\'t do', () => {
    expect(deriveStatus(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED' }), on)).toBe('wont_do');
  });
  it('1. closed as duplicate is Won\'t do', () => {
    expect(deriveStatus(issue({ state: 'CLOSED', stateReason: 'DUPLICATE' }), on)).toBe('wont_do');
  });
  it('1 beats 2: not planned wins over a merged PR', () => {
    expect(deriveStatus(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED', prs: [pr('MERGED')] }), on)).toBe('wont_do');
  });
  it('2. closed as completed is Done', () => {
    expect(deriveStatus(issue({ state: 'CLOSED', stateReason: 'COMPLETED' }), on)).toBe('done');
  });
  it('2. an open issue with a merged PR is Done', () => {
    expect(deriveStatus(issue({ prs: [pr('MERGED')] }), on)).toBe('done');
  });
  it('2 beats 3: a merged PR wins over a past target date', () => {
    expect(deriveStatus(issue({ prs: [pr('MERGED')], target: '2026-12-01' }), on)).toBe('done');
  });
  it('3. open with a past target date is Delayed', () => {
    expect(deriveStatus(issue({ target: '2026-12-10', prs: [pr('OPEN')] }), on)).toBe('delayed');
  });
  it('3. a target date of today is not late yet', () => {
    expect(deriveStatus(issue({ target: today }), on)).toBe('pending');
  });
  it('3. Delayed is off without a target date field', () => {
    expect(deriveStatus(issue({ target: '2026-12-10', prs: [pr('OPEN')] }), { delayedEnabled: false, today })).toBe('in_progress');
  });
  it('4. an open PR is In progress', () => {
    expect(deriveStatus(issue({ prs: [pr('OPEN')] }), on)).toBe('in_progress');
  });
  it('4. a draft PR is In progress', () => {
    expect(deriveStatus(issue({ prs: [pr('OPEN', true)] }), on)).toBe('in_progress');
  });
  it('4. a closed, unmerged PR does not count', () => {
    expect(deriveStatus(issue({ prs: [pr('CLOSED')] }), on)).toBe('pending');
  });
  it('5. open with no PR is Pending', () => {
    expect(deriveStatus(issue({}), on)).toBe('pending');
  });
  it('a reopened issue ignores its earlier merged PR', () => {
    expect(deriveStatus(issue({ stateReason: 'REOPENED', prs: [pr('MERGED')] }), on)).toBe('pending');
    expect(deriveStatus(issue({ stateReason: 'REOPENED', prs: [pr('MERGED'), pr('OPEN')] }), on)).toBe('in_progress');
  });
});
