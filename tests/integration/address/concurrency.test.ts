/**
 * AP-09 – Nebenläufigkeit (A §1.4): Vergabe unter Netzsperre, UNIQUE-Index als Rückfallebene.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  staffActor,
  type TenantFixture,
  createTenantFixture,
  customerActor,
} from '@tests/factories';
import { addressService } from '@/server/services/address';
import { freshNetwork } from './helpers';

let f: TenantFixture;

beforeAll(async () => {
  f = await createTenantFixture();
});

describe('parallele Vergabe', () => {
  it('50 parallele allocate ⇒ 50 verschiedene Adressen, keine Duplikate', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const actors = [staffActor('operator'), customerActor('customer_user', f.customerA.id)];
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        addressService.allocate(actors[i % 2]!, net.network.id, { count: 1, status: 'assigned' }),
      ),
    );
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toEqual([]);
    const addresses = results.flatMap((r) =>
      r.status === 'fulfilled' ? r.value.map((a) => a.address) : [],
    );
    expect(addresses).toHaveLength(50);
    expect(new Set(addresses).size).toBe(50);
    // Lückenlos ab .2 (Gateway .1).
    const hosts = addresses.map((a) => Number(a.split('.')[3])).sort((a, b) => a - b);
    expect(hosts).toEqual(Array.from({ length: 50 }, (_, i) => i + 2));
  });

  it('parallele Mehrfachvergabe (10 × 5) ⇒ 50 verschiedene Adressen', async () => {
    const net = await freshNetwork(f);
    const op = staffActor('operator');
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        addressService.allocate(op, net.network.id, { count: 5, status: 'assigned' }),
      ),
    );
    const addresses = results.flat().map((a) => a.address);
    expect(new Set(addresses).size).toBe(50);
  });

  it('paralleles Anlegen derselben IP ⇒ genau einer gewinnt, Rest address_in_use', async () => {
    const net = await freshNetwork(f);
    const op = staffActor('operator');
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        addressService.create(op, net.network.id, { address: net.ip(77), status: 'assigned' }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'address_in_use' });
    }
  });

  it('paralleles Ändern mit derselben Version ⇒ genau einer gewinnt', async () => {
    const net = await freshNetwork(f);
    const op = staffActor('operator');
    const [created] = await addressService.allocate(op, net.network.id, {
      count: 1,
      status: 'assigned',
    });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        addressService.update(op, created!.id, { version: 1, hostname: `h${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'version_conflict' });
    }
  });
});
