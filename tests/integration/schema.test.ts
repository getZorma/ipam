/**
 * Fundament-Tests gegen echtes MariaDB: Migration, Seed, CHECKs, generierte `live`-Spalten,
 * Schutz-Trigger (Gateway-Schutz Ebene 4, Audit append-only) und die Drizzle-Annahmen aus
 * Plan A §0 (insertId statt RETURNING, UTC-Zeiten, BINARY(16)).
 */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { parseAddress, parsePrefix } from '@/lib/ip';
import { bufferToIp, ipToBuffer, prefixToBuffers } from '@/server/db/binary';
import { getDb } from '@/server/db/client';
import { MYSQL_ERRNO, dbErrno, mapDbError, triggerMessage } from '@/server/db/errors';
import { withNetworkEditContext } from '@/server/db/network-edit-context';
import {
  addressSpaces,
  auditLog,
  ipAddresses,
  networkGateways,
  prefixes,
  roleAssignments,
  sites,
  systemState,
  users,
  vlans,
} from '@/server/db/schema';
import { lockAddressSpace, withTx } from '@/server/db/tx';
import { GatewayProtectedError } from '@/server/errors';
import {
  createAddress,
  createCustomer,
  createGateway,
  createNetwork,
  createSite,
  createUser,
} from '@tests/factories';

async function rejectsWith(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Erwarteter Datenbankfehler blieb aus');
}

describe('Migration und Seed', () => {
  it('legt die Adressräume an (eine Zeile je Familie, keine VRFs)', async () => {
    const rows = await getDb().select().from(addressSpaces).orderBy(addressSpaces.family);
    expect(rows.map((r) => r.family)).toEqual([4, 6]);
  });

  it('schreibt schema_meta nach system_state', async () => {
    const [row] = await getDb()
      .select()
      .from(systemState)
      .where(eq(systemState.key, 'schema_meta'));
    expect(row?.value).toMatchObject({ schemaVersion: 2, minAppVersion: '0.1.0' });
  });

  it('enthält alle Schutz-Trigger', async () => {
    const [rows] = await getDb().execute(
      sql`SELECT trigger_name AS name FROM information_schema.triggers WHERE trigger_schema = DATABASE() ORDER BY trigger_name`,
    );
    expect((rows as unknown as { name: string }[]).map((r) => r.name)).toEqual([
      'audit_log_bd',
      'audit_log_bu',
      'ip_addresses_bd',
      'ip_addresses_bi',
      'ip_addresses_bu',
      'network_gateways_bd',
      'network_gateways_bi',
      'network_gateways_bu',
    ]);
  });
});

describe('Drizzle gegen MariaDB', () => {
  it('liefert IDs über $returningId() und Zeiten in UTC', async () => {
    const before = Date.now();
    const [inserted] = await getDb()
      .insert(sites)
      .values({ code: 'UTC1', name: 'UTC' })
      .$returningId();
    expect(inserted?.id).toBeGreaterThan(0);
    const [row] = await getDb().select().from(sites).where(eq(sites.id, inserted!.id));
    expect(row!.createdAt).toBeInstanceOf(Date);
    expect(Math.abs(row!.createdAt.getTime() - before)).toBeLessThan(60_000);
    expect(row!.live).toBe(1);
  });

  it('speichert IPv4 und IPv6 verlustfrei als BINARY(16)', async () => {
    const v6 = await createNetwork('2001:db8:ffff::/64');
    const [row] = await getDb().select().from(prefixes).where(eq(prefixes.id, v6.id));
    const expected = parsePrefix('2001:db8:ffff::/64');
    expect(bufferToIp(6, row!.start)).toBe(expected.start);
    expect(bufferToIp(6, row!.end)).toBe(expected.end);
  });

  it('sortiert BINARY(16) numerisch und trennt die Familien', async () => {
    await createNetwork('192.0.2.0/25');
    await createNetwork('192.0.2.128/25');
    const target = parseAddress('192.0.2.200');
    const rows = await getDb()
      .select({ cidr: prefixes.cidr })
      .from(prefixes)
      .where(
        sql`${prefixes.family} = 4 AND ${prefixes.start} <= ${ipToBuffer(4, target.value)} AND ${prefixes.end} >= ${ipToBuffer(4, target.value)}`,
      );
    expect(rows.map((r) => r.cidr)).toEqual(['192.0.2.128/25']);
  });

  it('withTx rollt bei Fehlern zurück; lockAddressSpace sperrt die Familienzeile', async () => {
    await expect(
      withTx(async (tx) => {
        await lockAddressSpace(tx, 4);
        await tx.insert(sites).values({ code: 'ROLL', name: 'Rollback' });
        throw new Error('abbruch');
      }),
    ).rejects.toThrow('abbruch');
    const rows = await getDb().select().from(sites).where(eq(sites.code, 'ROLL'));
    expect(rows).toHaveLength(0);
  });
});

describe('Eindeutigkeit und CHECKs', () => {
  it('jedes Netz existiert systemweit genau einmal; Papierkorb blockiert nicht', async () => {
    const first = await createNetwork('198.51.100.0/24');
    const duplicate = await rejectsWith(createNetwork('198.51.100.0/24'));
    expect(dbErrno(duplicate)).toBe(MYSQL_ERRNO.DUP_ENTRY);
    expect(mapDbError(duplicate)?.code).toBe('duplicate');

    await getDb().update(prefixes).set({ deletedAt: new Date() }).where(eq(prefixes.id, first.id));
    const again = await createNetwork('198.51.100.0/24');
    expect(again.id).not.toBe(first.id);
  });

  it('jede Adresse existiert systemweit genau einmal', async () => {
    const net = await createNetwork('198.51.101.0/24');
    await createAddress(net.id, '198.51.101.5');
    expect(dbErrno(await rejectsWith(createAddress(net.id, '198.51.101.5')))).toBe(
      MYSQL_ERRNO.DUP_ENTRY,
    );
  });

  it('lehnt ungültige Werte ab', async () => {
    const site = await createSite();
    const check = async (promise: Promise<unknown>) =>
      expect(dbErrno(await rejectsWith(promise))).toBe(MYSQL_ERRNO.CHECK_CONSTRAINT);

    await check(getDb().insert(vlans).values({ siteId: site.id, vid: 4095, name: 'zu groß' }));
    const p = parsePrefix('10.99.0.0/16');
    await check(
      getDb()
        .insert(prefixes)
        .values({ family: 4, ...prefixToBuffers(p), prefixLen: 33, cidr: 'x', kind: 'container' }),
    );
    await check(
      getDb()
        .insert(prefixes)
        .values({
          family: 4,
          start: ipToBuffer(6, parseAddress('2001:db8::').value),
          end: ipToBuffer(6, parseAddress('2001:db8::ff').value),
          prefixLen: 24,
          cidr: 'x',
          kind: 'container',
        }),
    );
    await check(
      getDb().execute(sql`INSERT INTO system_state (state_key, value) VALUES ('x', '{kaputt')`),
    );
  });

  it('erzwingt zulässige Kombinationen aus Rolle, Scope und Benutzertyp', async () => {
    const customer = await createCustomer();
    const staff = await createUser();
    const check = async (promise: Promise<unknown>) =>
      expect(dbErrno(await rejectsWith(promise))).toBe(MYSQL_ERRNO.CHECK_CONSTRAINT);

    await check(
      getDb().insert(roleAssignments).values({
        userId: staff.id,
        role: 'superadmin',
        scopeType: 'customer',
        customerId: customer.id,
      }),
    );
    await check(
      getDb()
        .insert(roleAssignments)
        .values({ userId: staff.id, role: 'customer_admin', scopeType: 'global' }),
    );
    await check(
      getDb()
        .insert(roleAssignments)
        .values({ userId: staff.id, role: 'netadmin', scopeType: 'site' }),
    );
    await check(
      getDb().insert(users).values({ type: 'customer', email: 'x@example.test', displayName: 'x' }),
    );

    await getDb()
      .insert(roleAssignments)
      .values({ userId: staff.id, role: 'netadmin', scopeType: 'global' });
    expect(
      dbErrno(
        await rejectsWith(
          getDb()
            .insert(roleAssignments)
            .values({ userId: staff.id, role: 'netadmin', scopeType: 'global' }),
        ),
      ),
    ).toBe(MYSQL_ERRNO.DUP_ENTRY);
  });
});

describe('Gateway-Schutz in der Datenbank (Plan A §2.3, Ebene 4)', () => {
  it('lehnt Gateway-Zeilen außerhalb von „Netz bearbeiten“ ab', async () => {
    const net = await createNetwork('203.0.113.0/24');
    const error = await rejectsWith(
      getDb()
        .insert(ipAddresses)
        .values({
          family: 4,
          address: ipToBuffer(4, parseAddress('203.0.113.1').value),
          addressText: '203.0.113.1',
          prefixId: net.id,
          status: 'gateway',
        }),
    );
    expect(triggerMessage(error)).toBe('ipam:gateway_protected');
    expect(mapDbError(error)).toBeInstanceOf(GatewayProtectedError);
  });

  it('schützt bestehende Gateway-Zeilen vor UPDATE und DELETE', async () => {
    const net = await createNetwork('203.0.114.0/24');
    const gateway = await createGateway(net.id, '203.0.114.1');
    const other = await createAddress(net.id, '203.0.114.10');
    const db = getDb();

    for (const attempt of [
      db.update(ipAddresses).set({ hostname: 'x' }).where(eq(ipAddresses.id, gateway.addressId)),
      db
        .update(ipAddresses)
        .set({ status: 'reserved' })
        .where(eq(ipAddresses.id, gateway.addressId)),
      db.delete(ipAddresses).where(eq(ipAddresses.id, gateway.addressId)),
      db.update(ipAddresses).set({ status: 'gateway' }).where(eq(ipAddresses.id, other.id)),
      db
        .update(networkGateways)
        .set({ role: 'secondary' })
        .where(eq(networkGateways.id, gateway.gatewayId)),
      db.delete(networkGateways).where(eq(networkGateways.id, gateway.gatewayId)),
    ]) {
      expect(triggerMessage(await rejectsWith(attempt))).toBe('ipam:gateway_protected');
    }

    // Normale Adressen bleiben frei änderbar.
    await db.update(ipAddresses).set({ hostname: 'ok' }).where(eq(ipAddresses.id, other.id));
  });

  it('erlaubt Änderungen im Kontext und setzt die Sitzungsvariable danach zurück', async () => {
    const net = await createNetwork('203.0.115.0/24');
    const gateway = await createGateway(net.id, '203.0.115.1');

    await withTx(async (tx) => {
      await withNetworkEditContext(tx, async () => {
        // Reihenfolge ist Pflicht: erst die Gateway-Zeile, dann der Status der Adresse.
        const early = await rejectsWith(
          tx
            .update(ipAddresses)
            .set({ status: 'reserved' })
            .where(eq(ipAddresses.id, gateway.addressId)),
        );
        expect(triggerMessage(early)).toBe('ipam:gateway_row_exists');
        await tx.delete(networkGateways).where(eq(networkGateways.id, gateway.gatewayId));
        await tx
          .update(ipAddresses)
          .set({ status: 'reserved' })
          .where(eq(ipAddresses.id, gateway.addressId));
      });
      const [rows] = await tx.execute(sql`SELECT @ipam_network_edit AS flag`);
      expect((rows as unknown as { flag: unknown }[])[0]?.flag).toBeNull();
    });

    const [row] = await getDb()
      .select()
      .from(ipAddresses)
      .where(eq(ipAddresses.id, gateway.addressId));
    expect(row?.status).toBe('reserved');
  });

  it('verlangt, dass Gateway und Adresszeile zum selben Netz gehören', async () => {
    const net = await createNetwork('203.0.116.0/24');
    const plain = await createAddress(net.id, '203.0.116.10');
    const error = await rejectsWith(
      withTx((tx) =>
        withNetworkEditContext(tx, () =>
          tx
            .insert(networkGateways)
            .values({ prefixId: net.id, ipAddressId: plain.id, role: 'primary' }),
        ),
      ),
    );
    expect(triggerMessage(error)).toBe('ipam:gateway_address_mismatch');
  });

  it('lässt Adressen nur in aktiven Netzen und innerhalb ihres Bereichs zu', async () => {
    const net = await createNetwork('203.0.117.0/24');
    expect(triggerMessage(await rejectsWith(createAddress(net.id, '203.0.118.1')))).toBe(
      'ipam:address_outside_network',
    );
    const container = await getDb()
      .insert(prefixes)
      .values({
        family: 4,
        ...prefixToBuffers(parsePrefix('203.0.119.0/24')),
        prefixLen: 24,
        cidr: '203.0.119.0/24',
        kind: 'container',
      })
      .$returningId();
    expect(triggerMessage(await rejectsWith(createAddress(container[0]!.id, '203.0.119.1')))).toBe(
      'ipam:address_prefix_not_network',
    );
  });
});

describe('audit_log ist append-only', () => {
  it('lehnt UPDATE und DELETE ab', async () => {
    await getDb()
      .insert(auditLog)
      .values({
        actorLabel: 'Test',
        actorType: 'system',
        action: 'site.create',
        entityType: 'site',
        diff: { a: [1, 2] },
      });
    const [row] = await getDb().select().from(auditLog).limit(1);
    expect(row?.diff).toEqual({ a: [1, 2] });

    expect(
      triggerMessage(
        await rejectsWith(
          getDb().update(auditLog).set({ action: 'x' }).where(eq(auditLog.id, row!.id)),
        ),
      ),
    ).toBe('ipam:audit_immutable');
    expect(
      triggerMessage(await rejectsWith(getDb().delete(auditLog).where(eq(auditLog.id, row!.id)))),
    ).toBe('ipam:audit_immutable');
  });
});
