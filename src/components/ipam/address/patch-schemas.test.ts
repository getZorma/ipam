import { describe, expect, it } from 'vitest';
import {
  bulkAddressCustomerPatchSchema,
  bulkAddressStaffPatchSchema,
  updateAddressCustomerPatchSchema,
  updateAddressStaffPatchSchema,
} from './patch-schemas';

describe('Patch-Schemata der Adresspflege', () => {
  it('setzen keinen Standard-Status bei Teiländerungen', () => {
    expect(updateAddressStaffPatchSchema.parse({ version: 1, hostname: 'a.test' })).toEqual({
      version: 1,
      hostname: 'a.test',
    });
    expect(
      bulkAddressStaffPatchSchema.parse({
        action: 'update',
        ids: [1],
        patch: { description: 'x' },
      }),
    ).toEqual({ action: 'update', ids: [1], patch: { description: 'x' } });
  });

  it('Kunden: Gateway-Status, Betreiberfelder und unbekannte Felder werden abgelehnt', () => {
    const base = { version: 1 };
    expect(updateAddressCustomerPatchSchema.safeParse({ ...base, status: 'gateway' }).success).toBe(
      false,
    );
    expect(updateAddressCustomerPatchSchema.safeParse({ ...base, status: 'dhcp' }).success).toBe(
      false,
    );
    expect(updateAddressCustomerPatchSchema.safeParse({ ...base, staffLocked: true }).success).toBe(
      false,
    );
    expect(updateAddressCustomerPatchSchema.safeParse({ ...base, internalNote: 'x' }).success).toBe(
      false,
    );
    expect(
      updateAddressCustomerPatchSchema.safeParse({ ...base, status: 'reserved' }).success,
    ).toBe(true);
    expect(
      bulkAddressCustomerPatchSchema.safeParse({
        action: 'update',
        ids: [1],
        patch: { staffLocked: true },
      }).success,
    ).toBe(false);
  });

  it('Betreiber: status gateway ist nie zulässig', () => {
    expect(updateAddressStaffPatchSchema.safeParse({ version: 1, status: 'gateway' }).success).toBe(
      false,
    );
  });
});
