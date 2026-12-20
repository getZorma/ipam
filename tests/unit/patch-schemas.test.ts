/**
 * PATCH-Schemata dürfen keine Standardwerte einsetzen: `.partial()` behält in Zod 4 die
 * `.default()`-Werte, und ein Teil-Update würde dann Felder stillschweigend zurücksetzen
 * (Adresse → `assigned`, Kunde → entsperrt, Container → `active`, Pool → nicht Standard).
 */
import { describe, expect, test } from 'vitest';
import {
  bulkAddressCustomerInputSchema,
  bulkAddressStaffInputSchema,
  updateAddressCustomerInputSchema,
  updateAddressStaffInputSchema,
} from '@/server/contracts/addresses';
import { updateCustomerInputSchema } from '@/server/contracts/customers';
import { updateContainerInputSchema } from '@/server/contracts/prefixes';
import { updateSiteInputSchema, updateVlanInputSchema } from '@/server/contracts/sites';
import { updateVpnPoolInputSchema } from '@/server/contracts/vpn';

const cases: [string, { parse(v: unknown): unknown }, Record<string, unknown>][] = [
  ['address staff', updateAddressStaffInputSchema, { version: 1 }],
  ['address customer', updateAddressCustomerInputSchema, { version: 1 }],
  ['customer', updateCustomerInputSchema, {}],
  ['container', updateContainerInputSchema, { version: 1 }],
  ['site', updateSiteInputSchema, {}],
  ['vlan', updateVlanInputSchema, {}],
  ['vpn pool', updateVpnPoolInputSchema, {}],
];

describe('PATCH-Schemata ohne Standardwerte', () => {
  test.each(cases)('%s', (_name, schema, input) => {
    expect(schema.parse(input)).toEqual(input);
  });

  test('Bulk-Patch für Adressen', () => {
    for (const schema of [bulkAddressStaffInputSchema, bulkAddressCustomerInputSchema]) {
      const parsed = schema.parse({ action: 'update', ids: [1], patch: {} });
      expect(parsed).toEqual({ action: 'update', ids: [1], patch: {} });
    }
  });
});
