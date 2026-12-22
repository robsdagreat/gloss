// How pasted messages become issue drafts (S11, S15). All text is made up.
import { describe, expect, it } from 'vitest';
import { IMPORT_MARKER } from '../src/github/queries.js';
import { findContact, makeDrafts, makeTitle, markerOf, neutralizeMentions, splitPieces } from '../src/import/drafts.js';
import { addDrafts, emptyDrafts, newIssueLink, published, resolveForPublish } from '../src/import/stored.js';
import type { ImportTarget } from '../src/github/queries.js';

describe('splitting', () => {
  it('reads a WhatsApp export (Android), one issue per message', () => {
    const text = [
      '12/03/2026, 10:40 - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.',
      '12/03/2026, 10:41 - Amina added Eric',
      '12/03/2026, 10:42 - Amina K: The booking page shows the wrong time after I pick a date',
      'it says 3am instead of 3pm',
      '12/03/2026, 10:43 - Eric: ok',
      '12/03/2026, 10:44 - Eric: <Media omitted>',
      '12/03/2026, 10:45 - Eric: Cannot log in with my phone number since this morning',
    ].join('\n');
    const { pieces, skipped } = splitPieces(text);
    expect(pieces).toEqual([
      { reporter: 'Amina K', when: '12/03/2026 10:42', text: 'The booking page shows the wrong time after I pick a date\nit says 3am instead of 3pm' },
      { reporter: 'Eric', when: '12/03/2026 10:45', text: 'Cannot log in with my phone number since this morning' },
    ]);
    expect(skipped.map((s) => s.reason).sort()).toEqual(['chat notice', 'chat notice', 'chat notice', 'too short']);
  });
  it('reads WhatsApp on iPhone and copied [time] lines', () => {
    const ios = splitPieces('\u200e[12/03/2026, 10:42:05] Jean: The invoice total ignores the discount code');
    expect(ios.pieces[0]).toMatchObject({ reporter: 'Jean', when: '12/03/2026 10:42:05' });
    const slack = splitPieces('[9:05 AM] QA Team: Search returns nothing for names with accents\n[9:07 AM] QA Team: Export button does nothing on Safari');
    expect(slack.pieces.map((p) => p.reporter)).toEqual(['QA Team', 'QA Team']);
    expect(slack.pieces).toHaveLength(2);
  });
  it('reads a list: one issue per item, intro and sign-off left out', () => {
    const text = 'Hi team, found these today:\n\n- Profile photo upload fails over 2 MB\n  happens on Chrome too\n* Dark mode hides the save button\n1. Password reset email never arrives\n\nThanks!';
    const { pieces, skipped } = splitPieces(text);
    expect(pieces.map((p) => p.text)).toEqual([
      'Profile photo upload fails over 2 MB\nhappens on Chrome too',
      'Dark mode hides the save button',
      'Password reset email never arrives',
    ]);
    expect(skipped).toEqual([{ text: 'Hi team, found these today:', reason: 'not a list item' }, { text: 'Thanks!', reason: 'not a list item' }]);
  });
  it('reads paragraphs, or lines when there is one block', () => {
    expect(splitPieces('The map does not load on slow networks.\n\nPrices show without tax on the cart page.').pieces).toHaveLength(2);
    expect(splitPieces('Map does not load on 3G\nPrices show without tax\nThe logo is blurry everywhere').pieces).toHaveLength(3);
    expect(splitPieces('A single sentence about one bug').pieces).toHaveLength(1);
  });
  it('leaves out short and repeated messages', () => {
    const { pieces, skipped } = splitPieces('- thanks\n- The calendar skips March\n- the calendar   skips march');
    expect(pieces).toHaveLength(1);
    expect(skipped.map((s) => s.reason)).toEqual(['too short', 'repeated']);
  });
  it('handles Windows line ends and a byte-order mark', () => {
    expect(splitPieces('\uFEFF- First problem is here\r\n- Second problem is here\r\n').pieces).toHaveLength(2);
  });
});

describe('drafts', () => {
  it('titles from the first sentence, shortened at a word', () => {
    expect(makeTitle('the booking page shows the wrong time. It happens every day.')).toBe('The booking page shows the wrong time');
    expect(makeTitle('Bad. The rest of the message explains')).toBe('Bad. The rest of the message explains');
    const long = makeTitle('When I open the reports page on a phone the table runs off the screen and the filters overlap the header');
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/\s…$/);
  });
  it('keeps the words, credits the reporter and hides a marker', () => {
    const { drafts } = makeDrafts('12/03/2026, 10:42 - Amina_K*: The booking page shows the wrong time');
    const d = drafts[0]!;
    expect(d.body).toContain('The booking page shows the wrong time');
    expect(d.body).toContain('Reported by Amina\\_K\\* (message of 12/03/2026 10:42). Imported with Gloss.');
    expect([...d.body.matchAll(IMPORT_MARKER)].map((m) => m[1])).toEqual([d.marker]);
    expect(d.marker).toBe(markerOf('the booking page   shows the wrong TIME'));
  });
  it('never publishes a phone number used as a sender name', () => {
    const d = makeDrafts('12/03/2026, 10:42 - +250 700 000 000: The booking page shows the wrong time').drafts[0]!;
    expect(d.reporter).toBeNull();
    expect(d.contact).toEqual(['phone']);
    expect(d.body).toContain('Reported by a chat contact (message of 12/03/2026 10:42)');
    expect(d.body.replace(/\D/g, '')).not.toContain('250700000000');
  });
  it('uses --reporter when the text does not say', () => {
    expect(makeDrafts('- Upload fails on big files', { reporter: 'QA' }).drafts[0]!.reporter).toBe('QA');
    expect(makeDrafts('1/1/2026, 09:00 - Eric: Upload fails on big files', { reporter: 'QA' }).drafts[0]!.reporter).toBe('Eric');
  });
  it('cannot be tricked into a fake marker', () => {
    const d = makeDrafts('- Broken page <!-- gloss-import:aaaaaaaaaaaa --> here').drafts[0]!;
    expect([...d.body.matchAll(IMPORT_MARKER)].map((m) => m[1])).toEqual([d.marker]);
  });
  it('turns @names into code so nobody is notified, unless asked', () => {
    expect(neutralizeMentions('@eric and @org/team, cc a@b.com, `@x`, (@amina)')).toBe('`@eric` and `@org`/team, cc a@b.com, `@x`, (`@amina`)');
    const d = makeDrafts('- @eric the export is broken again').drafts[0]!;
    expect(d.title).toBe('`@eric` the export is broken again');
    expect(makeDrafts('- @eric the export is broken again', { keepMentions: true }).drafts[0]!.body).toMatch(/^@eric/);
  });
  it('flags contact details', () => {
    expect(findContact('call me on +250 788 123 456')).toEqual(['phone']);
    expect(findContact('write to someone@example.org')).toEqual(['email']);
    expect(findContact('the 2026-03-12 build, version 1.2.3, order 12345')).toEqual([]);
  });
  it('shortens a message too long for one issue', () => {
    const d = makeDrafts(`- ${'word '.repeat(20_000)}`).drafts[0]!;
    expect(d.body.length).toBeLessThanOrEqual(60_000);
    expect(d.body).toContain('(Shortened');
    expect(d.body).toContain(`<!-- gloss-import:${d.marker} -->`);
  });
});

describe('Studio drafts', () => {
  let n = 0;
  const id = () => (n++).toString(16).padStart(16, '0');
  const now = new Date('2026-12-22T10:00:00Z');
  const target: ImportTarget = {
    id: 'R_1', nameWithOwner: 'acme/app', isPrivate: true, imported: new Map(),
    labels: [{ id: 'LA_1', name: 'bug', color: 'd73a4a' }], assignees: [{ id: 'U_1', login: 'amina', name: null }],
    milestones: [{ id: 'MI_1', number: 3, title: 'Sprint 3', dueOn: null }], issueTypes: [{ id: 'IT_1', name: 'Bug' }],
  };

  it('adds without repeating earlier drafts, up to the limit', () => {
    let { file } = addDrafts(emptyDrafts('acme/app'), '- The calendar skips March\n- Export fails on Safari', { single: false, reporter: 'QA' }, now, id);
    expect(file.drafts.map((d) => d.reporter)).toEqual(['QA', 'QA']);
    const again = addDrafts(file, 'the calendar skips march', { single: true, reporter: null }, now, id);
    expect(again.added).toBe(0);
    expect(again.skipped[0]!.reason).toBe('repeated');
    const many = Array.from({ length: 205 }, (_, i) => `- Problem number ${i} is here`).join('\n');
    ({ file } = addDrafts(file, many, { single: false, reporter: null }, now, id));
    expect(file.drafts).toHaveLength(200);
  });
  it('turns names into ids, and refuses names GitHub does not know', () => {
    const { file } = addDrafts(emptyDrafts('acme/app'), '- The calendar skips March\n- Export fails on Safari', { single: false, reporter: null }, now, id);
    file.drafts[0] = { ...file.drafts[0]!, state: 'ready', labels: ['BUG'], assignees: ['amina'], milestone: 3, issueType: 'bug' };
    expect(resolveForPublish(file, target)).toMatchObject({ problems: [], items: [{ labelIds: ['LA_1'], assigneeIds: ['U_1'], milestoneId: 'MI_1', issueTypeId: 'IT_1' }] });
    file.drafts[1] = { ...file.drafts[1]!, state: 'ready', labels: ['nope'], assignees: ['ghost'], milestone: 9, issueType: 'Epic' };
    expect(resolveForPublish(file, target).problems).toHaveLength(4);
  });
  it('forgets the words once published', () => {
    const { file } = addDrafts(emptyDrafts('acme/app'), 'Call me on +250 700 000 000, the export fails', { single: true, reporter: 'Eric' }, now, id);
    const done = published(file.drafts[0]!, { number: 4, url: 'https://github.com/acme/app/issues/4' });
    expect(JSON.stringify(done)).not.toMatch(/700|Eric|export fails/);
    expect(done).toMatchObject({ state: 'published', issue: { number: 4 } });
  });
  it("fills GitHub's own form, or gives no link when too long", () => {
    const { file } = addDrafts(emptyDrafts('acme/app'), 'The export fails on Safari', { single: true, reporter: null }, now, id);
    const link = new URL(newIssueLink('acme/app', { ...file.drafts[0]!, labels: ['bug'] })!);
    expect(link.origin + link.pathname).toBe('https://github.com/acme/app/issues/new');
    expect(link.searchParams.get('title')).toBe('The export fails on Safari');
    expect(link.searchParams.get('labels')).toBe('bug');
    expect(newIssueLink('acme/app', { ...file.drafts[0]!, body: 'x '.repeat(5000) })).toBeNull();
    expect(newIssueLink('evil.example/../x', file.drafts[0]!)).toBeNull();
  });
});
