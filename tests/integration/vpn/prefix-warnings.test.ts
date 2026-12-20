/**
 * Welle 3 – VPN-Hinweis beim Anlegen von Prefixen/Netzen (statt Blockade): echte Services
 * (Prefix, Netz, VPN) und die Route Handler. Ein Netz, das sich mit einer Route eines per VPN
 * verbundenen Standorts überschneidet, wird angelegt; die Antwort trägt `warnings.vpnConflicts`
 * und die VPN-Konfliktseite (`listConflicts`) führt die Überschneidung weiter.
 */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import { createVpnTunnelInputSchema, prefixWarningsSchema } from '@/server/contracts/vpn';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import { vpnService } from '@/server/services/vpn';
import { vpnConflictsForPrefix, withVpnWarnings } from '@/server/services/vpn/prefix-warnings';
import { asApiToken, createContainer, createSite, staffActor } from '@tests/factories';
import { networkInput } from '../network/support';

let currentActor: Actor | null = null;
vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => currentActor,
}));

const networksRoute = await import('@/app/api/v1/networks/route');
const prefixesRoute = await import('@/app/api/v1/prefixes/route');
const allocateRoute = await import('@/app/api/v1/prefixes/[id]/allocate/route');

const sa = staffActor('superadmin');
let siteA: Awaited<ReturnType<typeof createSite>>;
let siteB: Awaited<ReturnType<typeof createSite>>;
let siteC: Awaited<ReturnType<typeof createSite>>;

const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const none = { params: Promise.resolve({}) };

beforeAll(async () => {
  siteA = await createSite({ code: 'HAM1', name: 'Hamburg 1' });
  siteB = await createSite({ code: 'CGN1', name: 'Köln 1' });
  siteC = await createSite({ code: 'STR1', name: 'Stuttgart 1' });
  await createContainer('192.168.0.0/16', { name: 'RFC 1918 klein' });
  // Tunnel A–B: Standort A routet 192.168.50.0/24 und 192.168.60.0/22 als Custom-Routen
  // (z. B. Netze hinter einem Partner-Router, die nicht im IPAM stehen).
  await vpnService.createTunnel(
    sa,
    createVpnTunnelInputSchema.parse({
      name: 'HAM1–CGN1',
      type: 'wireguard',
      status: 'active',
      siteAId: siteA.id,
      siteBId: siteB.id,
      endpoints: { a: {}, b: {} },
      routes: [
        { direction: 'a_to_b', kind: 'custom', cidr: '192.168.50.0/24' },
        { direction: 'a_to_b', kind: 'custom', cidr: '192.168.60.0/22' },
      ],
      transferNetwork: { mode: 'none' },
    }),
  );
  expect(await vpnService.listConflicts(sa)).toEqual([]);
});

beforeEach(() => {
  currentActor = asApiToken(staffActor('netadmin'));
});

describe('VPN-Hinweis statt Blockade', () => {
  it('Netz am Gegenstandort über einer Route: wird angelegt, Hinweis nennt die Überschneidung', async () => {
    const network = await networkService.createNetwork(
      sa,
      networkInput('192.168.50.0/24', { siteId: siteB.id, name: 'Köln Lager' }),
    );
    const result = await withVpnWarnings(sa, network, network.prefix);
    expect(result.prefix.id).toBe(network.prefix.id);
    expect(prefixWarningsSchema.parse(result.warnings).vpnConflicts).toHaveLength(1);
    expect(result.warnings!.vpnConflicts[0]).toMatchObject({
      kind: 'direct',
      overridden: false,
    });
    const involved = [
      result.warnings!.vpnConflicts[0]!.prefixAId,
      result.warnings!.vpnConflicts[0]!.prefixBId,
    ];
    expect(involved).toContain(network.prefix.id);

    // Die Konfliktseite listet weiter – der Hinweis ersetzt sie nicht.
    const listed = await vpnService.listConflicts(sa);
    expect(listed).toHaveLength(1);
    expect([listed[0]!.cidrA, listed[0]!.cidrB]).toEqual(['192.168.50.0/24', '192.168.50.0/24']);
  });

  it('kein Hinweis: disjunktes Netz, standortloser Prefix, unbeteiligter Standort', async () => {
    const disjoint = await networkService.createNetwork(
      sa,
      networkInput('192.168.70.0/24', { siteId: siteB.id }),
    );
    expect(await withVpnWarnings(sa, disjoint, disjoint.prefix)).not.toHaveProperty('warnings');

    const siteless = await prefixService.createContainer(sa, {
      cidr: '192.168.60.0/23',
      siteId: null,
      status: 'active',
    });
    expect(await vpnConflictsForPrefix(sa, siteless)).toEqual([]);

    // Standort C hängt an keinem Tunnel – dieselbe Adresse dort stört niemanden.
    const elsewhere = await networkService.createNetwork(
      sa,
      networkInput('192.168.62.0/24', { siteId: siteC.id }),
    );
    expect(await vpnConflictsForPrefix(sa, elsewhere.prefix)).toEqual([]);
  });

  it('ohne vpn.read am Standort: kein Hinweis, das Anlegen selbst bleibt unberührt', async () => {
    const scoped = staffActor('netadmin', { siteId: siteC.id });
    const prefix = { id: 1, site: { id: siteB.id } };
    expect(await vpnConflictsForPrefix(scoped, prefix)).toEqual([]);
  });

  it('wirft nie: ein Fehler beim Ermitteln ergibt eine leere Liste', async () => {
    const spy = vi.spyOn(vpnService, 'listConflicts').mockRejectedValueOnce(new Error('kaputt'));
    expect(await vpnConflictsForPrefix(sa, { id: 1, site: { id: siteB.id } })).toEqual([]);
    spy.mockRestore();
  });
});

describe('Route Handler: 201 mit warnings', () => {
  it('POST /v1/networks', async () => {
    const response = await networksRoute.POST(
      post('/api/v1/networks', networkInput('192.168.60.0/24', { siteId: siteB.id })),
      none,
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.prefix.cidr).toBe('192.168.60.0/24');
    expect(body.warnings.vpnConflicts).toHaveLength(1);
    expect(body.warnings.vpnConflicts[0]).toMatchObject({ kind: 'direct', overridden: false });
  });

  it('POST /v1/prefixes (Container) und POST /v1/prefixes/{id}/allocate', async () => {
    const container = await prefixesRoute.POST(
      post('/api/v1/prefixes', { cidr: '192.168.63.0/24', siteId: siteB.id, status: 'active' }),
      none,
    );
    expect(container.status).toBe(201);
    const containerBody = await container.json();
    // 192.168.63.0/24 liegt in der Route 192.168.60.0/22 von Standort A.
    expect(containerBody.warnings.vpnConflicts.length).toBeGreaterThan(0);

    // Zuteilung innerhalb dieses Containers: sein Standort routet den Block bereits –
    // es entsteht keine neue Überschneidung, also auch kein Hinweis.
    const allocated = await allocateRoute.POST(
      post(`/api/v1/prefixes/${containerBody.id}/allocate`, {
        prefixLen: 26,
        network: { settings: {} },
      }),
      { params: Promise.resolve({ id: String(containerBody.id) }) },
    );
    expect(allocated.status).toBe(201);
    expect(await allocated.json()).not.toHaveProperty('warnings');
  });

  it('ohne Überschneidung bleibt die Antwort unverändert (kein Feld warnings)', async () => {
    const response = await networksRoute.POST(
      post('/api/v1/networks', networkInput('192.168.80.0/24', { siteId: siteA.id })),
      none,
    );
    expect(response.status).toBe(201);
    expect(await response.json()).not.toHaveProperty('warnings');
  });
});
