/**
 * AP-09 – Adress-Service: Lesen, DTOs je Zielgruppe, Anlegen, Ändern, Freigeben, Bulk,
 * nächste freie IP, Ansicht „Adressen pflegen“.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  addressCustomerDtoSchema,
  addressStaffDtoSchema,
  type AddressStaffDto,
} from '@/server/contracts/addresses';
import { getDb } from '@/server/db/client';
import { assignmentHistory } from '@/server/db/schema';
import { addressService } from '@/server/services/address';
import { ipToBuffer } from '@/server/db/binary';
import { parseAddress } from '@/lib/ip';
import {
  type TenantFixture,
  asApiToken,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import {
  addressRow,
  auditEntries,
  createAddress,
  expectError,
  freshNetwork,
  openAssignments,
} from './helpers';

let f: TenantFixture;
const sa = staffActor('superadmin');
const na = staffActor('netadmin');
const op = staffActor('operator');
const ro = staffActor('readonly');

beforeAll(async () => {
  f = await createTenantFixture();
});

const custA = () => customerActor('customer_user', f.customerA.id);
const custAdminA = () => customerActor('customer_admin', f.customerA.id);
const custB = () => customerActor('customer_user', f.customerB.id);
const custRoA = () => customerActor('readonly', f.customerA.id);

describe('get / DTOs je Zielgruppe', () => {
  it('Betrieb erhält Staff-DTO mit internen Feldern', async () => {
    const dto = (await addressService.get(sa, f.sharedInternal.id)) as AddressStaffDto;
    addressStaffDtoSchema.strict().parse(dto);
    expect(dto).toMatchObject({
      address: '10.1.3.30',
      networkCidr: '10.1.3.0/24',
      staffLocked: true,
      internalNote: 'nur intern',
      locked: false,
      assigned: false,
    });
    const shared = (await addressService.get(op, f.sharedA.id)) as AddressStaffDto;
    expect(shared.customer).toEqual({ id: f.customerA.id, label: 'Kunde A' });
    expect(shared.assigned).toBe(true);
  });

  it('Kunden erhalten das strikte Kunden-DTO ohne interne Felder', async () => {
    const dto = await addressService.get(custA(), f.sharedA.id);
    addressCustomerDtoSchema.strict().parse(dto);
    expect(dto).toMatchObject({ address: '10.1.3.10', assigned: true, locked: false });
    expect(dto).not.toHaveProperty('internalNote');
    expect(dto).not.toHaveProperty('staffLocked');
    expect(dto).not.toHaveProperty('customer');
  });

  it('Gateway-Zeilen sind gesperrt und tragen die Rolle', async () => {
    const dto = await addressService.get(custA(), f.gatewayA.addressId);
    addressCustomerDtoSchema.strict().parse(dto);
    expect(dto).toMatchObject({ status: 'gateway', gatewayRole: 'primary', locked: true });
    expect((await addressService.get(sa, f.gatewayA.addressId)).locked).toBe(true);
  });

  it('Readonly sieht Zeilen als gesperrt', async () => {
    expect((await addressService.get(ro, f.addressA.id)).locked).toBe(true);
    expect((await addressService.get(custRoA(), f.addressA.id)).locked).toBe(true);
  });

  it('Mandantentrennung: fremde Adressen ⇒ 404', async () => {
    await expectError(addressService.get(custB(), f.addressA.id), 'not_found', 404);
    await expectError(addressService.get(custB(), f.sharedA.id), 'not_found', 404);
    await expectError(addressService.get(custA(), f.sharedInternal.id), 'not_found', 404);
    await expectError(addressService.get(custA(), f.gatewayShared.addressId), 'not_found', 404);
  });

  it('Standort-Scope: Adressen fremder Standorte ⇒ 404', async () => {
    const opB = staffActor('operator', { siteId: f.siteB.id });
    await expectError(addressService.get(opB, f.addressA.id), 'not_found', 404);
    const opA = staffActor('operator', { siteId: f.siteA.id });
    expect((await addressService.get(opA, f.addressA.id)).address).toBe('10.1.1.10');
  });
});

describe('listInNetwork / list', () => {
  it('Betrieb sieht alle Adressen des geteilten Netzes', async () => {
    const page = await addressService.listInNetwork(op, f.netShared.id, { limit: 50 });
    expect(page.items.map((a) => a.address)).toEqual([
      '10.1.3.1',
      '10.1.3.10',
      '10.1.3.20',
      '10.1.3.30',
    ]);
  });

  it('Kunden sehen in geteilten Netzen nur eigene Adressen', async () => {
    const page = await addressService.listInNetwork(custA(), f.netShared.id, { limit: 50 });
    expect(page.items.map((a) => a.address)).toEqual(['10.1.3.10']);
    for (const item of page.items) addressCustomerDtoSchema.strict().parse(item);
  });

  it('Kunden sehen im eigenen Netz alle Adressen (inkl. Gateway)', async () => {
    const page = await addressService.listInNetwork(custA(), f.netA.id, { limit: 50 });
    expect(page.items.map((a) => a.address)).toEqual(['10.1.1.1', '10.1.1.10']);
  });

  it('fremdes Netz ⇒ 404, Container ⇒ 404', async () => {
    await expectError(addressService.listInNetwork(custB(), f.netA.id, { limit: 50 }), 'not_found');
    await expectError(
      addressService.listInNetwork(sa, f.siteAContainer.id, { limit: 50 }),
      'not_found',
    );
  });

  it('paginiert per Keyset', async () => {
    const first = await addressService.listInNetwork(sa, f.netShared.id, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await addressService.listInNetwork(sa, f.netShared.id, {
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((a) => a.address)).toEqual(['10.1.3.20', '10.1.3.30']);
    expect(second.nextCursor).toBeNull();
    await expectError(
      addressService.listInNetwork(sa, f.netShared.id, { limit: 2, cursor: 'kaputt' }),
      'validation_failed',
    );
  });

  it('filtert nach Status und Suchtext', async () => {
    const gw = await addressService.listInNetwork(sa, f.netShared.id, {
      limit: 50,
      status: 'gateway',
    });
    expect(gw.items.map((a) => a.address)).toEqual(['10.1.3.1']);
    const byHost = await addressService.listInNetwork(sa, f.netShared.id, {
      limit: 50,
      q: 'FW.KUNDE',
    });
    expect(byHost.items.map((a) => a.address)).toEqual(['10.1.3.10', '10.1.3.20']);
    const byIp = await addressService.list(sa, { limit: 50, q: '10.1.3.20' });
    expect(byIp.items.map((a) => a.address)).toEqual(['10.1.3.20']);
    const byCidr = await addressService.list(sa, { limit: 50, q: '10.1.1.0/24' });
    expect(byCidr.items.map((a) => a.address)).toEqual(['10.1.1.1', '10.1.1.10']);
  });

  it('netzübergreifende Liste läuft durch den Sichtbarkeitsfilter', async () => {
    const all = await addressService.list(custB(), { limit: 500 });
    const texts = all.items.map((a) => a.address);
    expect(texts).toContain('10.1.2.10');
    expect(texts).toContain('10.1.3.20');
    expect(texts).not.toContain('10.1.1.10');
    expect(texts).not.toContain('10.1.3.10');
    expect(texts).not.toContain('10.1.3.30');
    const assigned = await addressService.list(custA(), { limit: 500, assignedOnly: true });
    expect(assigned.items.map((a) => a.address)).toEqual(['10.1.3.10']);
  });

  it('Liste paginiert über Familien hinweg', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await addressService.list(sa, { limit: 3, cursor });
      seen.push(...page.items.map((a) => a.address));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain('10.1.3.30');
  });
});

describe('networkView', () => {
  it('fasst freie Abschnitte zusammen und liefert DHCP-Bänder', async () => {
    const net = await freshNetwork(f, { dhcp: true });
    await createAddress(net.network.id, net.ip(10));
    await createAddress(net.network.id, net.ip(205), { status: 'dhcp' });
    const view = await addressService.networkView(sa, net.network.id, { limit: 50 });
    const summary = view.rows.map((row) =>
      row.type === 'address'
        ? `A ${row.address.address}`
        : `${row.type === 'free' ? 'F' : 'D'} ${row.start}-${row.end} (${row.count})`,
    );
    expect(summary).toEqual([
      `A ${net.ip(1)}`,
      `F ${net.ip(2)}-${net.ip(9)} (8)`,
      `A ${net.ip(10)}`,
      `F ${net.ip(11)}-${net.ip(199)} (189)`,
      `D ${net.ip(200)}-${net.ip(220)} (21)`,
      `A ${net.ip(205)}`,
      `F ${net.ip(221)}-${net.ip(254)} (34)`,
    ]);
    expect(view.nextCursor).toBeNull();
  });

  it('paginiert ohne Lücken oder Dopplungen', async () => {
    const net = await freshNetwork(f);
    for (const host of [5, 6, 50, 100]) await createAddress(net.network.id, net.ip(host));
    const pages = [];
    let cursor: string | undefined;
    do {
      const page = await addressService.networkView(sa, net.network.id, { limit: 2, cursor });
      pages.push(...page.rows);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const covered = pages
      .filter((r) => r.type !== 'dhcp_range')
      .reduce((sum, r) => sum + (r.type === 'free' ? Number(r.count) : 1), 0);
    expect(covered).toBe(254);
  });

  it('Kunden sehen in geteilten Netzen keine freien Abschnitte', async () => {
    const view = await addressService.networkView(custA(), f.netShared.id, { limit: 50 });
    expect(view.rows.map((r) => r.type)).toEqual(['address']);
  });

  it('IPv6: freie Abschnitte als Dezimalzahl', async () => {
    const view = await addressService.networkView(custA(), f.netA6.id, { limit: 50 });
    expect(view.rows).toEqual([
      {
        type: 'free',
        start: '2001:db8:1::1',
        end: '2001:db8:1:0:ffff:ffff:ffff:ffff',
        count: ((1n << 64n) - 1n).toString(),
      },
    ]);
  });
});

describe('create', () => {
  it('legt an und schreibt Audit', async () => {
    const net = await freshNetwork(f);
    const dto = (await addressService.create(op, net.network.id, {
      address: net.ip(20),
      status: 'reserved',
      hostname: 'Host-20.Example',
      staffLocked: true,
      internalNote: 'Notiz',
    })) as AddressStaffDto;
    expect(dto).toMatchObject({
      address: net.ip(20),
      status: 'reserved',
      hostname: 'host-20.example',
      staffLocked: true,
      version: 1,
    });
    const [entry] = await auditEntries(dto.id, 'address.create');
    expect(entry?.siteId).toBe(f.siteA.id);
    expect(entry?.diff).toMatchObject({ created: { address: net.ip(20), status: 'reserved' } });
  });

  it('Netz-/Broadcastadresse ⇒ address_reserved, außerhalb ⇒ address_outside_network', async () => {
    const net = await freshNetwork(f);
    await expectError(
      addressService.create(sa, net.network.id, { address: net.ip(0), status: 'assigned' }),
      'address_reserved',
      409,
    );
    await expectError(
      addressService.create(sa, net.network.id, { address: net.ip(255), status: 'assigned' }),
      'address_reserved',
    );
    await expectError(
      addressService.create(sa, net.network.id, { address: '10.9.9.9', status: 'assigned' }),
      'address_outside_network',
    );
    await expectError(
      addressService.create(sa, net.network.id, { address: '2001:db8::5', status: 'assigned' }),
      'address_outside_network',
    );
  });

  it('Duplikat ⇒ address_in_use', async () => {
    const net = await freshNetwork(f);
    await addressService.create(sa, net.network.id, { address: net.ip(7), status: 'assigned' });
    await expectError(
      addressService.create(op, net.network.id, { address: net.ip(7), status: 'assigned' }),
      'address_in_use',
      409,
    );
  });

  it('Kunden: eigenes Netz ja, DHCP-Bereich nein, geteiltes/fremdes Netz nein', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id, dhcp: true });
    const dto = await addressService.create(custA(), net.network.id, {
      address: net.ip(30),
      status: 'assigned',
      mac: 'AA-BB-CC-DD-EE-01',
    });
    addressCustomerDtoSchema.strict().parse(dto);
    expect(dto.mac).toBe('aa:bb:cc:dd:ee:01');
    await expectError(
      addressService.create(custA(), net.network.id, { address: net.ip(210), status: 'assigned' }),
      'address_in_dhcp_range',
      409,
    );
    await expectError(
      addressService.create(custA(), f.netShared.id, { address: '10.1.3.40', status: 'assigned' }),
      'forbidden',
      403,
    );
    await expectError(
      addressService.create(custB(), net.network.id, { address: net.ip(31), status: 'assigned' }),
      'not_found',
      404,
    );
    // Betrieb darf im DHCP-Bereich feste Reservierungen anlegen.
    await addressService.create(op, net.network.id, { address: net.ip(211), status: 'dhcp' });
  });

  it('prüft Eingaben im Service erneut strikt (Zielgruppen-Schema)', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    await expectError(
      addressService.create(custA(), net.network.id, {
        address: net.ip(40),
        status: 'assigned',
        internalNote: 'darf nicht',
      } as never),
      'validation_failed',
      400,
    );
    await expectError(
      addressService.create(custA(), net.network.id, {
        address: net.ip(40),
        status: 'dhcp',
      } as never),
      'validation_failed',
    );
    await expectError(
      addressService.create(sa, net.network.id, {
        address: net.ip(40),
        status: 'gateway',
      } as never),
      'validation_failed',
    );
    await expectError(
      addressService.create(sa, net.network.id, {
        address: '10.1.1.010',
        status: 'assigned',
      } as never),
      'validation_failed',
    );
  });

  it('Operator mit Standort-Scope schreibt nur am eigenen Standort', async () => {
    const net = await freshNetwork(f);
    const opA = staffActor('operator', { siteId: f.siteA.id });
    const opB = staffActor('operator', { siteId: f.siteB.id });
    await addressService.create(opA, net.network.id, { address: net.ip(50), status: 'assigned' });
    await expectError(
      addressService.create(opB, net.network.id, { address: net.ip(51), status: 'assigned' }),
      'not_found',
    );
  });

  it('Read-only-Token darf nicht schreiben', async () => {
    const net = await freshNetwork(f);
    await expectError(
      addressService.create(asApiToken(sa, { readOnly: true }), net.network.id, {
        address: net.ip(60),
        status: 'assigned',
      }),
      'forbidden',
      403,
    );
  });
});

describe('update', () => {
  it('ändert mit optimistischer Sperre und schreibt einen Diff', async () => {
    const net = await freshNetwork(f);
    const row = await createAddress(net.network.id, net.ip(10), { status: 'reserved' });
    const dto = await addressService.update(na, row.id, { version: 1, hostname: 'neu' });
    expect(dto).toMatchObject({ hostname: 'neu', status: 'reserved', version: 2 });
    const [entry] = await auditEntries(row.id, 'address.update');
    expect(entry?.diff).toEqual({ hostname: [null, 'neu'] });
    await expectError(
      addressService.update(na, row.id, { version: 1, hostname: 'alt' }),
      'version_conflict',
      409,
    );
  });

  it('Kunde: eigenes Netz (Fußnote 3), staff_locked, DHCP-Bereich', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id, dhcp: true });
    const own = await createAddress(net.network.id, net.ip(10));
    const locked = await createAddress(net.network.id, net.ip(11), { staffLocked: true });
    const inDhcp = await createAddress(net.network.id, net.ip(205), { status: 'dhcp' });
    const dto = await addressService.update(custAdminA(), own.id, {
      version: 1,
      hostname: 'srv1',
      mac: 'aabb.ccdd.eeff',
      status: 'reserved',
    });
    expect(dto).toMatchObject({ hostname: 'srv1', mac: 'aa:bb:cc:dd:ee:ff', status: 'reserved' });
    await expectError(
      addressService.update(custA(), locked.id, { version: 1, hostname: 'x' }),
      'staff_locked',
      409,
    );
    await expectError(
      addressService.update(custA(), inDhcp.id, { version: 1, hostname: 'x' }),
      'address_in_dhcp_range',
      409,
    );
    await expectError(
      addressService.update(custA(), own.id, { version: 2, staffLocked: false } as never),
      'validation_failed',
      400,
    );
    // Betrieb darf gesperrte Zeilen ändern.
    await addressService.update(op, locked.id, { version: 1, hostname: 'x' });
  });

  it('Zeile 10: Kunde ändert Hostname/Beschreibung einer einzeln zugewiesenen IP', async () => {
    const row = await createAddress(f.netShared.id, '10.1.3.60', { customerId: f.customerA.id });
    const dto = await addressService.update(custA(), row.id, {
      version: 1,
      hostname: 'kunde-a-fw',
      description: 'Firewall',
    });
    expect(dto).toMatchObject({ hostname: 'kunde-a-fw', description: 'Firewall', assigned: true });
    await expectError(
      addressService.update(custA(), row.id, { version: 2, mac: 'aa:bb:cc:dd:ee:ff' }),
      'forbidden',
      403,
    );
    await expectError(
      addressService.update(custA(), row.id, { version: 2, status: 'reserved' }),
      'forbidden',
      403,
    );
    await expectError(
      addressService.update(custB(), row.id, { version: 2, hostname: 'x' }),
      'not_found',
      404,
    );
  });

  it('ohne status bleibt der Status erhalten', async () => {
    const net = await freshNetwork(f);
    const row = await createAddress(net.network.id, net.ip(12), { status: 'dhcp' });
    await addressService.update(op, row.id, { version: 1, description: 'Drucker' });
    expect((await addressRow(row.id))?.status).toBe('dhcp');
  });

  it('ohne Änderung kein Audit und keine neue Version', async () => {
    const net = await freshNetwork(f);
    const row = await createAddress(net.network.id, net.ip(13), { hostname: 'gleich' });
    const dto = await addressService.update(op, row.id, { version: 1, hostname: 'gleich' });
    expect(dto.version).toBe(1);
    expect(await auditEntries(row.id, 'address.update')).toHaveLength(0);
  });

  it('Readonly ⇒ 403', async () => {
    await expectError(
      addressService.update(ro, f.addressA.id, { version: 1, hostname: 'x' }),
      'forbidden',
      403,
    );
    await expectError(
      addressService.update(custRoA(), f.addressA.id, { version: 1, hostname: 'x' }),
      'forbidden',
      403,
    );
  });
});

describe('release', () => {
  it('löscht hart, Snapshot im Audit, Zuweisungshistorie wird beendet', async () => {
    const net = await freshNetwork(f);
    const row = await createAddress(net.network.id, net.ip(10), {
      customerId: f.customerB.id,
      hostname: 'weg',
    });
    const parsed = parseAddress(net.ip(10));
    await getDb()
      .insert(assignmentHistory)
      .values({
        customerId: f.customerB.id,
        targetType: 'address',
        family: 4,
        start: ipToBuffer(4, parsed.value),
        end: ipToBuffer(4, parsed.value),
        rangeText: net.ip(10),
        ipAddressId: row.id,
        assignedAt: new Date(),
      });
    await expectError(addressService.release(op, row.id, { version: 2 }), 'version_conflict');
    await addressService.release(op, row.id, { version: 1 });
    expect(await addressRow(row.id)).toBeNull();
    const [entry] = await auditEntries(row.id, 'address.release');
    expect(entry?.diff).toMatchObject({ snapshot: { address: net.ip(10), hostname: 'weg' } });
    expect(entry?.customerId).toBe(f.customerB.id);
    const [history] = await openAssignments(row.id);
    expect(history?.releasedAt).toBeInstanceOf(Date);
  });

  it('Kunde: eigenes Netz ja; einzeln zugewiesene IP im geteilten Netz nein', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const own = await createAddress(net.network.id, net.ip(10));
    await addressService.release(custA(), own.id, { version: 1 });
    const shared = await createAddress(f.netShared.id, '10.1.3.61', {
      customerId: f.customerA.id,
    });
    await expectError(addressService.release(custA(), shared.id, { version: 1 }), 'forbidden', 403);
    const locked = await createAddress(net.network.id, net.ip(11), { staffLocked: true });
    await expectError(addressService.release(custA(), locked.id, { version: 1 }), 'staff_locked');
  });
});

describe('bulk', () => {
  it('ändert und gibt frei – alles oder nichts', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const a = await createAddress(net.network.id, net.ip(10));
    const b = await createAddress(net.network.id, net.ip(11), { status: 'reserved' });
    const locked = await createAddress(net.network.id, net.ip(12), { staffLocked: true });

    const result = await addressService.bulk(custA(), {
      action: 'update',
      ids: [a.id, b.id],
      patch: { description: 'Rack 4' },
    });
    expect(result).toEqual({ affected: 2 });
    expect((await addressRow(b.id))?.status).toBe('reserved');
    expect(await auditEntries(a.id, 'address.bulk_update')).toHaveLength(1);

    await expect(
      addressService.bulk(custA(), {
        action: 'update',
        ids: [a.id, locked.id],
        patch: { description: 'nie' },
      }),
    ).rejects.toMatchObject({
      code: 'staff_locked',
      details: { errors: [{ id: locked.id, code: 'staff_locked' }] },
    });
    expect((await addressRow(a.id))?.description).toBe('Rack 4');

    await expectError(
      addressService.bulk(custA(), { action: 'release', ids: [a.id, 999_999] }),
      'not_found',
      404,
    );
    expect(await addressRow(a.id)).not.toBeNull();

    expect(await addressService.bulk(op, { action: 'release', ids: [a.id, b.id] })).toEqual({
      affected: 2,
    });
    expect(await addressRow(a.id)).toBeNull();
    expect(await auditEntries(b.id, 'address.bulk_release')).toHaveLength(1);
  });

  it('Mandantentrennung: fremde IDs ⇒ 404 ohne Änderung', async () => {
    await expectError(
      addressService.bulk(custB(), {
        action: 'update',
        ids: [f.addressA.id],
        patch: { hostname: 'gekapert' },
      }),
      'not_found',
      404,
    );
    expect((await addressRow(f.addressA.id))?.hostname).toBe('web.kunde-a.test');
  });
});

describe('Status dhcp ist für Kunden nicht änderbar (Entscheidung Koordinator)', () => {
  /** Netz des Kunden A ohne DHCP-Bereich: .40 hat Status `dhcp`, .41 ist normal vergeben. */
  async function setup() {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const lease = await createAddress(net.network.id, net.ip(40), {
      status: 'dhcp',
      hostname: 'lease-40',
    });
    const normal = await createAddress(net.network.id, net.ip(41), { hostname: 'srv-41' });
    return { net, lease, normal };
  }

  it.each([
    ['Kunde-Benutzer', () => custA()],
    ['Kunde-Admin', () => custAdminA()],
  ])('%s: ändern, Status wechseln und freigeben werden abgelehnt', async (_label, actor) => {
    const { lease } = await setup();
    await expectError(
      addressService.update(actor(), lease.id, { version: 1, hostname: 'gekapert' }),
      'address_in_dhcp_range',
      409,
    );
    await expectError(
      addressService.update(actor(), lease.id, { version: 1, status: 'assigned' }),
      'address_in_dhcp_range',
      409,
    );
    await expectError(
      addressService.release(actor(), lease.id, { version: 1 }),
      'address_in_dhcp_range',
      409,
    );
    expect(await addressRow(lease.id)).toMatchObject({
      status: 'dhcp',
      hostname: 'lease-40',
      version: 1,
    });
    expect(await auditEntries(lease.id)).toHaveLength(0);
  });

  it('Bulk: eine dhcp-Zeile bricht den ganzen Vorgang ab', async () => {
    const { lease, normal } = await setup();
    await expect(
      addressService.bulk(custA(), {
        action: 'update',
        ids: [normal.id, lease.id],
        patch: { description: 'nie' },
      }),
    ).rejects.toMatchObject({
      code: 'address_in_dhcp_range',
      details: { errors: [{ id: lease.id, code: 'address_in_dhcp_range' }] },
    });
    await expect(
      addressService.bulk(custA(), { action: 'release', ids: [normal.id, lease.id] }),
    ).rejects.toMatchObject({ code: 'address_in_dhcp_range' });
    expect((await addressRow(normal.id))?.description).toBeNull();
    expect(await addressRow(lease.id)).not.toBeNull();
  });

  it('gilt auch für eine einzeln zugewiesene IP im geteilten Netz', async () => {
    const row = await createAddress(f.netShared.id, '10.1.3.70', {
      customerId: f.customerA.id,
      status: 'dhcp',
    });
    await expectError(
      addressService.update(custA(), row.id, { version: 1, hostname: 'x' }),
      'address_in_dhcp_range',
      409,
    );
  });

  it('DTO: Kunden sehen die Zeile als gesperrt, den Betrieb betrifft die Regel nicht', async () => {
    const { net, lease, normal } = await setup();
    const forCustomer = await addressService.get(custA(), lease.id);
    expect(forCustomer).toMatchObject({ status: 'dhcp', locked: true });
    expect((await addressService.get(custA(), normal.id)).locked).toBe(false);
    const listed = (await addressService.listInNetwork(custA(), net.network.id, { limit: 50 }))
      .items;
    expect(listed.find((a) => a.id === lease.id)?.locked).toBe(true);

    expect((await addressService.get(op, lease.id)).locked).toBe(false);
    const updated = await addressService.update(op, lease.id, { version: 1, hostname: 'nb-17' });
    expect(updated).toMatchObject({ hostname: 'nb-17', status: 'dhcp' });
    // Erst wenn der Betrieb den Status ändert, darf der Kunde die Zeile wieder pflegen.
    await addressService.update(op, lease.id, { version: 2, status: 'assigned' });
    const byCustomer = await addressService.update(custA(), lease.id, {
      version: 3,
      description: 'jetzt fest vergeben',
    });
    expect(byCustomer).toMatchObject({ locked: false, description: 'jetzt fest vergeben' });
  });

  it('Kunden können den Status dhcp nicht setzen', async () => {
    const { normal } = await setup();
    await expectError(
      addressService.update(custA(), normal.id, { version: 1, status: 'dhcp' } as never),
      'validation_failed',
      400,
    );
  });
});

describe('nextFree / allocate', () => {
  it('überspringt Gateways, belegte Adressen und DHCP-Bereiche', async () => {
    const net = await freshNetwork(f, { dhcp: true });
    await createAddress(net.network.id, net.ip(2));
    expect(await addressService.nextFree(op, net.network.id, { count: 3 })).toEqual([
      net.ip(3),
      net.ip(4),
      net.ip(5),
    ]);
    for (let host = 3; host <= 199; host++) await createAddress(net.network.id, net.ip(host));
    expect(await addressService.nextFree(op, net.network.id, { count: 2 })).toEqual([
      net.ip(221),
      net.ip(222),
    ]);
  });

  it('belegt unter Sperre, schreibt Audit und meldet Erschöpfung', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const allocated = await addressService.allocate(custA(), net.network.id, {
      count: 3,
      status: 'reserved',
      description: 'neu',
    });
    expect(allocated.map((a) => a.address)).toEqual([net.ip(2), net.ip(3), net.ip(4)]);
    for (const dto of allocated) addressCustomerDtoSchema.strict().parse(dto);
    expect(await auditEntries(allocated[0]!.id, 'address.allocate')).toHaveLength(1);

    const tiny = await freshNetwork(f);
    for (let host = 2; host <= 252; host++) await createAddress(tiny.network.id, tiny.ip(host));
    await expectError(
      addressService.allocate(sa, tiny.network.id, { count: 3, status: 'assigned' }),
      'prefix_exhausted',
      409,
    );
    const last = await addressService.allocate(sa, tiny.network.id, {
      count: 2,
      status: 'assigned',
    });
    expect(last.map((a) => a.address)).toEqual([tiny.ip(253), tiny.ip(254)]);
  });

  it('IPv6-Netz: erste Adresse ab ::1', async () => {
    expect(await addressService.nextFree(sa, f.netA6.id, { count: 2 })).toEqual([
      '2001:db8:1::1',
      '2001:db8:1::2',
    ]);
  });

  it('Rechte: Readonly nein, Kunde nur im eigenen Netz', async () => {
    await expectError(addressService.nextFree(ro, f.netA.id, { count: 1 }), 'forbidden', 403);
    await expectError(
      addressService.nextFree(custA(), f.netShared.id, { count: 1 }),
      'forbidden',
      403,
    );
    await expectError(addressService.nextFree(custB(), f.netA.id, { count: 1 }), 'not_found', 404);
    await expectError(
      addressService.allocate(custRoA(), f.netA.id, { count: 1, status: 'assigned' }),
      'forbidden',
      403,
    );
  });
});
