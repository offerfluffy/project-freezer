/**
 * RFC 4180 CSV for data exports.
 *
 * Text that starts with = + - @ (or a tab / CR) is run as a formula by Excel and LibreOffice
 * ("CSV injection"). Device-supplied text — message ids, raw payloads of rejected packets —
 * could carry one, so such text cells get a leading apostrophe. Numbers are left alone:
 * -20.4 is a temperature, not a formula.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One header row (the column names) and one line per row, CRLF-separated. */
export function toCsv(rows: object[], columns: readonly string[]): string {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell((row as Record<string, unknown>)[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
