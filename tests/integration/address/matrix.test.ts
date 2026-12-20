/**
 * AP-09 – Rechte je Rolle (Matrix A §2.2 Zeilen 9–13, E1), Gateway-Schutz Ebene 3 für jede
 * schreibende Funktion × Rolle und Mandantentest (Kunde B gegen Objekte von Kunde A ⇒ 404).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { matrixRow, type Permission } from '@/server/authz/permissions';
import type { Actor } from '@/server/authz/types';
import type { Role } from '@/server/contracts/enums';
import { addressService } from '@/server/services/address';
import {
  type TenantFixture,
  actorsForMatrix,
  createTenantFixture,
  customerActor,
} from '@tests/factories';
import { addressRow, createAddress, freshNetwork } from './helpers';

let f: TenantFixture;
let actors: Record<Role, Actor>;
/** Zusätzlich: lesender Kundenbenutzer (Readonly mit Kunden-Scope). */
let roles: [string, Actor][];

beforeAll(async () => {
  f = await createTenantFixture();
  actors = actorsForMatrix({ customerId: f.customerA.id });
  roles = [
    ...Object.entries(actors),
    ['readonly@customer', customerActor('readonly', f.customerA.id)],
  ];
});

const allowedBy = (permission: Permission, name: string): boolean => {
  if (name === 'readonly@customer') return matrixRow(permission).access === 'read';
  return matrixRow(permission).cells[name as Role] !== 'deny';
};

describe('Gateway-Schutz (Zeile 11): 409 gateway_protected für jede Rolle', () => {
  const operations: [string, (actor: Actor, gatewayAddressId: number) => Promise<unknown>][] = [
    ['update', (a, id) => addressService.update(a, id, { version: 1, hostname: 'x' })],
    ['release', (a, id) => addressService.release(a, id, { version: 1 })],
    [
      'bulk update',
      (a, id) => addressService.bulk(a, { action: 'update', ids: [id], patch: { hostname: 'x' } }),
    ],
    ['bulk release', (a, id) => addressService.bulk(a, { action: 'release', ids: [id] })],
    [
      'create',
      (a) => addressService.create(a, f.netA.id, { address: '10.1.1.1', status: 'assigned' }),
    ],
  ];

  it.each(['superadmin', 'netadmin', 'operator', 'readonly', 'customer_admin', 'customer_user'])(
    '%s',
    async (role) => {
      const actor = actors[role as Role];
      for (const [name, run] of operations) {
        await expect(run(actor, f.gatewayA.addressId), name).rejects.toMatchObject({
          code: 'gateway_protected',
          status: 409,
        });
      }
      const row = await addressRow(f.gatewayA.addressId);
      expect(row).toMatchObject({ status: 'gateway', hostname: null, version: 1 });
    },
  );

  it('readonly@customer', async () => {
    const actor = customerActor('readonly', f.customerA.id);
    for (const [name, run] of operations) {
      await expect(run(actor, f.gatewayA.addressId), name).rejects.toMatchObject({
        code: 'gateway_protected',
      });
    }
  });

  it('Bulk mit Gateway unter normalen Zeilen ändert nichts', async () => {
    await expect(
      addressService.bulk(actors.superadmin, {
        action: 'release',
        ids: [f.addressA.id, f.gatewayA.addressId],
      }),
    ).rejects.toMatchObject({
      code: 'gateway_protected',
      details: { errors: [{ id: f.gatewayA.addressId, code: 'gateway_protected' }] },
    });
    expect(await addressRow(f.addressA.id)).not.toBeNull();
  });

  it('allocate und nextFree vergeben nie die Gateway-Adresse', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const next = await addressService.nextFree(actors.superadmin, net.network.id, { count: 1 });
    expect(next).toEqual([net.ip(2)]);
    const allocated = await addressService.allocate(actors.customer_user, net.network.id, {
      count: 1,
      status: 'assigned',
    });
    expect(allocated.map((a) => a.address)).toEqual([net.ip(2)]);
  });
});

describe('Matrix je Rolle', () => {
  it('E1 address.read: Adresse im eigenen Netz lesen', async () => {
    for (const [name, actor] of roles) {
      const allowed = allowedBy('address.read', name);
      const result = addressService.get(actor, f.addressA.id);
      if (allowed) await expect(result, name).resolves.toMatchObject({ address: '10.1.1.10' });
      else await expect(result, name).rejects.toMatchObject({ status: 403 });
    }
  });

  it('Zeile 9 address.write: anlegen, ändern, freigeben im eigenen Netz', async () => {
    for (const [name, actor] of roles) {
      const net = await freshNetwork(f, { customerId: f.customerA.id });
      const existing = await createAddress(net.network.id, net.ip(20));
      const allowed = allowedBy('address.write', name);
      const create = addressService.create(actor, net.network.id, {
        address: net.ip(10),
        status: 'assigned',
      });
      const update = () =>
        addressService.update(actor, existing.id, { version: 1, mac: 'aa:bb:cc:dd:ee:20' });
      const release = () => addressService.release(actor, existing.id, { version: 2 });
      if (allowed) {
        await expect(create, name).resolves.toMatchObject({ address: net.ip(10) });
        await expect(update(), name).resolves.toMatchObject({ mac: 'aa:bb:cc:dd:ee:20' });
        await expect(release(), name).resolves.toBeUndefined();
      } else {
        await expect(create, name).rejects.toMatchObject({ code: 'forbidden', status: 403 });
        await expect(update(), name).rejects.toMatchObject({ code: 'forbidden' });
        await expect(release(), name).rejects.toMatchObject({ code: 'forbidden' });
      }
    }
  });

  it('Zeile 10 address.edit_assigned: Hostname einer einzeln zugewiesenen IP', async () => {
    let host = 100;
    for (const [name, actor] of roles) {
      const row = await createAddress(f.netShared.id, `10.1.3.${host++}`, {
        customerId: f.customerA.id,
      });
      const result = addressService.update(actor, row.id, { version: 1, hostname: 'h1' });
      if (allowedBy('address.edit_assigned', name)) {
        await expect(result, name).resolves.toMatchObject({ hostname: 'h1' });
      } else {
        await expect(result, name).rejects.toMatchObject({ code: 'forbidden' });
      }
    }
  });

  it('Zeile 12 address.staff_fields: staff_locked und interne Notiz', async () => {
    for (const [name, actor] of roles) {
      const net = await freshNetwork(f, { customerId: f.customerA.id });
      const row = await createAddress(net.network.id, net.ip(30));
      const result = addressService.update(actor, row.id, {
        version: 1,
        staffLocked: true,
        internalNote: 'intern',
      } as never);
      if (allowedBy('address.staff_fields', name)) {
        await expect(result, name).resolves.toMatchObject({ staffLocked: true });
      } else {
        // Kunden kennen die Felder im Schema nicht (400), Readonly hat kein Recht (403).
        await expect(result, name).rejects.toMatchObject({
          code: actor.type === 'customer' ? 'validation_failed' : 'forbidden',
        });
      }
    }
  });

  it('Zeile 13 address.allocate: nächste freie IP suchen und belegen', async () => {
    for (const [name, actor] of roles) {
      const net = await freshNetwork(f, { customerId: f.customerA.id });
      const preview = addressService.nextFree(actor, net.network.id, { count: 1 });
      const allocate = addressService.allocate(actor, net.network.id, {
        count: 1,
        status: 'assigned',
      });
      if (allowedBy('address.allocate', name)) {
        await expect(preview, name).resolves.toEqual([net.ip(2)]);
        await expect(allocate, name).resolves.toHaveLength(1);
      } else {
        await expect(preview, name).rejects.toMatchObject({ code: 'forbidden' });
        await expect(allocate, name).rejects.toMatchObject({ code: 'forbidden' });
      }
    }
  });
});

describe('Mandantentest: Kunde B gegen Objekte von Kunde A ⇒ 404', () => {
  it.each(['customer_admin', 'customer_user', 'readonly'] as const)('%s', async (role) => {
    const b = customerActor(role, f.customerB.id);
    const id = f.addressA.id;
    const calls: [string, () => Promise<unknown>][] = [
      ['get', () => addressService.get(b, id)],
      ['update', () => addressService.update(b, id, { version: 1, hostname: 'x' })],
      ['release', () => addressService.release(b, id, { version: 1 })],
      [
        'bulk',
        () => addressService.bulk(b, { action: 'update', ids: [id], patch: { hostname: 'x' } }),
      ],
      ['listInNetwork', () => addressService.listInNetwork(b, f.netA.id, { limit: 10 })],
      ['networkView', () => addressService.networkView(b, f.netA.id, { limit: 10 })],
      ['nextFree', () => addressService.nextFree(b, f.netA.id, { count: 1 })],
      [
        'create',
        () => addressService.create(b, f.netA.id, { address: '10.1.1.99', status: 'assigned' }),
      ],
      ['allocate', () => addressService.allocate(b, f.netA.id, { count: 1, status: 'assigned' })],
      ['get gateway', () => addressService.get(b, f.gatewayA.addressId)],
      ['update shared A', () => addressService.update(b, f.sharedA.id, { version: 1 })],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toMatchObject({ code: 'not_found', status: 404 });
    }
    expect((await addressRow(id))?.hostname).toBe('web.kunde-a.test');
  });
});
