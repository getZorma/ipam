/**
 * Konten für den lokalen Login (Plan B §1.3) – Besitzer AP-B1.
 *
 * Läuft vor der Anmeldung, also ohne Akteur und ohne `Visibility`. Aufrufer ist ausschließlich
 * `src/server/auth/login-service.ts` (sowie der Aufräum-Job für abgelaufene Einmal-Tokens).
 * Anlegen, Einladen und Zurücksetzen von Konten gehören zu AP-06 bzw. AP-B3.
 */
import 'server-only';
import { and, eq, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { type DbOrTx, getDb } from '../../db/client';
import { customers, userTokens, users } from '../../db/schema';
import type { CustomerRow, UserRow } from '../rows';

export interface LoginAccount {
  user: UserRow;
  /** Heimat-Mandant; `null` bei Betreiber-Konten. */
  customer: Pick<CustomerRow, 'id' | 'status' | 'deletedAt'> | null;
}

const accountColumns = {
  user: users,
  customer: { id: customers.id, status: customers.status, deletedAt: customers.deletedAt },
};

/** Nicht gelöschtes Konto zur normalisierten E-Mail-Adresse (Index `users_email_live_uq`). */
export async function findLoginAccountByEmail(
  email: string,
  db: DbOrTx = getDb(),
): Promise<LoginAccount | null> {
  const [row] = await db
    .select(accountColumns)
    .from(users)
    .leftJoin(customers, eq(customers.id, users.customerId))
    .where(and(eq(users.email, email), isNull(users.deletedAt)))
    .limit(1);
  return row ?? null;
}

export async function findLoginAccountById(
  id: number,
  db: DbOrTx = getDb(),
): Promise<LoginAccount | null> {
  const [row] = await db
    .select(accountColumns)
    .from(users)
    .leftJoin(customers, eq(customers.id, users.customerId))
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** Rehash bei veralteten Parametern: nur, wenn der Hash seit dem Lesen unverändert ist. */
export async function replacePasswordHash(
  userId: number,
  previousHash: string,
  nextHash: string,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db
    .update(users)
    .set({ passwordHash: nextHash })
    .where(and(eq(users.id, userId), eq(users.passwordHash, previousHash)));
}

export async function touchLastLogin(
  userId: number,
  at: Date,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db.update(users).set({ lastLoginAt: at }).where(eq(users.id, userId));
}

/**
 * Löscht Einmal-Tokens (Einladung, Reset, E-Mail-Änderung), die seit `before` abgelaufen oder
 * verbraucht sind. Nur Aufräumen – Ausstellen und Einlösen gehören zu AP-B3.
 */
export async function deleteStaleUserTokens(before: Date, db: DbOrTx = getDb()): Promise<number> {
  const [result] = await db
    .delete(userTokens)
    .where(
      or(
        lt(userTokens.expiresAt, before),
        and(isNotNull(userTokens.usedAt), lt(userTokens.usedAt, before)),
      ),
    );
  return result.affectedRows;
}
