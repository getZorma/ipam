/**
 * AP-07 – freie Blöcke, nächstes freies Netz (Vorschau ohne Sperre, A §3.1) und Auslastung
 * (A §3.4) für IPv4 und IPv6.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { prefixService } from '@/server/services/prefix';
import {
  createAddress,
  createContainer,
  createCustomer,
  createDhcpRange,
  createGateway,
  createNetwork,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectCode } from './support/helpers';

const admin = staffActor('netadmin');
let pool: Awaited<ReturnType<typeof createContainer>>;
let pool6: Awaited<ReturnType<typeof createContainer>>;

beforeAll(async () => {
  // 10.0.0.0/22 mit Belegung .1.0/24, .2.128/25, .3.0/24 → zwei Lücken: .0.0/24 und .2.0/25
  pool = await createContainer('10.0.0.0/22');
  await createNetwork('10.0.1.0/24', { parentId: pool.id });
  await createNetwork('10.0.2.128/25', { parentId: pool.id });
  await createNetwork('10.0.3.0/24', { parentId: pool.id });
  pool6 = await createContainer('2001:db8::/48');
  await createNetwork('2001:db8:0:0::/64', { parentId: pool6.id });
  await createNetwork('2001:db8:0:2::/64', { parentId: pool6.id });
});

describe('freeBlocks', () => {
  it('liefert die freien Blöcke als minimale Liste maximaler CIDR-Blöcke', async () => {
    expect(await prefixService.freeBlocks(admin, pool.id)).toEqual([
      { cidr: '10.0.0.0/24', prefixLen: 24, size: '256' },
      { cidr: '10.0.2.0/25', prefixLen: 25, size: '128' },
    ]);
  });

  it('rechnet IPv6 mit Dezimal-Strings jenseits von 2^53', async () => {
    const blocks = await prefixService.freeBlocks(admin, pool6.id);
    expect(blocks[0]).toEqual({
      cidr: '2001:db8:0:1::/64',
      prefixLen: 64,
      size: (2n ** 64n).toString(),
    });
    expect(blocks.at(-1)).toEqual({
      cidr: '2001:db8:0:8000::/49',
      prefixLen: 49,
      size: (2n ** 79n).toString(),
    });
    const total = blocks.reduce((sum, b) => sum + BigInt(b.size), 0n);
    expect(total).toBe(2n ** 80n - 2n * 2n ** 64n);
  });

  it('gibt es nur für Container', async () => {
    const [network] = await prefixService.children(admin, pool.id);
    expect(network!.kind).toBe('network');
    await expectCode(prefixService.freeBlocks(admin, network!.id), 'prefix_must_be_container');
    await expectCode(prefixService.freeBlocks(admin, 999_999), 'not_found');
  });
});

describe('nextFree', () => {
  it('first_fit nimmt die erste Lücke, best_fit die kleinste passende', async () => {
    const first = await prefixService.nextFree(admin, pool.id, {
      prefixLen: 26,
      count: 1,
      strategy: 'first_fit',
    });
    expect(first.map((b) => b.cidr)).toEqual(['10.0.0.0/26']);
    const best = await prefixService.nextFree(admin, pool.id, {
      prefixLen: 26,
      count: 3,
      strategy: 'best_fit',
    });
    expect(best.map((b) => b.cidr)).toEqual(['10.0.2.0/26', '10.0.2.64/26', '10.0.0.0/26']);
  });

  it('liefert höchstens `count` Blöcke und weniger, wenn der Container erschöpft ist', async () => {
    const many = await prefixService.nextFree(admin, pool.id, {
      prefixLen: 24,
      count: 10,
      strategy: 'first_fit',
    });
    expect(many.map((b) => b.cidr)).toEqual(['10.0.0.0/24']);
    expect(
      await prefixService.nextFree(admin, pool.id, {
        prefixLen: 23,
        count: 1,
        strategy: 'first_fit',
      }),
    ).toEqual([]);
  });

  it('sucht in IPv6-Containern, ohne den Raum zu materialisieren', async () => {
    const blocks = await prefixService.nextFree(admin, pool6.id, {
      prefixLen: 64,
      count: 3,
      strategy: 'first_fit',
    });
    expect(blocks.map((b) => b.cidr)).toEqual([
      '2001:db8:0:1::/64',
      '2001:db8:0:3::/64',
      '2001:db8:0:4::/64',
    ]);
  });

  it('verlangt eine Länge innerhalb des Containers und schreibt nichts', async () => {
    for (const prefixLen of [22, 8, 33]) {
      await expectCode(
        prefixService.nextFree(admin, pool.id, { prefixLen, count: 1, strategy: 'first_fit' }),
        'validation_failed',
      );
    }
    expect(await prefixService.children(admin, pool.id)).toHaveLength(3);
  });
});

describe('usage', () => {
  it('Container: Summe der Kindgrößen / eigene Größe', async () => {
    expect(await prefixService.usage(admin, pool.id)).toEqual({
      unit: 'children',
      used: '640',
      total: '1024',
      percent: 62.5,
    });
  });

  it('IPv6-Container: in /64-Einheiten', async () => {
    expect(await prefixService.usage(admin, pool6.id)).toEqual({
      unit: 'children',
      used: '2',
      total: '65536',
      percent: 0,
    });
  });

  it('IPv4-Netz: belegte Adressen + DHCP-Bereiche / nutzbare Adressen (ohne Doppelzählung)', async () => {
    const network = await createNetwork('10.0.0.0/24', { parentId: pool.id });
    expect(await prefixService.usage(admin, network.id)).toEqual({
      unit: 'addresses',
      used: '0',
      total: '254',
      percent: 0,
    });
    await createGateway(network.id, '10.0.0.1');
    await createAddress(network.id, '10.0.0.10');
    await createDhcpRange(network.id, '10.0.0.100', '10.0.0.149');
    // Liegt im DHCP-Bereich und zählt deshalb nicht zusätzlich.
    await createAddress(network.id, '10.0.0.120', { status: 'dhcp' });
    expect(await prefixService.usage(admin, network.id)).toEqual({
      unit: 'addresses',
      used: '52',
      total: '254',
      percent: 20.5,
    });
    const p2p = await createNetwork('10.0.2.0/31', { parentId: pool.id });
    await createAddress(p2p.id, '10.0.2.0');
    expect(await prefixService.usage(admin, p2p.id)).toMatchObject({
      used: '1',
      total: '2',
      percent: 50,
    });
  });

  it('DHCP-Bereiche eines gelöschten Netzes am selben CIDR zählen nicht mit', async () => {
    const old = await createNetwork('10.0.2.32/27', { parentId: pool.id });
    await createDhcpRange(old.id, '10.0.2.40', '10.0.2.50');
    await prefixService.remove(admin, old.id, { version: 1 });
    const fresh = await createNetwork('10.0.2.32/27', { parentId: pool.id });
    await createAddress(fresh.id, '10.0.2.45');
    expect(await prefixService.usage(admin, fresh.id)).toMatchObject({ used: '1', total: '30' });
  });

  it('IPv6-Netz: nur die Anzahl belegter Adressen, kein Prozentwert', async () => {
    const [network] = await prefixService.children(admin, pool6.id);
    await createAddress(network!.id, '2001:db8::10');
    await createAddress(network!.id, '2001:db8::11');
    expect(await prefixService.usage(admin, network!.id)).toEqual({
      unit: 'count',
      used: '2',
      total: null,
      percent: null,
    });
  });

  it('Kundensicht auf ein geteiltes Netz: nur die eigenen Adressen zählen', async () => {
    const customer = await createCustomer();
    const shared = await createNetwork('10.0.2.64/26', { parentId: pool.id });
    await createAddress(shared.id, '10.0.2.70', { customerId: customer.id });
    await createAddress(shared.id, '10.0.2.71');
    await createAddress(shared.id, '10.0.2.72');
    const actor = customerActor('customer_user', customer.id);
    expect(await prefixService.usage(actor, shared.id)).toEqual({
      unit: 'count',
      used: '1',
      total: null,
      percent: null,
    });
    expect((await prefixService.usage(admin, shared.id)).used).toBe('3');
    const listed = await prefixService.list(actor, { limit: 10, withUsage: true });
    expect(listed.items.map((p) => [p.cidr, p.usage?.used])).toEqual([['10.0.2.64/26', '1']]);
  });
});
