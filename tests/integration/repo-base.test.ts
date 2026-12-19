/**
 * Tests der gemeinsamen Repo-Grundlage aus AP-00: Sichtbarkeitsfilter (Mandantentrennung),
 * Lese-/Sperrfunktionen, interne Gateway-Adressfunktionen, `audit.record()`.
 */
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseAddress } from '@/lib/ip';
import { audit } from '@/server/audit';
import { systemActor } from '@/server/authz/actor';
import { systemVisibility, visibilityFor } from '@/server/authz/visibility';
import { ipToBuffer } from '@/server/db/binary';
import { getDb } from '@/server/db/client';
import { withNetworkEditContext } from '@/server/db/network-edit-context';
import { auditLog, ipAddresses, networkGateways, prefixes } from '@/server/db/schema';
import { withTx } from '@/server/db/tx';
import {
  bumpPrefixVersion,
  findAddress,
  findAddressesByValue,
  findCustomer,
  findPrefix,
  findSite,
  lockAddress,
  lockPrefix,
} from '@/server/repo/base';
import {
  demoteGateway,
  insertGatewayAddress,
  promoteToGateway,
} from '@/server/repo/gateway-address-repo';
import { addressVisibility, prefixVisibility } from '@/server/repo/visibility-filters';
import {
  type TenantFixture,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';

let f: TenantFixture;

beforeAll(async () => {
  f = await createTenantFixture();
});

const visibleCidrs = async (actor: Parameters<typeof visibilityFor>[0]) =>
  (
    await getDb()
      .select({ cidr: prefixes.cidr })
      .from(prefixes)
      .where(and(eq(prefixes.live, 1), prefixVisibility(visibilityFor(actor))))
      .orderBy(prefixes.family, prefixes.start, prefixes.prefixLen)
  ).map((r) => r.cidr);

const visibleAddresses = async (actor: Parameters<typeof visibilityFor>[0]) =>
  (
    await getDb()
      .select({ text: ipAddresses.addressText })
      .from(ipAddresses)
      .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
      .where(addressVisibility(visibilityFor(actor)))
      .orderBy(ipAddresses.family, ipAddresses.address)
  ).map((r) => r.text);

describe('Sichtbarkeit von Prefixen', () => {
  it('Betreiber mit globalem Scope sehen alles', async () => {
    expect(await visibleCidrs(staffActor('readonly'))).toHaveLength(9);
  });

  it('Standort-Scope: eigener Standort plus standortlose Container', async () => {
    expect(await visibleCidrs(staffActor('operator', { siteId: f.siteB.id }))).toEqual([
      '10.0.0.0/8',
      '10.2.0.0/16',
      '10.2.1.0/24',
      '2001:db8::/32',
    ]);
  });

  it('Kunde A sieht eigene Netze und das geteilte Netz – nichts von Kunde B', async () => {
    const cidrs = await visibleCidrs(customerActor('customer_user', f.customerA.id));
    expect(cidrs).toEqual(['10.1.1.0/24', '10.1.3.0/24', '2001:db8:1::/64']);
    expect(cidrs).not.toContain('10.1.2.0/24');
  });

  it('Reseller sieht die Netze aller betreuten Kunden', async () => {
    const cidrs = await visibleCidrs(
      customerActor('customer_admin', [f.customerA.id, f.customerB.id]),
    );
    expect(cidrs).toEqual(['10.1.1.0/24', '10.1.2.0/24', '10.1.3.0/24', '2001:db8:1::/64']);
  });

  it('fremde Objekte liefern null (⇒ 404), nie einen Hinweis auf ihre Existenz', async () => {
    const kundeB = visibilityFor(customerActor('customer_admin', f.customerB.id));
    expect(await findPrefix(getDb(), kundeB, f.netA.id)).toBeNull();
    expect(await findPrefix(getDb(), kundeB, f.netB.id)).toMatchObject({ cidr: '10.1.2.0/24' });
    expect(await findAddress(getDb(), kundeB, f.addressA.id)).toBeNull();
    expect(await findCustomer(getDb(), kundeB, f.customerA.id)).toBeNull();
    expect(await findCustomer(getDb(), kundeB, f.customerB.id)).not.toBeNull();
    expect(await findSite(getDb(), kundeB, f.siteA.id)).toBeNull();
  });
});

describe('Sichtbarkeit von Adressen', () => {
  it('in geteilten Netzen sieht ein Kunde nur die eigenen Adressen', async () => {
    const addresses = await visibleAddresses(customerActor('customer_user', f.customerA.id));
    expect(addresses).toEqual(['10.1.1.1', '10.1.1.10', '10.1.3.10']);
    expect(addresses).not.toContain('10.1.3.20');
    expect(addresses).not.toContain('10.1.3.30');
    expect(addresses).not.toContain('10.1.3.1');
  });

  it('Standort-Scope folgt dem Standort des Netzes', async () => {
    expect(await visibleAddresses(staffActor('readonly', { siteId: f.siteB.id }))).toEqual([]);
    expect(await visibleAddresses(staffActor('readonly', { siteId: f.siteA.id }))).toHaveLength(8);
  });

  it('findAddress liefert Adresse und Netz', async () => {
    const found = await findAddress(
      getDb(),
      visibilityFor(customerActor('customer_user', f.customerA.id)),
      f.sharedA.id,
    );
    expect(found?.address.addressText).toBe('10.1.3.10');
    expect(found?.network.cidr).toBe('10.1.3.0/24');
  });
});

describe('Sperren und Versionen', () => {
  it('lockPrefix/lockAddress liefern die Zeile; gelöschte Prefixe sind nicht sperrbar', async () => {
    await withTx(async (tx) => {
      expect((await lockPrefix(tx, f.netA.id))?.cidr).toBe('10.1.1.0/24');
      expect((await lockAddress(tx, f.addressA.id))?.addressText).toBe('10.1.1.10');
      expect(await lockPrefix(tx, 999_999)).toBeNull();
    });
  });

  it('bumpPrefixVersion greift nur bei passender Version', async () => {
    await withTx(async (tx) => {
      expect(await bumpPrefixVersion(tx, f.netSiteB.id, 1, null)).toBe(true);
      expect(await bumpPrefixVersion(tx, f.netSiteB.id, 1, null)).toBe(false);
    });
    const row = await findPrefix(getDb(), systemVisibility('test'), f.netSiteB.id);
    expect(row?.version).toBe(2);
  });
});

describe('Interne Gateway-Adressfunktionen (für AP-08)', () => {
  it('legen an, übernehmen und stufen zurück – nur im Kontext „Netz bearbeiten“', async () => {
    const networkId = f.netSiteB.id;
    const address = parseAddress('10.2.1.1');
    const existing = (
      await getDb()
        .insert(ipAddresses)
        .values({
          family: 4,
          address: ipToBuffer(4, parseAddress('10.2.1.2').value),
          addressText: '10.2.1.2',
          prefixId: networkId,
          status: 'assigned',
          description: 'alter Router',
        })
        .$returningId()
    )[0]!;

    await expect(
      withTx((tx) =>
        insertGatewayAddress(tx, {
          networkId,
          family: 4,
          address: ipToBuffer(4, address.value),
          addressText: '10.2.1.1',
          actorId: null,
        }),
      ),
    ).rejects.toThrow();

    const { newId, gatewayRowId } = await withTx((tx) =>
      withNetworkEditContext(tx, async () => {
        const id = await insertGatewayAddress(tx, {
          networkId,
          family: 4,
          address: ipToBuffer(4, address.value),
          addressText: '10.2.1.1',
          actorId: 7,
        });
        const [gw] = await tx
          .insert(networkGateways)
          .values({ prefixId: networkId, ipAddressId: id, role: 'primary' })
          .$returningId();

        const found = await findAddressesByValue(tx, networkId, [
          ipToBuffer(4, parseAddress('10.2.1.2').value),
          ipToBuffer(4, parseAddress('10.2.1.99').value),
        ]);
        expect(found.map((r) => r.addressText)).toEqual(['10.2.1.2']);
        expect(await promoteToGateway(tx, { id: existing.id, version: 1 }, 7)).toBe(true);
        expect(await promoteToGateway(tx, { id: existing.id, version: 1 }, 7)).toBe(false);
        return { newId: id, gatewayRowId: gw!.id };
      }),
    );

    await withTx((tx) =>
      withNetworkEditContext(tx, async () => {
        await tx.delete(networkGateways).where(eq(networkGateways.id, gatewayRowId));
        await demoteGateway(tx, newId, 'reserve', 'ehem. Gateway', 7);
        await demoteGateway(tx, existing.id, 'release', 'ehem. Gateway', 7);
      }),
    );

    const rows = await getDb()
      .select()
      .from(ipAddresses)
      .where(eq(ipAddresses.prefixId, networkId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      addressText: '10.2.1.1',
      status: 'reserved',
      description: 'ehem. Gateway',
      version: 2,
    });
  });
});

describe('audit.record()', () => {
  it('schreibt in derselben Transaktion und rollt mit zurück', async () => {
    const actor = staffActor('netadmin', { displayName: 'Nina Netz', ip: '198.51.100.7' });
    await withTx(async (tx) => {
      await audit.record(tx, actor, {
        action: 'network.gateways.update',
        entityType: 'network',
        entityId: f.netA.id,
        entityLabel: f.netA.cidr,
        customerId: f.customerA.id,
        siteId: f.siteA.id,
        diff: audit.diff({ role: 'primary' }, { role: 'vrrp_vip' }),
        reason: 'Umstellung auf VRRP',
      });
    });
    await expect(
      withTx(async (tx) => {
        await audit.record(tx, systemActor('test'), {
          action: 'site.create',
          entityType: 'site',
          entityId: 1,
        });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    const rows = await getDb().select().from(auditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: actor.userId,
      actorLabel: 'Nina Netz',
      actorType: 'user',
      authMethod: 'password',
      ip: '198.51.100.7',
      requestId: 'test-request',
      action: 'network.gateways.update',
      entityType: 'network',
      entityId: f.netA.id,
      customerId: f.customerA.id,
      siteId: f.siteA.id,
      diff: { role: ['primary', 'vrrp_vip'] },
      reason: 'Umstellung auf VRRP',
    });
  });
});
