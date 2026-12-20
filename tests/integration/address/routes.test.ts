/**
 * AP-09 – Route Handler über den echten Wrapper (`withApi`): Schemata je Zielgruppe,
 * `If-Match`, Problem-Dokumente. Der Akteur kommt per Mock (API-Token ⇒ ohne CSRF-Prüfung).
 */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import {
  type TenantFixture,
  asApiToken,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import { addressRow, createAddress, freshNetwork } from './helpers';

let currentActor: Actor | null = null;
vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => currentActor,
}));

const addressRoute = await import('@/app/api/v1/addresses/[id]/route');
const networkAddressesRoute = await import('@/app/api/v1/networks/[id]/addresses/route');
const nextFreeRoute = await import('@/app/api/v1/networks/[id]/addresses/next-free/route');
const allocateRoute = await import('@/app/api/v1/networks/[id]/addresses/allocate/route');
const bulkRoute = await import('@/app/api/v1/addresses/bulk/route');
const listRoute = await import('@/app/api/v1/addresses/route');

let f: TenantFixture;

beforeAll(async () => {
  f = await createTenantFixture();
});
beforeEach(() => {
  currentActor = asApiToken(staffActor('operator'));
});

function request(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

describe('Route Handler Adressen', () => {
  it('PATCH mit If-Match, ohne status-Rücksetzung; DELETE ohne Version ⇒ 428', async () => {
    const net = await freshNetwork(f);
    const row = await createAddress(net.network.id, net.ip(10), { status: 'reserved' });

    const patched = await addressRoute.PATCH(
      request(
        'PATCH',
        `/api/v1/addresses/${row.id}`,
        { hostname: 'per-api' },
        { 'if-match': '"1"' },
      ),
      ctx(row.id),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      hostname: 'per-api',
      status: 'reserved',
      version: 2,
    });

    const conflict = await addressRoute.PATCH(
      request('PATCH', `/api/v1/addresses/${row.id}`, { version: 1, hostname: 'x' }),
      ctx(row.id),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'version_conflict' });

    const mismatch = await addressRoute.PATCH(
      request('PATCH', `/api/v1/addresses/${row.id}`, { version: 2 }, { 'if-match': '"3"' }),
      ctx(row.id),
    );
    expect(mismatch.status).toBe(412);

    const missing = await addressRoute.DELETE(
      request('DELETE', `/api/v1/addresses/${row.id}`),
      ctx(row.id),
    );
    expect(missing.status).toBe(428);

    const deleted = await addressRoute.DELETE(
      request('DELETE', `/api/v1/addresses/${row.id}`, undefined, { 'if-match': '2' }),
      ctx(row.id),
    );
    expect(deleted.status).toBe(204);
    expect(await addressRow(row.id)).toBeNull();
  });

  it('POST legt an: 201 mit Location auf die neue Adresse (Betrieb und Kunde)', async () => {
    const net = await freshNetwork(f, { customerId: f.customerA.id });
    const created = await networkAddressesRoute.POST(
      request('POST', `/api/v1/networks/${net.network.id}/addresses`, {
        address: net.ip(20),
        hostname: 'neu.example.test',
      }),
      ctx(net.network.id),
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as { id: number; address: string; status: string };
    expect(body).toMatchObject({ address: net.ip(20), status: 'assigned' });
    expect(created.headers.get('location')).toBe(`/api/v1/addresses/${body.id}`);
    // Die Location führt zur angelegten Adresse.
    const fetched = await addressRoute.GET(
      request('GET', created.headers.get('location')!),
      ctx(body.id),
    );
    expect(fetched.status).toBe(200);

    currentActor = asApiToken(customerActor('customer_admin', f.customerA.id));
    const byCustomer = await networkAddressesRoute.POST(
      request('POST', `/api/v1/networks/${net.network.id}/addresses`, { address: net.ip(21) }),
      ctx(net.network.id),
    );
    expect(byCustomer.status).toBe(201);
    const customerBody = (await byCustomer.json()) as { id: number };
    expect(byCustomer.headers.get('location')).toBe(`/api/v1/addresses/${customerBody.id}`);
    expect(customerBody).not.toHaveProperty('internalNote');
  });

  it('unbekannte Felder und status=gateway ⇒ 400; Gateway-Zeile ⇒ 409', async () => {
    const unknown = await addressRoute.PATCH(
      request('PATCH', `/api/v1/addresses/${f.addressA.id}`, { version: 1, prefixId: 5 }),
      ctx(f.addressA.id),
    );
    expect(unknown.status).toBe(400);
    const gatewayStatus = await networkAddressesRoute.POST(
      request('POST', `/api/v1/networks/${f.netA.id}/addresses`, {
        address: '10.1.1.50',
        status: 'gateway',
      }),
      ctx(f.netA.id),
    );
    expect(gatewayStatus.status).toBe(400);
    const gateway = await addressRoute.PATCH(
      request('PATCH', `/api/v1/addresses/${f.gatewayA.addressId}`, { version: 1, hostname: 'x' }),
      ctx(f.gatewayA.addressId),
    );
    expect(gateway.status).toBe(409);
    expect(await gateway.json()).toMatchObject({ code: 'gateway_protected' });
  });

  it('Kundenschema: interne Felder ⇒ 400, fremdes Netz ⇒ 404', async () => {
    currentActor = asApiToken(customerActor('customer_admin', f.customerA.id));
    const internal = await networkAddressesRoute.POST(
      request('POST', `/api/v1/networks/${f.netA.id}/addresses`, {
        address: '10.1.1.51',
        internalNote: 'x',
      }),
      ctx(f.netA.id),
    );
    expect(internal.status).toBe(400);
    const foreign = await networkAddressesRoute.GET(
      request('GET', `/api/v1/networks/${f.netB.id}/addresses`),
      ctx(f.netB.id),
    );
    expect(foreign.status).toBe(404);
    const view = await networkAddressesRoute.GET(
      request('GET', `/api/v1/networks/${f.netA.id}/addresses?view=table&limit=10`),
      ctx(f.netA.id),
    );
    expect(view.status).toBe(200);
    const body = (await view.json()) as { rows: { type: string }[] };
    expect(body.rows.map((r) => r.type)).toContain('free');
  });

  it('next-free, allocate, bulk, Liste', async () => {
    const net = await freshNetwork(f);
    const next = await nextFreeRoute.GET(
      request('GET', `/api/v1/networks/${net.network.id}/addresses/next-free?count=2`),
      ctx(net.network.id),
    );
    expect(await next.json()).toEqual({ addresses: [net.ip(2), net.ip(3)] });

    const allocated = await allocateRoute.POST(
      request('POST', `/api/v1/networks/${net.network.id}/addresses/allocate`, { count: 2 }),
      ctx(net.network.id),
    );
    const { items } = (await allocated.json()) as { items: { id: number; address: string }[] };
    expect(items.map((i) => i.address)).toEqual([net.ip(2), net.ip(3)]);

    const bulk = await bulkRoute.POST(
      request('POST', '/api/v1/addresses/bulk', {
        action: 'update',
        ids: items.map((i) => i.id),
        patch: { description: 'bulk' },
      }),
      { params: Promise.resolve({}) },
    );
    expect(await bulk.json()).toEqual({ affected: 2 });

    const list = await listRoute.GET(request('GET', `/api/v1/addresses?q=${net.ip(2)}`), {
      params: Promise.resolve({}),
    });
    expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('Read-only-Token ⇒ 403 bei Schreibzugriffen', async () => {
    currentActor = asApiToken(staffActor('superadmin'), { readOnly: true });
    const response = await bulkRoute.POST(
      request('POST', '/api/v1/addresses/bulk', { action: 'release', ids: [f.addressA.id] }),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBe(403);
  });
});
