/**
 * AP-07 – Löschen (Papierkorb) und Wiederherstellen: Container – Kinder rücken auf; Netz – nur
 * ohne Adressen (außer Gateways) und ohne Kundenzuweisung, Snapshot ins Audit, Gateway-Zeilen
 * entfernt. Wiederherstellen prüft Überlappung neu und schlägt die Gateways vor.
 */
import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { prefixService } from '@/server/services/prefix';
import {
  createAddress,
  createContainer,
  createCustomer,
  createDhcpRange,
  createGateway,
  createNetwork,
  createSite,
  createVlan,
  staffActor,
} from '@tests/factories';
import {
  addressesOf,
  auditFor,
  expectCode,
  gatewayRowsOf,
  parentMap,
  prefixByCidr,
  prefixById,
} from './support/helpers';

vi.mock('@/lib/ip', async (importOriginal) =>
  (await import('./support/ip-lib')).withAlgorithmFallback(await importOriginal<object>()),
);

const admin = staffActor('netadmin');
const container = (cidr: string, extra: Record<string, unknown> = {}) =>
  prefixService.createContainer(admin, { cidr, status: 'active', ...extra });

describe('Container löschen', () => {
  it('lässt die Kinder zum Großelternteil aufrücken', async () => {
    const root = await container('10.0.0.0/8');
    const middle = await container('10.1.0.0/16');
    const a = await container('10.1.1.0/24');
    const b = await createNetwork('10.1.2.0/24', { parentId: middle.id });

    await prefixService.remove(admin, middle.id, { version: middle.version });

    expect(await parentMap(4)).toEqual({
      '10.0.0.0/8': null,
      '10.1.1.0/24': '10.0.0.0/8',
      '10.1.2.0/24': '10.0.0.0/8',
    });
    const deleted = await prefixById(middle.id);
    expect(deleted.deletedAt).toBeInstanceOf(Date);
    expect(deleted.deletedBy).toBe(admin.userId);
    await expectCode(prefixService.get(admin, middle.id), 'not_found');

    const [entry] = await auditFor(middle.id, 'prefix.delete');
    expect(entry!.diff).toMatchObject({ snapshot: { cidr: '10.1.0.0/16', movedChildren: 2 } });
    for (const child of [a, b]) {
      const [moved] = await auditFor(child.id, 'prefix.reparent');
      expect(moved!.diff).toEqual({ parentId: [middle.id, root.id] });
    }
  });

  it('löscht eine Wurzel – die Kinder werden selbst zur obersten Ebene', async () => {
    const root = await container('2001:db8::/32');
    await container('2001:db8:1::/48');
    await prefixService.remove(admin, root.id, { version: root.version });
    expect(await parentMap(6)).toEqual({ '2001:db8:1::/48': null });
  });

  it('prüft die Version und lehnt zugewiesene Container ab', async () => {
    const customer = await createCustomer();
    const stale = await container('10.2.0.0/16');
    await prefixService.updateContainer(admin, stale.id, { version: 1, name: 'geändert' });
    await expectCode(prefixService.remove(admin, stale.id, { version: 1 }), 'version_conflict');

    const assigned = await createContainer('10.3.0.0/16', {
      customerId: customer.id,
      parentId: (await prefixByCidr('10.0.0.0/8'))!.id,
    });
    await expectCode(
      prefixService.remove(admin, assigned.id, { version: 1 }),
      'assigned_to_customer',
    );
    expect((await prefixById(assigned.id)).deletedAt).toBeNull();
  });
});

describe('Netz löschen', () => {
  it('lehnt Netze mit Adressen (außer Gateways) und mit Kundenzuweisung ab', async () => {
    const parent = (await prefixByCidr('10.0.0.0/8'))!;
    const customer = await createCustomer();
    const occupied = await createNetwork('10.10.1.0/24', { parentId: parent.id });
    await createGateway(occupied.id, '10.10.1.1');
    await createAddress(occupied.id, '10.10.1.10');
    const err = (await expectCode(
      prefixService.remove(admin, occupied.id, { version: 1 }),
      'network_not_empty',
    )) as { details?: unknown };
    expect(err.details).toEqual({ addresses: 1 });

    const assigned = await createNetwork('10.10.2.0/24', {
      parentId: parent.id,
      customerId: customer.id,
    });
    await expectCode(
      prefixService.remove(admin, assigned.id, { version: 1 }),
      'assigned_to_customer',
    );
    expect((await prefixById(occupied.id)).deletedAt).toBeNull();
    expect(await gatewayRowsOf(occupied.id)).toHaveLength(1);
  });

  it('schreibt Einstellungen und Gateways als Snapshot ins Audit und entfernt die Gateway-Zeilen', async () => {
    const site = await createSite();
    const vlan = await createVlan(site.id);
    const parent = await container('10.20.0.0/16', { siteId: site.id });
    const network = await createNetwork('10.20.1.0/24', {
      parentId: parent.id,
      siteId: site.id,
      vlanId: vlan.id,
      dnsDomain: 'lan.example.test',
      dnsServers: ['10.20.1.53', '2001:db8::53'],
      dhcpMode: 'server',
      name: 'Büro',
    });
    await createDhcpRange(network.id, '10.20.1.100', '10.20.1.199');
    await createGateway(network.id, '10.20.1.1', { role: 'vrrp_vip', groupNo: 7, sort: 0 });
    await createGateway(network.id, '10.20.1.2', {
      role: 'fhrp_member',
      groupNo: 7,
      priority: 110,
      device: 'rtr-a',
      isDefaultRoute: false,
      sort: 1,
    });

    await prefixService.remove(admin, network.id, { version: 1 });

    expect(await gatewayRowsOf(network.id)).toHaveLength(0);
    expect(await addressesOf(network.id)).toHaveLength(0);
    const [entry] = await auditFor(network.id, 'network.delete');
    expect(entry).toMatchObject({
      entityType: 'network',
      entityLabel: '10.20.1.0/24',
      siteId: site.id,
    });
    expect(entry!.diff).toMatchObject({
      snapshot: {
        cidr: '10.20.1.0/24',
        name: 'Büro',
        settings: { vlanId: vlan.id, dnsDomain: 'lan.example.test', dhcpMode: 'server' },
        dnsServers: ['10.20.1.53', '2001:db8::53'],
        dhcpRanges: [{ start: '10.20.1.100', end: '10.20.1.199' }],
        gateways: [
          { address: '10.20.1.1', role: 'vrrp_vip', groupNo: 7, isDefaultRoute: true },
          {
            address: '10.20.1.2',
            role: 'fhrp_member',
            groupNo: 7,
            priority: 110,
            device: 'rtr-a',
            isDefaultRoute: false,
          },
        ],
      },
    });
    // Die Sitzungsvariable des Trigger-Kontexts ist nach dem Lauf zurückgesetzt.
    const [rows] = await getDb().execute(sql`SELECT @ipam_network_edit AS v`);
    expect((rows as unknown as { v: unknown }[])[0]!.v).toBeNull();
  });
});

describe('Wiederherstellen', () => {
  it('stellt ein Netz mit Einstellungen her und schlägt die Gateways aus dem Snapshot vor', async () => {
    const network = (await getDb().execute(
      sql`SELECT id FROM prefixes WHERE cidr = '10.20.1.0/24'`,
    )) as unknown as [{ id: number }[]];
    const id = network[0][0]!.id;

    const result = await prefixService.restore(admin, id);
    expect(result.prefix).toMatchObject({
      cidr: '10.20.1.0/24',
      deletedAt: null,
      name: 'Büro',
      parentId: (await prefixByCidr('10.20.0.0/16'))!.id,
    });
    expect(result.suggestedGateways).toEqual([
      expect.objectContaining({ address: '10.20.1.1', role: 'vrrp_vip', groupNo: 7 }),
      expect.objectContaining({ address: '10.20.1.2', role: 'fhrp_member', device: 'rtr-a' }),
    ]);
    // Gateways werden nur vorgeschlagen – angelegt werden sie erst über „Netz bearbeiten“.
    expect(await gatewayRowsOf(id)).toHaveLength(0);
    const [settings] = (await getDb().execute(
      sql`SELECT dns_domain, dhcp_mode, vlan_id FROM network_settings WHERE prefix_id = ${id}`,
    )) as unknown as [{ dns_domain: string; dhcp_mode: string; vlan_id: number | null }[]];
    expect(settings[0]).toMatchObject({ dns_domain: 'lan.example.test', dhcp_mode: 'server' });
    expect(settings[0]!.vlan_id).not.toBeNull();
    expect(await auditFor(id, 'prefix.restore')).toHaveLength(1);
    await expectCode(prefixService.restore(admin, id), 'conflict');
  });

  it('prüft die Überlappung neu: gleicher Block, Netz als Vorfahr, Netz mit Inhalt', async () => {
    const parent = (await prefixByCidr('10.0.0.0/8'))!;

    // 1. Derselbe Block wurde inzwischen neu angelegt.
    const first = await container('10.30.0.0/16');
    await prefixService.remove(admin, first.id, { version: first.version });
    await container('10.30.0.0/16');
    await expectCode(prefixService.restore(admin, first.id), 'prefix_overlap');

    // 2. Über dem gelöschten Container liegt inzwischen ein Netz.
    const inner = await container('10.31.0.0/24');
    await prefixService.remove(admin, inner.id, { version: inner.version });
    await createNetwork('10.31.0.0/16', { parentId: parent.id });
    await expectCode(prefixService.restore(admin, inner.id), 'prefix_parent_is_network');

    // 3. In einem gelöschten Netz liegen inzwischen Prefixe.
    const net = await createNetwork('10.32.0.0/16', { parentId: parent.id });
    await prefixService.remove(admin, net.id, { version: 1 });
    await container('10.32.1.0/24');
    await expectCode(prefixService.restore(admin, net.id), 'prefix_must_be_container');
    expect((await prefixById(net.id)).deletedAt).not.toBeNull();
  });

  it('ordnet einen Container neu ein und nimmt inzwischen angelegte Prefixe auf', async () => {
    const outer = await container('10.40.0.0/16');
    const kept = await container('10.40.1.0/24');
    await prefixService.remove(admin, outer.id, { version: outer.version });
    const later = await container('10.40.2.0/24');
    const above = await container('10.40.0.0/13');

    const result = await prefixService.restore(admin, outer.id);
    expect(result.suggestedGateways).toEqual([]);
    expect(result.prefix.parentId).toBe(above.id);
    expect((await prefixById(kept.id)).parentId).toBe(outer.id);
    expect((await prefixById(later.id)).parentId).toBe(outer.id);
  });

  it('listet den Papierkorb und blendet Gelöschtes aus den normalen Listen aus', async () => {
    const trash = await prefixService.listTrash(admin, { limit: 500 });
    const cidrs = trash.items.map((p) => p.cidr);
    expect(cidrs).toContain('10.1.0.0/16');
    expect(cidrs).toContain('10.30.0.0/16');
    expect(trash.items.every((p) => p.deletedAt !== null)).toBe(true);
    const live = await prefixService.list(admin, { limit: 500 });
    expect(live.items.every((p) => p.deletedAt === null)).toBe(true);
    expect(live.items.filter((p) => p.cidr === '10.30.0.0/16')).toHaveLength(1);
  });
});
