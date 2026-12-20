import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { addressStaffDtoSchema, addressViewRowSchema } from '@/server/contracts/addresses';
import { customerStaffDtoSchema } from '@/server/contracts/customers';
import {
  gatewayCustomerDtoSchema,
  networkCustomerDtoSchema,
  networkStaffDtoSchema,
} from '@/server/contracts/networks';
import { prefixCustomerDtoSchema, prefixStaffDtoSchema } from '@/server/contracts/prefixes';
import { siteDtoSchema } from '@/server/contracts/sites';
import {
  mockAddressView,
  mockAddresses,
  mockNetwork,
  mockNetworkForCustomer,
  mockPrefixes,
} from '@/components/ipam/address/test-fixtures';
import { mockCustomers, mockSites } from './support/stammdaten-fixtures';

// Die Testdaten der Komponententests müssen den Verträgen entsprechen.
describe('DTO-Fixtures der Komponententests', () => {
  it('entsprechen den DTO-Schemata', () => {
    z.array(siteDtoSchema).parse(mockSites);
    z.array(customerStaffDtoSchema).parse(mockCustomers);
    z.array(prefixStaffDtoSchema).parse(mockPrefixes);
    z.array(addressStaffDtoSchema).parse(mockAddresses);
    z.array(addressViewRowSchema(addressStaffDtoSchema)).parse(mockAddressView.rows);
    networkStaffDtoSchema.parse(mockNetwork);
    networkCustomerDtoSchema.parse(mockNetworkForCustomer);
  });

  it('Kunden-DTOs enthalten keine internen Felder', () => {
    expect(() =>
      prefixCustomerDtoSchema.strict().parse(mockNetworkForCustomer.prefix),
    ).not.toThrow();
    for (const gateway of mockNetworkForCustomer.gateways) {
      expect(() => gatewayCustomerDtoSchema.strict().parse(gateway)).not.toThrow();
    }
    const serialized = JSON.stringify(mockNetworkForCustomer);
    for (const secret of [
      'internalNote',
      'device',
      'effectiveCustomer',
      'dhcpNote',
      'staffLocked',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    // Gegenprobe: Das Staff-DTO fällt durch das strikte Kunden-Schema.
    expect(() => prefixCustomerDtoSchema.strict().parse(mockNetwork.prefix)).toThrow();
  });
});
