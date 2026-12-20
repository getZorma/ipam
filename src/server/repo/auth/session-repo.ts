/**
 * Zugriff auf `sessions` (Plan B §1.1, §1.9) – Besitzer AP-B1.
 *
 * Im Cookie steht das Token, in der Datenbank ausschließlich dessen SHA-256 (`token_hash`).
 * Diese Funktionen laufen im Auth-Kontext, also bevor es einen Akteur gibt – deshalb ohne
 * `Visibility`. Aufrufer ist ausschließlich `src/server/auth/session-service.ts`.
 */
import 'server-only';
import { and, asc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import type { SessionAuthMethod, SessionStage } from '../../contracts/enums';
import { type DbOrTx, getDb } from '../../db/client';
import { customers, sessions, users } from '../../db/schema';
import type { CustomerRow, SessionRow, UserRow } from '../rows';

export interface NewSession {
  userId: number;
  tokenHash: Buffer;
  authMethod: SessionAuthMethod;
  stage: SessionStage;
  mfaAt: Date | null;
  reauthAt: Date | null;
  createdAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  ip: string | null;
  userAgent: string | null;
}

export interface SessionWithUser {
  session: SessionRow;
  user: UserRow;
  /** Heimat-Mandant des Benutzers; `null` bei Betreiber-Konten. */
  customer: Pick<CustomerRow, 'id' | 'status' | 'deletedAt'> | null;
}

export async function insertSession(row: NewSession, db: DbOrTx = getDb()): Promise<number> {
  const [result] = await db
    .insert(sessions)
    .values({ ...row, lastSeenAt: row.createdAt })
    .$returningId();
  if (!result) throw new Error('Session konnte nicht angelegt werden');
  return result.id;
}

const withUserColumns = {
  session: sessions,
  user: users,
  customer: { id: customers.id, status: customers.status, deletedAt: customers.deletedAt },
};

/** Session samt Benutzer und Heimat-Mandant zum Token-Hash (Punktabfrage über `sessions_token_uq`). */
export async function findSessionByTokenHash(
  tokenHash: Buffer,
  db: DbOrTx = getDb(),
): Promise<SessionWithUser | null> {
  const [row] = await db
    .select(withUserColumns)
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(customers, eq(customers.id, users.customerId))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function findSessionById(
  id: number,
  db: DbOrTx = getDb(),
): Promise<SessionWithUser | null> {
  const [row] = await db
    .select(withUserColumns)
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(customers, eq(customers.id, users.customerId))
    .where(eq(sessions.id, id))
    .limit(1);
  return row ?? null;
}

/** Verlängert die Idle-Frist (nie über die absolute Frist hinaus – das stellt der Service sicher). */
export async function touchSession(
  id: number,
  lastSeenAt: Date,
  idleExpiresAt: Date,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db.update(sessions).set({ lastSeenAt, idleExpiresAt }).where(eq(sessions.id, id));
}

/** Ersetzt das Token derselben Session (Rotation). `false`, wenn die Session nicht mehr existiert. */
export async function replaceSessionToken(
  id: number,
  tokenHash: Buffer,
  db: DbOrTx = getDb(),
): Promise<boolean> {
  const [result] = await db.update(sessions).set({ tokenHash }).where(eq(sessions.id, id));
  return result.affectedRows === 1;
}

/**
 * Zweiter Faktor bestanden: nur aus `mfa_pending` heraus. Erst jetzt beginnen die regulären
 * Laufzeiten (der Login-Vorgang selbst ist nur wenige Minuten gültig).
 */
export async function activateSession(
  id: number,
  now: Date,
  expiry: { idleExpiresAt: Date; absoluteExpiresAt: Date },
  db: DbOrTx = getDb(),
): Promise<boolean> {
  const [result] = await db
    .update(sessions)
    .set({
      stage: 'active',
      mfaAt: now,
      reauthAt: now,
      mfaAttempts: 0,
      lastSeenAt: now,
      idleExpiresAt: expiry.idleExpiresAt,
      absoluteExpiresAt: expiry.absoluteExpiresAt,
    })
    .where(and(eq(sessions.id, id), eq(sessions.stage, 'mfa_pending')));
  return result.affectedRows === 1;
}

/**
 * Zählt einen Versuch atomar und liefert den neuen Stand (`null` = kein halbfertiger Login).
 * `LAST_INSERT_ID(ausdruck)` gibt den Stand genau dieser Anweisung zurück – parallele Versuche
 * erhalten verschiedene Zählerstände.
 */
export async function incrementMfaAttempts(
  id: number,
  db: DbOrTx = getDb(),
): Promise<number | null> {
  const [result] = await db
    .update(sessions)
    .set({ mfaAttempts: sql`LAST_INSERT_ID(${sessions.mfaAttempts} + 1)` })
    .where(and(eq(sessions.id, id), eq(sessions.stage, 'mfa_pending')));
  if (result.affectedRows !== 1) return null;
  return Number(result.insertId);
}

export async function setSessionReauthAt(
  id: number,
  reauthAt: Date,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db
    .update(sessions)
    .set({ reauthAt })
    .where(and(eq(sessions.id, id), eq(sessions.stage, 'active')));
}

export async function deleteSession(id: number, db: DbOrTx = getDb()): Promise<boolean> {
  const [result] = await db.delete(sessions).where(eq(sessions.id, id));
  return result.affectedRows > 0;
}

export async function deleteSessionsOfUser(
  userId: number,
  exceptSessionId: number | undefined,
  db: DbOrTx = getDb(),
): Promise<number> {
  const [result] = await db
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        exceptSessionId === undefined ? undefined : ne(sessions.id, exceptSessionId),
      ),
    );
  return result.affectedRows;
}

/** Sessions aller Benutzer, deren Heimat-Mandant der Kunde ist (Kunde gesperrt/gelöscht). */
export async function deleteSessionsOfCustomer(
  customerId: number,
  db: DbOrTx = getDb(),
): Promise<number> {
  const userIds = db.select({ id: users.id }).from(users).where(eq(users.customerId, customerId));
  const [result] = await db.delete(sessions).where(inArray(sessions.userId, userIds));
  return result.affectedRows;
}

/** Laufende (nicht abgelaufene, vollständig angemeldete) Sessions eines Benutzers. */
export async function listActiveSessionsOfUser(
  userId: number,
  now: Date,
  db: DbOrTx = getDb(),
): Promise<SessionRow[]> {
  return db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        eq(sessions.stage, 'active'),
        gt(sessions.idleExpiresAt, now),
        gt(sessions.absoluteExpiresAt, now),
      ),
    )
    .orderBy(asc(sessions.createdAt), asc(sessions.id));
}

/** Löscht Sessions, deren Idle- oder absolute Frist verstrichen ist. */
export async function deleteExpiredSessions(now: Date, db: DbOrTx = getDb()): Promise<number> {
  const [result] = await db
    .delete(sessions)
    .where(or(lte(sessions.absoluteExpiresAt, now), lte(sessions.idleExpiresAt, now)));
  return result.affectedRows;
}
