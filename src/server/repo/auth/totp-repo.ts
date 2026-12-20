/**
 * TOTP-2FA (`user_totp`) und Recovery-Codes (`user_recovery_codes`). Besitzer: AP-B3.
 * Replay-Schutz: `last_used_step` steigt nur (bedingtes UPDATE).
 */
import 'server-only';
import { and, count, eq, isNull, lt, or } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../../db/client';
import { customers, userRecoveryCodes, userTotp } from '../../db/schema';

export type TotpRow = typeof userTotp.$inferSelect;

export async function findTotp(db: DbOrTx, userId: number): Promise<TotpRow | null> {
  const [row] = await db.select().from(userTotp).where(eq(userTotp.userId, userId)).limit(1);
  return row ?? null;
}

export async function lockTotp(tx: Tx, userId: number): Promise<TotpRow | null> {
  const [row] = await tx.select().from(userTotp).where(eq(userTotp.userId, userId)).for('update');
  return row ?? null;
}

/** Legt eine (noch unbestätigte) Einrichtung an bzw. ersetzt eine unbestätigte. */
export async function upsertPendingTotp(
  tx: Tx,
  userId: number,
  secretEnc: string,
  keyVersion: number,
): Promise<void> {
  await tx
    .insert(userTotp)
    .values({ userId, secretEnc, keyVersion, confirmedAt: null, lastUsedStep: null })
    .onDuplicateKeyUpdate({
      set: { secretEnc, keyVersion, confirmedAt: null, lastUsedStep: null },
    });
}

export async function confirmTotp(tx: Tx, userId: number, step: number, now: Date): Promise<void> {
  await tx
    .update(userTotp)
    .set({ confirmedAt: now, lastUsedStep: step })
    .where(eq(userTotp.userId, userId));
}

/** Setzt `last_used_step` nur, wenn der Schritt neuer ist; `false` = Replay. */
export async function advanceTotpStep(tx: Tx, userId: number, step: number): Promise<boolean> {
  const [result] = await tx
    .update(userTotp)
    .set({ lastUsedStep: step })
    .where(
      and(
        eq(userTotp.userId, userId),
        or(isNull(userTotp.lastUsedStep), lt(userTotp.lastUsedStep, step)),
      ),
    );
  return result.affectedRows === 1;
}

export async function deleteTotp(tx: Tx, userId: number): Promise<boolean> {
  await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId));
  const [result] = await tx.delete(userTotp).where(eq(userTotp.userId, userId));
  return result.affectedRows > 0;
}

export async function replaceRecoveryCodes(
  tx: Tx,
  userId: number,
  hashes: readonly Buffer[],
): Promise<void> {
  await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId));
  if (hashes.length === 0) return;
  await tx.insert(userRecoveryCodes).values(hashes.map((codeHash) => ({ userId, codeHash })));
}

export async function countUnusedRecoveryCodes(db: DbOrTx, userId: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));
  return row?.n ?? 0;
}

/** Verbraucht einen Recovery-Code; `false`, wenn unbekannt oder schon verwendet. */
export async function useRecoveryCode(
  tx: Tx,
  userId: number,
  codeHash: Buffer,
  now: Date,
): Promise<boolean> {
  const [result] = await tx
    .update(userRecoveryCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(userRecoveryCodes.userId, userId),
        eq(userRecoveryCodes.codeHash, codeHash),
        isNull(userRecoveryCodes.usedAt),
      ),
    )
    .limit(1);
  return result.affectedRows === 1;
}

/** `customers.require_2fa` (gelöschter/unbekannter Kunde ⇒ `false`). */
export async function customerRequires2fa(db: DbOrTx, customerId: number): Promise<boolean> {
  const [row] = await db
    .select({ require2fa: customers.require2fa })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  return row?.require2fa ?? false;
}
