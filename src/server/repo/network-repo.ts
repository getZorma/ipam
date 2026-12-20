/**
 * Netz-Repo (AP-08): Netzeinstellungen, DNS-Server, DHCP-Bereiche und Gateways.
 *
 * Schreibfunktionen für `network_gateways` funktionieren nur innerhalb von
 * `withNetworkEditContext()` – ohne die Sitzungsvariable lehnen die Trigger jeden Zugriff ab
 * (A §2.3, Ebene 4). Aufrufer ist ausschließlich `networkService.createNetwork()/editNetwork()`;
 * die Adresszeilen der Gateways schreiben die eingefrorenen Funktionen aus
 * `gateway-address-repo.ts`.
 *
 * Lesefunktionen erhalten die Netz-ID eines Netzes, das der Service bereits mit `Visibility`
 * geladen hat; sie liefern ausschließlich Daten dieses einen Netzes.
 */
import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DhcpMode, GatewayRole } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import {
  dhcpRanges,
  ipAddresses,
  networkDnsServers,
  networkGateways,
  networkSettings,
  vlans,
} from '../db/schema';
import type { DhcpRangeRow, NetworkGatewayRow, NetworkSettingsRow, VlanRow } from './rows';

export interface GatewayRecord {
  row: NetworkGatewayRow;
  /** Adresse der zugehörigen Adresszeile (status = 'gateway'). */
  address: Buffer;
  addressText: string;
}

/** Vollständiger Zustand der Einstellungen eines Netzes. */
export interface NetworkState {
  settings: NetworkSettingsRow | null;
  vlan: Pick<VlanRow, 'id' | 'vid' | 'name' | 'siteId'> | null;
  dnsServers: string[];
  dhcpRanges: DhcpRangeRow[];
  gateways: GatewayRecord[];
}

export async function loadNetworkState(db: DbOrTx, networkId: number): Promise<NetworkState> {
  const [settings] = await db
    .select({
      settings: networkSettings,
      vlanId: vlans.id,
      vid: vlans.vid,
      vlanName: vlans.name,
      vlanSiteId: vlans.siteId,
    })
    .from(networkSettings)
    .leftJoin(vlans, eq(vlans.id, networkSettings.vlanId))
    .where(eq(networkSettings.prefixId, networkId));
  const dns = await db
    .select()
    .from(networkDnsServers)
    .where(eq(networkDnsServers.prefixId, networkId))
    .orderBy(asc(networkDnsServers.sort));
  const ranges = await db
    .select()
    .from(dhcpRanges)
    .where(eq(dhcpRanges.prefixId, networkId))
    .orderBy(asc(dhcpRanges.start));
  const gateways = await db
    .select({
      row: networkGateways,
      address: ipAddresses.address,
      addressText: ipAddresses.addressText,
    })
    .from(networkGateways)
    .innerJoin(ipAddresses, eq(ipAddresses.id, networkGateways.ipAddressId))
    .where(eq(networkGateways.prefixId, networkId))
    .orderBy(asc(networkGateways.sort), asc(networkGateways.id));

  return {
    settings: settings?.settings ?? null,
    vlan:
      settings?.vlanId != null && settings.vid != null && settings.vlanName != null
        ? {
            id: settings.vlanId,
            vid: settings.vid,
            name: settings.vlanName,
            siteId: settings.vlanSiteId!,
          }
        : null,
    dnsServers: dns.map((d) => d.address),
    dhcpRanges: ranges,
    gateways,
  };
}

/** Aktives VLAN oder `null` – der Service prüft, dass es zum Standort des Netzes gehört. */
export async function findLiveVlan(db: DbOrTx, id: number): Promise<VlanRow | null> {
  const [row] = await db
    .select()
    .from(vlans)
    .where(and(eq(vlans.id, id), isNull(vlans.deletedAt)));
  return row ?? null;
}

// --- Einstellungen, DNS, DHCP -----------------------------------------------------------

export interface SettingsValues {
  vlanId: number | null;
  dnsDomain: string | null;
  dhcpMode: DhcpMode;
  dhcpNote: string | null;
}

export async function insertNetworkSettings(
  tx: Tx,
  networkId: number,
  values: SettingsValues,
  actorId: number | null,
): Promise<void> {
  await tx
    .insert(networkSettings)
    .values({ prefixId: networkId, ...values, createdBy: actorId, updatedBy: actorId });
}

/** Schreibt die Einstellungen (legt die Zeile an, falls sie fehlt) und erhöht ihre Version. */
export async function saveNetworkSettings(
  tx: Tx,
  networkId: number,
  current: NetworkSettingsRow | null,
  values: SettingsValues,
  actorId: number | null,
): Promise<void> {
  if (!current) {
    await insertNetworkSettings(tx, networkId, values, actorId);
    return;
  }
  await tx
    .update(networkSettings)
    .set({ ...values, version: current.version + 1, updatedBy: actorId })
    .where(eq(networkSettings.prefixId, networkId));
}

export async function replaceDnsServers(
  tx: Tx,
  networkId: number,
  addresses: readonly string[],
): Promise<void> {
  await tx.delete(networkDnsServers).where(eq(networkDnsServers.prefixId, networkId));
  if (addresses.length === 0) return;
  await tx
    .insert(networkDnsServers)
    .values(addresses.map((address, sort) => ({ prefixId: networkId, sort, address })));
}

export interface DhcpRangeValues {
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
  startText: string;
  endText: string;
  description: string | null;
}

export async function replaceDhcpRanges(
  tx: Tx,
  networkId: number,
  ranges: readonly DhcpRangeValues[],
  actorId: number | null,
): Promise<void> {
  await tx.delete(dhcpRanges).where(eq(dhcpRanges.prefixId, networkId));
  if (ranges.length === 0) return;
  await tx
    .insert(dhcpRanges)
    .values(ranges.map((range) => ({ prefixId: networkId, ...range, createdBy: actorId })));
}

// --- Gateways (nur im Trigger-Kontext „Netz bearbeiten“) --------------------------------

export interface GatewayValues {
  role: GatewayRole;
  groupNo: number | null;
  priority: number | null;
  device: string | null;
  isDefaultRoute: boolean;
  sort: number;
  note: string | null;
}

export async function insertGatewayRow(
  tx: Tx,
  networkId: number,
  ipAddressId: number,
  values: GatewayValues,
  actorId: number | null,
): Promise<number> {
  const [row] = await tx
    .insert(networkGateways)
    .values({ prefixId: networkId, ipAddressId, ...values, createdBy: actorId, updatedBy: actorId })
    .$returningId();
  if (!row) throw new Error('insertGatewayRow: keine ID erhalten');
  return row.id;
}

export async function updateGatewayRow(
  tx: Tx,
  id: number,
  values: GatewayValues,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(networkGateways)
    .set({ ...values, updatedBy: actorId })
    .where(eq(networkGateways.id, id));
}

/** Entfernt die Gateway-Zeile; die Adresszeile stuft anschließend `demoteGateway()` zurück. */
export async function deleteGatewayRow(tx: Tx, id: number): Promise<void> {
  await tx.delete(networkGateways).where(eq(networkGateways.id, id));
}
