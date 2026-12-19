/**
 * AP-10: Route Handler der Zuweisungen. Der Akteur wird über `getActor()` eingeschleust.
 */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUT as putAddress,
  DELETE as deleteAddress,
} from '@/app/api/v1/addresses/[id]/assignment/route';
import { GET as historyRoute } from '@/app/api/v1/assignments/history/route';
import { GET as customerAssignments } from '@/app/api/v1/customers/[id]/assignments/route';
import {
  PUT as putPrefix,
  DELETE as deletePrefix,
} from '@/app/api/v1/prefixes/[id]/assignment/route';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import {
  type TenantFixture,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';

const current = vi.hoisted(() => ({ actor: null as Actor | null }));

vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => current.actor,
}));

let f: TenantFixture;

beforeAll(async () => {
  f = await createTenantFixture();
});

beforeEach(() => {
  current.actor = staffActor('operator');
});

type Handler = typeof putPrefix;

function call(handler: Handler, method: string, path: string, id?: number, body?: unknown) {
  const request = new NextRequest(`http://localhost${path}`, {
    method,
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handler(request, { params: Promise.resolve(id === undefined ? {} : { id: String(id) }) });
}

describe('PUT/DELETE /api/v1/prefixes/[id]/assignment', () => {
  it('Operator weist zu und entzieht (Body optional beim Entziehen)', async () => {
    const put = await call(
      putPrefix,
      'PUT',
      `/api/v1/prefixes/${f.netSiteB.id}/assignment`,
      f.netSiteB.id,
      {
        customerId: f.customerB.id,
        note: 'Auftrag 42',
      },
    );
    expect(put.status).toBe(200);
    expect(((await put.json()) as { customer: { id: number } }).customer.id).toBe(f.customerB.id);

    const del = await call(
      deletePrefix,
      'DELETE',
      `/api/v1/prefixes/${f.netSiteB.id}/assignment`,
      f.netSiteB.id,
    );
    expect(del.status).toBe(200);
    expect(((await del.json()) as { customer: unknown }).customer).toBeNull();
  });

  it('unbekannte Felder 400, Konflikt 409, Kunde 403, Readonly 403', async () => {
    const path = `/api/v1/prefixes/${f.netA.id}/assignment`;
    expect(
      (
        await call(putPrefix, 'PUT', path, f.netA.id, {
          customerId: f.customerB.id,
          effectiveCustomerId: 1,
        })
      ).status,
    ).toBe(400);
    const conflict = await call(putPrefix, 'PUT', path, f.netA.id, { customerId: f.customerB.id });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { code: string }).code).toBe('assigned_to_customer');

    current.actor = customerActor('customer_admin', f.customerA.id);
    expect(
      (await call(putPrefix, 'PUT', path, f.netA.id, { customerId: f.customerA.id })).status,
    ).toBe(403);
    current.actor = staffActor('readonly');
    expect((await call(deletePrefix, 'DELETE', path, f.netA.id)).status).toBe(403);
  });

  it('ohne Origin (CSRF) 403', async () => {
    const request = new NextRequest(`http://localhost/api/v1/prefixes/${f.netA.id}/assignment`, {
      method: 'DELETE',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    const response = await deletePrefix(request, {
      params: Promise.resolve({ id: String(f.netA.id) }),
    });
    expect(response.status).toBe(403);
  });
});

describe('PUT/DELETE /api/v1/addresses/[id]/assignment', () => {
  it('Gateway ⇒ 409 gateway_protected', async () => {
    const id = f.gatewayShared.addressId;
    const response = await call(putAddress, 'PUT', `/api/v1/addresses/${id}/assignment`, id, {
      customerId: f.customerA.id,
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('gateway_protected');
  });

  it('Einzel-IP zuweisen und entziehen', async () => {
    const id = f.sharedInternal.id;
    const put = await call(putAddress, 'PUT', `/api/v1/addresses/${id}/assignment`, id, {
      customerId: f.customerA.id,
    });
    expect(put.status).toBe(200);
    const del = await call(deleteAddress, 'DELETE', `/api/v1/addresses/${id}/assignment`, id, {
      note: 'zurück',
    });
    expect(del.status).toBe(200);
    expect(((await del.json()) as { assigned: boolean }).assigned).toBe(false);
  });
});

describe('GET /api/v1/customers/[id]/assignments', () => {
  it('active=false bedeutet „nur beendete“', async () => {
    current.actor = staffActor('superadmin');
    const id = f.customerB.id;
    const all = (await (
      await call(customerAssignments, 'GET', `/api/v1/customers/${id}/assignments`, id)
    ).json()) as {
      items: { releasedAt: string | null }[];
    };
    const ended = (await (
      await call(customerAssignments, 'GET', `/api/v1/customers/${id}/assignments?active=false`, id)
    ).json()) as { items: { releasedAt: string | null }[] };
    const running = (await (
      await call(customerAssignments, 'GET', `/api/v1/customers/${id}/assignments?active=true`, id)
    ).json()) as { items: { releasedAt: string | null }[] };
    expect(all.items.length).toBeGreaterThan(0);
    expect(ended.items.every((i) => i.releasedAt !== null)).toBe(true);
    expect(running.items.every((i) => i.releasedAt === null)).toBe(true);
    expect(ended.items.length + running.items.length).toBe(all.items.length);
  });

  it('Kunde: eigener Mandant 200, fremder 404', async () => {
    current.actor = customerActor('customer_user', f.customerA.id);
    const own = f.customerA.id;
    const other = f.customerB.id;
    expect(
      (await call(customerAssignments, 'GET', `/api/v1/customers/${own}/assignments`, own)).status,
    ).toBe(200);
    expect(
      (await call(customerAssignments, 'GET', `/api/v1/customers/${other}/assignments`, other))
        .status,
    ).toBe(404);
  });
});

describe('GET /api/v1/assignments/history', () => {
  it('Readonly fragt ab, Operator 403, ungültige IP 400', async () => {
    current.actor = staffActor('readonly');
    const ok = await call(historyRoute, 'GET', '/api/v1/assignments/history?ip=10.2.1.9');
    expect(ok.status).toBe(200);
    expect(Array.isArray(await ok.json())).toBe(true);
    expect((await call(historyRoute, 'GET', '/api/v1/assignments/history?ip=10.2.1')).status).toBe(
      400,
    );
    current.actor = staffActor('operator');
    expect(
      (await call(historyRoute, 'GET', '/api/v1/assignments/history?ip=10.2.1.9')).status,
    ).toBe(403);
  });
});
