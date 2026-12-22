// Issue ranges for a day's report: what people type, and what it selects.
import { describe, expect, it } from 'vitest';
import { describeRanges, inRanges, parseIssueRanges, rangeSlug } from '../src/ranges.js';

const ONE = ['acme/app'];
const TWO = ['acme/api', 'acme/web'];
const ok = (text: string, repos = ONE) => {
  const r = parseIssueRanges(text, repos);
  if (!r.ok) throw new Error(r.error);
  return r.ranges;
};

describe('parsing', () => {
  it('reads ranges, single numbers and lists, however they are typed', () => {
    expect(ok('23-30')).toEqual([{ repo: null, from: 23, to: 30 }]);
    expect(ok(' #23 – #30 , 35;40..41 ')).toEqual([
      { repo: null, from: 23, to: 30 }, { repo: null, from: 35, to: 35 }, { repo: null, from: 40, to: 41 },
    ]);
    expect(ok('23 - 30 35')).toHaveLength(2);
  });
  it('picks one repository by name or owner/name', () => {
    expect(ok('api#23-30, web#4', TWO)).toEqual([{ repo: 'acme/api', from: 23, to: 30 }, { repo: 'acme/web', from: 4, to: 4 }]);
    expect(ok('ACME/WEB#4', TWO)[0]!.repo).toBe('acme/web');
  });
  it('explains what is wrong', () => {
    const err = (text: string, repos = ONE) => { const r = parseIssueRanges(text, repos); return r.ok ? null : r.error; };
    expect(err('')).toMatch(/Type issue numbers/);
    expect(err('30-23')).toMatch(/backwards; write 23-30/);
    expect(err('abc')).toMatch(/"abc" is not an issue number/);
    expect(err('0')).toMatch(/start at 1/);
    expect(err('mobile#3', TWO)).toMatch(/not a repository on this sheet \(api, web\)/);
    expect(err('app#3', ['a/app', 'b/app'])).toMatch(/owner\/name#/);
    expect(err('1,'.repeat(60))).toMatch(/At most 50/);
    expect(err('1'.repeat(300))).toMatch(/too long/);
  });
});

describe('selecting and naming', () => {
  it('matches the repository and the numbers', () => {
    const r = ok('api#23-30, 5', TWO);
    expect(inRanges({ repo: 'acme/api', number: 30 }, r)).toBe(true);
    expect(inRanges({ repo: 'acme/web', number: 23 }, r)).toBe(false);
    expect(inRanges({ repo: 'acme/web', number: 5 }, r)).toBe(true);
    expect(inRanges({ repo: 'acme/api', number: 31 }, r)).toBe(false);
  });
  it('describes and slugs them', () => {
    expect(describeRanges(ok('23-30, 35'))).toBe('Issues 23–30, 35');
    expect(describeRanges(ok('api#23-30, web#4, 9', TWO))).toBe('Issues 9 · api 23–30 · web 4');
    expect(rangeSlug(ok('23-30, 35'))).toBe('issues-23-30_35');
    expect(rangeSlug(ok('api#1-2', TWO))).toBe('issues-api-1-2');
  });
});
