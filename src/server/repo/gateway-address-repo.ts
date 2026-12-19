/**
 * Interne Repo-Funktionen für Gateway-Adresszeilen (Plan A §5.2: „08 schreibt
 * Gateway-Adresszeilen über eine in AP-00 festgelegte interne Repo-Funktion“).
 *
 * Aufrufer: ausschließlich `networkService` (AP-08) innerhalb von
 * `withNetworkEditContext()` – ohne diesen Kontext lehnen die DB-Trigger jeden Aufruf ab.
 * In AP-00 implementiert und eingefroren, damit AP-08 nicht auf AP-09 warten muss.
 */
import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { ipAddresses } from '../db/schema';
import type { AddressRow } from './rows';

export interface NewGatewayAddress {
  networkId: number;
  family: 4 | 6;
  address: Buffer;
  addressText: string;
  /** Geräte-/Routername als Hostname-Vorschlag. */
  hostname?: string | null;
  description?: string | null;
  actorId: number | null;
}

/** Legt eine Adresszeile mit `status = 'gateway'` an und liefert ihre ID. */
export async function insertGatewayAddress(tx: Tx, input: NewGatewayAddress): Promise<number> {
  const [row] = await tx
    .insert(ipAddresses)
    .values({
      family: input.family,
      address: input.address,
      addressText: input.addressText,
      prefixId: input.networkId,
      status: 'gateway',
      hostname: input.hostname ?? null,
      description: input.description ?? null,
      staffLocked: false,
      createdBy: input.actorId,
      updatedBy: input.actorId,
    })
    .$returningId();
  if (!row) throw new Error('insertGatewayAddress: keine ID erhalten');
  return row.id;
}

/**
 * Übernimmt eine bereits belegte Adresse als Gateway (nur nach ausdrücklicher Bestätigung und
 * nie für Adressen mit Kundenzuweisung – das prüft der Service).
 * @returns `false`, wenn die Zeile zwischenzeitlich geändert wurde.
 */
export async function promoteToGateway(
  tx: Tx,
  address: Pick<AddressRow, 'id' | 'version'>,
  actorId: number | null,
): Promise<boolean> {
  const [result] = await tx
    .update(ipAddresses)
    .set({ status: 'gateway', version: address.version + 1, updatedBy: actorId })
    .where(and(eq(ipAddresses.id, address.id), eq(ipAddresses.version, address.version)));
  return result.affectedRows === 1;
}

/**
 * Entfernte Gateways: Standard `reserve` – die Adresse bleibt als „ehem. Gateway“ reserviert
 * (verhindert sofortige Wiedervergabe); `release` löscht die Zeile.
 * Die zugehörige `network_gateways`-Zeile muss vorher gelöscht sein (Trigger).
 */
export async function demoteGateway(
  tx: Tx,
  addressId: number,
  mode: 'reserve' | 'release',
  note: string,
  actorId: number | null,
): Promise<void> {
  if (mode === 'release') {
    await tx.delete(ipAddresses).where(eq(ipAddresses.id, addressId));
    return;
  }
  const [row] = await tx
    .select({ version: ipAddresses.version, description: ipAddresses.description })
    .from(ipAddresses)
    .where(eq(ipAddresses.id, addressId))
    .for('update');
  if (!row) return;
  await tx
    .update(ipAddresses)
    .set({
      status: 'reserved',
      description: [note, row.description].filter(Boolean).join(' – ').slice(0, 500),
      version: row.version + 1,
      updatedBy: actorId,
    })
    .where(eq(ipAddresses.id, addressId));
}
