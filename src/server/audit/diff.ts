/**
 * Differenzbildung für das Audit-Log: `{ feld: [alt, neu] }` (Plan A §1.2).
 * Grundfassung aus AP-00; Besitzer AP-03 (verschachtelte Strukturen, Listen, Feldfilter für Kunden).
 */
import type { AuditDiff } from '../contracts/audit';

/** Felder, die nie im Audit-Log landen dürfen. */
export const AUDIT_REDACTED_FIELDS: readonly string[] = [
  'passwordHash',
  'password',
  'secretEnc',
  'clientSecretEnc',
  'tokenHash',
  'codeHash',
];

function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  return value ?? null;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/**
 * Vergleicht zwei flache Objekte. Nur geänderte Felder erscheinen im Ergebnis;
 * `null`, wenn es keine Änderung gibt.
 * @param fields zu vergleichende Felder (Standard: alle Schlüssel beider Objekte)
 */
export function buildDiff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  fields?: readonly (keyof T & string)[],
): AuditDiff | null {
  const keys = fields ?? [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const diff: AuditDiff = {};
  for (const key of keys) {
    if (AUDIT_REDACTED_FIELDS.includes(key)) continue;
    if (!(key in after)) continue;
    if (!equal(before[key], after[key])) {
      diff[key] = [normalize(before[key]), normalize(after[key])];
    }
  }
  return Object.keys(diff).length ? diff : null;
}

/** Vollständiger Snapshot (Anlegen: `{ created: … }`, Löschen: `{ snapshot: … }`). */
export function buildSnapshot(
  kind: 'created' | 'snapshot',
  value: Record<string, unknown>,
): AuditDiff {
  const clean: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!AUDIT_REDACTED_FIELDS.includes(key)) clean[key] = normalize(v);
  }
  return { [kind]: clean };
}
