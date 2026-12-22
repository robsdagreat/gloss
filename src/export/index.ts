import type { ApiSnapshot } from '../api-types.js';
import { exportFilename } from '../report-model.js';
import { toCsv } from './csv.js';
import { toHtml } from './html.js';
import { toXlsx } from './xlsx.js';

export type ExportKind = 'xlsx' | 'csv' | 'html';
export const EXPORT_KINDS: ExportKind[] = ['xlsx', 'csv', 'html'];

const TYPES: Record<ExportKind, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8',
};

export function buildExport(snapshot: ApiSnapshot, kind: ExportKind): { body: Buffer; type: string; filename: string } {
  const body = kind === 'xlsx' ? toXlsx(snapshot) : kind === 'csv' ? toCsv(snapshot) : Buffer.from(toHtml(snapshot), 'utf8');
  return { body, type: TYPES[kind], filename: exportFilename(snapshot, kind) };
}
