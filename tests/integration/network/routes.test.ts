/**
 * AP-07/AP-08 – Route Handler über den echten Wrapper (`withApi`): Statuscodes, strikte
 * Schemata, `If-Match`, Problem-Dokumente mit Konfliktliste, Zielgruppe `staff`.
 * Der Akteur kommt per Mock (API-Token ⇒ ohne CSRF-Prüfung).
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import {
  asApiToken,
  createAddress,
  createCustomer,
  customerActor,
  staffActor,
} from '@tests/factories';
import { REASON, gw, networkInput, settings } from './support';

let currentActor: Actor | null = null;
vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => currentActor,
}));

const prefixes = await import('@/app/api/v1/prefixes/route');
const prefix = await import('@/app/api/v1/prefixes/[id]/route');
const restore = await import('@/app/api/v1/prefixes/[id]/restore/route');
const children = await import('@/app/api/v1/prefixes/[id]/children/route');
const free = await import('@/app/api/v1/prefixes/[id]/free/route');
const nextFree = await import('@/app/api/v1/prefixes/[id]/next-free/route');
const allocate = await import('@/app/api/v1/prefixes/[id]/allocate/route');
const split = await import('@/app/api/v1/prefixes/[id]/split/route');
const usage = await import('@/app/api/v1/prefixes/[id]/usage/route');
const networks = await import('@/app/api/v1/networks/route');
const network = await import('@/app/api/v1/networks/[id]/route');
const networkSettings = await import('@/app/api/v1/networks/[id]/settings/route');
const preview = await import('@/app/api/v1/networks/[id]/settings/preview/route');

// Echte Anmeldung (kein Token): Gateway-Änderungen verlangen eine frische Authentifizierung.
const session = () => staffActor('netadmin');
const token = () => asApiToken(staffActor('netadmin'));

beforeEach(() => {
  currentActor = token();
});

function request(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      'content-type': 'application/json',
      // Same-Origin für Session-Akteure (CSRF-Prüfung des Wrappers).
      origin: 'http://localhost:3000',
      host: 'localhost:3000',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const none = { params: Promise.resolve({}) };

describe('Route Handler Prefixe', () => {
  it('POST legt einen Container an (201 + Location); GET, PATCH mit If-Match, DELETE, Restore', async () => {
    const created = await prefixes.POST(
      request('POST', '/api/v1/prefixes', { cidr: '10.0.0.0/8' }),
      none,
    );
    expect(created.status).toBe(201);
    const root = await created.json();
    expect(created.headers.get('location')).toBe(`/api/v1/prefixes/${root.id}`);
    expect(root).toMatchObject({
      cidr: '10.0.0.0/8',
      kind: 'container',
      status: 'active',
      version: 1,
    });

    const strict = await prefixes.POST(
      request('POST', '/api/v1/prefixes', { cidr: '10.1.0.0/16', kind: 'network' }),
      none,
    );
    expect(strict.status).toBe(400);
    expect(await strict.json()).toMatchObject({ code: 'validation_failed' });
    const overlap = await prefixes.POST(
      request('POST', '/api/v1/prefixes', { cidr: '10.0.0.0/8' }),
      none,
    );
    expect(overlap.status).toBe(409);
    expect(overlap.headers.get('content-type')).toBe('application/problem+json');
    expect(await overlap.json()).toMatchObject({ code: 'prefix_overlap', status: 409 });

    const child = await (
      await prefixes.POST(
        request('POST', '/api/v1/prefixes', {
          cidr: '10.1.0.0/16',
          status: 'reserved',
          name: 'alt',
        }),
        none,
      )
    ).json();

    const got = await prefix.GET(request('GET', `/api/v1/prefixes/${child.id}`), ctx(child.id));
    expect(await got.json()).toMatchObject({ cidr: '10.1.0.0/16', parentId: root.id });
    expect((await prefix.GET(request('GET', '/api/v1/prefixes/999999'), ctx(999_999))).status).toBe(
      404,
    );

    // PATCH ohne `status`: der Status bleibt `reserved`.
    const patched = await prefix.PATCH(
      request('PATCH', `/api/v1/prefixes/${child.id}`, { name: 'neu' }, { 'if-match': '"1"' }),
      ctx(child.id),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ name: 'neu', status: 'reserved', version: 2 });
    const noVersion = await prefix.PATCH(
      request('PATCH', `/api/v1/prefixes/${child.id}`, { name: 'x' }),
      ctx(child.id),
    );
    expect(noVersion.status).toBe(428);
    const stale = await prefix.PATCH(
      request('PATCH', `/api/v1/prefixes/${child.id}`, { name: 'x', version: 1 }),
      ctx(child.id),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'version_conflict' });
    const unknownField = await prefix.PATCH(
      request('PATCH', `/api/v1/prefixes/${child.id}`, { version: 2, cidr: '10.2.0.0/16' }),
      ctx(child.id),
    );
    expect(unknownField.status).toBe(400);

    const list = await prefixes.GET(request('GET', '/api/v1/prefixes?family=4&limit=1'), none);
    const page = await list.json();
    expect(page.items.map((p: { cidr: string }) => p.cidr)).toEqual(['10.0.0.0/8']);
    expect(page.nextCursor).toEqual(expect.any(String));
    // `withUsage=false` heißt wirklich „ohne Auslastung“.
    const plain = await prefixes.GET(
      request('GET', '/api/v1/prefixes?withUsage=false&limit=1'),
      none,
    );
    expect((await plain.json()).items[0]).not.toHaveProperty('usage');
    const withUsage = await prefixes.GET(
      request('GET', '/api/v1/prefixes?withUsage=true&limit=1'),
      none,
    );
    expect((await withUsage.json()).items[0]).toHaveProperty('usage');
    const kids = await children.GET(
      request('GET', `/api/v1/prefixes/${root.id}/children?withUsage=true`),
      ctx(root.id),
    );
    expect((await kids.json())[0]).toMatchObject({
      cidr: '10.1.0.0/16',
      usage: { unit: 'children' },
    });

    const removed = await prefix.DELETE(
      request('DELETE', `/api/v1/prefixes/${child.id}`, undefined, { 'if-match': '2' }),
      ctx(child.id),
    );
    expect(removed.status).toBe(204);
    const restored = await restore.POST(
      request('POST', `/api/v1/prefixes/${child.id}/restore`),
      ctx(child.id),
    );
    expect(await restored.json()).toMatchObject({
      prefix: { cidr: '10.1.0.0/16', deletedAt: null },
      suggestedGateways: [],
    });
  });

  it('freie Blöcke, Vorschau, Zuteilen, Aufteilen, Auslastung', async () => {
    const pool = await (
      await prefixes.POST(request('POST', '/api/v1/prefixes', { cidr: '10.8.0.0/22' }), none)
    ).json();

    const blocks = await free.GET(request('GET', `/api/v1/prefixes/${pool.id}/free`), ctx(pool.id));
    expect(await blocks.json()).toEqual([{ cidr: '10.8.0.0/22', prefixLen: 22, size: '1024' }]);
    const next = await nextFree.GET(
      request('GET', `/api/v1/prefixes/${pool.id}/next-free?prefixLen=24&count=2`),
      ctx(pool.id),
    );
    expect((await next.json()).map((b: { cidr: string }) => b.cidr)).toEqual([
      '10.8.0.0/24',
      '10.8.1.0/24',
    ]);
    const badQuery = await nextFree.GET(
      request('GET', `/api/v1/prefixes/${pool.id}/next-free`),
      ctx(pool.id),
    );
    expect(badQuery.status).toBe(400);

    const allocated = await allocate.POST(
      request('POST', `/api/v1/prefixes/${pool.id}/allocate`, {
        prefixLen: 24,
        network: { name: 'per API', settings: {} },
      }),
      ctx(pool.id),
    );
    expect(allocated.status).toBe(201);
    const net = await allocated.json();
    expect(net).toMatchObject({ prefix: { cidr: '10.8.0.0/24', name: 'per API' }, gateways: [] });
    expect(allocated.headers.get('location')).toBe(`/api/v1/networks/${net.prefix.id}`);
    // Das CIDR bestimmt der Server – ein mitgeschicktes wird abgewiesen.
    const withCidr = await allocate.POST(
      request('POST', `/api/v1/prefixes/${pool.id}/allocate`, {
        prefixLen: 24,
        network: { cidr: '10.8.3.0/24', settings: {} },
      }),
      ctx(pool.id),
    );
    expect(withCidr.status).toBe(400);

    const dry = await split.POST(
      request(
        'POST',
        `/api/v1/prefixes/${net.prefix.id}/split`,
        { prefixLen: 25, dryRun: true },
        {
          'if-match': '1',
        },
      ),
      ctx(net.prefix.id),
    );
    expect(await dry.json()).toEqual({
      applied: false,
      children: ['10.8.0.0/25', '10.8.0.128/25'],
      conflicts: [],
    });
    await createAddress(net.prefix.id, '10.8.0.128');
    const conflict = await split.POST(
      request('POST', `/api/v1/prefixes/${net.prefix.id}/split`, { prefixLen: 25, version: 1 }),
      ctx(net.prefix.id),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'split_conflict',
      details: {
        conflicts: [{ address: '10.8.0.128', child: '10.8.0.128/25', reason: 'network' }],
      },
    });

    const used = await usage.GET(request('GET', `/api/v1/prefixes/${pool.id}/usage`), ctx(pool.id));
    expect(await used.json()).toEqual({
      unit: 'children',
      used: '256',
      total: '1024',
      percent: 25,
    });
  });

  it('Zielgruppe: schreibende Endpunkte nur für Betreiber; ohne Anmeldung 401', async () => {
    const customer = await createCustomer();
    currentActor = asApiToken(customerActor('customer_admin', customer.id));
    const post = await prefixes.POST(
      request('POST', '/api/v1/prefixes', { cidr: '11.0.0.0/8' }),
      none,
    );
    expect(post.status).toBe(403);
    const netPost = await networks.POST(
      request('POST', '/api/v1/networks', networkInput('11.0.0.0/24')),
      none,
    );
    expect(netPost.status).toBe(403);
    // Lesen dürfen Kunden – sie sehen nur eigene Prefixe.
    const list = await prefixes.GET(request('GET', '/api/v1/prefixes'), none);
    expect(await list.json()).toEqual({ items: [], nextCursor: null });

    currentActor = asApiToken(staffActor('operator'));
    expect(
      (await prefixes.POST(request('POST', '/api/v1/prefixes', { cidr: '11.0.0.0/8' }), none))
        .status,
    ).toBe(403);
    currentActor = null;
    expect((await prefixes.GET(request('GET', '/api/v1/prefixes'), none)).status).toBe(401);
  });
});

describe('Route Handler Netze', () => {
  it('POST /networks, GET, Vorschau und PUT /settings mit Konfliktliste und Re-Auth', async () => {
    currentActor = session();
    const created = await networks.POST(
      request(
        'POST',
        '/api/v1/networks',
        networkInput('10.20.0.0/24', {
          name: 'API-Netz',
          reason: REASON,
          settings: settings({ gateways: [gw('10.20.0.1', { isDefaultRoute: true })] }),
        }),
      ),
      none,
    );
    expect(created.status).toBe(201);
    const net = await created.json();
    const id = net.prefix.id as number;
    expect(created.headers.get('location')).toBe(`/api/v1/networks/${id}`);

    const got = await network.GET(request('GET', `/api/v1/networks/${id}`), ctx(id));
    expect(await got.json()).toMatchObject({
      prefix: { cidr: '10.20.0.0/24' },
      gateways: [{ address: '10.20.0.1', role: 'primary' }],
      netmask: '255.255.255.0',
    });

    const occupied = await createAddress(id, '10.20.0.10', { hostname: 'belegt' });
    const target = {
      name: 'API-Netz',
      reason: 'Zweites Gateway für die Wartung',
      settings: {
        gateways: [
          { address: '10.20.0.1', role: 'primary', isDefaultRoute: true },
          { address: '10.20.0.10', role: 'secondary' },
        ],
      },
    };

    const previewed = await preview.POST(
      request('POST', `/api/v1/networks/${id}/settings/preview`, { ...target, version: 1 }),
      ctx(id),
    );
    expect(previewed.status).toBe(200);
    expect(await previewed.json()).toMatchObject({
      gatewaysChanged: true,
      requiresReauth: false,
      committable: false,
      conflicts: [{ address: '10.20.0.10', code: 'occupied', resolvable: true }],
    });

    const conflict = await networkSettings.PUT(
      request('PUT', `/api/v1/networks/${id}/settings`, target, { 'if-match': '"1"' }),
      ctx(id),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'gateway_conflict',
      details: {
        conflicts: [
          {
            address: '10.20.0.10',
            code: 'occupied',
            existing: { id: occupied.id, status: 'assigned', hostname: 'belegt' },
            resolvable: true,
          },
        ],
      },
    });

    // Ohne Begründung, ohne Version, mit unbekanntem Feld.
    const { reason: _reason, ...withoutReason } = target;
    expect(
      (
        await networkSettings.PUT(
          request('PUT', `/api/v1/networks/${id}/settings`, { ...withoutReason, version: 1 }),
          ctx(id),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await networkSettings.PUT(
          request('PUT', `/api/v1/networks/${id}/settings`, target),
          ctx(id),
        )
      ).status,
    ).toBe(428);
    expect(
      (
        await networkSettings.PUT(
          request('PUT', `/api/v1/networks/${id}/settings`, {
            ...target,
            version: 1,
            settings: { gateways: [{ address: '10.20.0.1', role: 'primary', status: 'gateway' }] },
          }),
          ctx(id),
        )
      ).status,
    ).toBe(400);

    // Alte Anmeldung ⇒ 401 reauth_required; die Oberfläche öffnet den Step-up-Dialog.
    currentActor = staffActor('netadmin', { reauthAt: new Date(Date.now() - 20 * 60_000) });
    const reauth = await networkSettings.PUT(
      request('PUT', `/api/v1/networks/${id}/settings`, {
        ...target,
        version: 1,
        confirmTakeover: ['10.20.0.10'],
      }),
      ctx(id),
    );
    expect(reauth.status).toBe(401);
    expect(await reauth.json()).toMatchObject({
      code: 'reauth_required',
      details: { maxAgeMinutes: 15 },
    });

    currentActor = session();
    const saved = await networkSettings.PUT(
      request('PUT', `/api/v1/networks/${id}/settings`, {
        ...target,
        version: 1,
        confirmTakeover: ['10.20.0.10'],
      }),
      ctx(id),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      prefix: { version: 2 },
      gateways: [{ address: '10.20.0.1' }, { address: '10.20.0.10', addressId: occupied.id }],
    });
  });

  it('Operator: Netz lesen ja, bearbeiten nein', async () => {
    currentActor = session();
    const net = await (
      await networks.POST(request('POST', '/api/v1/networks', networkInput('10.21.0.0/24')), none)
    ).json();
    const id = net.prefix.id as number;
    currentActor = asApiToken(staffActor('operator'));
    expect((await network.GET(request('GET', `/api/v1/networks/${id}`), ctx(id))).status).toBe(200);
    const put = await networkSettings.PUT(
      request('PUT', `/api/v1/networks/${id}/settings`, {
        version: 1,
        reason: 'ohne Recht',
        settings: {},
      }),
      ctx(id),
    );
    expect(put.status).toBe(403);
    expect(
      (
        await preview.POST(
          request('POST', `/api/v1/networks/${id}/settings/preview`, {
            version: 1,
            reason: 'ohne Recht',
            settings: {},
          }),
          ctx(id),
        )
      ).status,
    ).toBe(403);
  });
});
