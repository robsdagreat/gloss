// How the exports look: chosen on Studio's Preview page, kept in the sheet's
// config, used by Studio and `gloss export` alike. Every value is checked
// strictly because it ends up in the HTML report's CSS and the xlsx styles.

export type ExportFont = 'sans' | 'serif' | 'mono';
export type ExportPaper = 'warm' | 'white';

export type ExportStyle = {
  /** The report's heading; '' uses the sheet's name. */
  title: string;
  /** The line under the heading; '' uses Gloss's own. */
  intro: string;
  /** #rrggbb: headings, numbers and the spreadsheet's header row. */
  accent: string;
  font: ExportFont;
  paper: ExportPaper;
};

export const DEFAULT_STYLE: ExportStyle = { title: '', intro: '', accent: '#141413', font: 'sans', paper: 'warm' };
export const DEFAULT_INTRO = 'Every request below came from your feedback. Status updates automatically as fixes are completed.';
export const STYLE_LIMITS = { title: 80, intro: 300 } as const;

/** A few accents that read well on both papers, as a starting point. */
export const ACCENTS = ['#141413', '#234E8C', '#1F5A3A', '#9A3F14', '#5B3A8C', '#0F6B73'] as const;

export const FONTS: { id: ExportFont; label: string; css: string; excel: string }[] = [
  { id: 'sans', label: 'Sans (Inter)', css: "Inter,system-ui,-apple-system,'Segoe UI',sans-serif", excel: 'Calibri' },
  { id: 'serif', label: 'Serif', css: "Georgia,'Times New Roman',serif", excel: 'Georgia' },
  { id: 'mono', label: 'Monospace', css: "'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace", excel: 'Consolas' },
];
export const PAPERS: { id: ExportPaper; label: string; color: string }[] = [
  { id: 'warm', label: 'Warm off-white', color: '#F4F3EF' },
  { id: 'white', label: 'White', color: '#FFFFFF' },
];

const HEX = /^#[0-9a-fA-F]{6}$/;

export type StyleResult = { ok: true; style: ExportStyle } | { ok: false; error: string };

function line(value: unknown, name: string, max: number): string | { error: string } {
  if (value === undefined) return '';
  if (typeof value !== 'string') return { error: `${name} must be text` };
  // One line: control characters and runs of spaces become a single space.
  const clean = value.replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length > max) return { error: `${name} is at most ${max} characters` };
  return clean;
}

/** Checks a style from Studio, a query string or the config file. Missing parts take the defaults. */
export function parseStyle(raw: unknown): StyleResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'The style must be an object' };
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r)) if (!(key in DEFAULT_STYLE)) return { ok: false, error: `Unknown style setting: ${key}` };
  const title = line(r.title, 'The title', STYLE_LIMITS.title);
  if (typeof title !== 'string') return { ok: false, error: title.error };
  const intro = line(r.intro, 'The intro', STYLE_LIMITS.intro);
  if (typeof intro !== 'string') return { ok: false, error: intro.error };
  const accent = r.accent === undefined ? DEFAULT_STYLE.accent : r.accent;
  if (typeof accent !== 'string' || !HEX.test(accent)) return { ok: false, error: 'The accent must be a colour like #234E8C' };
  const font = r.font === undefined ? DEFAULT_STYLE.font : r.font;
  if (!FONTS.some((f) => f.id === font)) return { ok: false, error: 'Unknown font' };
  const paper = r.paper === undefined ? DEFAULT_STYLE.paper : r.paper;
  if (!PAPERS.some((p) => p.id === paper)) return { ok: false, error: 'Unknown paper' };
  return { ok: true, style: { title, intro, accent: accent.toUpperCase(), font: font as ExportFont, paper: paper as ExportPaper } };
}

/** The style as query parameters, for the HTML preview. */
export function styleQuery(style: ExportStyle): URLSearchParams {
  return new URLSearchParams({ title: style.title, intro: style.intro, accent: style.accent, font: style.font, paper: style.paper });
}

export function styleFromQuery(params: URLSearchParams): StyleResult {
  const raw: Record<string, string> = {};
  for (const key of Object.keys(DEFAULT_STYLE)) {
    const v = params.get(key);
    if (v !== null) raw[key] = v;
  }
  return parseStyle(raw);
}

/** Black or white text, whichever reads better on this colour. */
export function inkOn(hex: string): '#141413' | '#FFFFFF' {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? '#141413' : '#FFFFFF';
}

export const fontOf = (id: ExportFont) => FONTS.find((f) => f.id === id) ?? FONTS[0]!;
export const paperOf = (id: ExportPaper) => PAPERS.find((p) => p.id === id) ?? PAPERS[0]!;
