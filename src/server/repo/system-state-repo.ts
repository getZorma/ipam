/** Zugriff auf `system_state` (AP-00, eingefroren). */
import 'server-only';
import { eq } from 'drizzle-orm';
import { type DbOrTx, getDb } from '../db/client';
import { systemState } from '../db/schema';

export async function readSystemState(key: string, db: DbOrTx = getDb()): Promise<unknown | null> {
  const [row] = await db.select().from(systemState).where(eq(systemState.key, key)).limit(1);
  return row ? row.value : null;
}

export async function writeSystemState(
  key: string,
  value: unknown,
  updatedBy: number | null,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db
    .insert(systemState)
    .values({ key, value, updatedBy })
    .onDuplicateKeyUpdate({ set: { value, updatedBy, updatedAt: new Date() } });
}
