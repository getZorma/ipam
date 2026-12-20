/**
 * Transaktionen und Sperren (Plan A §1.4).
 *
 * Feste Sperrreihenfolge: Adressraum → Netzzeile → Adresse. Die Sperre ist die erste
 * Anweisung der Transaktion, damit der InnoDB-Snapshot erst danach entsteht.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { IpFamily } from '../contracts/enums';
import { type Tx, getDb } from './client';
import { isDeadlock, isLockWaitTimeout, isSnapshotConflict } from './errors';

export type { Tx, Db, DbOrTx } from './client';

export interface TxOptions {
  /** Wiederholungen bei Deadlock (1213) und Lock-Timeout (1205). Standard: 3. */
  retries?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Führt `fn` in einer Transaktion aus und wiederholt sie bei Deadlock/Lock-Timeout
 * bis zu dreimal. `fn` muss deshalb wiederholbar sein (keine Seiteneffekte außerhalb der DB).
 */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, options: TxOptions = {}): Promise<T> {
  const retries = options.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await getDb().transaction(fn);
    } catch (error) {
      if (
        attempt < retries &&
        (isDeadlock(error) || isLockWaitTimeout(error) || isSnapshotConflict(error))
      ) {
        await sleep(20 * 2 ** attempt + Math.random() * 20);
        continue;
      }
      throw error;
    }
  }
}

/**
 * Sperrt den Adressraum einer Familie (`address_spaces`-Zeile, FOR UPDATE).
 * Pflicht als erste Anweisung für: Prefix anlegen, umhängen, löschen, wiederherstellen,
 * teilen, zuteilen sowie Kundenzuweisung von Prefixen. Strukturänderungen laufen damit
 * je Familie seriell; die Überlappungsprüfung ist race-frei.
 */
export async function lockAddressSpace(tx: Tx, family: IpFamily): Promise<void> {
  const [rows] = await tx.execute(
    sql`SELECT family FROM address_spaces WHERE family = ${family} FOR UPDATE`,
  );
  if ((rows as unknown as unknown[]).length !== 1) {
    throw new Error(`address_spaces enthält keine Zeile für Familie ${family} (Seed fehlt?)`);
  }
}
