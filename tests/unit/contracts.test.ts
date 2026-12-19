/**
 * Verträge: strikte Eingabeschemata je Zielgruppe (Gateway-Schutz Ebene 2, Plan A §2.3).
 */
import { describe, expect, it } from 'vitest';
import {
  addressSchemasFor,
  createAddressCustomerInputSchema,
  createAddressStaffInputSchema,
  updateAddressCustomerInputSchema,
} from '@/server/contracts/addresses';
import {
  cidrStringSchema,
  ipAddressStringSchema,
  macStringSchema,
} from '@/server/contracts/common';
import { createNetworkInputSchema, editNetworkInputSchema } from '@/server/contracts/networks';
import { createContainerInputSchema } from '@/server/contracts/prefixes';
import { createUserInputSchema } from '@/server/contracts/users';

describe('gemeinsame Bausteine', () => {
  it('normalisieren IP, CIDR und MAC', () => {
    expect(ipAddressStringSchema.parse(' 2001:0DB8::0001 ')).toBe('2001:db8::1');
    expect(cidrStringSchema.parse('10.0.0.0/24')).toBe('10.0.0.0/24');
    expect(macStringSchema.parse('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(ipAddressStringSchema.safeParse('10.0.0').success).toBe(false);
    expect(cidrStringSchema.safeParse('10.0.0.1/24').success).toBe(false);
  });
});

describe('Adress-Schemata', () => {
  it('kennen den Status „gateway“ nicht – weder für Betrieb noch für Kunden', () => {
    for (const schema of [createAddressStaffInputSchema, createAddressCustomerInputSchema]) {
      expect(schema.safeParse({ address: '10.0.0.1', status: 'gateway' }).success).toBe(false);
    }
    expect(
      updateAddressCustomerInputSchema.safeParse({ version: 1, status: 'gateway' }).success,
    ).toBe(false);
    expect(
      addressSchemasFor('staff').update.safeParse({ version: 1, status: 'gateway' }).success,
    ).toBe(false);
  });

  it('lehnen unbekannte Felder ab, statt sie zu ignorieren', () => {
    const base = { address: '10.0.0.5' };
    expect(createAddressStaffInputSchema.safeParse({ ...base, prefixId: 3 }).success).toBe(false);
    expect(createAddressStaffInputSchema.safeParse({ ...base, customerId: 3 }).success).toBe(false);
    expect(createAddressStaffInputSchema.safeParse(base).success).toBe(true);
  });

  it('Kunden dürfen nur hostname, description, mac und status (assigned/reserved) setzen', () => {
    const ok = { address: '10.0.0.5', hostname: 'Web01.Example.test', status: 'reserved' };
    expect(createAddressCustomerInputSchema.parse(ok)).toMatchObject({
      hostname: 'web01.example.test',
    });
    for (const forbidden of [{ staffLocked: true }, { internalNote: 'x' }, { status: 'dhcp' }]) {
      expect(createAddressCustomerInputSchema.safeParse({ ...ok, ...forbidden }).success).toBe(
        false,
      );
    }
    expect(
      addressSchemasFor('customer').bulk.safeParse({
        action: 'update',
        ids: [1],
        patch: { staffLocked: false },
      }).success,
    ).toBe(false);
    expect(
      addressSchemasFor('staff').bulk.safeParse({
        action: 'update',
        ids: [1],
        patch: { staffLocked: false },
      }).success,
    ).toBe(true);
  });
});

describe('Netz-Schemata', () => {
  const settings = { gateways: [{ address: '10.0.0.1', role: 'primary' }] };

  it('„Netz bearbeiten“ verlangt Version und Begründung', () => {
    expect(editNetworkInputSchema.safeParse({ version: 1, settings }).success).toBe(false);
    expect(editNetworkInputSchema.safeParse({ version: 1, settings, reason: 'ok' }).success).toBe(
      false,
    );
    const parsed = editNetworkInputSchema.parse({
      version: 1,
      settings,
      reason: 'Router getauscht',
    });
    expect(parsed.removedGatewayMode).toBe('reserve');
    expect(parsed.settings.gateways[0]).toMatchObject({
      address: '10.0.0.1',
      isDefaultRoute: false,
    });
  });

  it('erlaubt 0..n Gateways und lehnt unbekannte Felder ab', () => {
    expect(
      createNetworkInputSchema.parse({ cidr: '10.0.0.0/24', settings: {} }).settings.gateways,
    ).toEqual([]);
    expect(
      createNetworkInputSchema.safeParse({ cidr: '10.0.0.0/24', settings: {}, parentId: 1 })
        .success,
    ).toBe(false);
    expect(
      createNetworkInputSchema.safeParse({
        cidr: '10.0.0.0/24',
        settings: { gateways: [{ address: '10.0.0.1', role: 'chef' }] },
      }).success,
    ).toBe(false);
  });

  it('Container kennen weder kind noch parentId noch Kunden', () => {
    expect(createContainerInputSchema.safeParse({ cidr: '10.0.0.0/8' }).success).toBe(true);
    for (const extra of [{ kind: 'network' }, { parentId: 1 }, { customerId: 1 }, { vrfId: 1 }]) {
      expect(createContainerInputSchema.safeParse({ cidr: '10.0.0.0/8', ...extra }).success).toBe(
        false,
      );
    }
  });
});

describe('Benutzer-Schemata', () => {
  it('Kundenbenutzer brauchen einen Kunden, Betreiber dürfen keinen haben', () => {
    const base = { email: 'A@Example.test', displayName: 'A' };
    expect(createUserInputSchema.parse({ ...base, type: 'staff' }).email).toBe('a@example.test');
    expect(createUserInputSchema.safeParse({ ...base, type: 'customer' }).success).toBe(false);
    expect(createUserInputSchema.safeParse({ ...base, type: 'staff', customerId: 1 }).success).toBe(
      false,
    );
    expect(
      createUserInputSchema.safeParse({ ...base, type: 'customer', customerId: 1 }).success,
    ).toBe(true);
  });
});
