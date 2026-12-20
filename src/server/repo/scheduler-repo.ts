/**
 * Advisory-Locks für den In-App-Scheduler (Plan B §3.9) – Besitzer AP-B1.
 *
 * `GET_LOCK`/`RELEASE_LOCK` gelten je Datenbankverbindung. Deshalb läuft der gesamte Vorgang
 * (Sperre holen → Job ausführen → Sperre lösen) in einer Transaktion, die genau eine Verbindung
 * aus dem Pool hält. Der Job selbst arbeitet mit eigenen Verbindungen; die Transaktion dient
 * nur als Halter der Sperre und schreibt nichts.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { getDb } from '../db/client';

/**
 * Führt `fn` aus, wenn die benannte Sperre frei ist; sonst arbeitet bereits eine andere
 * Instanz (anderes Replikat) und der Lauf entfällt.
 *
 * @returns `false`, wenn die Sperre belegt war und `fn` nicht lief.
 */
export async function withAdvisoryLock(name: string, fn: () => Promise<void>): Promise<boolean> {
  if (!/^[a-z0-9_]{1,64}$/.test(name)) throw new Error(`Ungültiger Lock-Name: ${name}`);
  return getDb().transaction(async (tx) => {
    const [rows] = await tx.execute(sql`SELECT GET_LOCK(${name}, 0) AS acquired`);
    const acquired = Number((rows as unknown as { acquired: unknown }[])[0]?.acquired) === 1;
    if (!acquired) return false;
    try {
      await fn();
      return true;
    } finally {
      await tx.execute(sql`SELECT RELEASE_LOCK(${name})`);
    }
  });
}
