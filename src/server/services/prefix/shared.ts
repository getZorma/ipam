/**
 * Gemeinsame Bausteine von Prefix- und Netz-Service (AP-07/AP-08, selber Agent):
 * Umrechnung Zeile ↔ `lib/ip`, Transaktionsrahmen mit Fehlerabbildung, Eingabeprüfung,
 * Objektbezug für Rechteprüfungen.
 */
import 'server-only';
import type { z } from 'zod';
import { type IpPrefix, type IpRange, formatAddress } from '@/lib/ip';
import { can } from '../../authz/can';
import type { Permission } from '../../authz/permissions';
import type { Actor, ResourceRef } from '../../authz/types';
import type { Visibility } from '../../authz/visibility';
import { bufferToIp, ipToBuffer } from '../../db/binary';
import { dbErrno, mapDbError } from '../../db/errors';
import { type Tx, withTx } from '../../db/tx';
import { ConflictError, ForbiddenError, ValidationError, isAppError } from '../../errors';
import type { BlockRange, RangePoint } from '../../repo/prefix-repo';
import type { PrefixRow } from '../../repo/rows';

// --- Zeile ↔ lib/ip ---------------------------------------------------------------------

export function rowPrefix(row: {
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
  prefixLen: number;
}): IpPrefix {
  return {
    family: row.family,
    start: bufferToIp(row.family, row.start),
    end: bufferToIp(row.family, row.end),
    prefixLen: row.prefixLen,
  };
}

export function toBlock(prefix: IpPrefix): BlockRange {
  return {
    family: prefix.family,
    start: ipToBuffer(prefix.family, prefix.start),
    end: ipToBuffer(prefix.family, prefix.end),
    prefixLen: prefix.prefixLen,
  };
}

export function toPoints(candidates: readonly IpPrefix[]): RangePoint[] {
  return candidates.map((c) => ({ start: ipToBuffer(c.family, c.start), prefixLen: c.prefixLen }));
}

export function toRange(
  family: 4 | 6,
  row: { start: Buffer; end: Buffer },
): IpRange & { family: 4 | 6 } {
  return { family, start: bufferToIp(family, row.start), end: bufferToIp(family, row.end) };
}

export const addressText = (family: 4 | 6, value: bigint) => formatAddress({ family, value });

// --- Transaktion ------------------------------------------------------------------------

/**
 * MariaDB-Fehler 1020 (ER_CHECKREAD, „Record has changed since last read“). Mit
 * `innodb_snapshot_isolation=ON` (Standard ab MariaDB 11.6) bricht eine Transaktion ab, sobald
 * sie eine Zeile sperren will, die eine andere Transaktion nach dem eigenen Snapshot geändert
 * hat. Die Adressraum-Sperre serialisiert nur Strukturänderungen derselben Familie – eine
 * Adress- oder Netzänderung oder ein Vorgang der anderen Familie (Nachbar im Index) kann
 * dazwischenkommen. Wie ein Deadlock ist das ein Serialisierungsfehler: neu ausführen.
 */
const ER_CHECKREAD = 1020;
const SNAPSHOT_RETRIES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `withTx()` (Wiederholung bei Deadlock/Lock-Timeout) plus Wiederholung bei
 * Snapshot-Konflikten (1020) und Abbildung bekannter DB-Fehler: Trigger-Meldungen und der
 * UNIQUE-Index als Rückfallebene werden zu `AppError` (409). `fn` muss wiederholbar sein.
 */
export async function runTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTx(fn);
    } catch (error) {
      if (isAppError(error)) throw error;
      if (dbErrno(error) === ER_CHECKREAD) {
        if (attempt < SNAPSHOT_RETRIES) {
          await sleep(10 * 2 ** attempt + Math.random() * 20);
          continue;
        }
        throw new ConflictError('conflict', {
          detail: 'Gleichzeitige Änderung – bitte den Vorgang wiederholen.',
          cause: error,
        });
      }
      throw mapDbError(error) ?? error;
    }
  }
}

// --- Eingaben ---------------------------------------------------------------------------

/**
 * Services prüfen ihre Eingaben selbst erneut mit dem strikten Schema – egal über welchen
 * Einstieg (Route Handler, Server Action, Import, anderer Service) sie aufgerufen werden.
 */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ValidationError(
    result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      code: issue.code === 'custom' ? issue.message : issue.code,
      message: issue.message,
    })),
  );
}

export function invalid(path: string, code: string, message = code): ValidationError {
  return new ValidationError([{ path, code, message }]);
}

// --- Rechte am geladenen Objekt ---------------------------------------------------------

/** Objektbezug eines Prefix: Standort und effektiver Kunde. */
export const prefixRef = (row: Pick<PrefixRow, 'siteId' | 'effectiveCustomerId'>): ResourceRef => ({
  siteId: row.siteId,
  customerId: row.effectiveCustomerId,
});

/** Gehört der Prefix (über `effective_customer_id`) einem Mandanten des Kundenakteurs? */
export function ownsPrefix(
  visibility: Visibility,
  row: Pick<PrefixRow, 'effectiveCustomerId'>,
): boolean {
  return (
    visibility.kind === 'customers' &&
    row.effectiveCustomerId != null &&
    visibility.customerIds.includes(row.effectiveCustomerId)
  );
}

/**
 * Leserecht an einem bereits mit `Visibility` geladenen Prefix.
 *
 * Sonderfall geteiltes Netz (A §2.2, Fußnote 2): Ein Kunde sieht ein Netz, das ihm nicht
 * gehört, weil ihm darin Einzel-IPs zugewiesen sind. Der Sichtbarkeitsfilter hat das bereits
 * festgestellt; das Leserecht gilt dann über einen seiner Mandanten.
 */
export function canRead(
  actor: Actor,
  visibility: Visibility,
  permission: Permission,
  row: Pick<PrefixRow, 'siteId' | 'effectiveCustomerId'>,
): boolean {
  if (can(actor, permission, prefixRef(row))) return true;
  if (actor.type !== 'customer' || visibility.kind !== 'customers') return false;
  if (ownsPrefix(visibility, row)) return false;
  return visibility.customerIds.some((customerId) =>
    can(actor, permission, { siteId: row.siteId, customerId }),
  );
}

export function requireRead(
  actor: Actor,
  visibility: Visibility,
  permission: Permission,
  row: Pick<PrefixRow, 'siteId' | 'effectiveCustomerId'>,
): void {
  if (!canRead(actor, visibility, permission, row)) {
    throw new ForbiddenError({ details: { permission } });
  }
}
