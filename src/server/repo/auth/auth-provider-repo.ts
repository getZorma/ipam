/**
 * `auth_providers` – Login-Anbieter (v1: höchstens eine Zeile `entra`). Besitzer: AP-B2.
 * Das Client-Secret steht nur verschlüsselt in der Tabelle (`secretBox`).
 */
import 'server-only';
import { eq } from 'drizzle-orm';
import type { AuthProviderType } from '../../contracts/enums';
import type { DbOrTx, Tx } from '../../db/client';
import { authProviders } from '../../db/schema';

export type AuthProviderRow = typeof authProviders.$inferSelect;

export async function findAuthProvider(
  db: DbOrTx,
  type: AuthProviderType,
): Promise<AuthProviderRow | null> {
  const [row] = await db.select().from(authProviders).where(eq(authProviders.type, type)).limit(1);
  return row ?? null;
}

/** Sperrt die Anbieterzeile für eine Änderung (oder `null`, wenn es sie noch nicht gibt). */
export async function lockAuthProvider(
  tx: Tx,
  type: AuthProviderType,
): Promise<AuthProviderRow | null> {
  const [row] = await tx
    .select()
    .from(authProviders)
    .where(eq(authProviders.type, type))
    .for('update');
  return row ?? null;
}

export interface AuthProviderValues {
  tenantId: string;
  clientId: string;
  clientSecretEnc: string | null;
  keyVersion: number;
  secretExpiresAt: Date | null;
  enabled: boolean;
  settings: Record<string, unknown>;
}

export async function insertAuthProvider(
  tx: Tx,
  type: AuthProviderType,
  values: AuthProviderValues,
  userId: number | null,
): Promise<number> {
  const [result] = await tx
    .insert(authProviders)
    .values({ type, ...values, createdBy: userId, updatedBy: userId })
    .$returningId();
  return result!.id;
}

export async function updateAuthProvider(
  tx: Tx,
  id: number,
  values: AuthProviderValues,
  userId: number | null,
): Promise<void> {
  await tx
    .update(authProviders)
    .set({ ...values, updatedBy: userId })
    .where(eq(authProviders.id, id));
}
