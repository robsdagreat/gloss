// Turns pasted text (a chat export, a list, a few paragraphs) into issue
// drafts. Pure: no network, no files. The text comes from reporters and
// testers, so it is untrusted (S11) and goes out to GitHub (S15): mentions are
// neutralized and contact details are flagged before anything is created.
import { createHash } from 'node:crypto';
import { ISSUE_LIMITS } from '../github/client.js';

export type Piece = { text: string; reporter: string | null; when: string | null };

export type SkipReason = 'too short' | 'chat notice' | 'not a list item' | 'repeated' | 'too many drafts';
export type Skipped = { text: string; reason: SkipReason };

export type Draft = {
  title: string;
  body: string;
  /** The original words, for the preview. */
  text: string;
  reporter: string | null;
  /** Stable id of the words, hidden in the body; finds earlier imports of the same message. */
  marker: string;
  /** Kinds of contact details found in the words. */
  contact: ('email' | 'phone')[];
};

const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap]\.?[Mm]\.?)?`;
const DATE = String.raw`\d{1,2}[./-]\d{1,2}[./-]\d{2,4}`;
// Chat exports: "12/03/2026, 10:42 - Jean: …" (WhatsApp, Android),
// "[12/03/2026, 10:42:05] Jean: …" (WhatsApp, iPhone), "[10:42] Jean: …" (copied from Slack, Teams, Telegram).
const CHAT_PREFIXES = [
  String.raw`(${DATE}),?\s+(${TIME})\s+-\s+`,
  String.raw`\[(${DATE}),?\s+(${TIME})\]\s+`,
  String.raw`\[()(${TIME})\]\s+`,
];
const CHAT = CHAT_PREFIXES.map((pre) => new RegExp(`^${pre}([^:\\n]{1,50}?):\\s(.*)$`));
/** A chat line with a time but no "name:", e.g. "12/03/2026, 10:42 - Jean added Eric". */
const CHAT_EVENT = CHAT_PREFIXES.map((pre) => new RegExp(`^${pre}(?!.*?:\\s)`));
const CHAT_NOTICE = /^(<media omitted>|(image|video|audio|sticker|document|gif) omitted|this message was deleted|you deleted this message|messages and calls are end-to-end encrypted.*|null)$/i;

const BULLET = /^\s*(?:[-*•–]|\d{1,3}[.)])\s+/;
const MIN_WORDS = 3;

/** Splits pasted text into one piece per message, list item or paragraph. */
export function splitPieces(input: string): { pieces: Piece[]; skipped: Skipped[] } {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u200e\u200f\u202a-\u202e]/g, '');
  const lines = text.split('\n');
  const pieces: Piece[] = [];
  const skipped: Skipped[] = [];
  let current: Piece | null = null;
  let loose: string[] = []; // text outside any message or list item
  const flushLoose = () => {
    const t = loose.join('\n').trim();
    if (t) skipped.push({ text: t, reason: 'not a list item' });
    loose = [];
  };

  if (lines.some((l) => CHAT.some((re) => re.test(l)))) {
    for (const line of lines) {
      const m = CHAT.map((re) => re.exec(line)).find(Boolean);
      if (m) {
        current = { reporter: m[3]!.trim(), when: [m[1], m[2]].filter(Boolean).join(' '), text: m[4]! };
        pieces.push(current);
      } else if (CHAT_EVENT.some((re) => re.test(line))) {
        skipped.push({ text: line.trim(), reason: 'chat notice' });
        current = null;
      } else if (current) {
        current.text += `\n${line}`;
      } else {
        loose.push(line);
      }
    }
    flushLoose();
  } else if (lines.some((l) => BULLET.test(l))) {
    let blank = false;
    for (const line of lines) {
      if (BULLET.test(line)) {
        flushLoose();
        current = { reporter: null, when: null, text: line.replace(BULLET, '') };
        pieces.push(current);
        blank = false;
      } else if (!line.trim()) {
        blank = true;
      } else if (current && (!blank || /^\s/.test(line))) {
        current.text += `\n${line.trim()}`; // the item's own lines, or indented after a blank line
      } else {
        current = null;
        loose.push(line);
      }
    }
    flushLoose();
  } else {
    const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const parts = paragraphs.length === 1 ? paragraphs[0]!.split('\n') : paragraphs;
    for (const part of parts) pieces.push({ reporter: null, when: null, text: part });
  }

  const seen = new Set<string>();
  const kept: Piece[] = [];
  for (const piece of pieces) {
    const t = piece.text.trim();
    if (CHAT_NOTICE.test(t)) skipped.push({ text: t, reason: 'chat notice' });
    else if (t.split(/\s+/).filter(Boolean).length < MIN_WORDS) { if (t) skipped.push({ text: t, reason: 'too short' }); }
    else if (seen.has(normalize(t))) skipped.push({ text: t, reason: 'repeated' });
    else {
      seen.add(normalize(t));
      kept.push({ ...piece, text: t });
    }
  }
  return { pieces: kept, skipped };
}

const normalize = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();

export const markerOf = (text: string) => createHash('sha256').update(normalize(text)).digest('hex').slice(0, 12);

/** "@jean" would notify a GitHub user: shown as code, it notifies no one. Emails are left alone. */
export function neutralizeMentions(text: string): string {
  return text.replace(/(^|[^\w`/.@-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![\w@-])/g, '$1`@$2`');
}

/** Markdown-escapes a name we put in our own sentence. */
const escapeName = (name: string) => name.replace(/[\\`*_{}[\]()#+!|<>~@]/g, (c) => `\\${c}`);

export function findContact(text: string): ('email' | 'phone')[] {
  const found: ('email' | 'phone')[] = [];
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) found.push('email');
  const phones = text.match(/(?:\+|\b)\d[\d\s().-]{6,}\d/g) ?? [];
  if (phones.some((p) => p.replace(/\D/g, '').length >= 9 && !/^\d{4}-\d{2}-\d{2}/.test(p.trim()))) found.push('phone');
  return found;
}

const TITLE_MAX = 80;

export function makeTitle(text: string): string {
  const line = text.split('\n').find((l) => l.trim())!.replace(/\s+/g, ' ').trim();
  const sentence = /^(.+?)[.!?](?:\s|$)/.exec(line)?.[1];
  let title = sentence && sentence.length >= 15 ? sentence : line.replace(/[.!?]+$/, '');
  if (title.length > TITLE_MAX) {
    const cut = title.slice(0, TITLE_MAX - 1);
    title = `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : cut.length).replace(/[\s,;:]+$/, '')}…`;
  }
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export type DraftOptions = { keepMentions?: boolean; reporter?: string | null };

/** A draft as people edit it, before Gloss adds its footer and safety changes. */
export type Editable = {
  title: string;
  /** The words of the issue; starts as the message. */
  body: string;
  reporter: string | null;
  when: string | null;
  /** The original message: the marker and the preview come from it. */
  text: string;
  marker: string;
  /** The chat named the sender by a phone number, which is never published. */
  senderHidden: boolean;
  keepMentions: boolean;
};

export function toEditable(piece: Piece, opts: DraftOptions = {}): Editable {
  // Chat exports name unsaved contacts by their phone number: that never goes out.
  const senderHidden = piece.reporter !== null && findContact(piece.reporter).length > 0;
  return {
    title: makeTitle(piece.text),
    body: piece.text,
    reporter: senderHidden ? null : (piece.reporter ?? opts.reporter ?? null),
    when: piece.when,
    text: piece.text,
    marker: markerOf(piece.text),
    senderHidden,
    keepMentions: opts.keepMentions ?? false,
  };
}

const SHORTENED = '\n\n(Shortened: the message was too long for one issue.)';

/** The title and body exactly as GitHub will get them. */
export function finalize(e: Editable): { title: string; body: string } {
  const safe = (t: string) => {
    const noMarkers = t.replace(/<!--/g, '&lt;!--'); // keeps our own marker the only one
    return e.keepMentions ? noMarkers : neutralizeMentions(noMarkers);
  };
  const credit = e.reporter ? escapeName(e.reporter) : e.senderHidden ? 'a chat contact' : null;
  const footer = [
    '---',
    credit ? `Reported by ${credit}${e.when ? ` (message of ${e.when})` : ''}. Imported with Gloss.` : 'Imported with Gloss.',
    '',
    `<!-- gloss-import:${e.marker} -->`,
  ].join('\n');
  const room = ISSUE_LIMITS.body - footer.length - SHORTENED.length - 2; // 2: the blank line before the footer
  let words = safe(e.body.trim());
  if (words.length > room) words = `${words.slice(0, room)}${SHORTENED}`;
  return {
    title: safe(e.title.replace(/\s+/g, ' ').trim()).slice(0, ISSUE_LIMITS.title),
    body: words ? `${words}\n\n${footer}` : footer,
  };
}

/** Contact details anywhere in what would be published. */
export function contactOf(e: Editable): ('email' | 'phone')[] {
  const found = findContact([e.title, e.body, e.reporter ?? ''].join('\n'));
  return [...new Set([...found, ...(e.senderHidden ? (['phone'] as const) : [])])];
}

export function toDraft(piece: Piece, opts: DraftOptions = {}): Draft {
  const e = toEditable(piece, opts);
  return { ...finalize(e), text: e.text, reporter: e.reporter, marker: e.marker, contact: contactOf(e) };
}

export function makeDrafts(text: string, opts: DraftOptions = {}): { drafts: Draft[]; skipped: Skipped[] } {
  const { pieces, skipped } = splitPieces(text);
  return { drafts: pieces.map((p) => toDraft(p, opts)), skipped };
}
