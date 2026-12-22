// Escaping for untrusted GitHub and user text (S11–S13).

/**
 * Spreadsheet formula injection (S12): a cell starting with one of these is
 * treated as a formula by Excel, Sheets or LibreOffice. The plan names = + - @;
 * tab and carriage return are added per OWASP's CSV injection guidance.
 */
export const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export const isFormulaLike = (value: string) => FORMULA_TRIGGER.test(value);

/** Characters XML 1.0 forbids; GitHub text can contain them and Excel rejects the file. */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function escapeXml(value: string): string {
  return value
    .replace(XML_INVALID, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function escapeHtml(value: string): string {
  return value
    .replace(XML_INVALID, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
