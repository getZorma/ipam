/**
 * Fachregeln für Netzeinstellungen (A §1.2) – reine Funktionen ohne Datenbankzugriff:
 * Zielzustand prüfen und die Gateway-Differenz bilden.
 *
 * Regeln:
 * - Gateway liegt im Netz, ist nicht Netz-/Broadcastadresse (IPv4 außer /31, /32; IPv6:
 *   Subnet-Router-Anycast), liegt in keinem DHCP-Bereich; höchstens ein `primary`;
 *   `fhrp_member` braucht eine VIP (`vrrp_vip`/`hsrp_vip`) mit gleicher Gruppe.
 * - DHCP-Bereiche liegen im Netz, überlappen nicht und enthalten kein Gateway.
 */
import 'server-only';
import {
  type IpAddress,
  type IpPrefix,
  containsAddress,
  isReservedHostAddress,
  parseAddress,
} from '@/lib/ip';
import type {
  DhcpRangeInput,
  GatewayConflict,
  GatewayInput,
  NetworkSettingsInput,
} from '../../contracts/networks';
import type { FieldIssue } from '../../contracts/problem';

export interface TargetGateway extends GatewayInput {
  value: bigint;
  /** Reihenfolge der Eingabe = `sort`. */
  sort: number;
}

export interface TargetDhcpRange {
  start: bigint;
  end: bigint;
  startText: string;
  endText: string;
  description: string | null;
}

export interface TargetState {
  gateways: TargetGateway[];
  dhcpRanges: TargetDhcpRange[];
  /** Eingabefehler (400) – DHCP-Bereiche außerhalb des Netzes, verdreht oder überlappend. */
  issues: FieldIssue[];
  /** Regelverstöße der Gateway-Liste (409 `gateway_conflict`, nicht bestätigbar). */
  conflicts: GatewayConflict[];
}

const VIP_ROLES: readonly string[] = ['vrrp_vip', 'hsrp_vip'];

function parseRange(
  network: IpPrefix,
  input: DhcpRangeInput,
  index: number,
  issues: FieldIssue[],
): TargetDhcpRange | null {
  const path = `settings.dhcpRanges.${index}`;
  const start = parseAddress(input.start);
  const end = parseAddress(input.end);
  if (!containsAddress(network, start) || !containsAddress(network, end)) {
    issues.push({
      path: `${path}.${containsAddress(network, start) ? 'end' : 'start'}`,
      code: 'dhcp_range_outside_network',
      message: 'Der DHCP-Bereich liegt nicht im Netz.',
    });
    return null;
  }
  if (start.value > end.value) {
    issues.push({
      path: `${path}.end`,
      code: 'dhcp_range_reversed',
      message: 'Das Ende des DHCP-Bereichs liegt vor dem Anfang.',
    });
    return null;
  }
  return {
    start: start.value,
    end: end.value,
    startText: input.start,
    endText: input.end,
    description: input.description,
  };
}

/** Prüft den Zielzustand der Einstellungen gegen die Regeln aus A §1.2. */
export function validateTarget(network: IpPrefix, settings: NetworkSettingsInput): TargetState {
  const issues: FieldIssue[] = [];
  const conflicts: GatewayConflict[] = [];

  const dhcpRanges: TargetDhcpRange[] = [];
  settings.dhcpRanges.forEach((input, index) => {
    const range = parseRange(network, input, index, issues);
    if (!range) return;
    if (dhcpRanges.some((other) => range.start <= other.end && other.start <= range.end)) {
      issues.push({
        path: `settings.dhcpRanges.${index}.start`,
        code: 'dhcp_range_overlap',
        message: 'DHCP-Bereiche dürfen sich nicht überlappen.',
      });
      return;
    }
    dhcpRanges.push(range);
  });
  dhcpRanges.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  const gateways: TargetGateway[] = settings.gateways.map((input, sort) => ({
    ...input,
    value: parseAddress(input.address).value,
    sort,
  }));
  const conflict = (gateway: TargetGateway, code: GatewayConflict['code']) =>
    conflicts.push({ address: gateway.address, code, resolvable: false });

  const seen = new Set<bigint>();
  let primarySeen = false;
  for (const gateway of gateways) {
    const address: IpAddress = parseAddress(gateway.address);
    if (!containsAddress(network, address)) {
      conflict(gateway, 'outside_network');
      continue;
    }
    if (seen.has(gateway.value)) conflict(gateway, 'duplicate');
    seen.add(gateway.value);
    if (isReservedHostAddress(network, address)) conflict(gateway, 'reserved_address');
    if (dhcpRanges.some((range) => range.start <= gateway.value && gateway.value <= range.end)) {
      conflict(gateway, 'in_dhcp_range');
    }
    if (gateway.role === 'primary') {
      if (primarySeen) conflict(gateway, 'multiple_primary');
      primarySeen = true;
    }
    if (
      gateway.role === 'fhrp_member' &&
      !gateways.some((vip) => VIP_ROLES.includes(vip.role) && vip.groupNo === gateway.groupNo)
    ) {
      conflict(gateway, 'member_without_vip');
    }
  }
  return { gateways, dhcpRanges, issues, conflicts };
}

// --- Gateway-Differenz ------------------------------------------------------------------

/** Bestehendes Gateway (Zeile aus `network_gateways` samt Adresse). */
export interface CurrentGateway {
  id: number;
  addressId: number;
  value: bigint;
  address: string;
  role: GatewayInput['role'];
  groupNo: number | null;
  priority: number | null;
  device: string | null;
  isDefaultRoute: boolean;
  sort: number;
  note: string | null;
}

export interface GatewayDiff {
  added: TargetGateway[];
  removed: CurrentGateway[];
  modified: { before: CurrentGateway; after: TargetGateway }[];
  /** Irgendeine Änderung an der Gateway-Liste – auch Reihenfolge oder Attribute. */
  changed: boolean;
}

const GATEWAY_ATTRIBUTES = [
  'role',
  'groupNo',
  'priority',
  'device',
  'isDefaultRoute',
  'sort',
  'note',
] as const;

/** Vergleicht die Gateway-Listen über die Adresse. */
export function diffGateways(
  current: readonly CurrentGateway[],
  target: readonly TargetGateway[],
): GatewayDiff {
  const byValue = new Map(current.map((gateway) => [gateway.value, gateway]));
  const targetValues = new Set(target.map((gateway) => gateway.value));
  const added: TargetGateway[] = [];
  const modified: GatewayDiff['modified'] = [];
  const handled = new Set<bigint>();
  for (const gateway of target) {
    // Doppelte Adressen meldet `validateTarget`; hier zählt je Adresse der erste Eintrag.
    if (handled.has(gateway.value)) continue;
    handled.add(gateway.value);
    const before = byValue.get(gateway.value);
    if (!before) added.push(gateway);
    else if (GATEWAY_ATTRIBUTES.some((key) => before[key] !== gateway[key])) {
      modified.push({ before, after: gateway });
    }
  }
  const removed = current.filter((gateway) => !targetValues.has(gateway.value));
  return {
    added,
    removed,
    modified,
    changed: added.length + removed.length + modified.length > 0,
  };
}

/** Gateway als Audit-Wert (ohne technische IDs). */
export function gatewayAuditValue(gateway: CurrentGateway | TargetGateway) {
  return {
    address: gateway.address,
    role: gateway.role,
    groupNo: gateway.groupNo,
    priority: gateway.priority,
    device: gateway.device,
    isDefaultRoute: gateway.isDefaultRoute,
    note: gateway.note,
  };
}
