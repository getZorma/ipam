/**
 * Plausible Ergebnisse schreibender Actions, solange `addressService`/`networkService` noch
 * `not implemented` melden (nur mit IPAM_UI_MOCKS=1). Wird in Welle 3 entfernt.
 */
import type { AddressStaffDto } from '@/server/contracts/addresses';
import type {
  EditNetworkInput,
  EditNetworkPreviewDto,
  NetworkStaffDto,
} from '@/server/contracts/networks';
import { mockAddresses, mockNetwork } from '@/server/mocks/fixtures';

export function mockUpdatedAddress(id: number, patch: Partial<AddressStaffDto>): AddressStaffDto {
  const base = mockAddresses.find((address) => address.id === id) ?? mockAddresses[3]!;
  return { ...base, ...patch, version: base.version + 1, updatedAt: new Date().toISOString() };
}

export function mockNewAddress(address: string, patch: Partial<AddressStaffDto>): AddressStaffDto {
  return {
    ...mockAddresses[3]!,
    id: 9000 + Number(address.split('.').pop() ?? 0),
    address,
    hostname: null,
    description: null,
    mac: null,
    customer: null,
    assigned: false,
    ...patch,
    version: 1,
  };
}

/** Naive Differenz gegen das Mock-Netz – genug für die Prüfseite im Mock-Betrieb. */
export function mockPreview(input: Omit<EditNetworkInput, 'reason'>): EditNetworkPreviewDto {
  const current: NetworkStaffDto = mockNetwork;
  const before = new Map(current.gateways.map((gateway) => [gateway.address, gateway]));
  const after = new Map(input.settings.gateways.map((gateway) => [gateway.address, gateway]));
  const gateways: EditNetworkPreviewDto['gateways'] = [];
  for (const [address, gateway] of after) {
    const old = before.get(address);
    if (!old) gateways.push({ change: 'added', address, before: null, after: gateway });
    else if (
      old.role !== gateway.role ||
      old.groupNo !== gateway.groupNo ||
      old.priority !== gateway.priority ||
      old.isDefaultRoute !== gateway.isDefaultRoute
    )
      gateways.push({ change: 'modified', address, before: old, after: gateway });
  }
  for (const [address, old] of before) {
    if (!after.has(address))
      gateways.push({ change: 'removed', address, before: old, after: null });
  }
  const fields: EditNetworkPreviewDto['fields'] = [];
  if ((input.name ?? null) !== current.prefix.name)
    fields.push({ field: 'name', before: current.prefix.name, after: input.name });
  if ((input.settings.dnsDomain ?? null) !== current.dnsDomain)
    fields.push({ field: 'dnsDomain', before: current.dnsDomain, after: input.settings.dnsDomain });
  const gatewaysChanged = gateways.length > 0;
  return {
    fields,
    gateways,
    dhcpRangesChanged:
      JSON.stringify(input.settings.dhcpRanges.map((r) => [r.start, r.end])) !==
      JSON.stringify(current.dhcpRanges.map((r) => [r.start, r.end])),
    dnsChanged: input.settings.dnsServers.join() !== current.dnsServers.join(),
    gatewaysChanged,
    requiresReauth: gatewaysChanged,
    conflicts: [],
    warnings: input.settings.gateways.length === 0 ? ['no_gateway'] : [],
    committable: true,
  };
}
