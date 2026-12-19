/**
 * Gemeinsame Mock-Daten in DTO-Form für die UI-Pakete (AP-11 bis AP-15, B-Seiten).
 * Entspricht inhaltlich `createTenantFixture()` aus tests/factories – so zeigen Mocks und
 * Integrationstests dieselbe kleine Welt. Nur zusammen mit `withMockFallback` verwenden.
 */
import type { AddressStaffDto, AddressView } from '../contracts/addresses';
import type { CustomerStaffDto } from '../contracts/customers';
import type { NetworkCustomerDto, NetworkStaffDto } from '../contracts/networks';
import type { PrefixStaffDto } from '../contracts/prefixes';
import type { SiteDto } from '../contracts/sites';

const stamp = {
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 1,
  updatedAt: '2026-12-10T09:30:00.000Z',
  updatedBy: 1,
};

export const mockSites: SiteDto[] = [
  {
    id: 1,
    code: 'FRA1',
    name: 'Frankfurt 1',
    street: 'Hanauer Landstraße 1',
    zip: '60314',
    city: 'Frankfurt am Main',
    country: 'DE',
    description: null,
    deletedAt: null,
    ...stamp,
  },
  {
    id: 2,
    code: 'BER1',
    name: 'Berlin 1',
    street: null,
    zip: null,
    city: 'Berlin',
    country: 'DE',
    description: 'Zweitstandort',
    deletedAt: null,
    ...stamp,
  },
];

export const mockCustomers: CustomerStaffDto[] = [
  {
    id: 1,
    customerNo: 'K10001',
    name: 'Kunde A GmbH',
    status: 'active',
    contactEmail: 'it@kunde-a.test',
    require2fa: false,
    internalNote: 'Vertrag 4711',
    prefixCount: 2,
    addressCount: 1,
    userCount: 3,
    deletedAt: null,
    ...stamp,
  },
  {
    id: 2,
    customerNo: 'K10002',
    name: 'Kunde B AG',
    status: 'active',
    contactEmail: null,
    require2fa: true,
    internalNote: null,
    prefixCount: 1,
    addressCount: 1,
    userCount: 1,
    deletedAt: null,
    ...stamp,
  },
];

const siteA = { id: 1, code: 'FRA1', name: 'Frankfurt 1' };
const siteB = { id: 2, code: 'BER1', name: 'Berlin 1' };
const refA = { id: 1, label: 'Kunde A GmbH' };
const refB = { id: 2, label: 'Kunde B AG' };

const prefix = (
  id: number,
  cidr: string,
  kind: 'container' | 'network',
  parentId: number | null,
  extra: Partial<PrefixStaffDto> = {},
): PrefixStaffDto => ({
  id,
  family: cidr.includes(':') ? 6 : 4,
  cidr,
  prefixLen: Number(cidr.split('/')[1]),
  kind,
  role: 'standard',
  name: null,
  description: null,
  status: 'active',
  parentId,
  site: null,
  customer: null,
  effectiveCustomer: null,
  internalNote: null,
  version: 1,
  deletedAt: null,
  ...stamp,
  ...extra,
});

/** Flache Liste; die Hierarchie ergibt sich aus `parentId`. */
export const mockPrefixes: PrefixStaffDto[] = [
  prefix(1, '10.0.0.0/8', 'container', null, {
    name: 'RFC1918',
    childCount: 2,
    usage: { unit: 'children', used: '131072', total: '16777216', percent: 0.8 },
  }),
  prefix(2, '10.1.0.0/16', 'container', 1, {
    site: siteA,
    childCount: 3,
    usage: { unit: 'children', used: '768', total: '65536', percent: 1.2 },
  }),
  prefix(3, '10.2.0.0/16', 'container', 1, {
    site: siteB,
    childCount: 1,
    usage: { unit: 'children', used: '256', total: '65536', percent: 0.4 },
  }),
  prefix(4, '10.1.1.0/24', 'network', 2, {
    site: siteA,
    name: 'Kunde A – Server',
    customer: refA,
    effectiveCustomer: refA,
    internalNote: 'intern: Vertrag 4711',
    usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
  }),
  prefix(5, '10.1.2.0/24', 'network', 2, {
    site: siteA,
    name: 'Kunde B – Server',
    customer: refB,
    effectiveCustomer: refB,
    usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
  }),
  prefix(6, '10.1.3.0/24', 'network', 2, {
    site: siteA,
    name: 'Geteiltes Netz',
    usage: { unit: 'addresses', used: '24', total: '254', percent: 9.4 },
  }),
  prefix(7, '10.2.1.0/24', 'network', 3, {
    site: siteB,
    name: 'Berlin intern',
    usage: { unit: 'addresses', used: '0', total: '254', percent: 0 },
  }),
  prefix(8, '2001:db8::/32', 'container', null, {
    name: 'Doku-Prefix',
    childCount: 1,
    usage: { unit: 'children', used: '1', total: '4294967296', percent: 0 },
  }),
  prefix(9, '2001:db8:1::/64', 'network', 8, {
    site: siteA,
    customer: refA,
    effectiveCustomer: refA,
    usage: { unit: 'count', used: '0', total: null, percent: null },
  }),
];

const staffCapabilities = {
  canEditNetwork: true,
  canEditGateways: true,
  canWriteAddresses: true,
  canAllocateAddress: true,
  canAssignCustomer: true,
  canSeeStaffFields: true,
  canImportAddresses: true,
  editableAddressFields: [
    'status',
    'hostname',
    'description',
    'mac',
    'staffLocked',
    'internalNote',
  ],
};

/** Geteiltes Netz 10.1.3.0/24 mit VRRP-Gateways und DHCP-Bereich (Betreibersicht). */
export const mockNetwork: NetworkStaffDto = {
  prefix: mockPrefixes[5]!,
  netmask: '255.255.255.0',
  usableFirst: '10.1.3.1',
  usableLast: '10.1.3.254',
  vlan: { id: 1, vid: 103, name: 'Shared' },
  dnsDomain: 'shared.example.test',
  dnsServers: ['10.0.0.53', '10.0.1.53'],
  dhcpMode: 'server',
  dhcpNote: null,
  dhcpRanges: [{ id: 1, start: '10.1.3.100', end: '10.1.3.119', size: '20', description: 'Gäste' }],
  gateways: [
    {
      id: 1,
      addressId: 101,
      address: '10.1.3.1',
      role: 'vrrp_vip',
      groupNo: 3,
      priority: null,
      isDefaultRoute: true,
      sort: 0,
      device: null,
      note: null,
    },
    {
      id: 2,
      addressId: 102,
      address: '10.1.3.2',
      role: 'fhrp_member',
      groupNo: 3,
      priority: 110,
      isDefaultRoute: false,
      sort: 1,
      device: 'rt-fra1-a',
      note: null,
    },
    {
      id: 3,
      addressId: 103,
      address: '10.1.3.3',
      role: 'fhrp_member',
      groupNo: 3,
      priority: 100,
      isDefaultRoute: false,
      sort: 2,
      device: 'rt-fra1-b',
      note: null,
    },
  ],
  capabilities: staffCapabilities,
  settingsVersion: 1,
};

/** Dasselbe Netz aus Sicht von Kunde A: nur lesend, ohne Geräte, Notizen und fremde Adressen. */
export const mockNetworkForCustomer: NetworkCustomerDto = {
  prefix: {
    id: 6,
    family: 4,
    cidr: '10.1.3.0/24',
    prefixLen: 24,
    kind: 'network',
    name: 'Geteiltes Netz',
    description: null,
    status: 'active',
    parentId: null,
    site: siteA,
  },
  netmask: mockNetwork.netmask,
  usableFirst: mockNetwork.usableFirst,
  usableLast: mockNetwork.usableLast,
  vlan: mockNetwork.vlan,
  dnsDomain: mockNetwork.dnsDomain,
  dnsServers: mockNetwork.dnsServers,
  dhcpMode: mockNetwork.dhcpMode,
  dhcpRanges: mockNetwork.dhcpRanges,
  gateways: mockNetwork.gateways.map(({ device: _device, note: _note, ...gateway }) => gateway),
  shared: true,
  capabilities: {
    canEditNetwork: false,
    canEditGateways: false,
    canWriteAddresses: false,
    canAllocateAddress: false,
    canAssignCustomer: false,
    canSeeStaffFields: false,
    canImportAddresses: false,
    editableAddressFields: ['hostname', 'description'],
  },
};

const address = (
  id: number,
  ip: string,
  extra: Partial<AddressStaffDto> = {},
): AddressStaffDto => ({
  id,
  networkId: 6,
  networkCidr: '10.1.3.0/24',
  family: 4,
  address: ip,
  status: 'assigned',
  hostname: null,
  description: null,
  mac: null,
  gatewayRole: null,
  locked: false,
  assigned: false,
  customer: null,
  staffLocked: false,
  internalNote: null,
  version: 1,
  ...stamp,
  ...extra,
});

export const mockAddresses: AddressStaffDto[] = [
  address(101, '10.1.3.1', { status: 'gateway', gatewayRole: 'vrrp_vip', locked: true }),
  address(102, '10.1.3.2', {
    status: 'gateway',
    gatewayRole: 'fhrp_member',
    hostname: 'rt-fra1-a',
    locked: true,
  }),
  address(103, '10.1.3.3', {
    status: 'gateway',
    gatewayRole: 'fhrp_member',
    hostname: 'rt-fra1-b',
    locked: true,
  }),
  address(110, '10.1.3.10', {
    hostname: 'fw.kunde-a.test',
    customer: refA,
    assigned: true,
    mac: 'aa:bb:cc:00:00:10',
  }),
  address(120, '10.1.3.20', { hostname: 'fw.kunde-b.test', customer: refB, assigned: true }),
  address(130, '10.1.3.30', {
    hostname: 'provider-fw',
    staffLocked: true,
    internalNote: 'nur intern',
    description: 'Provider-Firewall',
  }),
  address(150, '10.1.3.50', { status: 'reserved', description: 'ehem. Gateway' }),
];

/** Tabellenansicht „Adressen pflegen“ mit freien Abschnitten und DHCP-Band. */
export const mockAddressView: AddressView<AddressStaffDto> = {
  rows: [
    { type: 'address', address: mockAddresses[0]! },
    { type: 'address', address: mockAddresses[1]! },
    { type: 'address', address: mockAddresses[2]! },
    { type: 'free', start: '10.1.3.4', end: '10.1.3.9', count: '6' },
    { type: 'address', address: mockAddresses[3]! },
    { type: 'free', start: '10.1.3.11', end: '10.1.3.19', count: '9' },
    { type: 'address', address: mockAddresses[4]! },
    { type: 'free', start: '10.1.3.21', end: '10.1.3.29', count: '9' },
    { type: 'address', address: mockAddresses[5]! },
    { type: 'free', start: '10.1.3.31', end: '10.1.3.49', count: '19' },
    { type: 'address', address: mockAddresses[6]! },
    { type: 'free', start: '10.1.3.51', end: '10.1.3.99', count: '49' },
    {
      type: 'dhcp_range',
      rangeId: 1,
      start: '10.1.3.100',
      end: '10.1.3.119',
      count: '20',
      description: 'Gäste',
    },
    { type: 'free', start: '10.1.3.120', end: '10.1.3.254', count: '135' },
  ],
  nextCursor: null,
};
