/**
 * CSV lesen (AP-16): BOM tolerant, Trennzeichen wählbar, Grenzen aus A §3.6
 * (5 MB / 10 000 Datenzeilen ⇒ `payload_too_large`). Reine Logik ohne Server-Abhängigkeit.
 */
import { CsvError, parse } from 'csv-parse/sync';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '../contracts/import-export';
import { PayloadTooLargeError, ValidationError } from '../errors';
import type { CsvDelimiter } from './format';

export interface CsvRow {
  /** Datenzeile, 1 = erste Zeile nach der Kopfzeile. */
  line: number;
  /** Spaltenname (klein, getrimmt) → Wert (getrimmt, leer = `''`). */
  values: Record<string, string>;
}

export interface ParsedCsv {
  headers: string[];
  rows: CsvRow[];
}

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

export function parseCsv(content: Uint8Array, delimiter: CsvDelimiter): ParsedCsv {
  if (content.byteLength > IMPORT_MAX_BYTES) {
    throw new PayloadTooLargeError({ details: { maxBytes: IMPORT_MAX_BYTES } });
  }
  let headers: string[] = [];
  let records: Record<string, string>[];
  try {
    records = parse(Buffer.from(content), {
      bom: true,
      delimiter,
      columns: (header: string[]) => {
        headers = header.map(normalizeHeader);
        return headers;
      },
      skip_empty_lines: true,
      trim: true,
      relax_quotes: false,
      relax_column_count: false,
      max_record_size: 64 * 1024,
    }) as Record<string, string>[];
  } catch (error) {
    if (error instanceof CsvError) {
      throw new ValidationError([{ path: 'file', code: error.code, message: error.message }], {
        detail: 'CSV-Datei ist nicht lesbar',
      });
    }
    throw error;
  }
  if (new Set(headers).size !== headers.length || headers.some((h) => h === '')) {
    throw new ValidationError([
      {
        path: 'file',
        code: 'invalid_header',
        message: 'Kopfzeile enthält leere oder doppelte Spalten',
      },
    ]);
  }
  if (records.length > IMPORT_MAX_ROWS) {
    throw new PayloadTooLargeError({ details: { maxRows: IMPORT_MAX_ROWS } });
  }
  return { headers, rows: records.map((values, index) => ({ line: index + 1, values })) };
}
