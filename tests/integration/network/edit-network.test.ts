/**
 * AP-08 – editNetwork/previewEdit (Ablauf A §2.3): Version, Zielzustand, Gateway-Differenz mit
 * eigenem Recht und Re-Auth, entfernte Gateways (reserve/release), belegte Zieladressen
 * (gateway_conflict, confirmTakeover, nie bei Kundenzuweisung), DHCP/DNS ersetzen, Audit.
 */
import { asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { NetworkStaffDto } from '@/server/contracts/networks';
import { getDb } from '@/server/db/client';
import { auditLog, ipAddresses, prefixes } from '@/server/db/schema';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import {
  asApiToken,
  createAddress,
  createCustomer,
  createSite,
  createVlan,
  staffActor,
} from '@tests/factories';
import { addressesOf, auditFor, expectCode, gatewayRowsOf } from '../prefix/support/helpers';
import { REASON, editFrom, gw, networkInput, settings, staleAuth } from './support';

const admin = staffActor('netadmin', { displayName: 'Nina Netz' });
let serial = 0;

/** Frisches /24 mit einem primary-Gateway auf .1. */
async function freshNetwork(over: Parameters<typeof settings>[0] = {}): Promise<NetworkStaffDto> {
  serial += 1;
  return networkService.createNetwork(
    admin,
    networkInput(`10.${serial}.0.0/24`, {
      name: `Netz ${serial}`,
      reason: REASON,
      settings: settings({ gateways: [gw(`10.${serial}.0.1`, { isDefaultRoute: true })], ...over }),
    }),
  );
}
const base = (network: NetworkStaffDto) => network.prefix.cidr.replace(/\.0\/24$/, '');
const snapshot = async () => ({
  audit: (await getDb().select().from(auditLog)).length,
  addresses: (await getDb().select().from(ipAddresses)).length,
  versions: (await getDb().select({ id: prefixes.id, v: prefixes.version }).from(prefixes))
    .map((r) => `${r.id}:${r.v}`)
    .join(','),
});

beforeAll(async () => {
  await prefixService.createContainer(admin, { cidr: '10.0.0.0/8', status: 'active' });
});

describe('editNetwork – Basis, DNS, DHCP', () => {
  it('ändert Basisfelder und Einstellungen, ersetzt DNS und DHCP-Bereiche, schreibt Vorher/Nachher', async () => {
    const network = await freshNetwork();
    const net = base(network);
    const updated = await networkService.editNetwork(
      admin,
      network.prefix.id,
      editFrom(network, {
        name: 'Umbenannt',
        description: 'neu beschrieben',
        status: 'reserved',
        reason: 'Umzug in den neuen Serverraum',
        settings: {
          dnsDomain: 'lan.example.test',
          dnsServers: [`${net}.53`, '9.9.9.9'],
          dhcpMode: 'relay',
          dhcpNote: 'Relay auf 10.255.0.1',
          dhcpRanges: [
            { start: `${net}.150`, end: `${net}.199`, description: 'Gäste' },
            { start: `${net}.100`, end: `${net}.149`, description: null },
          ],
        },
      }),
    );
    expect(updated).toMatchObject({
      prefix: { name: 'Umbenannt', description: 'neu beschrieben', status: 'reserved', version: 2 },
      dnsDomain: 'lan.example.test',
      dnsServers: [`${net}.53`, '9.9.9.9'],
      dhcpMode: 'relay',
      dhcpNote: 'Relay auf 10.255.0.1',
      settingsVersion: 2,
    });
    expect(updated.dhcpRanges.map((r) => [r.start, r.end, r.size, r.description])).toEqual([
      [`${net}.100`, `${net}.149`, '50', null],
      [`${net}.150`, `${net}.199`, '50', 'Gäste'],
    ]);
    // Gateways unverändert ⇒ kein Gateway-Audit, keine neue Adresszeile.
    expect(updated.gateways).toEqual(network.gateways);
    expect(await auditFor(network.prefix.id, 'network.gateways.update')).toHaveLength(1);

    const [entry] = await auditFor(network.prefix.id, 'network.update');
    expect(entry).toMatchObject({
      actorLabel: 'Nina Netz',
      entityType: 'network',
      reason: 'Umzug in den neuen Serverraum',
    });
    expect(entry!.diff).toEqual({
      name: [network.prefix.name, 'Umbenannt'],
      description: [null, 'neu beschrieben'],
      status: ['active', 'reserved'],
      dnsDomain: [null, 'lan.example.test'],
      dhcpMode: ['none', 'relay'],
      dhcpNote: [null, 'Relay auf 10.255.0.1'],
      dnsServers: [[], [`${net}.53`, '9.9.9.9']],
      dhcpRanges: [
        [],
        [
          { start: `${net}.100`, end: `${net}.149`, description: null },
          { start: `${net}.150`, end: `${net}.199`, description: 'Gäste' },
        ],
      ],
    });

    // Bereiche wieder entfernen: vollständiger Zielzustand, kein Patch.
    const cleared = await networkService.editNetwork(
      admin,
      network.prefix.id,
      editFrom(updated, { settings: { dhcpRanges: [], dnsServers: [] } }),
    );
    expect(cleared.dhcpRanges).toEqual([]);
    expect(cleared.dnsServers).toEqual([]);
    expect(cleared.prefix.version).toBe(3);
  });

  it('vergleicht die Version unter Sperre und verlangt die Begründung', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    await networkService.editNetwork(admin, id, editFrom(network, { name: 'erste Änderung' }));
    await expectCode(
      networkService.editNetwork(admin, id, editFrom(network, { name: 'veraltet' })),
      'version_conflict',
    );
    for (const reason of [undefined, '', 'abc']) {
      await expectCode(
        networkService.editNetwork(admin, id, {
          ...editFrom(network),
          version: 2,
          reason,
        } as never),
        'validation_failed',
      );
    }
    await expectCode(networkService.editNetwork(admin, 999_999, editFrom(network)), 'not_found');
    // Container sind über „Netz bearbeiten“ nicht erreichbar.
    const container = await prefixService.createContainer(admin, {
      cidr: '10.240.0.0/16',
      status: 'active',
    });
    await expectCode(
      networkService.editNetwork(admin, container.id, editFrom(network)),
      'not_found',
    );
    await expectCode(networkService.get(admin, container.id), 'not_found');
  });

  it('ohne Änderung: kein Schreibzugriff, keine neue Version, kein Audit', async () => {
    const network = await freshNetwork();
    const before = await snapshot();
    const same = await networkService.editNetwork(admin, network.prefix.id, editFrom(network));
    expect(same.prefix.version).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it('Standort und VLAN: VLAN muss zum (neuen) Standort gehören', async () => {
    const site = await createSite();
    const other = await createSite();
    const vlan = await createVlan(site.id);
    const vlanOther = await createVlan(other.id);
    const network = await freshNetwork();
    const id = network.prefix.id;

    await expectCode(
      networkService.editNetwork(admin, id, editFrom(network, { settings: { vlanId: vlan.id } })),
      'validation_failed',
    );
    const sited = await networkService.editNetwork(
      admin,
      id,
      editFrom(network, { siteId: site.id, settings: { vlanId: vlan.id } }),
    );
    expect(sited).toMatchObject({ prefix: { site: { id: site.id } }, vlan: { id: vlan.id } });
    await expectCode(
      networkService.editNetwork(
        admin,
        id,
        editFrom(sited, { settings: { vlanId: vlanOther.id } }),
      ),
      'validation_failed',
    );
    // Standortwechsel ohne passendes VLAN wird abgelehnt.
    await expectCode(
      networkService.editNetwork(admin, id, editFrom(sited, { siteId: other.id })),
      'validation_failed',
    );
    const moved = await networkService.editNetwork(
      admin,
      id,
      editFrom(sited, { siteId: other.id, settings: { vlanId: vlanOther.id } }),
    );
    expect(moved.prefix.site?.id).toBe(other.id);
    const entries = await auditFor(id, 'network.update');
    expect(entries.at(-1)!.diff).toEqual({
      siteId: [site.id, other.id],
      vlanId: [vlan.id, vlanOther.id],
    });
    expect(entries.at(-1)!.siteId).toBe(other.id);

    // Unter einem Container mit Standort ist dessen Standort zwingend.
    const parent = await prefixService.createContainer(admin, {
      cidr: '10.241.0.0/16',
      status: 'active',
      siteId: site.id,
    });
    const child = await networkService.createNetwork(admin, networkInput('10.241.1.0/24'));
    expect(child.prefix.parentId).toBe(parent.id);
    await expectCode(
      networkService.editNetwork(admin, child.prefix.id, editFrom(child, { siteId: other.id })),
      'prefix_site_mismatch',
    );
    // `null` heißt „erben“ – der Standort des Elternprefix bleibt.
    const kept = await networkService.editNetwork(
      admin,
      child.prefix.id,
      editFrom(child, { siteId: null, name: 'bleibt am Standort' }),
    );
    expect(kept.prefix.site?.id).toBe(site.id);
  });
});

describe('editNetwork – Gateways', () => {
  it('fügt hinzu, ändert und entfernt (Standard: reserve mit Vermerk „ehem. Gateway“)', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const oldAddressId = network.gateways[0]!.addressId;

    const updated = await networkService.editNetwork(
      admin,
      id,
      editFrom(network, {
        reason: 'Umstellung auf VRRP',
        settings: {
          gateways: [
            gw(`${net}.254`, { role: 'vrrp_vip', groupNo: 1, isDefaultRoute: true }),
            gw(`${net}.252`, { role: 'fhrp_member', groupNo: 1, priority: 110, device: 'rtr-a' }),
            gw(`${net}.253`, { role: 'fhrp_member', groupNo: 1, priority: 90, device: 'rtr-b' }),
          ],
        },
      }),
    );
    expect(updated.gateways.map((g) => [g.address, g.role, g.sort])).toEqual([
      [`${net}.254`, 'vrrp_vip', 0],
      [`${net}.252`, 'fhrp_member', 1],
      [`${net}.253`, 'fhrp_member', 2],
    ]);
    expect(updated.prefix.version).toBe(2);

    // Das alte Gateway bleibt als reservierte Adresse stehen – keine sofortige Wiedervergabe.
    const addresses = await addressesOf(id);
    expect(addresses.map((a) => [a.addressText, a.status, a.description])).toEqual([
      [`${net}.1`, 'reserved', 'ehem. Gateway'],
      [`${net}.252`, 'gateway', null],
      [`${net}.253`, 'gateway', null],
      [`${net}.254`, 'gateway', null],
    ]);
    expect(addresses[0]!.id).toBe(oldAddressId);
    expect(await gatewayRowsOf(id)).toHaveLength(3);

    const entries = await auditFor(id, 'network.gateways.update');
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ reason: 'Umstellung auf VRRP', actorLabel: 'Nina Netz' });
    expect(entries[1]!.diff).toMatchObject({
      gateways: [
        [{ address: `${net}.1`, role: 'primary' }],
        [
          { address: `${net}.254`, role: 'vrrp_vip', groupNo: 1 },
          { address: `${net}.252`, role: 'fhrp_member', device: 'rtr-a' },
          { address: `${net}.253`, role: 'fhrp_member', device: 'rtr-b' },
        ],
      ],
      removed: [`${net}.1`],
      removedGatewayMode: 'reserve',
    });
    // Nur Gateways geändert ⇒ kein zusätzlicher `network.update`-Eintrag.
    expect(await auditFor(id, 'network.update')).toEqual([]);

    // Attribute ändern: dieselbe Adresszeile, dieselbe Gateway-Zeile.
    const rowsBefore = await gatewayRowsOf(id);
    const modified = await networkService.editNetwork(
      admin,
      id,
      editFrom(updated, {
        settings: {
          gateways: updated.gateways.map((g) =>
            gw(g.address, {
              role: g.role,
              groupNo: g.groupNo,
              isDefaultRoute: g.isDefaultRoute,
              device: g.device,
              priority: g.address.endsWith('.253') ? 120 : g.priority,
              note: g.address.endsWith('.253') ? 'neuer Master' : null,
            }),
          ),
        },
      }),
    );
    const rowsAfter = await gatewayRowsOf(id);
    expect(rowsAfter.map((r) => [r.id, r.ipAddressId])).toEqual(
      rowsBefore.map((r) => [r.id, r.ipAddressId]),
    );
    expect(modified.gateways[2]).toMatchObject({ priority: 120, note: 'neuer Master' });
    expect(await addressesOf(id)).toHaveLength(4);
  });

  it('removedGatewayMode = release gibt die Adresse frei; 0 Gateways sind zulässig', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const updated = await networkService.editNetwork(
      admin,
      id,
      editFrom(network, { removedGatewayMode: 'release', settings: { gateways: [] } }),
    );
    expect(updated.gateways).toEqual([]);
    expect(await addressesOf(id)).toEqual([]);
    expect(await gatewayRowsOf(id)).toEqual([]);
    const entries = await auditFor(id, 'network.gateways.update');
    expect(entries.at(-1)!.diff).toMatchObject({ removedGatewayMode: 'release' });
  });

  it('Gateway-Änderung verlangt eine frische Anmeldung – andere Änderungen nicht', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const stale = staffActor('netadmin', { reauthAt: staleAuth() });
    const never = staffActor('netadmin', { reauthAt: null });

    const renamed = await networkService.editNetwork(stale, id, editFrom(network, { name: 'ok' }));
    expect(renamed.prefix.name).toBe('ok');

    const change = editFrom(renamed, {
      settings: {
        gateways: [gw(`${net}.1`, { isDefaultRoute: true }), gw(`${net}.2`, { role: 'secondary' })],
      },
    });
    for (const actor of [stale, never]) {
      const err = (await expectCode(
        networkService.editNetwork(actor, id, change),
        'reauth_required',
      )) as { details: unknown };
      expect(err.details).toEqual({ maxAgeMinutes: 15 });
    }
    // Auch eine reine Attributänderung oder ein Umsortieren zählt als Gateway-Änderung.
    await expectCode(
      networkService.editNetwork(
        stale,
        id,
        editFrom(renamed, { settings: { gateways: [gw(`${net}.1`, { isDefaultRoute: false })] } }),
      ),
      'reauth_required',
    );
    expect(await gatewayRowsOf(id)).toHaveLength(1);
    expect((await networkService.get(admin, id)).prefix.version).toBe(2);

    const ok = await networkService.editNetwork(admin, id, change);
    expect(ok.gateways).toHaveLength(2);
  });

  it('Regelverstöße der Zielliste ⇒ 409 gateway_conflict, nichts wird geschrieben', async () => {
    const network = await freshNetwork({
      dhcpMode: 'server',
      dhcpRanges: [{ start: '10.0.0.0', end: '10.0.0.0', description: null }].slice(0, 0),
    });
    const id = network.prefix.id;
    const net = base(network);
    const before = await snapshot();
    const err = (await expectCode(
      networkService.editNetwork(
        admin,
        id,
        editFrom(network, {
          settings: {
            dhcpRanges: [{ start: `${net}.100`, end: `${net}.200`, description: null }],
            gateways: [
              gw(`${net}.1`),
              gw(`${net}.150`, { role: 'secondary' }),
              gw(`${net}.255`, { role: 'secondary' }),
              gw(`${net}.2`),
            ],
          },
        }),
      ),
      'gateway_conflict',
    )) as { details: { conflicts: { address: string; code: string }[] } };
    expect(err.details.conflicts.map((c) => `${c.address} ${c.code}`)).toEqual([
      `${net}.150 in_dhcp_range`,
      `${net}.255 reserved_address`,
      `${net}.2 multiple_primary`,
    ]);
    expect(await snapshot()).toEqual(before);
    // Ein bestehendes Gateway darf nicht nachträglich in einen DHCP-Bereich geraten.
    await expectCode(
      networkService.editNetwork(
        admin,
        id,
        editFrom(network, {
          settings: { dhcpRanges: [{ start: `${net}.1`, end: `${net}.50`, description: null }] },
        }),
      ),
      'gateway_conflict',
    );
  });
});

describe('editNetwork – belegte Zieladressen', () => {
  it('⇒ 409 gateway_conflict mit Konfliktliste; Übernahme nur mit confirmTakeover', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const occupied = await createAddress(id, `${net}.10`, {
      hostname: 'alter-router',
      description: 'bisher Server',
    });
    const second = await createAddress(id, `${net}.11`, { status: 'reserved' });
    const target = {
      settings: {
        gateways: [
          gw(`${net}.1`, { isDefaultRoute: true }),
          gw(`${net}.10`, { role: 'secondary' as const }),
          gw(`${net}.11`, { role: 'anycast' as const }),
          gw(`${net}.12`, { role: 'anycast' as const }),
        ],
      },
    };
    const before = await snapshot();

    const err = (await expectCode(
      networkService.editNetwork(admin, id, editFrom(network, target)),
      'gateway_conflict',
    )) as { status: number; details: { conflicts: unknown[] } };
    expect(err.status).toBe(409);
    expect(err.details.conflicts).toEqual([
      {
        address: `${net}.10`,
        code: 'occupied',
        existing: { id: occupied.id, status: 'assigned', hostname: 'alter-router' },
        resolvable: true,
      },
      {
        address: `${net}.11`,
        code: 'occupied',
        existing: { id: second.id, status: 'reserved', hostname: null },
        resolvable: true,
      },
    ]);
    expect(await snapshot()).toEqual(before);

    // Bestätigung muss je Adresse vorliegen – eine allein genügt nicht.
    await expectCode(
      networkService.editNetwork(
        admin,
        id,
        editFrom(network, { ...target, confirmTakeover: [`${net}.10`] }),
      ),
      'gateway_conflict',
    );
    expect(await snapshot()).toEqual(before);

    const updated = await networkService.editNetwork(
      admin,
      id,
      editFrom(network, { ...target, confirmTakeover: [`${net}.10`, `${net}.11`] }),
    );
    expect(updated.gateways.map((g) => [g.address, g.role, g.addressId])).toEqual([
      [`${net}.1`, 'primary', network.gateways[0]!.addressId],
      // Übernommen: dieselbe Adresszeile, jetzt status = 'gateway'.
      [`${net}.10`, 'secondary', occupied.id],
      [`${net}.11`, 'anycast', second.id],
      [`${net}.12`, 'anycast', expect.any(Number)],
    ]);
    const rows = await getDb()
      .select()
      .from(ipAddresses)
      .where(eq(ipAddresses.prefixId, id))
      .orderBy(asc(ipAddresses.address));
    expect(rows.map((r) => [r.addressText, r.status, r.hostname, r.version])).toEqual([
      [`${net}.1`, 'gateway', null, 1],
      [`${net}.10`, 'gateway', 'alter-router', occupied.version + 1],
      [`${net}.11`, 'gateway', null, second.version + 1],
      [`${net}.12`, 'gateway', null, 1],
    ]);
    const entries = await auditFor(id, 'network.gateways.update');
    expect(entries.at(-1)!.diff).toMatchObject({ takenOver: [`${net}.10`, `${net}.11`] });
  });

  it('vom Betrieb gesperrte Adressen werden nie übernommen – erst die Sperre aufheben', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const locked = await createAddress(id, `${net}.30`, { staffLocked: true, hostname: 'fw' });
    const input = editFrom(network, {
      confirmTakeover: [`${net}.30`],
      settings: {
        gateways: [
          gw(`${net}.1`, { isDefaultRoute: true }),
          gw(`${net}.30`, { role: 'secondary' }),
        ],
      },
    });
    const err = (await expectCode(
      networkService.editNetwork(admin, id, input),
      'gateway_conflict',
    )) as { details: { conflicts: unknown[] } };
    expect(err.details.conflicts).toEqual([
      {
        address: `${net}.30`,
        code: 'staff_locked',
        existing: { id: locked.id, status: 'assigned', hostname: 'fw' },
        resolvable: false,
      },
    ]);
    expect(await networkService.previewEdit(admin, id, input)).toMatchObject({
      committable: false,
    });
    const [row] = await getDb().select().from(ipAddresses).where(eq(ipAddresses.id, locked.id));
    expect(row).toMatchObject({ status: 'assigned', staffLocked: true, version: 1 });
  });

  it('nie bei Adressen mit Kundenzuweisung – auch nicht mit Bestätigung', async () => {
    const customer = await createCustomer();
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const assigned = await createAddress(id, `${net}.20`, { customerId: customer.id });
    const input = editFrom(network, {
      confirmTakeover: [`${net}.20`],
      settings: {
        gateways: [
          gw(`${net}.1`, { isDefaultRoute: true }),
          gw(`${net}.20`, { role: 'secondary' }),
        ],
      },
    });
    const err = (await expectCode(
      networkService.editNetwork(admin, id, input),
      'gateway_conflict',
    )) as { details: { conflicts: unknown[] } };
    expect(err.details.conflicts).toEqual([
      {
        address: `${net}.20`,
        code: 'customer_assigned',
        existing: { id: assigned.id, status: 'assigned', hostname: null },
        resolvable: false,
      },
    ]);
    // Auch der Superadmin kann eine Kundenadresse nicht zum Gateway machen.
    await expectCode(
      networkService.editNetwork(staffActor('superadmin'), id, input),
      'gateway_conflict',
    );
    const [row] = await getDb().select().from(ipAddresses).where(eq(ipAddresses.id, assigned.id));
    expect(row).toMatchObject({ status: 'assigned', customerId: customer.id, version: 1 });
  });
});

describe('previewEdit', () => {
  it('liefert Differenz, Konflikte und requiresReauth – und schreibt nichts', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const net = base(network);
    const occupied = await createAddress(id, `${net}.10`);
    const input = editFrom(network, {
      name: 'Vorschau',
      settings: {
        dnsServers: ['9.9.9.9'],
        dhcpRanges: [{ start: `${net}.100`, end: `${net}.110`, description: null }],
        gateways: [
          gw(`${net}.1`, { isDefaultRoute: true, device: 'rtr-neu' }),
          gw(`${net}.10`, { role: 'secondary' }),
        ],
      },
    });
    const before = await snapshot();

    const stale = staffActor('netadmin', { reauthAt: staleAuth() });
    const preview = await networkService.previewEdit(stale, id, input);
    expect(preview).toEqual({
      fields: [{ field: 'name', before: network.prefix.name, after: 'Vorschau' }],
      gateways: [
        {
          change: 'modified',
          address: `${net}.1`,
          before: expect.objectContaining({ address: `${net}.1`, device: null, role: 'primary' }),
          after: expect.objectContaining({ address: `${net}.1`, device: 'rtr-neu' }),
        },
        {
          change: 'added',
          address: `${net}.10`,
          before: null,
          after: expect.objectContaining({ address: `${net}.10`, role: 'secondary' }),
        },
      ],
      dhcpRangesChanged: true,
      dnsChanged: true,
      gatewaysChanged: true,
      requiresReauth: true,
      conflicts: [
        {
          address: `${net}.10`,
          code: 'occupied',
          existing: { id: occupied.id, status: 'assigned', hostname: null },
          resolvable: true,
        },
      ],
      warnings: [],
      committable: false,
    });
    expect(await snapshot()).toEqual(before);

    // Mit Bestätigung und frischer Anmeldung: durchführbar; editNetwork verhält sich genauso.
    const confirmed = { ...input, confirmTakeover: [`${net}.10`] };
    const ready = await networkService.previewEdit(admin, id, confirmed);
    expect(ready).toMatchObject({ requiresReauth: false, committable: true });
    expect(ready.conflicts).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
    const applied = await networkService.editNetwork(admin, id, confirmed);
    expect(applied.gateways).toHaveLength(2);
  });

  it('meldet den Hinweis „kein Gateway“ und scheitert wie editNetwork an Version und Rechten', async () => {
    const network = await freshNetwork();
    const id = network.prefix.id;
    const preview = await networkService.previewEdit(
      admin,
      id,
      editFrom(network, { settings: { gateways: [] } }),
    );
    expect(preview).toMatchObject({
      gatewaysChanged: true,
      warnings: ['no_gateway'],
      committable: true,
      fields: [],
      dnsChanged: false,
      dhcpRangesChanged: false,
    });
    expect(preview.gateways).toEqual([expect.objectContaining({ change: 'removed', after: null })]);
    // Eine Vorschau auf veraltetem Stand wäre irreführend.
    await expectCode(
      networkService.previewEdit(admin, id, editFrom(network, { version: 7 })),
      'version_conflict',
    );
    // Ohne `network.gateways` keine Vorschau einer Gateway-Änderung (z. B. eingeschränktes Token).
    const editOnly = asApiToken(staffActor('netadmin'), { scopes: ['network.edit'] });
    await expectCode(
      networkService.previewEdit(editOnly, id, editFrom(network, { settings: { gateways: [] } })),
      'forbidden',
    );
    expect(
      await networkService.previewEdit(editOnly, id, editFrom(network, { name: 'nur Name' })),
    ).toMatchObject({ gatewaysChanged: false, committable: true });
    // Unverändert: nichts zu tun, aber durchführbar.
    expect(await networkService.previewEdit(admin, id, editFrom(network))).toMatchObject({
      gatewaysChanged: false,
      requiresReauth: false,
      committable: true,
      gateways: [],
    });
    // Eingabefehler melden Vorschau und Ausführung gleich (400).
    await expectCode(
      networkService.previewEdit(
        admin,
        id,
        editFrom(network, {
          settings: { dhcpRanges: [{ start: '192.0.2.1', end: '192.0.2.9', description: null }] },
        }),
      ),
      'validation_failed',
    );
  });
});
