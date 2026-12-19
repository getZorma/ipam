/**
 * AP-07 – Aufteilen (A §3.3): Container in gleich große Kinder; Netz wird zum Container, seine
 * Adressen wandern in das passende Kindnetz, Gateway-Zeilen bleiben unverändert in dem Kind,
 * das sie enthält. Höchstens 1024 Kinder; `dryRun` listet Konflikte.
 */
import { asc, eq, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { dhcpRanges, ipAddresses, networkDnsServers, networkSettings } from '@/server/db/schema';
import { prefixService } from '@/server/services/prefix';
import {
  createAddress,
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
  prefixByCidr,
  prefixById,
} from './support/helpers';

vi.mock('@/lib/ip', async (importOriginal) =>
  (await import('./support/ip-lib')).withAlgorithmFallback(await importOriginal<object>()),
);

const admin = staffActor('netadmin');
const container = (cidr: string, extra: Record<string, unknown> = {}) =>
  prefixService.createContainer(admin, { cidr, status: 'active', ...extra });

describe('Container aufteilen', () => {
  it('teilt lückenlos in gleich große Container', async () => {
    const parent = await container('10.0.0.0/22');
    const preview = await prefixService.split(admin, parent.id, {
      prefixLen: 24,
      dryRun: true,
      version: parent.version,
    });
    expect(preview).toEqual({
      applied: false,
      children: ['10.0.0.0/24', '10.0.1.0/24', '10.0.2.0/24', '10.0.3.0/24'],
      conflicts: [],
    });
    expect(await prefixService.children(admin, parent.id)).toEqual([]);

    const result = await prefixService.split(admin, parent.id, {
      prefixLen: 24,
      dryRun: false,
      version: parent.version,
    });
    expect(result.applied).toBe(true);
    const children = await prefixService.children(admin, parent.id);
    expect(children.map((c) => [c.cidr, c.kind, c.parentId])).toEqual(
      preview.children.map((cidr) => [cidr, 'container', parent.id]),
    );
    expect(await prefixService.freeBlocks(admin, parent.id)).toEqual([]);
    const [entry] = await auditFor(parent.id, 'prefix.split');
    expect(entry!.diff).toMatchObject({ split: { prefixLen: 24, children: preview.children } });
    expect((await prefixById(parent.id)).version).toBe(parent.version + 1);
  });

  it('lehnt Container mit Kindern, falsche Längen und mehr als 1024 Kinder ab', async () => {
    const parent = (await prefixByCidr('10.0.0.0/22'))!;
    await expectCode(
      prefixService.split(admin, parent.id, {
        prefixLen: 25,
        dryRun: false,
        version: parent.version,
      }),
      'prefix_not_empty',
    );
    const empty = await container('10.8.0.0/16');
    for (const prefixLen of [16, 15, 33]) {
      await expectCode(
        prefixService.split(admin, empty.id, { prefixLen, dryRun: true, version: 1 }),
        'validation_failed',
      );
    }
    // /16 → /27 wären 2048 Kinder.
    await expectCode(
      prefixService.split(admin, empty.id, { prefixLen: 27, dryRun: true, version: 1 }),
      'validation_failed',
    );
    await expectCode(
      prefixService.split(admin, empty.id, { prefixLen: 24, dryRun: false, version: 99 }),
      'version_conflict',
    );
    // Genau 1024 Kinder sind zulässig.
    const result = await prefixService.split(admin, empty.id, {
      prefixLen: 26,
      dryRun: false,
      version: 1,
    });
    expect(result.children).toHaveLength(1024);
    expect(result.children[0]).toBe('10.8.0.0/26');
    expect(result.children.at(-1)).toBe('10.8.255.192/26');
    expect(await prefixService.children(admin, empty.id)).toHaveLength(1024);
  });

  it('teilt IPv6-Container (/48 → /52); /48 → /64 wird nicht materialisiert', async () => {
    const parent = await container('2001:db8:5::/48');
    await expectCode(
      prefixService.split(admin, parent.id, { prefixLen: 64, dryRun: true, version: 1 }),
      'validation_failed',
    );
    const result = await prefixService.split(admin, parent.id, {
      prefixLen: 52,
      dryRun: false,
      version: 1,
    });
    expect(result.children).toHaveLength(16);
    expect(result.children.slice(0, 3)).toEqual([
      '2001:db8:5::/52',
      '2001:db8:5:1000::/52',
      '2001:db8:5:2000::/52',
    ]);
  });
});

describe('Netz aufteilen', () => {
  it('verteilt Adressen, Gateways, Einstellungen und DHCP-Bereiche auf die Kindnetze', async () => {
    const site = await createSite();
    const vlan = await createVlan(site.id);
    const customer = await createCustomer();
    const parent = await container('10.50.0.0/16', { siteId: site.id });
    const network = await createNetwork('10.50.1.0/24', {
      parentId: parent.id,
      siteId: site.id,
      vlanId: vlan.id,
      dnsDomain: 'lan.example.test',
      dnsServers: ['10.50.1.53'],
      dhcpMode: 'server',
      customerId: customer.id,
      name: 'Büro',
    });
    const gateway = await createGateway(network.id, '10.50.1.1', { role: 'primary' });
    const second = await createGateway(network.id, '10.50.1.129', { role: 'secondary', sort: 1 });
    const low = await createAddress(network.id, '10.50.1.10', { hostname: 'a' });
    const high = await createAddress(network.id, '10.50.1.200', { hostname: 'b' });
    await createDhcpRange(network.id, '10.50.1.100', '10.50.1.150');
    const gatewayBefore = (await gatewayRowsOf(network.id)).map((g) => ({ ...g, prefixId: 0 }));

    const result = await prefixService.split(admin, network.id, {
      prefixLen: 25,
      dryRun: false,
      version: 1,
    });
    expect(result).toEqual({
      applied: true,
      children: ['10.50.1.0/25', '10.50.1.128/25'],
      conflicts: [],
    });

    // Das Netz ist jetzt ein Container ohne eigene Einstellungen; die Zuweisung bleibt bestehen.
    const now = await prefixById(network.id);
    expect(now).toMatchObject({ kind: 'container', customerId: customer.id, version: 2 });
    expect(await addressesOf(network.id)).toHaveLength(0);
    expect(
      await getDb().select().from(networkSettings).where(eq(networkSettings.prefixId, network.id)),
    ).toHaveLength(0);

    const lower = (await prefixByCidr('10.50.1.0/25'))!;
    const upper = (await prefixByCidr('10.50.1.128/25'))!;
    for (const child of [lower, upper]) {
      expect(child).toMatchObject({
        kind: 'network',
        parentId: network.id,
        siteId: site.id,
        customerId: null,
        effectiveCustomerId: customer.id,
      });
      const [settings] = await getDb()
        .select()
        .from(networkSettings)
        .where(eq(networkSettings.prefixId, child.id));
      expect(settings).toMatchObject({
        vlanId: vlan.id,
        dnsDomain: 'lan.example.test',
        dhcpMode: 'server',
      });
      const dns = await getDb()
        .select()
        .from(networkDnsServers)
        .where(eq(networkDnsServers.prefixId, child.id));
      expect(dns.map((d) => d.address)).toEqual(['10.50.1.53']);
    }

    // Adressen liegen im jeweils passenden Kind – inhaltlich unverändert.
    expect((await addressesOf(lower.id)).map((a) => [a.id, a.addressText, a.status])).toEqual([
      [gateway.addressId, '10.50.1.1', 'gateway'],
      [low.id, '10.50.1.10', 'assigned'],
    ]);
    expect((await addressesOf(upper.id)).map((a) => [a.id, a.addressText, a.status])).toEqual([
      [second.addressId, '10.50.1.129', 'gateway'],
      [high.id, '10.50.1.200', 'assigned'],
    ]);
    const [lowRow] = await getDb().select().from(ipAddresses).where(eq(ipAddresses.id, low.id));
    expect(lowRow).toMatchObject({ hostname: 'a', version: low.version });

    // Gateway-Zeilen folgen ihrer Adresse und sind sonst unverändert.
    const gatewaysAfter = [...(await gatewayRowsOf(lower.id)), ...(await gatewayRowsOf(upper.id))];
    expect(gatewaysAfter.map((g) => [g.id, g.prefixId, g.ipAddressId])).toEqual([
      [gateway.gatewayId, lower.id, gateway.addressId],
      [second.gatewayId, upper.id, second.addressId],
    ]);
    expect(gatewaysAfter.map((g) => ({ ...g, prefixId: 0 }))).toEqual(gatewayBefore);

    // Der DHCP-Bereich wird an der Kindgrenze geteilt.
    const ranges = await getDb().select().from(dhcpRanges).orderBy(asc(dhcpRanges.start));
    expect(ranges.map((r) => [r.prefixId, r.startText, r.endText])).toEqual([
      [lower.id, '10.50.1.100', '10.50.1.127'],
      [upper.id, '10.50.1.128', '10.50.1.150'],
    ]);

    const [entry] = await auditFor(network.id, 'prefix.split');
    expect(entry!.diff).toMatchObject({
      kind: ['network', 'container'],
      split: { prefixLen: 25, movedAddresses: 4 },
    });
    // Trigger-Kontext ist wieder geschlossen.
    const [rows] = await getDb().execute(sql`SELECT @ipam_network_edit AS v`);
    expect((rows as unknown as { v: unknown }[])[0]!.v).toBeNull();
  });

  it('listet Adressen, die zur Netz-/Broadcastadresse eines Kindes würden, und bricht ab', async () => {
    const parent = await container('10.60.0.0/16');
    const network = await createNetwork('10.60.1.0/24', { parentId: parent.id });
    await createGateway(network.id, '10.60.1.128');
    await createAddress(network.id, '10.60.1.127');
    await createAddress(network.id, '10.60.1.64');
    await createAddress(network.id, '10.60.1.20');

    const preview = await prefixService.split(admin, network.id, {
      prefixLen: 25,
      dryRun: true,
      version: 1,
    });
    expect(preview).toEqual({
      applied: false,
      children: ['10.60.1.0/25', '10.60.1.128/25'],
      conflicts: [
        { address: '10.60.1.127', child: '10.60.1.0/25', reason: 'broadcast' },
        { address: '10.60.1.128', child: '10.60.1.128/25', reason: 'network' },
      ],
    });

    const err = (await expectCode(
      prefixService.split(admin, network.id, { prefixLen: 25, dryRun: false, version: 1 }),
      'split_conflict',
    )) as { details: { conflicts: unknown[] } };
    expect(err.details.conflicts).toEqual(preview.conflicts);
    // Nichts wurde geändert.
    expect(await prefixById(network.id)).toMatchObject({ kind: 'network', version: 1 });
    expect(await addressesOf(network.id)).toHaveLength(4);
    expect(await prefixByCidr('10.60.1.0/25')).toBeNull();

    // /31-Kinder haben keine Netz-/Broadcastadresse – dieselben Adressen sind dort kein Konflikt.
    const p2p = await createNetwork('10.60.2.0/30', { parentId: parent.id });
    await createAddress(p2p.id, '10.60.2.1');
    await createAddress(p2p.id, '10.60.2.2');
    const ok = await prefixService.split(admin, p2p.id, {
      prefixLen: 31,
      dryRun: false,
      version: 1,
    });
    expect(ok.applied).toBe(true);
    expect(
      (await addressesOf((await prefixByCidr('10.60.2.0/31'))!.id)).map((a) => a.addressText),
    ).toEqual(['10.60.2.1']);
    expect(
      (await addressesOf((await prefixByCidr('10.60.2.2/31'))!.id)).map((a) => a.addressText),
    ).toEqual(['10.60.2.2']);
  });

  it('teilt ein IPv6-Netz: Subnet-Router-Anycast eines Kindes ist ein Konflikt', async () => {
    const parent = await container('2001:db8:6::/48');
    const network = await createNetwork('2001:db8:6:10::/60', { parentId: parent.id });
    await createGateway(network.id, '2001:db8:6:10::1');
    await createAddress(network.id, '2001:db8:6:18::');
    await createAddress(network.id, '2001:db8:6:1f:ffff:ffff:ffff:ffff');

    const preview = await prefixService.split(admin, network.id, {
      prefixLen: 61,
      dryRun: true,
      version: 1,
    });
    expect(preview.children).toEqual(['2001:db8:6:10::/61', '2001:db8:6:18::/61']);
    expect(preview.conflicts).toEqual([
      { address: '2001:db8:6:18::', child: '2001:db8:6:18::/61', reason: 'network' },
    ]);

    await getDb().delete(ipAddresses).where(eq(ipAddresses.addressText, '2001:db8:6:18::'));
    const result = await prefixService.split(admin, network.id, {
      prefixLen: 61,
      dryRun: false,
      version: 1,
    });
    expect(result.applied).toBe(true);
    const lower = (await prefixByCidr('2001:db8:6:10::/61'))!;
    const upper = (await prefixByCidr('2001:db8:6:18::/61'))!;
    expect((await addressesOf(lower.id)).map((a) => a.addressText)).toEqual(['2001:db8:6:10::1']);
    expect((await addressesOf(upper.id)).map((a) => a.addressText)).toEqual([
      '2001:db8:6:1f:ffff:ffff:ffff:ffff',
    ]);
    expect(await gatewayRowsOf(lower.id)).toHaveLength(1);
    expect(await gatewayRowsOf(upper.id)).toHaveLength(0);
  });
});
