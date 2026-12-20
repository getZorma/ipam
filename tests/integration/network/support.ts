/** Eingaben und Helfer der Netz-Tests (AP-08). */
import type {
  CreateNetworkInput,
  EditNetworkInput,
  GatewayInput,
  NetworkSettingsInput,
  NetworkStaffDto,
} from '@/server/contracts/networks';

export const settings = (over: Partial<NetworkSettingsInput> = {}): NetworkSettingsInput => ({
  vlanId: null,
  dnsDomain: null,
  dnsServers: [],
  dhcpMode: 'none',
  dhcpNote: null,
  dhcpRanges: [],
  gateways: [],
  ...over,
});

export const gw = (address: string, over: Partial<GatewayInput> = {}): GatewayInput => ({
  address,
  role: 'primary',
  groupNo: null,
  priority: null,
  device: null,
  isDefaultRoute: false,
  note: null,
  ...over,
});

export const networkInput = (
  cidr: string,
  over: Partial<CreateNetworkInput> = {},
): CreateNetworkInput => ({
  cidr,
  name: null,
  description: null,
  siteId: null,
  status: 'active',
  internalNote: null,
  role: 'standard',
  settings: settings(),
  ...over,
});

/** Vollständiger Zielzustand aus dem aktuellen Stand – Ausgangspunkt für gezielte Änderungen. */
export function editFrom(
  dto: NetworkStaffDto,
  over: Partial<Omit<EditNetworkInput, 'settings'>> & {
    settings?: Partial<NetworkSettingsInput>;
  } = {},
): EditNetworkInput {
  const { settings: settingsOver, ...rest } = over;
  return {
    version: dto.prefix.version,
    name: dto.prefix.name,
    description: dto.prefix.description,
    siteId: dto.prefix.site?.id ?? null,
    status: dto.prefix.status,
    internalNote: dto.prefix.internalNote,
    reason: 'Testgrund für die Änderung',
    removedGatewayMode: 'reserve',
    confirmTakeover: [],
    ...rest,
    settings: {
      vlanId: dto.vlan?.id ?? null,
      dnsDomain: dto.dnsDomain,
      dnsServers: dto.dnsServers,
      dhcpMode: dto.dhcpMode,
      dhcpNote: dto.dhcpNote,
      dhcpRanges: dto.dhcpRanges.map((r) => ({
        start: r.start,
        end: r.end,
        description: r.description,
      })),
      gateways: dto.gateways.map((g) => ({
        address: g.address,
        role: g.role,
        groupNo: g.groupNo,
        priority: g.priority,
        device: g.device,
        isDefaultRoute: g.isDefaultRoute,
        note: g.note,
      })),
      ...settingsOver,
    },
  };
}

export const REASON = 'Inbetriebnahme des Netzes';
/** Anmeldung, die älter ist als das Re-Auth-Fenster für Gateway-Änderungen (15 min). */
export const staleAuth = () => new Date(Date.now() - 16 * 60_000);
