/**
 * AP-15 – Statistik: Kennzahlen je Familie, DHCP-Bereiche, IPv6 ohne Prozentwert, Top-Netze,
 * Sichtbarkeit je Rolle, Kunden nur mit eigenen Netzen, Cache mit Scope im Schlüssel.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { clearStatsCache, statsService } from '@/server/services/stats';
import {
  type TenantFixture,
  createAddress,
  createDhcpRange,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';

let f: TenantFixture;

beforeAll(async () => {
  f = await createTenantFixture();
  // 50 Adressen DHCP-Bereich + eine feste Reservierung darin (darf nicht doppelt zählen).
  await createDhcpRange(f.netSiteB.id, '10.2.1.100', '10.2.1.149');
  await createAddress(f.netSiteB.id, '10.2.1.120', { status: 'dhcp' });
  await createAddress(f.netA6.id, '2001:db8:1::10');
});
beforeEach(() => clearStatsCache());

describe('overview', () => {
  it('Betreiber global: Zählungen, Auslastung je Familie, Top-Netze', async () => {
    const stats = await statsService.overview(staffActor('readonly'));
    const v4 = stats.families.find((x) => x.family === 4)!;
    const v6 = stats.families.find((x) => x.family === 6)!;
    expect(v4).toMatchObject({ containerCount: 3, networkCount: 4, addressCount: '9' });
    // netA 2, netB 2, shared 4, netSiteB 50 (DHCP) = 58 von 4 × 254
    expect(v4.usage).toEqual({ unit: 'addresses', used: '58', total: '1016', percent: 5.7 });
    expect(v6).toMatchObject({ containerCount: 1, networkCount: 1, addressCount: '1' });
    expect(v6.usage).toEqual({ unit: 'count', used: '1', total: null, percent: null });
    expect(stats.siteCount).toBe(2);
    expect(stats.customerCount).toBe(2);
    expect(stats.topNetworks[0]).toMatchObject({
      id: f.netSiteB.id,
      cidr: '10.2.1.0/24',
      usage: { used: '50', total: '254', percent: 19.6 },
    });
    expect(stats.topNetworks.map((n) => n.cidr)).not.toContain('2001:db8:1::/64');
  });

  it('Standort-Scope zählt eigene Netze und standortlose Container', async () => {
    const stats = await statsService.overview(staffActor('operator', { siteId: f.siteB.id }));
    const v4 = stats.families.find((x) => x.family === 4)!;
    expect(v4).toMatchObject({ containerCount: 2, networkCount: 1, addressCount: '1' });
    expect(stats.siteCount).toBe(1);
    expect(stats.topNetworks.map((n) => n.id)).toEqual([f.netSiteB.id]);
  });

  it('Kunde: nur eigene Netze in der Auslastung; keine Standort-/Kundenzahlen', async () => {
    const stats = await statsService.overview(customerActor('customer_user', f.customerA.id));
    const v4 = stats.families.find((x) => x.family === 4)!;
    // sichtbar: netA und das geteilte Netz (eigene Einzel-IP); Adressen: netA (2) + 10.1.3.10
    expect(v4).toMatchObject({ containerCount: 0, networkCount: 2, addressCount: '3' });
    // Auslastung nur über netA – das geteilte Netz verriete fremde Belegung.
    expect(v4.usage).toEqual({ unit: 'addresses', used: '2', total: '254', percent: 0.7 });
    expect(stats.siteCount).toBeNull();
    expect(stats.customerCount).toBeNull();
    expect(stats.topNetworks.map((n) => n.id)).toEqual([f.netA.id]);
  });

  it('Kunde B sieht keine Zahlen von Kunde A', async () => {
    const stats = await statsService.overview(customerActor('customer_admin', f.customerB.id));
    const v4 = stats.families.find((x) => x.family === 4)!;
    const v6 = stats.families.find((x) => x.family === 6)!;
    expect(v4).toMatchObject({ networkCount: 2, addressCount: '3' });
    expect(v4.usage).toMatchObject({ used: '2', total: '254' });
    expect(v6).toMatchObject({ networkCount: 0, addressCount: '0' });
    expect(stats.topNetworks.map((n) => n.id)).toEqual([f.netB.id]);
  });

  it('Cache: Schlüssel enthält den Scope; Werte bleiben bis zum Ablauf', async () => {
    const global = await statsService.overview(staffActor('netadmin'));
    const customer = await statsService.overview(customerActor('customer_user', f.customerA.id));
    expect(global.families[0]!.networkCount).not.toBe(customer.families[0]!.networkCount);
    await createAddress(f.netSiteB.id, '10.2.1.5');
    const cached = await statsService.overview(staffActor('operator'));
    expect(cached.families[0]!.addressCount).toBe(global.families[0]!.addressCount);
    clearStatsCache();
    const fresh = await statsService.overview(staffActor('operator'));
    expect(Number(fresh.families[0]!.addressCount)).toBe(
      Number(global.families[0]!.addressCount) + 1,
    );
  });
});

describe('site / customer / networkUsage', () => {
  it('Standortstatistik für Betreiber; Kunden ⇒ 403; fremder Standort ⇒ 404', async () => {
    const stats = await statsService.site(staffActor('readonly'), f.siteA.id);
    expect(stats.label).toBe('FRA1 – Frankfurt 1');
    expect(stats.families.find((x) => x.family === 4)).toMatchObject({
      containerCount: 1,
      networkCount: 3,
    });
    await expect(
      statsService.site(customerActor('customer_admin', f.customerA.id), f.siteA.id),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      statsService.site(staffActor('operator', { siteId: f.siteB.id }), f.siteA.id),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('Kundenstatistik: eigener Kunde ja, fremder ⇒ 404', async () => {
    const own = await statsService.customer(
      customerActor('customer_user', f.customerA.id),
      f.customerA.id,
    );
    expect(own.families.find((x) => x.family === 4)).toMatchObject({
      networkCount: 1,
      addressCount: '3',
    });
    await expect(
      statsService.customer(customerActor('customer_user', f.customerB.id), f.customerA.id),
    ).rejects.toBeInstanceOf(NotFoundError);
    const staff = await statsService.customer(staffActor('operator'), f.customerA.id);
    expect(staff.families.find((x) => x.family === 6)).toMatchObject({ networkCount: 1 });
  });

  it('networkUsage: gruppiert; Kunden nur für eigene Netze', async () => {
    const all = await statsService.networkUsage(staffActor('operator'), [
      f.netA.id,
      f.netSiteB.id,
      f.netA6.id,
    ]);
    expect(all[f.netA.id]).toMatchObject({ unit: 'addresses', used: '2', total: '254' });
    expect(all[f.netA6.id]).toEqual({ unit: 'count', used: '1', total: null, percent: null });
    const customerB = await statsService.networkUsage(
      customerActor('customer_user', f.customerB.id),
      [f.netA.id, f.netShared.id, f.netB.id],
    );
    expect(Object.keys(customerB).map(Number)).toEqual([f.netB.id]);
  });

  it('alle Rollen dürfen das Dashboard lesen', async () => {
    for (const actor of [
      staffActor('superadmin'),
      staffActor('netadmin'),
      staffActor('operator'),
      staffActor('readonly'),
      customerActor('customer_admin', f.customerA.id),
      customerActor('customer_user', f.customerA.id),
      customerActor('readonly', f.customerA.id),
    ]) {
      await expect(statsService.overview(actor)).resolves.toBeDefined();
    }
  });
});
