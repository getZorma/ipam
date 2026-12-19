/**
 * Einmal-Tokens (`user_tokens`: Einladung, Passwort-Reset, E-Mail-Änderung) und die
 * Kontofelder, die der Konto-Lifecycle schreibt. Besitzer: AP-B3.
 * Gespeichert wird nur SHA-256 des Tokens; einlösen geht genau einmal (`used_at IS NULL`).
 */
import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { UserTokenType } from '../../contracts/enums';
import type { DbOrTx, Tx } from '../../db/client';
import { userTokens, users } from '../../db/schema';

export type UserTokenRow = typeof userTokens.$inferSelect;

export async function insertUserToken(
  tx: Tx,
  values: {
    userId: number;
    type: UserTokenType;
    tokenHash: Buffer;
    payload: Record<string, unknown> | null;
    expiresAt: Date;
    createdBy: number | null;
  },
): Promise<number> {
  const [result] = await tx.insert(userTokens).values(values).$returningId();
  return result!.id;
}

/** Token ohne Sperre (Vorschau der Einladungsseite). */
export async function findUserTokenByHash(
  db: DbOrTx,
  tokenHash: Buffer,
): Promise<UserTokenRow | null> {
  const [row] = await db
    .select()
    .from(userTokens)
    .where(eq(userTokens.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

/** Sperrt die Tokenzeile zum Einlösen. */
export async function lockUserTokenByHash(tx: Tx, tokenHash: Buffer): Promise<UserTokenRow | null> {
  const [row] = await tx
    .select()
    .from(userTokens)
    .where(eq(userTokens.tokenHash, tokenHash))
    .for('update');
  return row ?? null;
}

/** Markiert das Token als verbraucht; `false`, wenn es schon verbraucht war. */
export async function markUserTokenUsed(tx: Tx, id: number, now: Date): Promise<boolean> {
  const [result] = await tx
    .update(userTokens)
    .set({ usedAt: now })
    .where(and(eq(userTokens.id, id), isNull(userTokens.usedAt)));
  return result.affectedRows === 1;
}

/** Entwertet alle offenen Tokens eines Benutzers (optional nur bestimmte Typen). */
export async function invalidateOpenUserTokens(
  tx: Tx,
  userId: number,
  now: Date,
  types?: readonly UserTokenType[],
): Promise<number> {
  const [result] = await tx
    .update(userTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(userTokens.userId, userId),
        isNull(userTokens.usedAt),
        types ? inArray(userTokens.type, [...types]) : undefined,
      ),
    );
  return result.affectedRows;
}

// --- Kontofelder ------------------------------------------------------------------------

export interface CredentialRow {
  passwordHash: string | null;
  passwordChangedAt: Date | null;
}

export async function findCredentials(db: DbOrTx, userId: number): Promise<CredentialRow | null> {
  const [row] = await db
    .select({ passwordHash: users.passwordHash, passwordChangedAt: users.passwordChangedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** Sperrt die Benutzerzeile (Passwort setzen, E-Mail ändern). */
export async function lockUser(tx: Tx, userId: number): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
}

export async function setPassword(
  tx: Tx,
  userId: number,
  values: { passwordHash: string; now: Date; activate?: boolean },
): Promise<void> {
  await tx
    .update(users)
    .set({
      passwordHash: values.passwordHash,
      passwordChangedAt: values.now,
      mustChangePassword: false,
      ...(values.activate ? { status: 'active' as const } : {}),
    })
    .where(eq(users.id, userId));
}

export async function setEmail(tx: Tx, userId: number, email: string): Promise<void> {
  await tx.update(users).set({ email: email.toLowerCase() }).where(eq(users.id, userId));
}
