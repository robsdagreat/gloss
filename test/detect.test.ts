import { describe, expect, it } from 'vitest';
import { detectSetup, mergeDetected, stripPrefix } from '../src/detect.js';
import { NOTHING_AVAILABLE } from '../src/store.js';
import { BOARD, boardConfig, column, raw } from './helpers.js';

describe('title tags', () => {
  it('strips bracket, conventional-commit and short-word tags', () => {
    expect(stripPrefix('[UI] Fix login on mobile')).toBe('Fix login on mobile');
    expect(stripPrefix('[S3] Epic: move the billing data')).toBe('Move the billing data');
    expect(stripPrefix('feat(auth): add single sign-on')).toBe('Add single sign-on');
    expect(stripPrefix('refactor: tidy the invoice page')).toBe('Tidy the invoice page');
  });
  it('leaves ordinary titles alone', () => {
    expect(stripPrefix('Login is slow on mobile')).toBe('Login is slow on mobile');
    expect(stripPrefix('Why does 10:30 show as 22:30?')).toBe('Why does 10:30 show as 22:30?');
    expect(stripPrefix('[Draft]')).toBe('[Draft]');
  });
});

describe('detecting a board across repositories', () => {
  // Shaped like an organization board: a 6-column Status field, an empty
  // iteration field, type:/priority:/sprint: labels, and two repositories.
  const issues = [
    ...Array.from({ length: 8 }, (_, i) => raw({ number: i + 1, repo: 'acme/api', title: `[S${i}] Task ${i}`, labels: ['type:task', 'sprint:2'], board: column(i % 2 ? 'o5' : 'o3') })),
    ...Array.from({ length: 4 }, (_, i) => raw({ number: i + 1, repo: 'acme/web', title: `Screen ${i}`, labels: ['priority:high'], board: column('o6') })),
  ];
  const d = detectSetup({ available: BOARD, issues, skipped: { pullRequests: 2, drafts: 1, hidden: 0 } });

  it("uses the board's Status columns, not the Size field", () => {
    expect(d.status.source.value).toEqual({ kind: 'board', fieldId: 'S_1', fieldName: 'Status' });
    expect(d.status.list.map((s) => s.label)).toContain('Blocked');
  });
  it('finds no deadline when no field, milestone or iteration is filled in', () => {
    expect(d.deadline.value).toEqual({ kind: 'none' });
    expect(d.deadline.reason).toMatch(/Type them in Studio/);
  });
  it('does not mistake type:/priority: labels for reporters', () => {
    expect(d.reporter.value).toEqual({ kind: 'manual' });
  });
  it('strips tags when many titles have one', () => {
    expect(d.stripTitlePrefix.value).toBe(true);
  });
  it('explains the repositories and what was left out', () => {
    expect(d.tips.join('\n')).toMatch(/covers 2 repositories: acme\/api \(8\), acme\/web \(4\)/);
    expect(d.tips.join('\n')).toMatch(/Left out: 2 pull requests, 1 draft item/);
  });
});

describe('detecting a single repository', () => {
  it('reads reporters from client: labels and deadlines from milestones', () => {
    const issues = [
      raw({ number: 1, labels: ['bug', 'client:Acme Ltd'], milestone: { title: 'v1', dueOn: '2027-01-31' } }),
      raw({ number: 2, labels: ['client:Beta Co'] }),
      raw({ number: 3, labels: ['feedback'] }),
    ];
    const d = detectSetup({ available: NOTHING_AVAILABLE, issues });
    expect(d.reporter.value).toEqual({ kind: 'label', prefix: 'client:' });
    expect(d.deadline.value).toEqual({ kind: 'milestone' });
    expect(d.status.source.value).toEqual({ kind: 'rules' });
    expect(d.stripTitlePrefix.value).toBe(false);
  });
  it('prefers a filled-in date field over an empty one', () => {
    const available = { ...NOTHING_AVAILABLE, dateFields: [{ id: 'D_1', name: 'Start' }, { id: 'D_2', name: 'Due' }] };
    const issues = [raw({ number: 1, board: { dates: { D_1: '2027-01-01' }, iterations: {}, selects: {} } })];
    expect(detectSetup({ available, issues }).deadline.value).toEqual({ kind: 'field', id: 'D_1', name: 'Start' });
    expect(detectSetup({ available, issues: [raw({ number: 1 })] }).deadline.value).toEqual({ kind: 'field', id: 'D_2', name: 'Due' });
  });
});

describe('overrides survive re-detection', () => {
  it("keeps the user's choices and takes fresh detection for the rest", () => {
    const config = boardConfig({
      deadline: { value: { kind: 'milestone' }, origin: 'user', reason: 'Set in Studio.' },
      status: {
        ...boardConfig().status,
        list: boardConfig().status.list.map((s) => s.id === 'opt:o6' ? { ...s, label: 'Waiting on client', origin: 'user' as const } : s),
      },
    });
    const fresh = detectSetup({ available: BOARD, issues: [raw({ number: 1, labels: ['client:Acme'], board: column('o1') })] });
    const next = mergeDetected(config, fresh);
    expect(next.deadline.value).toEqual({ kind: 'milestone' });
    expect(next.reporter.value).toEqual({ kind: 'label', prefix: 'client:' });
    expect(next.status.list.find((s) => s.id === 'opt:o6')!.label).toBe('Waiting on client');
    expect(next.detected).toBe(fresh);
  });
});
