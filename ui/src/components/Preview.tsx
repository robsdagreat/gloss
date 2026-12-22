import { useEffect, useMemo, useState } from 'preact/hooks';
import { exportTable, reportTitle, type ApiSnapshot } from '../data';
import type { SetupPatch } from '../../../src/api-types';
import { describeRanges, inRanges, parseIssueRanges } from '../../../src/ranges';
import {
  ACCENTS, DEFAULT_INTRO, DEFAULT_STYLE, FONTS, PAPERS, STYLE_LIMITS, fontOf, inkOn, styleQuery, type ExportStyle,
} from '../../../src/export-style';
import { DEV } from '../api';

type Tab = 'html' | 'xlsx' | 'csv';
const TABS: { id: Tab; label: string; file: string }[] = [
  { id: 'html', label: 'HTML report', file: 'HTML report' },
  { id: 'xlsx', label: 'Spreadsheet', file: 'spreadsheet (.xlsx)' },
  { id: 'csv', label: 'CSV', file: 'CSV' },
];
const SHEET_ROWS = 40; // rows shown in the spreadsheet and CSV previews
const same = (a: ExportStyle, b: ExportStyle) => (Object.keys(a) as (keyof ExportStyle)[]).every((k) => a[k] === b[k]);

type Props = {
  data: ApiSnapshot;
  rangeText: string;
  onRange: (text: string) => void;
  onSave: (patch: SetupPatch) => Promise<boolean>;
};

export function Preview({ data, rangeText, onRange, onSave }: Props) {
  const [tab, setTab] = useState<Tab>('html');
  const [style, setStyle] = useState<ExportStyle>(data.style);
  const [saving, setSaving] = useState(false);
  // The frame reloads a moment after typing stops, not on every key.
  const [shown, setShown] = useState<ExportStyle>(data.style);
  useEffect(() => { const t = setTimeout(() => setShown(style), 350); return () => clearTimeout(t); }, [style]);
  useEffect(() => { setStyle(data.style); }, [data.style]);

  const range = useMemo(() => (rangeText.trim() ? parseIssueRanges(rangeText, data.sheet.repos) : null), [rangeText, data.sheet.repos]);
  const ranges = range?.ok ? range.ranges : null;
  const scoped = useMemo(() => (ranges ? { ...data, items: data.items.filter((i) => inRanges(i, ranges)) } : data), [data, ranges]);
  const issuesParam = ranges ? rangeText.trim() : '';
  const exportQuery = issuesParam ? `?issues=${encodeURIComponent(issuesParam)}` : '';

  const dirty = !same(style, data.style);
  const set = (patch: Partial<ExportStyle>) => setStyle((s) => ({ ...s, ...patch }));
  const save = async (next: ExportStyle | null) => {
    setSaving(true);
    await onSave({ exportStyle: next });
    setSaving(false);
  };

  return (
    <main class="frame">
      <section class="section hero">
        <div class="hero-text">
          <div class="eyebrow">Preview · {data.sheet.name}</div>
          <h1 class="display">See what people<br />will get.</h1>
          <p class="lede">
            Each export, as it will look with your data. Style them here: the HTML report and the spreadsheet both
            follow it, from Studio and from <span class="mono">gloss export</span>.
          </p>
        </div>
      </section>

      <section class="section preview-layout">
        <form class="preview-controls" onSubmit={(e) => { e.preventDefault(); void save(style); }}>
          <h2>Style</h2>
          <label>Report title
            <input type="text" maxLength={STYLE_LIMITS.title} value={style.title} placeholder={reportTitle(data)}
              onInput={(e) => set({ title: e.currentTarget.value })} />
          </label>
          <label>Intro
            <textarea rows={3} maxLength={STYLE_LIMITS.intro} value={style.intro} placeholder={DEFAULT_INTRO}
              onInput={(e) => set({ intro: e.currentTarget.value.replace(/\n/g, ' ') })} />
          </label>
          <fieldset class="accent-field">
            <legend>Accent colour</legend>
            <div class="swatches">
              {ACCENTS.map((c) => (
                <button key={c} type="button" class="swatch" style={{ background: c }} aria-label={`Accent ${c}`}
                  aria-pressed={style.accent.toUpperCase() === c.toUpperCase()} onClick={() => set({ accent: c })} />
              ))}
              <label class="swatch-custom" title="Any colour">
                <input type="color" value={style.accent.toLowerCase()} aria-label="Pick any accent colour"
                  onInput={(e) => set({ accent: e.currentTarget.value.toUpperCase() })} />
              </label>
              <span class="mono muted">{style.accent}</span>
            </div>
          </fieldset>
          <label>Font
            <select value={style.font} onChange={(e) => set({ font: e.currentTarget.value as ExportStyle['font'] })}>
              {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <label>Paper
            <select value={style.paper} onChange={(e) => set({ paper: e.currentTarget.value as ExportStyle['paper'] })}>
              {PAPERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label>Issues
            <input type="text" class="mono" value={rangeText} placeholder="All, or e.g. 23-30"
              aria-invalid={range && !range.ok ? true : undefined} onInput={(e) => onRange(e.currentTarget.value)} />
            {range && !range.ok && <span class="range-error">{range.error}</span>}
            {ranges && <span class="why">{describeRanges(ranges)}: {scoped.items.length} {scoped.items.length === 1 ? 'row' : 'rows'}</span>}
          </label>
          <div class="setup-actions">
            <button type="submit" class="btn btn-small btn-solid" disabled={!dirty || saving || DEV}>{saving ? 'Saving…' : 'Save style'}</button>
            {dirty && <button type="button" class="link-btn" onClick={() => setStyle(data.style)}>Undo changes</button>}
            {!dirty && !same(data.style, DEFAULT_STYLE) && (
              <button type="button" class="link-btn" onClick={() => void save(null)}>Back to Gloss's look</button>
            )}
          </div>
          {dirty && <p class="why">Not saved yet: downloads use the saved style until you save.</p>}
        </form>

        <div class="preview-pane">
          <div class="preview-tabs" role="tablist" aria-label="Export">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="preview-panel"
                class={`chip${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
            <span class="spacer" />
            <a class="btn btn-small" href={`/api/export/${tab}${exportQuery}`} download
              onClick={(e) => { if (DEV) e.preventDefault(); }}>Download {TABS.find((t) => t.id === tab)!.file}</a>
          </div>
          <div id="preview-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {tab === 'html' && <HtmlPreview style={shown} issues={issuesParam} version={data.lastSync ?? ''} items={data.items.length} />}
            {tab === 'xlsx' && <SheetPreview data={{ ...scoped, style }} />}
            {tab === 'csv' && <CsvPreview query={exportQuery} version={`${data.lastSync}|${data.items.length}|${JSON.stringify(data.columns)}`} />}
          </div>
        </div>
      </section>
    </main>
  );
}

function HtmlPreview({ style, issues, version, items }: { style: ExportStyle; issues: string; version: string; items: number }) {
  if (DEV) return <p class="empty">The report preview needs the server: run gloss studio.</p>;
  const q = styleQuery(style);
  if (issues) q.set('issues', issues);
  q.set('v', `${version}|${items}`); // a new sync shows new data
  // Sandboxed with nothing allowed: the report has no scripts, and gets an origin of its own.
  return <iframe class="report-frame" title="The HTML report" sandbox="" src={`/api/preview/html?${q.toString()}`} />;
}

function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** The spreadsheet's first rows, drawn the way Excel or Google Sheets will show them. */
function SheetPreview({ data }: { data: ApiSnapshot }) {
  const { headers, rows } = exportTable(data);
  const accented = data.style.accent !== DEFAULT_STYLE.accent;
  const head = accented ? { background: data.style.accent, color: inkOn(data.style.accent) } : {};
  const font = { fontFamily: `${fontOf(data.style.font).excel}, ${fontOf(data.style.font).css}` };
  return (
    <div class="sheet-wrap">
      <table class="sheet" style={font}>
        <thead>
          <tr><th class="sheet-corner" />{headers.map((_, i) => <th key={i} class="sheet-col">{colName(i)}</th>)}</tr>
        </thead>
        <tbody>
          <tr><th class="sheet-row">1</th>{headers.map((h, i) => <td key={i} class="sheet-head" style={head}>{h}</td>)}</tr>
          {rows.slice(0, SHEET_ROWS).map((row, r) => (
            <tr key={r}><th class="sheet-row">{r + 2}</th>{row.map((v, c) => <td key={c}>{v}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <p class="why">
        {rows.length > SHEET_ROWS ? `The first ${SHEET_ROWS} of ${rows.length} rows. ` : `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}. `}
        The header row stays in view and has filters. Cells that start like a formula are kept as text.
      </p>
    </div>
  );
}

function CsvPreview({ query, version }: { query: string; version: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (DEV) return;
    let live = true;
    fetch(`/api/export/csv${query}`, { credentials: 'same-origin' })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Could not load the CSV'); return r.text(); })
      .then((t) => { if (live) { setText(t.replace(/^\uFEFF/, '')); setError(null); } }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [query, version]);
  if (DEV) return <p class="empty">The CSV preview needs the server: run gloss studio.</p>;
  if (error) return <p class="empty" role="alert">{error}</p>;
  if (text === null) return <p class="empty">Loading…</p>;
  const lines = text.split('\r\n');
  return (
    <div>
      <pre class="csv-text">{lines.slice(0, SHEET_ROWS + 1).join('\n')}</pre>
      <p class="why">
        CSV is plain text, so it carries no style. {lines.length - 2 > SHEET_ROWS ? `The first ${SHEET_ROWS} rows. ` : ''}
        Cells that start like a formula get a leading apostrophe.
      </p>
    </div>
  );
}
