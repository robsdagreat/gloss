// Exit check for milestone 4: injection test strings are neutralized in the
// .xlsx, CSV and HTML exports (S12, S13).
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ApiItem, ApiSnapshot } from '../src/api-types.js';
import { toCsv, csvField } from '../src/export/csv.js';
import { toHtml } from '../src/export/html.js';
import { toXlsx } from '../src/export/xlsx.js';
import { exportColumns, exportTable, exportFilename } from '../src/report-model.js';
import type { StatusDef } from '../src/status.js';

const FORMULAS = [
  '=1+1',
  '=HYPERLINK("http://evil.example","click")',
  "+cmd|'/C calc'!A0",
  '-2+3',
  '@SUM(1,1)',
  '\t=1+1',
  '\r=1+1',
];
const MARKUP = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  '</style><script>alert(1)</script>',
  "' onmouseover='alert(1)",
  '<a href="javascript:alert(1)">x</a>',
];
const PLAIN = ['Café, "quoted", and\nnew line', 'Normal text'];
const ALL = [...FORMULAS, ...MARKUP, ...PLAIN];

const base: Omit<ApiItem, 'number' | 'key' | 'summary' | 'reporter' | 'title' | 'displayTitle'> = {
  repo: 'acme/app', url: 'https://github.com/acme/app/issues/1', state: 'OPEN', prs: [], deadline: '2026-12-10',
  deadlineFromGitHub: false, closedAt: null, derived: 'opt:3', reporterFromGitHub: null, notes: '', override: null,
};

// Status names, column names and the Project title are typed by people too.
const statuses: StatusDef[] = [
  { id: 'opt:1', label: '=1+1', kind: 'done', optionId: '1', origin: 'user' },
  { id: 'opt:2', label: '<b>In progress</b>', kind: 'active', optionId: '2', origin: 'user' },
  { id: 'opt:3', label: '@Blocked', kind: 'attention', optionId: '3', origin: 'user' },
  { id: 'delayed', label: '"><img src=x onerror=alert(1)>', kind: 'attention', origin: 'user' },
  { id: 'wont_do', label: '-Dropped', kind: 'dropped', origin: 'user' },
];
const columns = { summary: '=SUM(A1)', reporter: '<script>alert("col")</script>', status: '+Status', deadline: '@Due', notes: '=Note' };

// Every injection string appears in every exported field: summary, reporter,
// notes, override note (report meta), status names, column names and the Project title.
const snapshot: ApiSnapshot = {
  sheet: { kind: 'project', name: 'App', repos: ['acme/app'] },
  project: { number: 1, title: '<script>alert("title")</script>', url: '' },
  statuses,
  columns,
  setup: {} as ApiSnapshot['setup'],
  tips: [],
  lastSync: null,
  today: '2026-12-21',
  items: ALL.map((s, i) => ({
    ...base,
    key: `acme/app#${i + 1}`,
    number: i + 1,
    title: s,
    displayTitle: s,
    summary: s,
    reporter: s,
    notes: s,
    derived: statuses[i % statuses.length]!.id,
    override: i % 2 ? { status: 'delayed', note: s } : null,
  })),
};

/** Reads one entry out of a ZIP produced by our writer (deflate, no data descriptors). */
function unzipEntry(buf: Buffer, name: string): string {
  let off = 0;
  while (buf.readUInt32LE(off) === 0x04034b50) {
    const size = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extra = buf.readUInt16LE(off + 28);
    const entryName = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const start = off + 30 + nameLen + extra;
    if (entryName === name) return inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    off = start + size;
  }
  throw new Error(`${name} not in zip`);
}

describe('shared columns', () => {
  it('preview, CSV and xlsx use the same headers', () => {
    const { headers } = exportTable(snapshot);
    expect(headers).toEqual(exportColumns(snapshot).map((c) => c.header));
    expect(headers).toEqual(Object.values(columns));
    const csvHeader = toCsv(snapshot).toString('utf8').replace(/^\uFEFF/, '').split('\r\n')[0];
    expect(csvHeader).toBe(`"'=SUM(A1)","<script>alert(""col"")</script>","'+Status","'@Due","'=Note"`);
    const sheet = unzipEntry(toXlsx(snapshot), 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<t xml:space="preserve">&lt;script&gt;alert(&quot;col&quot;)&lt;/script&gt;</t>');
  });
  it('leaves the notes column out when no row has a note', () => {
    const quiet = { ...snapshot, items: snapshot.items.map((i) => ({ ...i, notes: ' ' })) };
    expect(exportColumns(quiet).map((c) => c.key)).toEqual(['summary', 'reporter', 'status', 'deadline']);
    expect(toCsv(quiet).toString('utf8').split('\r\n')[0]).not.toContain('Note');
    expect(toHtml(quiet)).not.toContain('class="note"');
  });
  it('makes safe file names', () => {
    expect(exportFilename({ ...snapshot, project: { number: 1, title: '../../etc/pass wd"', url: '' } }, 'csv')).toBe('etc-pass-wd-progress-2026-12-21.csv');
  });
});

describe('CSV (S12)', () => {
  it('prefixes every formula-like field with an apostrophe', () => {
    for (const f of FORMULAS) expect(csvField(f).startsWith(`"'`), JSON.stringify(f)).toBe(true);
    for (const f of [...MARKUP, ...PLAIN]) expect(csvField(f)).toBe(`"${f.replace(/"/g, '""')}"`);
  });
  it('leaves no cell that starts with a formula trigger', () => {
    const text = toCsv(snapshot).toString('utf8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    // Parse RFC 4180: every field is quoted.
    const fields = [...text.slice(1).matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]!.replace(/""/g, '"'));
    expect(fields.length).toBe((snapshot.items.length + 1) * 5);
    for (const f of fields) expect(/^[=+\-@\t\r]/.test(f), JSON.stringify(f)).toBe(false);
    expect(fields).toContain("'=HYPERLINK(\"http://evil.example\",\"click\")");
    expect(fields).toContain('Café, "quoted", and\nnew line');
    expect(fields).toContain("'=1+1"); // a status name
    expect(fields).toContain("'-Dropped");
  });
});

describe('xlsx (S12)', () => {
  const buf = toXlsx(snapshot);
  const sheet = unzipEntry(buf, 'xl/worksheets/sheet1.xml');
  const styles = unzipEntry(buf, 'xl/styles.xml');

  it('never writes a formula', () => {
    expect(sheet).not.toMatch(/<f[\s>]/);
    expect(sheet).not.toContain('t="str"'); // formula result type
    const cells = [...sheet.matchAll(/<c [^>]*>/g)].map((m) => m[0]);
    for (const c of cells) expect(c).toContain('t="inlineStr"');
  });
  it('marks formula-like cells with the quotePrefix style', () => {
    expect(styles).toMatch(/<xf [^>]*quotePrefix="1"/);
    // cellXfs entries (the first <xf> belongs to cellStyleXfs); quoted body is 3, quoted header 4.
    const xfs = [...styles.slice(styles.indexOf('<cellXfs')).matchAll(/<xf [^>]*>/g)].map((m) => m[0]);
    const quoted = new Set(xfs.flatMap((x, i) => (x.includes('quotePrefix="1"') ? [i] : [])));
    expect([...quoted]).toEqual([3, 4]);
    const cellRe = /<c r="[A-Z]+\d+" t="inlineStr" s="(\d+)"><is><t xml:space="preserve">([^<]*)<\/t>/g;
    let checked = 0;
    for (const [, style, raw] of sheet.matchAll(cellRe)) {
      const value = raw!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      if (/^[=+\-@\t\r]/.test(value)) {
        expect(quoted.has(Number(style)), value).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(FORMULAS.length);
  });
  it('escapes markup and keeps the XML well-formed', () => {
    expect(sheet).not.toContain('<script>');
    expect(sheet).not.toContain('<img');
    expect(sheet).toContain('&lt;script&gt;');
  });
  it('drops control characters XML forbids', () => {
    const s = unzipEntry(toXlsx({ ...snapshot, items: [{ ...snapshot.items[0]!, summary: 'a\u0000b\u0007c\u001Fd' }] }), 'xl/worksheets/sheet1.xml');
    expect(s).toContain('>abcd<');
  });
  it('is a valid zip with the parts Excel needs', () => {
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml']) {
      expect(() => unzipEntry(buf, part)).not.toThrow();
    }
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50);
  });
  it('is deterministic', () => {
    expect(toXlsx(snapshot).equals(buf)).toBe(true);
  });
});

describe('HTML report (S13)', () => {
  const html = toHtml(snapshot);
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;

  // Real tags only (the style block removed): escaped text cannot form one.
  const tags = [...html.replace(/<style>[\s\S]*?<\/style>/, '').matchAll(/<[^>]*>/g)].map((m) => m[0]);
  const ALLOWED = new Set(['!doctype', 'html', 'head', 'meta', 'title', 'body', 'main', 'div', 'header', 'h1', 'br', 'p', 'section', 'ul', 'li', 'span', 'footer']);

  it('contains no executable markup', () => {
    for (const tag of tags) {
      const name = /^<\/?([!\w]+)/.exec(tag)![1]!.toLowerCase();
      expect(ALLOWED.has(name), tag).toBe(true);
      expect(tag, tag).not.toMatch(/\son\w+\s*=/i); // no event handler attributes
      expect(tag, tag).not.toMatch(/\s(src|href|action|style)\s*=/i);
      // Classes are fixed names, never text from GitHub or a user.
      for (const cls of /\sclass="([^"]*)"/.exec(tag)?.[1]?.split(' ') ?? []) {
        expect(['eyebrow', 'page', 'frame', 'head', 'lede', 'tiles', 'tile', 'num', 'lab', 'glabel', 'last', 'text', 'meta', 'note', 'badge', 'done', 'active', 'attention', 'waiting', 'dropped', 'empty', 'foot'], tag).toContain(cls);
      }
    }
    expect(html.match(/<\/style>/g)).toHaveLength(1);
  });
  it('escapes every value', () => {
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&#39; onmouseover=&#39;alert(1)');
    expect(html).toContain('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;In progress&lt;/b&gt;'); // a status name
  });
  it('sends a strict CSP whose hash matches the only style block', () => {
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)![1]!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('unsafe');
    expect(csp).not.toContain('script-src');
    const hash = createHash('sha256').update(style, 'utf8').digest('base64');
    expect(csp).toContain(`style-src 'sha256-${hash}'`);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style>'));
  });
  it('makes no network requests', () => {
    expect(style.replace(/url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\)/g, '')).not.toMatch(/url\(|@import/);
    for (const tag of tags) expect(tag).not.toMatch(/https?:/);
  });
});

describe('export style (Preview page)', () => {
  it('accepts only checked values', async () => {
    const { parseStyle } = await import('../src/export-style.js');
    expect(parseStyle({})).toEqual({ ok: true, style: { title: '', intro: '', accent: '#141413', font: 'sans', paper: 'warm' } });
    expect(parseStyle({ title: ' Q4\n\tbooking ', accent: '#0f6b73' })).toMatchObject({ ok: true, style: { title: 'Q4 booking', accent: '#0F6B73' } });
    for (const bad of [{ accent: 'red' }, { accent: '#123456;}body{x' }, { accent: '#12345' }, { font: 'comic' }, { paper: 'black' },
      { title: 'x'.repeat(81) }, { intro: 'x'.repeat(301) }, { title: 3 }, { other: 1 }, null, [], 'serif']) {
      expect(parseStyle(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  it('styles the HTML report, escaped, with the CSP hash still matching', () => {
    const html = toHtml({ ...snapshot, style: { title: '<script>alert(1)</script>', intro: '"><img src=x>', accent: '#5B3A8C', font: 'serif', paper: 'white' } });
    expect(html).toContain('<h1>&lt;script&gt;alert(1)&lt;/script&gt;:<br>');
    expect(html).toContain('<p class="lede">&quot;&gt;&lt;img src=x&gt;</p>');
    expect(html).toContain('html,body{background:#FFFFFF}');
    expect(html).toContain("font-family:Georgia,'Times New Roman',serif");
    expect(html).not.toContain("font-family:'Inter'"); // Inter is not embedded when unused
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    const hash = createHash('sha256').update(style, 'utf8').digest('base64');
    expect(html).toContain(`style-src 'sha256-${hash}'`);
  });
  it('a hand-edited style that fails the checks falls back to the default look', () => {
    const html = toHtml({ ...snapshot, style: { title: '', intro: '', accent: 'red;}*{display:none', font: 'sans', paper: 'warm' } as never });
    expect(html).not.toContain('display:none');
    expect(html).toContain('h1,.num{color:#141413}');
  });
  it('fills the spreadsheet header with the accent and sets the font; the filter covers every column', () => {
    const plain = toXlsx(snapshot);
    expect(unzipEntry(plain, 'xl/styles.xml')).toContain('<name val="Calibri"/>');
    expect(unzipEntry(plain, 'xl/styles.xml')).not.toMatch(/fontId="1" fillId="2"/);
    const styled = toXlsx({ ...snapshot, style: { title: '', intro: '', accent: '#F6E4DA', font: 'mono', paper: 'warm' } });
    const styles = unzipEntry(styled, 'xl/styles.xml');
    expect(styles).toContain('<fgColor rgb="FFF6E4DA"/>');
    expect(styles).toContain('<color rgb="FF141413"/>'); // dark ink on a light accent
    expect(styles).toContain('<name val="Consolas"/>');
    expect(styles).toMatch(/fontId="1" fillId="2"/);
    expect(unzipEntry(styled, 'xl/workbook.xml')).toContain('Progress!$A$1:$E$1'); // five columns with notes
  });
});
