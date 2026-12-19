/**
 * Trigger-Kontext „Netz bearbeiten“ (Plan A §2.3, Ebene 4).
 *
 * Die Trigger auf `ip_addresses` und `network_gateways` lehnen Schreibzugriffe auf
 * Gateway-Zeilen ab, solange die Sitzungsvariable `@ipam_network_edit` nicht 1 ist.
 *
 * NUR diese Aufrufer dürfen den Kontext öffnen (per dependency-cruiser erzwungen):
 *   - `networkService.createNetwork()` / `editNetwork()` und ihr Repo (AP-08)
 *   - `prefixService.split()`, wenn Gateway-Zeilen in ein Kindnetz wandern (AP-07)
 *   - Löschen eines Netzes inkl. seiner Gateway-Zeilen (AP-07)
 *   - Test-Factories
 *
 * Kein Schutz gegen böswilligen Code, sondern gegen Programmierfehler in künftigen Pfaden.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Tx } from './client';

export async function withNetworkEditContext<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  await tx.execute(sql`SET @ipam_network_edit = 1`);
  try {
    return await fn();
  } finally {
    // Die Variable hängt an der Verbindung – vor Rückgabe an den Pool immer zurücksetzen.
    await tx.execute(sql`SET @ipam_network_edit = NULL`);
  }
}
