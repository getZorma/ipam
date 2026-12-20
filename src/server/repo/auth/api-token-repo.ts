/**
 * API-Tokens (`api_tokens`). Besitzer: AP-B3. Gespeichert wird SHA-256 des geheimen Teils;
 * `token_id` ist der öffentliche Teil (`ipam_pat_<tokenId>_<secret>`).
 */
import 'server-only';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../../db/client';
import { apiTokens } from '../../db/schema';
import type { ApiTokenRow } from '../rows';

export type { ApiTokenRow };

export async function insertApiToken(
  tx: Tx,
  values: {
    userId: number;
    name: string;
    tokenId: string;
    tokenHash: Buffer;
    scopes: string[];
    readOnly: boolean;
    expiresAt: Date;
  },
): Promise<number> {
  const [result] = await tx.insert(apiTokens).values(values).$returningId();
  return result!.id;
}

export async function listApiTokensForUser(db: DbOrTx, userId: number): Promise<ApiTokenRow[]> {
  return db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
}

export async function findApiToken(db: DbOrTx, id: number): Promise<ApiTokenRow | null> {
  const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, id)).limit(1);
  return row ?? null;
}

export async function findApiTokenByTokenId(
  db: DbOrTx,
  tokenId: string,
): Promise<ApiTokenRow | null> {
  const [row] = await db.select().from(apiTokens).where(eq(apiTokens.tokenId, tokenId)).limit(1);
  return row ?? null;
}

/** Widerruft ein eigenes, noch aktives Token; `false`, wenn nicht vorhanden/schon widerrufen. */
export async function revokeApiToken(
  tx: Tx,
  id: number,
  userId: number,
  now: Date,
): Promise<boolean> {
  const [result] = await tx
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  return result.affectedRows === 1;
}

/** `last_used_at`/`last_used_ip` höchstens einmal pro Minute schreiben (Last). */
export async function touchApiToken(
  db: DbOrTx,
  id: number,
  ip: string | null,
  now: Date,
): Promise<void> {
  await db
    .update(apiTokens)
    .set({ lastUsedAt: now, lastUsedIp: ip })
    .where(
      and(
        eq(apiTokens.id, id),
        or(
          isNull(apiTokens.lastUsedAt),
          lt(apiTokens.lastUsedAt, new Date(now.getTime() - 60_000)),
        ),
      ),
    );
}
