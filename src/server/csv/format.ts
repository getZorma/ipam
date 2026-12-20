/**
 * CSV schreiben (AP-16, A §3.6): UTF-8 mit BOM, wählbares Trennzeichen (`;` für deutsches
 * Excel), CRLF und Schutz vor CSV-Injection. Reine Logik ohne Server-Abhängigkeit.
 */
import type { CSV_DELIMITERS } from '../contracts/import-export';

export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

/** Zeichen, bei denen Tabellenkalkulationen eine Zelle als Formel lesen (OWASP). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Entschärft eine Zelle: Beginnt sie mit `=`, `+`, `-`, `@`, Tab oder CR, wird ein `'`
 * vorangestellt – Excel/LibreOffice zeigen sie dann als Text.
 */
export function neutralizeCell(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

export type CsvCell = string | number | boolean | null | undefined;

function cellToString(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return neutralizeCell(String(value));
}

const BOM = '\uFEFF';

/**
 * Serialisiert Zeilen (RFC 4180 mit CRLF). Entschärfung und Quoting geschehen hier selbst:
 * Felder mit Trennzeichen, Anführungszeichen oder Zeilenumbruch werden eingeklammert.
 * `bom: true` nur im ersten Block eines Streams.
 */
export function serializeCsv(
  rows: readonly (readonly CsvCell[])[],
  options: { delimiter: CsvDelimiter; bom?: boolean },
): string {
  const needsQuotes = new RegExp(`["\\r\\n${options.delimiter}]`);
  const quote = (cell: string) =>
    needsQuotes.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  const body = rows
    .map((row) => `${row.map((cell) => quote(cellToString(cell))).join(options.delimiter)}\r\n`)
    .join('');
  return options.bom ? BOM + body : body;
}
