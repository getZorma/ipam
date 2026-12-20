/**
 * AP-15 – Suche: Klassifikation, Punktabfragen, Sichtbarkeit je Rolle und Mandantentrennung
 * (Kunde B findet nichts von Kunde A – auch nicht über Hostname, MAC, Kundennummer).
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@/server/authz/types';
import { type SearchHit, searchQuerySchema } from '@/server/contracts/search';
import { getDb } from '@/server/db/client';
import { ipAddresses } from '@/server/db/schema';
import { ForbiddenError } from '@/server/errors';
import { searchService } from '@/server/services/search';
import {
  type TenantFixture,
  actorWithGrants,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';

let f: TenantFixture;

const search = (actor: Actor, q: string, limit = 50) =>
  searchService.search(actor, searchQuerySchema.parse({ q, limit }));
const labels = (hits: SearchHit[]) => hits.map((h) => `${h.type}:${h.label}`);

beforeAll(async () => {
  f = await createTenantFixture();
  await getDb()
    .update(ipAddresses)
    .set({ mac: 'aa:bb:cc:00:00:01', description: 'Webserver Kunde A' })
    .where(eq(ipAddresses.id, f.addressA.id));
  await getDb()
    .update(ipAddresses)
    .set({ mac: 'aa:bb:cc:00:00:02' })
    .where(eq(ipAddresses.id, f.addressB.id));
  await createUser({ displayName: 'Zoe Admin', email: 'zoe@example.test' });
});

describe('Betreiber (global)', () => {
  const sa = staffActor('superadmin');

  it('IP ⇒ Adresszeile + enthaltende Prefixe, spezifischster zuerst', async () => {
    const result = await search(sa, '10.1.1.10');
    expect(result.classification).toBe('address');
    expect(labels(result.hits)).toEqual([
      'address:10.1.1.10',
      'network:10.1.1.0/24',
      'container:10.1.0.0/16',
      'container:10.0.0.0/8',
    ]);
    expect(result.hits[0]).toMatchObject({
      sublabel: 'web.kunde-a.test',
      href: `/networks/${f.netA.id}?address=10.1.1.10`,
    });
    expect(result.hits[1]!.href).toBe(`/networks/${f.netA.id}`);
    expect(result.hits[2]!.href).toBe(`/prefixes/${f.siteAContainer.id}`);
  });

  it('CIDR ⇒ exakter Prefix, Vorfahren und enthaltene Prefixe', async () => {
    const result = await search(sa, '10.1.0.0/16');
    expect(result.classification).toBe('prefix');
    expect(labels(result.hits)).toEqual([
      'container:10.1.0.0/16',
      'container:10.0.0.0/8',
      'network:10.1.1.0/24',
      'network:10.1.2.0/24',
      'network:10.1.3.0/24',
    ]);
  });

  it('IPv6-Adresse findet das enthaltende Netz', async () => {
    const result = await search(sa, '2001:db8:1::5');
    expect(labels(result.hits)).toEqual(['network:2001:db8:1::/64', 'container:2001:db8::/32']);
  });

  it('Zahl ⇒ VLAN-ID; Kundennummer', async () => {
    const vlan = await search(sa, '101');
    expect(vlan.classification).toBe('number');
    expect(labels(vlan.hits)).toContain('vlan:VLAN 101 · Kunden A');
    const no = await search(sa, f.customerA.customerNo.slice(1));
    expect(labels(no.hits)).toContain('customer:Kunde A');
  });

  it('MAC ⇒ Adresszeile', async () => {
    const result = await search(sa, 'AA-BB-CC-00-00-01');
    expect(result.classification).toBe('mac');
    expect(labels(result.hits)).toEqual(['address:10.1.1.10']);
  });

  it('Text ⇒ Hostname (Präfix), Standort, Netzname, Beschreibung', async () => {
    expect(labels((await search(sa, 'web.')).hits)).toEqual([
      'address:10.1.1.10',
      'address:10.1.2.10',
    ]);
    expect(labels((await search(sa, 'Frankfurt')).hits)).toContain('site:FRA1 – Frankfurt 1');
    expect(labels((await search(sa, 'Geteiltes')).hits)).toContain('network:10.1.3.0/24');
    expect(labels((await search(sa, 'Webserver')).hits)).toContain('address:10.1.1.10');
  });

  it('Benutzer nur für Superadmin', async () => {
    expect(labels((await search(sa, 'Zoe')).hits)).toContain('user:Zoe Admin');
    expect(labels((await search(staffActor('netadmin'), 'Zoe')).hits)).not.toContain(
      'user:Zoe Admin',
    );
  });

  it('Limit ⇒ truncated', async () => {
    const result = await search(sa, 'web.', 1);
    expect(result.hits).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect((await search(sa, 'web.', 2)).truncated).toBe(false);
  });

  it('LIKE-Sonderzeichen werden nicht als Platzhalter gewertet', async () => {
    expect((await search(sa, '%')).hits).toEqual([]);
    expect((await search(sa, '_')).hits).toEqual([]);
  });
});

describe('Betreiber mit Standort-Scope', () => {
  it('sieht nur Objekte des eigenen Standorts plus standortlose Container', async () => {
    const opB = staffActor('operator', { siteId: f.siteB.id });
    expect(labels((await search(opB, '10.1.1.10')).hits)).toEqual(['container:10.0.0.0/8']);
    expect(labels((await search(opB, 'web.')).hits)).toEqual([]);
    expect(labels((await search(opB, 'Frankfurt')).hits)).toEqual([]);
    expect(labels((await search(opB, '101')).hits)).not.toContain('vlan:VLAN 101 · Kunden A');
    expect(labels((await search(opB, 'Berlin')).hits)).toEqual(
      expect.arrayContaining(['site:BER1 – Berlin 1', 'network:10.2.1.0/24']),
    );
  });
});

describe('Mandantentrennung', () => {
  const queriesForA = () => [
    'web.kunde-a.test',
    'web.',
    'fw.kunde-a',
    'kunde-a',
    '10.1.1.10',
    '10.1.1.0/24',
    '10.1.0.0/16',
    'aa:bb:cc:00:00:01',
    'Webserver',
    f.customerA.customerNo,
    f.customerA.customerNo.slice(1),
    'Kunde A',
    'Frankfurt',
    '101',
    '2001:db8:1::5',
    'intern',
    'provider',
  ];

  it('Kunde B findet nichts von Kunde A – über keine Eingabe', async () => {
    for (const role of ['customer_admin', 'customer_user', 'readonly'] as const) {
      const actor = customerActor(role, f.customerB.id);
      for (const q of queriesForA()) {
        const result = await search(actor, q);
        const foreign = result.hits.filter(
          (h) =>
            (h.type === 'address' &&
              [f.addressA.id, f.sharedA.id, f.sharedInternal.id, f.gatewayA.addressId].includes(
                h.id,
              )) ||
            (['network', 'container'].includes(h.type) &&
              [f.netA.id, f.netA6.id, f.root4.id, f.siteAContainer.id, f.root6.id].includes(
                h.id,
              )) ||
            (h.type === 'customer' && h.id === f.customerA.id) ||
            ['site', 'vlan', 'user'].includes(h.type),
        );
        expect(foreign, `${role}: ${q}`).toEqual([]);
      }
    }
  });

  it('Kunde A findet eigene Adressen (auch im geteilten Netz), aber keine fremden', async () => {
    const actor = customerActor('customer_user', f.customerA.id);
    expect(labels((await search(actor, 'fw.kunde')).hits)).toEqual(['address:10.1.3.10']);
    const shared = await search(actor, '10.1.3.20');
    expect(labels(shared.hits)).toEqual(['network:10.1.3.0/24']);
    expect(labels((await search(actor, '10.1.3.30')).hits)).toEqual(['network:10.1.3.0/24']);
    const own = await search(actor, '10.1.1.10');
    expect(labels(own.hits)).toEqual(['address:10.1.1.10', 'network:10.1.1.0/24']);
    expect(own.hits.every((h) => h.href.startsWith('/portal'))).toBe(true);
    expect(labels((await search(actor, f.customerA.customerNo)).hits)).toEqual([
      'customer:Kunde A',
    ]);
    expect(labels((await search(actor, 'Kunde')).hits).sort()).toEqual([
      'address:10.1.1.10',
      'address:10.1.3.10',
      'customer:Kunde A',
      'network:10.1.1.0/24',
    ]);
  });

  it('Reseller sieht beide eigenen Mandanten', async () => {
    const reseller = customerActor('customer_admin', [f.customerA.id, f.customerB.id]);
    expect(labels((await search(reseller, 'web.')).hits)).toEqual([
      'address:10.1.1.10',
      'address:10.1.2.10',
    ]);
  });

  it('Akteur ohne Rollen sieht nichts (403 durch fehlendes Leserecht)', async () => {
    const nobody = actorWithGrants('staff', []);
    await expect(search(nobody, 'web.')).rejects.toBeInstanceOf(ForbiddenError);
  });
});
