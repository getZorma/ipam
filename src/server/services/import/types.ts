import type { Actor } from '../../authz/types';
import type { ImportOptions, ImportRowReport } from '../../contracts/import-export';
import type { ParsedCsv } from '../../csv';
import { isAppError } from '../../errors';

/** Ergebnis der Prüfung einer Zeile; `op` ist nur bei `result = 'ok'` gesetzt. */
export interface Evaluated<Op> {
  report: ImportRowReport;
  op: Op | null;
}

/** Ein Importtyp: Probelauf (nur lesen) und Anwenden einer geprüften Operation. */
export interface ImportKind<Op> {
  /** Kopfzeile und alle Zeilen gegen den aktuellen Datenstand prüfen; schreibt nichts. */
  evaluate(actor: Actor, parsed: ParsedCsv, options: ImportOptions): Promise<Evaluated<Op>[]>;
  /** Reihenfolge der Anwendung (z. B. Container vor Netzen). */
  order?(a: Op, b: Op): number;
  /** Prüfungen vor dem ersten Schreibzugriff (z. B. Re-Auth bei Gateway-Spalten). */
  preflight?(actor: Actor, ops: Op[]): void;
  /** Schreibt über den zuständigen Service. */
  apply(actor: Actor, op: Op, options: ImportOptions): Promise<void>;
}

export const okRow = <Op>(line: number, label: string | null, op: Op): Evaluated<Op> => ({
  report: { line, result: 'ok', code: null, message: null, label },
  op,
});

export const failRow = (
  line: number,
  label: string | null,
  code: string,
  message: string,
  result: 'error' | 'conflict' = 'error',
): Evaluated<never> => ({ report: { line, result, code, message, label }, op: null });

/** Fehler eines Service-Aufrufs als Berichtszeile (Fehlercode bleibt für die Übersetzung erhalten). */
export function rowFromError(line: number, label: string | null, error: unknown): Evaluated<never> {
  if (!isAppError(error)) throw error;
  return failRow(
    line,
    label,
    error.code,
    error.detail ?? error.code,
    error.status === 409 ? 'conflict' : 'error',
  );
}

/** `true`/`1`/`ja`/`yes` ⇒ true; `false`/`0`/`nein`/`no` ⇒ false; sonst `null`. */
export function parseBool(value: string): boolean | null {
  const v = value.trim().toLowerCase();
  if (['true', '1', 'ja', 'yes', 'y', 'x'].includes(v)) return true;
  if (['false', '0', 'nein', 'no', 'n'].includes(v)) return false;
  return null;
}
