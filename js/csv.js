// CSV helpers for the statistics download. Pure functions, no DOM, so they can be tested alone.

/** One CSV cell. Numbers pass through; text is guarded against spreadsheet formulas and quoted when needed. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let s = String(value);
  // A leading = + - @ (or tab / carriage return) can run as a formula in Excel and Sheets.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows (arrays of cells) to CSV text. A row of [] makes a blank line between sections. */
export function toCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Starts a browser download of the text as a UTF-8 CSV (with a BOM so Excel reads accents). */
export function downloadCsv(filename, text) {
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
