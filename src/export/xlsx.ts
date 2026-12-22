// A small, dependency-free .xlsx writer (SpreadsheetML in a ZIP). Every cell
// is an inline string: no formula element is ever written. Formula-like text
// also gets the quotePrefix style, so editing the cell later keeps it as text (S12).
import type { ApiSnapshot } from '../api-types.js';
import { exportColumns, exportTable } from '../report-model.js';
import { escapeXml, isFormulaLike } from './escape.js';
import { DEFAULT_STYLE, fontOf, inkOn, parseStyle, type ExportStyle } from '../export-style.js';
import { zip } from './zip.js';

const SHEET_NAME = 'Progress';

// Style indexes into cellXfs below.
const STYLE = { body: 1, header: 2, bodyQuoted: 3, headerQuoted: 4 } as const; // headers are user-named columns

function colLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cell(ref: string, value: string, style: number): string {
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function sheetXml(widths: number[], headers: string[], rows: string[][]): string {
  const cols = widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
  const lines = [headers, ...rows].map((row, r) => {
    const cells = row.map((value, c) => {
      const quoted = isFormulaLike(value);
      const style = r === 0 ? (quoted ? STYLE.headerQuoted : STYLE.header) : quoted ? STYLE.bodyQuoted : STYLE.body;
      return cell(`${colLetter(c)}${r + 1}`, value, style);
    });
    return `<row r="${r + 1}">${cells.join('')}</row>`;
  });
  const last = `${colLetter(headers.length - 1)}${rows.length + 1}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${lines.join('')}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
}

/** Fonts and the header fill come from the export style; the accent was checked by parseStyle. */
const styles = (look: ExportStyle) => {
  const font = escapeXml(fontOf(look.font).excel);
  // Gloss's own look keeps a plain bold header; a chosen accent fills it.
  const accented = look.accent !== DEFAULT_STYLE.accent;
  const fill = look.accent.slice(1).toUpperCase();
  const ink = (accented ? inkOn(look.accent) : '#141413').slice(1).toUpperCase();
  const h = accented ? 'fillId="2"' : 'fillId="0"';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="${font}"/></font><font><b/><sz val="11"/><color rgb="FF${ink}"/><name val="${font}"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" ${h} borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1" quotePrefix="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" ${h} borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
};

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

const workbook = (lastCol: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${SHEET_NAME}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">${SHEET_NAME}!$A$1:$${lastCol}$1</definedName></definedNames></workbook>`;

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

export function toXlsx(snapshot: ApiSnapshot): Buffer {
  const { headers, rows } = exportTable(snapshot);
  const look = (() => { const p = parseStyle(snapshot.style ?? DEFAULT_STYLE); return p.ok ? p.style : DEFAULT_STYLE; })();
  const b = (s: string) => Buffer.from(s, 'utf8');
  return zip([
    { name: '[Content_Types].xml', data: b(CONTENT_TYPES) },
    { name: '_rels/.rels', data: b(ROOT_RELS) },
    { name: 'xl/workbook.xml', data: b(workbook(colLetter(headers.length - 1))) },
    { name: 'xl/_rels/workbook.xml.rels', data: b(WORKBOOK_RELS) },
    { name: 'xl/styles.xml', data: b(styles(look)) },
    { name: 'xl/worksheets/sheet1.xml', data: b(sheetXml(exportColumns(snapshot).map((c) => c.width), headers, rows)) },
  ]);
}
