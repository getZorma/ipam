/** Abbildung von MariaDB-Fehlern auf Fehlerklassen. */
import { type AppError, ConflictError, GatewayProtectedError } from '../errors';

export const MYSQL_ERRNO = {
  DUP_ENTRY: 1062,
  LOCK_WAIT_TIMEOUT: 1205,
  DEADLOCK: 1213,
  /** ER_CHECKREAD – innodb_snapshot_isolation (Standard ab MariaDB 11.6). */
  RECORD_CHANGED: 1020,
  ROW_IS_REFERENCED: 1451,
  NO_REFERENCED_ROW: 1452,
  SIGNAL: 1644,
  CHECK_CONSTRAINT: 4025,
} as const;

/** Meldungen der Trigger aus `drizzle/0001_protection_triggers.sql`. */
export const TRIGGER_MESSAGES = {
  gatewayProtected: 'ipam:gateway_protected',
  gatewayRowExists: 'ipam:gateway_row_exists',
  gatewayAddressMismatch: 'ipam:gateway_address_mismatch',
  addressPrefixNotNetwork: 'ipam:address_prefix_not_network',
  addressOutsideNetwork: 'ipam:address_outside_network',
  auditImmutable: 'ipam:audit_immutable',
} as const;

interface DriverError {
  errno?: number;
  code?: string;
  sqlMessage?: string;
  message?: string;
  cause?: unknown;
}

/** Drizzle verpackt Treiberfehler; der eigentliche Fehler steckt ggf. in `cause`. */
function driverError(error: unknown): DriverError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const candidate = current as DriverError;
    if (typeof candidate.errno === 'number') return candidate;
    current = candidate.cause;
  }
  return null;
}

export function dbErrno(error: unknown): number | null {
  return driverError(error)?.errno ?? null;
}

export const isDuplicateEntry = (error: unknown) => dbErrno(error) === MYSQL_ERRNO.DUP_ENTRY;
export const isDeadlock = (error: unknown) => dbErrno(error) === MYSQL_ERRNO.DEADLOCK;
/** Snapshot-Konflikt (MariaDB ≥ 11.6): Transaktion wiederholen wie bei Deadlocks. */
export const isSnapshotConflict = (error: unknown) => dbErrno(error) === MYSQL_ERRNO.RECORD_CHANGED;
export const isLockWaitTimeout = (error: unknown) =>
  dbErrno(error) === MYSQL_ERRNO.LOCK_WAIT_TIMEOUT;

/** Meldung eines Schutz-Triggers (`ipam:…`) oder `null`. */
export function triggerMessage(error: unknown): string | null {
  const driver = driverError(error);
  if (!driver || driver.errno !== MYSQL_ERRNO.SIGNAL) return null;
  const message = driver.sqlMessage ?? driver.message ?? '';
  return message.startsWith('ipam:') ? message : null;
}

/**
 * Wandelt bekannte DB-Fehler in `AppError` um; unbekannte Fehler liefert die Funktion als
 * `null` zurück (der Aufrufer wirft dann das Original weiter → 500).
 */
export function mapDbError(error: unknown): AppError | null {
  const signal = triggerMessage(error);
  switch (signal) {
    case TRIGGER_MESSAGES.gatewayProtected:
    case TRIGGER_MESSAGES.gatewayRowExists:
    case TRIGGER_MESSAGES.gatewayAddressMismatch:
      return new GatewayProtectedError({ cause: error });
    case TRIGGER_MESSAGES.addressOutsideNetwork:
    case TRIGGER_MESSAGES.addressPrefixNotNetwork:
      return new ConflictError('address_outside_network', { cause: error });
  }
  if (isDuplicateEntry(error)) return new ConflictError('duplicate', { cause: error });
  return null;
}
