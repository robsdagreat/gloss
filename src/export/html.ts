// The single-file HTML report (S13). Every value is escaped; there is no
// script and no link; a meta Content-Security-Policy allows only this file's
// own style block (by hash) and the embedded fonts.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ApiSnapshot } from '../api-types.js';
import { countByKind, kindOf, longDate, displaySummary, reportGroups, reportMeta, reportTiles, reportTitle, statusLabel } from '../report-model.js';
import { escapeHtml as e } from './escape.js';
import { DEFAULT_INTRO, DEFAULT_STYLE, fontOf, paperOf, parseStyle, type ExportStyle } from '../export-style.js';

const require = createRequire(import.meta.url);

function fontFace(family: string, weight: number, file: string): string {
  try {
    const data = readFileSync(require.resolve(file)).toString('base64');
    return `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2')}`;
  } catch {
    return ''; // fonts are optional: the stack falls back to system fonts
  }
}

let interCss: string | null = null;
let monoCss: string | null = null;
/** Only the fonts the chosen style uses are embedded. */
function fonts(style: ExportStyle): string {
  monoCss ??= fontFace('JetBrains Mono', 400, '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2');
  if (style.font !== 'sans') return monoCss;
  interCss ??= [
    fontFace('Inter', 300, '@fontsource/inter/files/inter-latin-300-normal.woff2'),
    fontFace('Inter', 400, '@fontsource/inter/files/inter-latin-400-normal.woff2'),
    fontFace('Inter', 500, '@fontsource/inter/files/inter-latin-500-normal.woff2'),
  ].join('');
  return interCss + monoCss;
}

/** The chosen look, as CSS that comes after the base rules. Every value was checked by parseStyle. */
function themeCss(style: ExportStyle): string {
  const paper = paperOf(style.paper).color;
  const accented = style.accent !== DEFAULT_STYLE.accent;
  return `html,body{background:${paper}}body{font-family:${fontOf(style.font).css}}h1,.num{color:${style.accent}}`
    + (accented ? `.head{box-shadow:inset 0 4px 0 ${style.accent}}` : '')
    + (style.font === 'serif' ? 'h1{font-weight:400;letter-spacing:-0.01em}' : '')
    + (style.font === 'mono' ? 'h1{font-size:36px;letter-spacing:-0.01em}' : '')
    + '@media print{html,body{background:#fff}}';
}


const CSS = `*{box-sizing:border-box}html,body{margin:0;background:#F4F3EF}
body{font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#141413;-webkit-font-smoothing:antialiased}
.page{max-width:880px;margin:0 auto;padding:0 24px}
.frame{border-left:1px dashed #B9B7AE;border-right:1px dashed #B9B7AE;min-height:100vh}
.head{padding:56px 48px 40px;border-bottom:1px dashed #B9B7AE}
.eyebrow{font-size:12px;color:#5F5E58;margin-bottom:20px}
h1{margin:0;font-size:44px;line-height:1.1;font-weight:300;letter-spacing:-0.02em}
.lede{margin:20px 0 0;font-size:15px;line-height:1.55;color:#5F5E58;max-width:520px}
.tiles{display:flex;flex-wrap:wrap;border-bottom:1px dashed #B9B7AE}
.tile{flex:1 1 140px;padding:24px 28px;border-right:1px dashed #D3D1C8}
.tile:first-child{padding-left:48px}.tile:last-child{border-right:0}
.num{font-size:36px;font-weight:300}.lab{font-size:13px;margin-top:4px}
.glabel{padding:32px 48px 8px;font-size:12px;color:#5F5E58}
ul{list-style:none;margin:0;padding:0 48px}
li{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding:20px 0;border-bottom:1px dashed #D3D1C8}
ul.last{padding-bottom:24px}ul.last li:last-child{border-bottom:0;padding-bottom:0}
.text{font-size:16px;overflow-wrap:anywhere}.meta{font-size:13px;color:#5F5E58;margin-top:4px;overflow-wrap:anywhere}.note{font-size:14px;margin-top:6px;white-space:pre-wrap;overflow-wrap:anywhere}
.badge{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap}
.badge::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.done{background:#E3EEE6;color:#1F5A3A}.active{background:#E1E9F5;color:#234E8C}.attention{background:#F6E4DA;color:#9A3F14}
.waiting,.dropped{background:#ECEAE3;color:#55544E}
.empty{padding:32px 48px;color:#5F5E58;font-size:14px}
.foot{padding:32px 48px 40px;border-top:1px dashed #B9B7AE;color:#5F5E58;letter-spacing:0.02em;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px}
@media (max-width:640px){.page{padding:0}.head,.glabel,.empty,.foot{padding-left:20px;padding-right:20px}ul{padding:0 20px}.tile{flex-basis:50%}.tile:first-child{padding-left:20px}h1{font-size:34px}}
@media print{body{background:#fff}.frame{border:0}}`;

export function toHtml(snapshot: ApiSnapshot): string {
  return htmlReport(snapshot).html;
}

/** The report and its Content-Security-Policy (the style block's hash), for the preview's own header. */
export function htmlReport(snapshot: ApiSnapshot): { html: string; csp: string } {
  const look = (() => { const p = parseStyle(snapshot.style ?? DEFAULT_STYLE); return p.ok ? p.style : DEFAULT_STYLE; })();
  const style = fonts(look) + CSS + themeCss(look);
  const hash = createHash('sha256').update(style, 'utf8').digest('base64');
  const csp = `default-src 'none'; style-src 'sha256-${hash}'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'`;
  const title = look.title || reportTitle(snapshot);
  const t = countByKind(snapshot);

  const tiles = reportTiles(snapshot)
    .map((tile) => `<div class="tile"><div class="num">${tile.value}</div><div class="lab">${e(tile.label)}</div></div>`)
    .join('');

  const groups = reportGroups(snapshot);
  const body = groups.length === 0
    ? '<div class="empty">No requests to show yet.</div>'
    : groups.map((g, gi) => {
        const items = g.items.map((item) => {
          // The class is a fixed kind name, never text from GitHub.
          const meta = reportMeta(snapshot, item);
          return `<li><div><div class="text">${e(displaySummary(item))}</div>${meta ? `<div class="meta">${e(meta)}</div>` : ''}${item.notes.trim() ? `<div class="note">${e(item.notes.trim())}</div>` : ''}</div><span class="badge ${kindOf(snapshot, item)}">${e(statusLabel(snapshot, item))}</span></li>`;
        }).join('');
        return `<div class="glabel">${e(g.label)}</div><ul${gi === groups.length - 1 ? ' class="last"' : ''}>${items}</ul>`;
      }).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${e(title)}: progress report</title>
<style>${style}</style>
</head>
<body>
<main class="page"><div class="frame">
<header class="head">
<div class="eyebrow">Progress report${snapshot.scope ? ` · ${e(snapshot.scope.label)}` : ''} · as of ${e(longDate(snapshot.today))}</div>
<h1>${e(title)}:<br>${t.done} of ${snapshot.items.length} requests done.</h1>
<p class="lede">${e(look.intro || DEFAULT_INTRO)}</p>
</header>
<section class="tiles">${tiles}</section>
${body}
<footer class="foot">GENERATED WITH GLOSS · ONE FILE · NO LOGIN NEEDED</footer>
</div></main>
</body>
</html>
`;
  return { html, csp };
}
