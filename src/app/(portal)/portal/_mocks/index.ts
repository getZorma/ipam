/**
 * Mock-Daten des Kundenportals (Kunde A, Mandant 1) – nur mit `withMockFallback` und
 * IPAM_UI_MOCKS=1 im Einsatz, solange die Services nicht umgesetzt sind. Welle 3 entfernt diese
 * Datei. Alle Objekte sind Kunden-DTOs (keine internen Felder).
 */
import type { AddressCustomerDto, AddressView } from '@/server/contracts/addresses';
import type { AuditCustomerDto } from '@/server/contracts/audit';
import type { NetworkCustomerDto } from '@/server/contracts/networks';
import type { PrefixCustomerDto } from '@/server/contracts/prefixes';
import type { ScopedStatsDto } from '@/server/contracts/search';
import { mockAddresses, mockNetworkForCustomer } from '@/server/mocks/fixtures';

const site = { id: 1, code: 'FRA1', name: 'Frankfurt 1' };

export const mockCustomerNetworks: PrefixCustomerDto[] = [
  {
    id: 4,
    family: 4,
    cidr: '10.1.1.0/24',
    prefixLen: 24,
    kind: 'network',
    name: 'Kunde A – Server',
    description: null,
    status: 'active',
    parentId: null,
    site,
    usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
  },
  {
    id: 9,
    family: 6,
    cidr: '2001:db8:1::/64',
    prefixLen: 64,
    kind: 'network',
    name: null,
    description: null,
    status: 'active',
    parentId: null,
    site,
    usage: { unit: 'count', used: '0', total: null, percent: null },
  },
];

const toCustomerAddress = (
  address: (typeof mockAddresses)[number],
  extra: Partial<AddressCustomerDto> = {},
): AddressCustomerDto => ({
  id: address.id,
  networkId: address.networkId,
  family: address.family,
  address: address.address,
  status: address.status,
  hostname: address.hostname,
  description: address.description,
  mac: address.mac,
  gatewayRole: address.gatewayRole,
  locked: address.locked,
  assigned: address.assigned,
  version: address.version,
  updatedAt: address.updatedAt,
  ...extra,
});

/** Einzeln zugewiesene IPs von Kunde A im geteilten Netz 10.1.3.0/24. */
export const mockCustomerAddresses: AddressCustomerDto[] = [
  toCustomerAddress(mockAddresses[3]!),
  toCustomerAddress(mockAddresses[5]!, { id: 130, locked: true, hostname: 'provider-fw' }),
];

export const mockCustomerAddressView: AddressView<AddressCustomerDto> = {
  rows: mockCustomerAddresses.map((address) => ({ type: 'address' as const, address })),
  nextCursor: null,
};

/** Eigenes (nicht geteiltes) Netz von Kunde A: volle Adresspflege im Rahmen der Kundenrechte. */
export const mockOwnNetwork: NetworkCustomerDto = {
  ...mockNetworkForCustomer,
  prefix: mockCustomerNetworks[0]!,
  netmask: '255.255.255.0',
  usableFirst: '10.1.1.1',
  usableLast: '10.1.1.254',
  dhcpMode: 'none',
  dhcpRanges: [],
  gateways: [],
  shared: false,
  capabilities: {
    ...mockNetworkForCustomer.capabilities,
    canWriteAddresses: true,
    canAllocateAddress: true,
    editableAddressFields: ['hostname', 'description', 'mac', 'status'],
  },
};

export const mockOwnAddressView: AddressView<AddressCustomerDto> = {
  rows: [
    { type: 'free', start: '10.1.1.1', end: '10.1.1.9', count: '9' },
    {
      type: 'address',
      address: { ...mockCustomerAddresses[0]!, networkId: 4, address: '10.1.1.10' },
    },
    { type: 'free', start: '10.1.1.11', end: '10.1.1.254', count: '244' },
  ],
  nextCursor: null,
};

export const mockCustomerStats: ScopedStatsDto = {
  id: 1,
  label: 'Kunde A GmbH',
  families: [
    {
      family: 4,
      containerCount: 0,
      networkCount: 1,
      addressCount: '2',
      usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
    },
    {
      family: 6,
      containerCount: 0,
      networkCount: 1,
      addressCount: '0',
      usage: { unit: 'count', used: '0', total: null, percent: null },
    },
  ],
  generatedAt: '2026-12-19T10:00:00.000Z',
};

export const mockCustomerHistory: AuditCustomerDto[] = [
  {
    id: 1,
    ts: '2026-12-10T09:30:00.000Z',
    actorLabel: 'operator',
    actorIsOperator: true,
    action: 'assignment.prefix.assign',
    entityType: 'prefix',
    entityId: 4,
    entityLabel: '10.1.1.0/24',
    diff: null,
  },
  {
    id: 2,
    ts: '2026-12-11T14:05:00.000Z',
    actorLabel: 'Erika Beispiel',
    actorIsOperator: false,
    action: 'address.update',
    entityType: 'address',
    entityId: 110,
    entityLabel: '10.1.3.10',
    diff: { hostname: [null, 'fw.kunde-a.test'] },
  },
];
