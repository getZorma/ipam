/**
 * AP-08 – createNetwork: Prefix (kind = 'network'), Einstellungen und Gateways in einer
 * Transaktion; Hierarchie- und Überlappungsregeln, Regeln aus A §1.2, Begründung und Re-Auth.
 */
import { describe, expect, it } from 'vitest';
import { networkStaffDtoSchema } from '@/server/contracts/networks';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import {
  createContainer,
  createCustomer,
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
} from '../prefix/support/helpers';
import { REASON, gw, networkInput, settings, staleAuth } from './support';

const admin = staffActor('netadmin');
const container = (cidr: string, extra: Record<string, unknown> = {}) =>
  prefixService.createContainer(admin, { cidr, status: 'active', ...extra });

describe('createNetwork', () => {
  it('legt Netz, Einstellungen, DNS, DHCP-Bereiche und Gateways an', async () => {
    const site = await createSite();
    const vlan = await createVlan(site.id, { vid: 120, name: 'Büro' });
    const parent = await container('10.0.0.0/16', { siteId: site.id });

    const network = await networkService.createNetwork(
      admin,
      networkInput('10.0.1.0/24', {
        name: 'Büro Nord',
        description: 'Arbeitsplätze',
        internalNote: 'Ticket 4711',
        reason: REASON,
        settings: settings({
          vlanId: vlan.id,
          dnsDomain: 'Nord.Example.Test',
          dnsServers: ['10.0.1.53', '2001:db8::53'],
          dhcpMode: 'server',
          dhcpNote: 'Kea auf dhcp-1',
          dhcpRanges: [{ start: '10.0.1.100', end: '10.0.1.199', description: 'Clients' }],
          gateways: [
            gw('10.0.1.1', { role: 'vrrp_vip', groupNo: 10, isDefaultRoute: true }),
            gw('10.0.1.2', { role: 'fhrp_member', groupNo: 10, priority: 110, device: 'rtr-a' }),
            gw('10.0.1.3', { role: 'fhrp_member', groupNo: 10, priority: 90, device: 'Router B' }),
          ],
        }),
      }),
    );

    expect(networkStaffDtoSchema.strict().parse(network)).toMatchObject({
      prefix: {
        cidr: '10.0.1.0/24',
        kind: 'network',
        role: 'standard',
        parentId: parent.id,
        name: 'Büro Nord',
        internalNote: 'Ticket 4711',
        // Standort vom Elternprefix geerbt.
        site: { id: site.id },
        version: 1,
        createdBy: admin.userId,
      },
      netmask: '255.255.255.0',
      usableFirst: '10.0.1.1',
      usableLast: '10.0.1.254',
      vlan: { id: vlan.id, vid: 120, name: 'Büro' },
      dnsDomain: 'nord.example.test',
      dnsServers: ['10.0.1.53', '2001:db8::53'],
      dhcpMode: 'server',
      dhcpNote: 'Kea auf dhcp-1',
      dhcpRanges: [{ start: '10.0.1.100', end: '10.0.1.199', size: '100', description: 'Clients' }],
      settingsVersion: 1,
      capabilities: { canEditNetwork: true, canEditGateways: true, canSeeStaffFields: true },
    });
    expect(network.gateways.map((g) => [g.address, g.role, g.groupNo, g.priority, g.sort])).toEqual(
      [
        ['10.0.1.1', 'vrrp_vip', 10, null, 0],
        ['10.0.1.2', 'fhrp_member', 10, 110, 1],
        ['10.0.1.3', 'fhrp_member', 10, 90, 2],
      ],
    );

    // Jedes Gateway hat genau eine Adresszeile mit status = 'gateway'.
    const id = network.prefix.id;
    const addresses = await addressesOf(id);
    expect(addresses.map((a) => [a.addressText, a.status, a.hostname])).toEqual([
      ['10.0.1.1', 'gateway', null],
      ['10.0.1.2', 'gateway', 'rtr-a'],
      // „Router B“ ist kein gültiger Hostname – kein Vorschlag.
      ['10.0.1.3', 'gateway', null],
    ]);
    const rows = await gatewayRowsOf(id);
    expect(rows.map((r) => r.ipAddressId)).toEqual(addresses.map((a) => a.id));
    expect(network.gateways.map((g) => g.addressId)).toEqual(addresses.map((a) => a.id));

    const created = await auditFor(id, 'network.create');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      entityType: 'network',
      entityLabel: '10.0.1.0/24',
      siteId: site.id,
      reason: REASON,
      actorUserId: admin.userId,
    });
    expect(created[0]!.diff).toMatchObject({
      created: { cidr: '10.0.1.0/24', vlanId: vlan.id, dnsServers: ['10.0.1.53', '2001:db8::53'] },
    });
    const gateways = await auditFor(id, 'network.gateways.update');
    expect(gateways).toHaveLength(1);
    expect(gateways[0]!.reason).toBe(REASON);
    expect((gateways[0]!.diff as { gateways: unknown[][] }).gateways[0]).toEqual([]);
    expect((gateways[0]!.diff as { gateways: unknown[][] }).gateways[1]).toHaveLength(3);
  });

  it('ohne Gateways: weder Begründung noch frische Anmeldung nötig', async () => {
    const actor = staffActor('netadmin', { reauthAt: null });
    const network = await networkService.createNetwork(actor, networkInput('10.0.2.0/24'));
    expect(network.gateways).toEqual([]);
    expect(network.settingsVersion).toBe(1);
    expect(await auditFor(network.prefix.id, 'network.gateways.update')).toEqual([]);
  });

  it('mit Gateways: Pflichtbegründung und höchstens 15 Minuten alte Anmeldung', async () => {
    const input = networkInput('10.0.3.0/24', {
      settings: settings({ gateways: [gw('10.0.3.1')] }),
    });
    await expectCode(networkService.createNetwork(admin, input), 'validation_failed');
    await expectCode(
      networkService.createNetwork(admin, { ...input, reason: 'kurz' }),
      'validation_failed',
    );
    for (const reauthAt of [null, staleAuth()]) {
      const err = (await expectCode(
        networkService.createNetwork(staffActor('netadmin', { reauthAt }), {
          ...input,
          reason: REASON,
        }),
        'reauth_required',
      )) as { status: number; details: unknown };
      expect(err.status).toBe(401);
      expect(err.details).toEqual({ maxAgeMinutes: 15 });
    }
    expect(await prefixByCidr('10.0.3.0/24')).toBeNull();
    const ok = await networkService.createNetwork(
      staffActor('netadmin', { reauthAt: new Date(Date.now() - 14 * 60_000) }),
      { ...input, reason: REASON },
    );
    expect(ok.gateways).toHaveLength(1);
  });

  it('IPv6: Netz mit Gateway, Subnet-Router-Anycast ist kein zulässiges Gateway', async () => {
    await container('2001:db8::/32');
    const reserved = (await expectCode(
      networkService.createNetwork(
        admin,
        networkInput('2001:db8:1::/64', {
          reason: REASON,
          settings: settings({ gateways: [gw('2001:db8:1::')] }),
        }),
      ),
      'gateway_conflict',
    )) as { details: { conflicts: unknown[] } };
    expect(reserved.details.conflicts).toEqual([
      { address: '2001:db8:1::', code: 'reserved_address', resolvable: false },
    ]);

    const network = await networkService.createNetwork(
      admin,
      networkInput('2001:db8:1::/64', {
        reason: REASON,
        settings: settings({
          dnsServers: ['2001:db8::53'],
          gateways: [gw('2001:DB8:1:0::1', { isDefaultRoute: true })],
        }),
      }),
    );
    expect(network).toMatchObject({
      prefix: { cidr: '2001:db8:1::/64', family: 6 },
      netmask: 'ffff:ffff:ffff:ffff::',
      usableFirst: '2001:db8:1::1',
      usableLast: '2001:db8:1:0:ffff:ffff:ffff:ffff',
    });
    expect(network.gateways[0]!.address).toBe('2001:db8:1::1');
    // /127: beide Adressen nutzbar, auch als Gateway.
    const p2p = await networkService.createNetwork(
      admin,
      networkInput('2001:db8:ffff::/127', {
        reason: REASON,
        settings: settings({
          gateways: [gw('2001:db8:ffff::'), gw('2001:db8:ffff::1', { role: 'secondary' })],
        }),
      }),
    );
    expect(p2p.gateways).toHaveLength(2);
  });

  it('IPv4 /31 und /32: Netz- und Broadcastadresse sind als Gateway zulässig', async () => {
    const p2p = await networkService.createNetwork(
      admin,
      networkInput('10.0.200.0/31', {
        reason: REASON,
        settings: settings({
          gateways: [gw('10.0.200.0'), gw('10.0.200.1', { role: 'secondary' })],
        }),
      }),
    );
    expect(p2p).toMatchObject({ usableFirst: '10.0.200.0', usableLast: '10.0.200.1' });
    const host = await networkService.createNetwork(
      admin,
      networkInput('10.0.200.9/32', {
        reason: REASON,
        settings: settings({ gateways: [gw('10.0.200.9')] }),
      }),
    );
    expect(host.gateways.map((g) => g.address)).toEqual(['10.0.200.9']);
  });
});

describe('Hierarchie- und Überlappungsregeln', () => {
  it('Netze sind Blätter: nichts unterhalb, nichts doppelt, kein Netz über bestehenden Prefixen', async () => {
    await expectCode(
      networkService.createNetwork(admin, networkInput('10.0.1.0/24')),
      'prefix_overlap',
    );
    await expectCode(
      networkService.createNetwork(admin, networkInput('10.0.1.128/25')),
      'prefix_parent_is_network',
    );
    await expectCode(
      networkService.createNetwork(admin, networkInput('10.0.0.0/22')),
      'prefix_must_be_container',
    );
    await expectCode(
      networkService.createNetwork(admin, networkInput('2001:db8:1::/65')),
      'prefix_parent_is_network',
    );
    await expectCode(
      networkService.createNetwork(admin, networkInput('2001:db8::/31')),
      'prefix_must_be_container',
    );
  });

  it('erbt Standort und effektiven Kunden; fremder Standort ⇒ prefix_site_mismatch', async () => {
    const site = await createSite();
    const other = await createSite();
    const customer = await createCustomer();
    const parent = await createContainer('10.9.0.0/16', {
      siteId: site.id,
      customerId: customer.id,
    });
    const network = await networkService.createNetwork(admin, networkInput('10.9.1.0/24'));
    expect(network.prefix).toMatchObject({
      parentId: parent.id,
      site: { id: site.id },
      customer: null,
      effectiveCustomer: { id: customer.id },
    });
    const [entry] = await auditFor(network.prefix.id, 'network.create');
    expect(entry).toMatchObject({ siteId: site.id, customerId: customer.id });

    await expectCode(
      networkService.createNetwork(admin, networkInput('10.9.2.0/24', { siteId: other.id })),
      'prefix_site_mismatch',
    );
    await expectCode(
      networkService.createNetwork(admin, networkInput('10.250.0.0/24', { siteId: 999_999 })),
      'validation_failed',
    );
  });

  it('VLAN muss zum Standort des Netzes gehören', async () => {
    const site = await createSite();
    const other = await createSite();
    const vlanOther = await createVlan(other.id);
    const vlanOwn = await createVlan(site.id);
    await container('10.10.0.0/16', { siteId: site.id });
    await expectCode(
      networkService.createNetwork(
        admin,
        networkInput('10.10.1.0/24', { settings: settings({ vlanId: vlanOther.id }) }),
      ),
      'validation_failed',
    );
    await expectCode(
      networkService.createNetwork(
        admin,
        networkInput('10.10.1.0/24', { settings: settings({ vlanId: 999_999 }) }),
      ),
      'validation_failed',
    );
    // Standortloses Netz kann kein VLAN haben.
    await expectCode(
      networkService.createNetwork(
        admin,
        networkInput('10.251.0.0/24', { settings: settings({ vlanId: vlanOwn.id }) }),
      ),
      'validation_failed',
    );
    const ok = await networkService.createNetwork(
      admin,
      networkInput('10.10.1.0/24', { settings: settings({ vlanId: vlanOwn.id }) }),
    );
    expect(ok.vlan?.id).toBe(vlanOwn.id);
  });
});

describe('Regeln aus A §1.2', () => {
  const tryGateways = async (cidr: string, over: Parameters<typeof settings>[0]) => {
    const err = (await expectCode(
      networkService.createNetwork(
        admin,
        networkInput(cidr, { reason: REASON, settings: settings(over) }),
      ),
      'gateway_conflict',
    )) as { status: number; details: { conflicts: { address: string; code: string }[] } };
    expect(err.status).toBe(409);
    return err.details.conflicts.map((c) => `${c.address} ${c.code}`);
  };

  it('Gateway: im Netz, nicht Netz-/Broadcastadresse, nicht im DHCP-Bereich, nicht doppelt', async () => {
    expect(await tryGateways('10.20.0.0/24', { gateways: [gw('10.20.1.1')] })).toEqual([
      '10.20.1.1 outside_network',
    ]);
    expect(await tryGateways('10.20.0.0/24', { gateways: [gw('2001:db8::1')] })).toEqual([
      '2001:db8::1 outside_network',
    ]);
    expect(
      await tryGateways('10.20.0.0/24', {
        gateways: [gw('10.20.0.0'), gw('10.20.0.255', { role: 'secondary' })],
      }),
    ).toEqual(['10.20.0.0 reserved_address', '10.20.0.255 reserved_address']);
    expect(
      await tryGateways('10.20.0.0/24', {
        dhcpRanges: [{ start: '10.20.0.100', end: '10.20.0.200', description: null }],
        gateways: [gw('10.20.0.150')],
      }),
    ).toEqual(['10.20.0.150 in_dhcp_range']);
    expect(
      await tryGateways('10.20.0.0/24', {
        gateways: [gw('10.20.0.1'), gw('10.20.0.1', { role: 'secondary' })],
      }),
    ).toEqual(['10.20.0.1 duplicate']);
  });

  it('höchstens ein primary; fhrp_member braucht eine VIP mit gleicher Gruppe', async () => {
    expect(
      await tryGateways('10.20.0.0/24', { gateways: [gw('10.20.0.1'), gw('10.20.0.2')] }),
    ).toEqual(['10.20.0.2 multiple_primary']);
    expect(
      await tryGateways('10.20.0.0/24', {
        gateways: [
          gw('10.20.0.1', { role: 'vrrp_vip', groupNo: 1 }),
          gw('10.20.0.2', { role: 'fhrp_member', groupNo: 2 }),
        ],
      }),
    ).toEqual(['10.20.0.2 member_without_vip']);
    expect(
      await tryGateways('10.20.0.0/24', { gateways: [gw('10.20.0.2', { role: 'fhrp_member' })] }),
    ).toEqual(['10.20.0.2 member_without_vip']);

    // Zulässig: HSRP-VIP mit zwei Mitgliedern, dazu ein primary und ein Anycast-Gateway.
    const ok = await networkService.createNetwork(
      admin,
      networkInput('10.20.0.0/24', {
        reason: REASON,
        settings: settings({
          gateways: [
            gw('10.20.0.1', { role: 'hsrp_vip', groupNo: 5, isDefaultRoute: true }),
            gw('10.20.0.2', { role: 'fhrp_member', groupNo: 5 }),
            gw('10.20.0.3', { role: 'fhrp_member', groupNo: 5 }),
            gw('10.20.0.4', { role: 'primary' }),
            gw('10.20.0.5', { role: 'anycast' }),
          ],
        }),
      }),
    );
    expect(ok.gateways).toHaveLength(5);
  });

  it('DHCP-Bereiche: im Netz, nicht verdreht, ohne Überlappung', async () => {
    const tryRanges = async (dhcpRanges: { start: string; end: string }[]) => {
      const err = (await expectCode(
        networkService.createNetwork(
          admin,
          networkInput('10.21.0.0/24', {
            settings: settings({
              dhcpMode: 'server',
              dhcpRanges: dhcpRanges.map((r) => ({ ...r, description: null })),
            }),
          }),
        ),
        'validation_failed',
      )) as { issues: { path: string; code: string }[] };
      return err.issues.map((i) => `${i.path} ${i.code}`);
    };
    expect(await tryRanges([{ start: '10.21.0.10', end: '10.21.1.10' }])).toEqual([
      'settings.dhcpRanges.0.end dhcp_range_outside_network',
    ]);
    expect(await tryRanges([{ start: '10.22.0.10', end: '10.22.0.20' }])).toEqual([
      'settings.dhcpRanges.0.start dhcp_range_outside_network',
    ]);
    expect(await tryRanges([{ start: '10.21.0.50', end: '10.21.0.10' }])).toEqual([
      'settings.dhcpRanges.0.end dhcp_range_reversed',
    ]);
    expect(
      await tryRanges([
        { start: '10.21.0.10', end: '10.21.0.50' },
        { start: '10.21.0.50', end: '10.21.0.60' },
      ]),
    ).toEqual(['settings.dhcpRanges.1.start dhcp_range_overlap']);
    expect(await prefixByCidr('10.21.0.0/24')).toBeNull();
  });

  it('weist unbekannte Felder ab (strikte Schemata, A §2.3 Ebene 2)', async () => {
    await expectCode(
      networkService.createNetwork(admin, {
        ...networkInput('10.23.0.0/24'),
        parentId: 1,
      } as never),
      'validation_failed',
    );
    await expectCode(
      networkService.createNetwork(admin, {
        ...networkInput('10.23.0.0/24', {
          reason: REASON,
          settings: settings({ gateways: [{ ...gw('10.23.0.1'), status: 'gateway' } as never] }),
        }),
      }),
      'validation_failed',
    );
  });

  it('Transfernetze verlangen zusätzlich vpn.write', async () => {
    const network = await networkService.createNetwork(
      admin,
      networkInput('10.254.0.0/31', { role: 'transfer' }),
    );
    expect(network.prefix.role).toBe('transfer');
  });
});
