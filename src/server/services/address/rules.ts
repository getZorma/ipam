/**
 * Fachregeln und DTO-Abbildung des Adress-Service (AP-09, A §2.2 Zeilen 9–13, Fußnote 3).
 */
import 'server-only';
import { formatAddress, type IpPrefix, type IpRange, containsAddress } from '../../../lib/ip';
import { can } from '../../authz/can';
import type { Actor, CustomerActor, ResourceRef } from '../../authz/types';
import {
  type AddressCustomerDto,
  type AddressDtoFor,
  type AddressStaffDto,
  CUSTOMER_EDITABLE_ADDRESS_FIELDS,
} from '../../contracts/addresses';
import { bufferToIp } from '../../db/binary';
import type { AddressNetwork, AddressRecord } from '../../repo/address-repo';
import type { AddressRow, DhcpRangeRow } from '../../repo/rows';

/** Felder, die ein Kunde an einer ihm einzeln zugewiesenen IP in fremdem Netz ändern darf (Zeile 10). */
export const ASSIGNED_EDITABLE_FIELDS = ['hostname', 'description'] as const;

/** Felder, die nur Betreiber setzen dürfen (Zeile 12). */
export const STAFF_ONLY_FIELDS = ['staffLocked', 'internalNote'] as const;

// --- Werte ------------------------------------------------------------------------------

export function networkPrefix(network: AddressNetwork): IpPrefix {
  return {
    family: network.family,
    start: bufferToIp(network.family, network.start),
    end: bufferToIp(network.family, network.end),
    prefixLen: network.prefixLen,
  };
}

export function addressValue(row: Pick<AddressRow, 'family' | 'address'>): bigint {
  return bufferToIp(row.family, row.address);
}

export function dhcpRange(row: DhcpRangeRow): IpRange {
  return {
    family: row.family,
    start: bufferToIp(row.family, row.start),
    end: bufferToIp(row.family, row.end),
  };
}

export function inAnyRange(
  row: Pick<AddressRow, 'family' | 'address'>,
  ranges: readonly IpRange[],
): boolean {
  const address = { family: row.family, value: addressValue(row) };
  return ranges.some((r) => containsAddress(r, address));
}

export const formatValue = (family: 4 | 6, value: bigint) => formatAddress({ family, value });

// --- Objektbezug und Schreibrechte ------------------------------------------------------

export function customerIdsOf(actor: Actor): number[] {
  return [
    ...new Set(
      actor.grants.flatMap((g) => (g.scope.type === 'customer' ? [g.scope.customerId] : [])),
    ),
  ];
}

/** Objektbezug eines Netzes: Standort und effektiver Kunde. */
export function networkResource(network: AddressNetwork): ResourceRef {
  return { siteId: network.siteId, customerId: network.effectiveCustomerId };
}

/** Objektbezug einer Adresse: Standort des Netzes; Kunde der Adresse, sonst des Netzes. */
export function addressResource(record: Pick<AddressRecord, 'address' | 'network'>): ResourceRef {
  return {
    siteId: record.network.siteId,
    customerId: record.address.customerId ?? record.network.effectiveCustomerId,
  };
}

/**
 * Wie darf der Akteur eine bestehende Adresse ändern bzw. freigeben?
 * - `staff`: Betrieb mit `address.write` am Objekt (alle Felder, Zeile 9).
 * - `own_network`: Kunde im eigenen Netz (Zeile 9, Felder aus Fußnote 3).
 * - `assigned`: Kunde an einer ihm einzeln zugewiesenen IP in fremdem/geteiltem Netz –
 *   nur ändern (nicht freigeben), nur Hostname/Beschreibung (Zeile 10).
 * - `null`: nicht erlaubt.
 * Gateway-, `staff_locked`- und DHCP-Regeln ({@link isDhcpManaged}) prüft der Aufrufer zusätzlich.
 */
export type WriteMode = 'staff' | 'own_network' | 'assigned' | null;

export function writeMode(
  actor: Actor,
  record: Pick<AddressRecord, 'address' | 'network'>,
  operation: 'update' | 'release',
): WriteMode {
  if (actor.type === 'staff') {
    return can(actor, 'address.write', addressResource(record)) ? 'staff' : null;
  }
  const { address, network } = record;
  if (
    network.effectiveCustomerId != null &&
    can(actor, 'address.write', networkResource(network))
  ) {
    return 'own_network';
  }
  if (
    operation === 'update' &&
    address.customerId != null &&
    can(actor, 'address.edit_assigned', { siteId: network.siteId, customerId: address.customerId })
  ) {
    return 'assigned';
  }
  return null;
}

/** Felder, die der Akteur bei diesem Schreibmodus ändern darf. */
export function editableFields(mode: WriteMode): readonly string[] {
  switch (mode) {
    case 'staff':
      return ['status', 'hostname', 'description', 'mac', ...STAFF_ONLY_FIELDS];
    case 'own_network':
      return CUSTOMER_EDITABLE_ADDRESS_FIELDS;
    case 'assigned':
      return ASSIGNED_EDITABLE_FIELDS;
    case null:
      return [];
  }
}

// --- DTOs -------------------------------------------------------------------------------

export interface DtoContext {
  /** DHCP-Bereiche je Netz-ID (für `locked` in Kunden-DTOs). */
  dhcpByNetwork: ReadonlyMap<number, readonly IpRange[]>;
}

/**
 * DHCP-verwaltete Adressen sind für Kunden tabu (Entscheidung Koordinator, Welle 3): Zeilen mit
 * Status `dhcp` – egal wo sie liegen – und alle Adressen innerhalb eines DHCP-Bereichs. Den
 * Status vergibt nur der Betrieb; Kunden können ihn weder setzen noch eine solche Zeile ändern
 * oder freigeben.
 */
export function isDhcpManaged(
  address: Pick<AddressRow, 'family' | 'address' | 'status'>,
  ranges: readonly IpRange[],
): boolean {
  return address.status === 'dhcp' || inAnyRange(address, ranges);
}

/** Ist die Zeile für den Akteur gesperrt (Bedienführung, A §4.2)? */
export function isLockedFor(actor: Actor, record: AddressRecord, ctx: DtoContext): boolean {
  if (record.address.status === 'gateway') return true;
  const mode = writeMode(actor, record, 'update');
  if (mode === null) return true;
  if (actor.type === 'staff') return false;
  if (record.address.staffLocked) return true;
  return isDhcpManaged(record.address, ctx.dhcpByNetwork.get(record.network.id) ?? []);
}

function customerDto(
  actor: CustomerActor,
  record: AddressRecord,
  ctx: DtoContext,
): AddressCustomerDto {
  const { address } = record;
  const ownCustomers = customerIdsOf(actor);
  // Gateway-Zeilen tragen den Routernamen als Hostname. Kunden sehen Gateways nur mit Adresse,
  // Rolle, Gruppe und Standardroute (gatewayCustomerDtoSchema) – das Gerät bleibt intern.
  const internal = address.status === 'gateway';
  return {
    id: address.id,
    networkId: address.prefixId,
    family: address.family,
    address: address.addressText,
    status: address.status,
    hostname: internal ? null : address.hostname,
    description: internal ? null : address.description,
    mac: internal ? null : address.mac,
    gatewayRole: record.gatewayRole,
    locked: isLockedFor(actor, record, ctx),
    assigned: address.customerId != null && ownCustomers.includes(address.customerId),
    version: address.version,
    updatedAt: address.updatedAt.toISOString(),
  };
}

function staffDto(actor: Actor, record: AddressRecord, ctx: DtoContext): AddressStaffDto {
  const { address } = record;
  return {
    id: address.id,
    networkId: address.prefixId,
    networkCidr: record.network.cidr,
    family: address.family,
    address: address.addressText,
    status: address.status,
    hostname: address.hostname,
    description: address.description,
    mac: address.mac,
    gatewayRole: record.gatewayRole,
    locked: isLockedFor(actor, record, ctx),
    assigned: address.customerId != null,
    customer:
      address.customerId != null
        ? { id: address.customerId, label: record.customerName ?? `#${address.customerId}` }
        : null,
    staffLocked: address.staffLocked,
    internalNote: address.internalNote,
    version: address.version,
    createdAt: address.createdAt.toISOString(),
    createdBy: address.createdBy,
    updatedAt: address.updatedAt.toISOString(),
    updatedBy: address.updatedBy,
  };
}

/** DTO der Zielgruppe: Staff-Akteure Staff-DTO, Kundenakteure Kunden-DTO (AGENTS.md Regel 8). */
export function toDto<A extends Actor>(
  actor: A,
  record: AddressRecord,
  ctx: DtoContext,
): AddressDtoFor<A> {
  return (
    actor.type === 'staff'
      ? staffDto(actor, record, ctx)
      : customerDto(actor as CustomerActor, record, ctx)
  ) as AddressDtoFor<A>;
}

/** Audit-Snapshot einer Adresszeile (ohne Binärwerte). */
export function auditSnapshot(address: AddressRow): Record<string, unknown> {
  return {
    address: address.addressText,
    networkId: address.prefixId,
    status: address.status,
    hostname: address.hostname,
    description: address.description,
    mac: address.mac,
    customerId: address.customerId,
    staffLocked: address.staffLocked,
    internalNote: address.internalNote,
  };
}
