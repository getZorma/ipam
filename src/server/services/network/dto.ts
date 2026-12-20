/**
 * DTOs des Netz-Service (A §2.4, §4.2). Kunden erhalten Gateways ohne Gerät und Notiz, keine
 * DHCP-Notiz und keine Versionsangaben; `shared` kennzeichnet geteilte Netze.
 */
import 'server-only';
import { formatNetmask, rangeSize, usableRange } from '@/lib/ip';
import { can } from '../../authz/can';
import type { Actor } from '../../authz/types';
import type { Visibility } from '../../authz/visibility';
import { CUSTOMER_EDITABLE_ADDRESS_FIELDS } from '../../contracts/addresses';
import type {
  DhcpRangeDto,
  GatewayCustomerDto,
  GatewayStaffDto,
  NetworkCapabilities,
  NetworkCustomerDto,
  NetworkDtoFor,
  NetworkStaffDto,
} from '../../contracts/networks';
import type { UsageDto } from '../../contracts/prefixes';
import { bufferToIp } from '../../db/binary';
import type { GatewayRecord, NetworkState } from '../../repo/network-repo';
import type { PrefixRecord } from '../../repo/prefix-repo';
import type { PrefixRow } from '../../repo/rows';
import { toCustomerDto, toStaffDto } from '../prefix/dto';
import { addressText, ownsPrefix, prefixRef, rowPrefix, toRange } from '../prefix/shared';
import type { CurrentGateway } from './rules';

const STAFF_ADDRESS_FIELDS = ['status', 'hostname', 'description', 'mac'] as const;
const STAFF_ONLY_ADDRESS_FIELDS = ['staffLocked', 'internalNote'] as const;
/** Zeile 10: Hostname/Beschreibung einer einzeln zugewiesenen IP in einem geteilten Netz. */
const ASSIGNED_ADDRESS_FIELDS = ['hostname', 'description'] as const;

/**
 * Was der Akteur an diesem Netz darf – nur für die Bedienführung (A §4.2); maßgeblich bleibt
 * die Prüfung in den Services.
 */
export function networkCapabilities(
  actor: Actor,
  visibility: Visibility,
  row: PrefixRow,
): NetworkCapabilities {
  const ref = prefixRef(row);
  const canWriteAddresses = can(actor, 'address.write', ref);
  let editableAddressFields: string[] = [];
  if (actor.type === 'staff') {
    if (canWriteAddresses) {
      editableAddressFields = [
        ...STAFF_ADDRESS_FIELDS,
        ...(can(actor, 'address.staff_fields', ref) ? STAFF_ONLY_ADDRESS_FIELDS : []),
      ];
    }
  } else if (canWriteAddresses) {
    editableAddressFields = [...CUSTOMER_EDITABLE_ADDRESS_FIELDS];
  } else if (
    visibility.kind === 'customers' &&
    !ownsPrefix(visibility, row) &&
    visibility.customerIds.some((customerId) =>
      can(actor, 'address.edit_assigned', { siteId: row.siteId, customerId }),
    )
  ) {
    editableAddressFields = [...ASSIGNED_ADDRESS_FIELDS];
  }
  return {
    canEditNetwork: can(actor, 'network.edit', ref),
    canEditGateways: can(actor, 'network.gateways', ref),
    canWriteAddresses,
    canAllocateAddress: can(actor, 'address.allocate', ref),
    canAssignCustomer:
      can(actor, 'assignment.prefix', ref) || can(actor, 'assignment.address', ref),
    canSeeStaffFields: actor.type === 'staff',
    canImportAddresses: can(actor, 'import.addresses', ref),
    editableAddressFields,
  };
}

function gatewayCustomerDto(gateway: GatewayRecord): GatewayCustomerDto {
  return {
    id: gateway.row.id,
    addressId: gateway.row.ipAddressId,
    address: gateway.addressText,
    role: gateway.row.role,
    groupNo: gateway.row.groupNo,
    priority: gateway.row.priority,
    isDefaultRoute: gateway.row.isDefaultRoute,
    sort: gateway.row.sort,
  };
}

function gatewayStaffDto(gateway: GatewayRecord): GatewayStaffDto {
  return { ...gatewayCustomerDto(gateway), device: gateway.row.device, note: gateway.row.note };
}

export function currentGateways(state: NetworkState, family: 4 | 6): CurrentGateway[] {
  return state.gateways.map((gateway) => ({
    id: gateway.row.id,
    addressId: gateway.row.ipAddressId,
    value: bufferToIp(family, gateway.address),
    address: gateway.addressText,
    role: gateway.row.role,
    groupNo: gateway.row.groupNo,
    priority: gateway.row.priority,
    device: gateway.row.device,
    isDefaultRoute: gateway.row.isDefaultRoute,
    sort: gateway.row.sort,
    note: gateway.row.note,
  }));
}

function dhcpRangeDtos(state: NetworkState, withDescription = true): DhcpRangeDto[] {
  return state.dhcpRanges.map((range) => ({
    id: range.id,
    start: range.startText,
    end: range.endText,
    size: rangeSize(toRange(range.family, range)).toString(),
    description: withDescription ? range.description : null,
  }));
}

export function toNetworkStaffDto(
  actor: Actor,
  visibility: Visibility,
  record: PrefixRecord,
  state: NetworkState,
  usage?: UsageDto,
): NetworkStaffDto {
  const prefix = rowPrefix(record.row);
  const usable = usableRange(prefix);
  return {
    prefix: toStaffDto(record, { usage, childCount: 0 }),
    netmask: formatNetmask(prefix.family, prefix.prefixLen),
    usableFirst: addressText(prefix.family, usable.start),
    usableLast: addressText(prefix.family, usable.end),
    vlan: state.vlan ? { id: state.vlan.id, vid: state.vlan.vid, name: state.vlan.name } : null,
    dnsDomain: state.settings?.dnsDomain ?? null,
    dnsServers: state.dnsServers,
    dhcpMode: state.settings?.dhcpMode ?? 'none',
    dhcpRanges: dhcpRangeDtos(state),
    capabilities: networkCapabilities(actor, visibility, record.row),
    dhcpNote: state.settings?.dhcpNote ?? null,
    gateways: state.gateways.map(gatewayStaffDto),
    settingsVersion: state.settings?.version ?? 1,
  };
}

export function toNetworkCustomerDto(
  actor: Actor,
  visibility: Visibility,
  record: PrefixRecord,
  state: NetworkState,
  usage?: UsageDto,
): NetworkCustomerDto {
  const prefix = rowPrefix(record.row);
  const usable = usableRange(prefix);
  // Geteiltes Netz: dem Kunden gehören hier nur Einzel-IPs (A §2.2, Fußnote 2).
  const shared = !ownsPrefix(visibility, record.row);
  return {
    prefix: toCustomerDto(record, visibility, { usage }),
    netmask: formatNetmask(prefix.family, prefix.prefixLen),
    usableFirst: addressText(prefix.family, usable.start),
    usableLast: addressText(prefix.family, usable.end),
    vlan: state.vlan ? { id: state.vlan.id, vid: state.vlan.vid, name: state.vlan.name } : null,
    dnsDomain: state.settings?.dnsDomain ?? null,
    dnsServers: state.dnsServers,
    dhcpMode: state.settings?.dhcpMode ?? 'none',
    // In geteilten Netzen sind die Vermerke an DHCP-Bereichen Sache des Betreibers.
    dhcpRanges: dhcpRangeDtos(state, !shared),
    capabilities: networkCapabilities(actor, visibility, record.row),
    gateways: state.gateways.map(gatewayCustomerDto),
    shared,
  };
}

export function toNetworkDto<A extends Actor>(
  actor: A,
  visibility: Visibility,
  record: PrefixRecord,
  state: NetworkState,
  usage?: UsageDto,
): NetworkDtoFor<A> {
  return (
    actor.type === 'staff'
      ? toNetworkStaffDto(actor, visibility, record, state, usage)
      : toNetworkCustomerDto(actor, visibility, record, state, usage)
  ) as NetworkDtoFor<A>;
}
