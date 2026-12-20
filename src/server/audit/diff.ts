/**
 * Differenzbildung für das Audit-Log: `{ feld: [alt, neu] }` (Plan A §1.2). Besitzer AP-03.
 *
 * - Werte werden JSON-tauglich normalisiert: `Date` → ISO-String, `bigint` → Dezimal-String,
 *   `Buffer`/`Uint8Array` → Hex, `undefined` → `null`.
 * - Verschachtelte Objekte werden rekursiv verglichen; geänderte Unterfelder erscheinen mit
 *   Punkt-Pfad (`settings.dnsDomain`). Listen werden als Ganzes verglichen und vollständig
 *   (alt, neu) abgelegt – die Reihenfolge zählt (Gateways, DNS-Server, DHCP-Bereiche sind sortiert).
 * - Secrets (Passwörter, Hashes, verschlüsselte Werte, Tokens) erscheinen nie – auf keiner Ebene.
 * - Für Kundenansichten entfernt {@link filterDiffForCustomer} interne Felder.
 *
 * Diese Datei ist frei von Server-Abhängigkeiten (Unit-Tests ohne Datenbank).
 */
import type { AuditDiff } from '../contracts/audit';

/** Felder, die nie im Audit-Log landen dürfen (zusätzlich zu {@link isSecretField}). */
export const AUDIT_REDACTED_FIELDS: readonly string[] = [
  'passwordHash',
  'password',
  'newPassword',
  'currentPassword',
  'secretEnc',
  'clientSecret',
  'clientSecretEnc',
  'secret',
  'totpSecret',
  'tokenHash',
  'token',
  'codeHash',
  'recoveryCodes',
  'privateKey',
  'smtpPassword',
];

/** Muster für Secret-Felder, die in der Liste fehlen könnten (`…Hash`, `…Enc`, `…Secret`, `…Password`). */
const SECRET_FIELD_PATTERN = /(Hash|Enc|Secret|secret|Password|password)$/;

/**
 * Ist das Feld ein Secret? Boolesche Werte sind nie geheim (`mustChangePassword`), sie bleiben
 * deshalb erhalten.
 */
export function isSecretField(key: string, value?: unknown): boolean {
  if (typeof value === 'boolean') return false;
  return AUDIT_REDACTED_FIELDS.includes(key) || SECRET_FIELD_PATTERN.test(key);
}

/** Technische Felder, die `buildDiff()` ohne ausdrückliche Feldliste ignoriert. */
export const AUDIT_IGNORED_FIELDS: readonly string[] = [
  'updatedAt',
  'updatedBy',
  'version',
  'live',
];

/**
 * Interne Felder, die Kunden im Verlauf nie sehen (Plan A §2.2 Fußnote 6, AP-03-Akzeptanz).
 * Gilt auf jeder Ebene (auch in Snapshots und Listen von Objekten).
 */
export const AUDIT_CUSTOMER_HIDDEN_FIELDS: readonly string[] = [
  'internalNote',
  'staffLocked',
  'reason',
  'ip',
  'requestId',
  'createdBy',
  'updatedBy',
  'deletedBy',
  'assignedBy',
  'releasedBy',
  'note',
  'device',
  'dhcpNote',
  'customerId',
  'effectiveCustomerId',
  'customer',
  'effectiveCustomer',
  'actorUserId',
  'authMethod',
];

/** Zusätzlich je Objekttyp verborgene Felder (Kunden-DTO aus AP-04: ohne `status`, `require2fa`). */
const CUSTOMER_HIDDEN_BY_ENTITY: Readonly<Record<string, readonly string[]>> = {
  customer: ['status', 'require2fa'],
  user: ['source', 'entraLinkPending'],
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** JSON-taugliche, secret-freie Kopie eines Werts. */
export function normalizeValue(value: unknown): Json {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  if (Array.isArray(value)) return value.map((item) => normalizeValue(item));
  if (value instanceof Map) return normalizeValue(Object.fromEntries(value));
  if (value instanceof Set) return normalizeValue([...value]);
  if (typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined || typeof child === 'function') continue;
      if (isSecretField(key, child)) continue;
      out[key] = normalizeValue(child);
    }
    return out;
  }
  // Funktionen, Symbole
  return null;
}

/** Kanonische Darstellung (sortierte Schlüssel) für den Vergleich. */
function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  return canonical(normalizeValue(a)) === canonical(normalizeValue(b));
}

function diffInto(
  out: AuditDiff,
  path: string,
  before: unknown,
  after: unknown,
  depth: number,
): void {
  if (isPlainObject(before) && isPlainObject(after) && depth < 8) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      if (isSecretField(key, before[key] ?? after[key])) continue;
      diffInto(out, `${path}.${key}`, before[key], after[key], depth + 1);
    }
    return;
  }
  if (!valuesEqual(before, after)) out[path] = [normalizeValue(before), normalizeValue(after)];
}

export interface BuildDiffOptions {
  /** Zusätzlich zu ignorierende Felder (oberste Ebene). */
  ignore?: readonly string[];
}

/**
 * Vergleicht zwei Objekte. Nur geänderte Felder erscheinen im Ergebnis; `null`, wenn es keine
 * Änderung gibt. Felder, die in `after` fehlen, gelten als unverändert (Teil-Updates).
 *
 * @param fields zu vergleichende Felder (Standard: alle Schlüssel beider Objekte ohne
 *   {@link AUDIT_IGNORED_FIELDS})
 */
export function buildDiff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  fields?: readonly (keyof T & string)[],
  options: BuildDiffOptions = {},
): AuditDiff | null {
  const ignore = new Set([...(fields ? [] : AUDIT_IGNORED_FIELDS), ...(options.ignore ?? [])]);
  const keys = fields ?? [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const diff: AuditDiff = {};
  for (const key of keys) {
    if (ignore.has(key)) continue;
    if (!(key in after)) continue;
    if (isSecretField(key, before[key] ?? after[key])) continue;
    diffInto(diff, key, before[key], after[key], 0);
  }
  return Object.keys(diff).length ? diff : null;
}

/** Vollständiger Snapshot (Anlegen: `{ created: … }`, Löschen: `{ snapshot: … }`). */
export function buildSnapshot(
  kind: 'created' | 'snapshot',
  value: Record<string, unknown>,
): AuditDiff {
  return { [kind]: normalizeValue(value) };
}

/**
 * Bereinigt eine beliebige Differenz vor dem Schreiben: JSON-tauglich, ohne Secrets.
 * `null` bei leerer Differenz.
 */
export function sanitizeDiff(diff: AuditDiff | null | undefined): AuditDiff | null {
  if (!diff) return null;
  const clean = normalizeValue(diff);
  if (clean === null || typeof clean !== 'object' || Array.isArray(clean)) return null;
  return Object.keys(clean).length ? clean : null;
}

function stripHidden(value: Json, hidden: ReadonlySet<string>): Json {
  if (Array.isArray(value)) return value.map((item) => stripHidden(item, hidden));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [key, child] of Object.entries(value)) {
      if (hidden.has(key)) continue;
      out[key] = stripHidden(child, hidden);
    }
    return out;
  }
  return value;
}

/**
 * Kundensicht einer Differenz: entfernt interne Felder auf jeder Ebene – auch in Punkt-Pfaden
 * (`settings.internalNote`) und in Snapshots. `null`, wenn nichts übrig bleibt.
 */
export function filterDiffForCustomer(
  diff: AuditDiff | null | undefined,
  entityType?: string,
): AuditDiff | null {
  if (!diff) return null;
  const hidden = new Set([
    ...AUDIT_CUSTOMER_HIDDEN_FIELDS,
    ...((entityType && CUSTOMER_HIDDEN_BY_ENTITY[entityType]) || []),
  ]);
  const out: AuditDiff = {};
  for (const [path, value] of Object.entries(diff)) {
    const segments = path.split('.');
    if (segments.some((segment) => hidden.has(segment) || isSecretField(segment))) continue;
    out[path] = stripHidden(normalizeValue(value), hidden);
  }
  return Object.keys(out).length ? out : null;
}
