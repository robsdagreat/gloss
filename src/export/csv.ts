import type { ApiSnapshot } from '../api-types.js';
import { exportTable } from '../report-model.js';
import { isFormulaLike } from './escape.js';

/** One CSV field: formula-like text gets a leading apostrophe (S12), then RFC 4180 quoting. */
export function csvField(value: string): string {
  const safe = isFormulaLike(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** UTF-8 with BOM (so Excel reads accents correctly), CRLF line endings, every field quoted. */
export function toCsv(snapshot: ApiSnapshot): Buffer {
  const { headers, rows } = exportTable(snapshot);
  const text = [headers, ...rows].map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
}
