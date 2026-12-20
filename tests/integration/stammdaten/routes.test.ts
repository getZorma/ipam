/** AP-04: Route Handler Standorte, VLANs, Kunden. Der Akteur wird über `getActor()` eingeschleust. */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET as customerGet,
  PATCH as customerPatch,
  DELETE as customerDelete,
} from '@/app/api/v1/customers/[id]/route';
import { POST as customerRestore } from '@/app/api/v1/customers/[id]/restore/route';
import { GET as customersList, POST as customersPost } from '@/app/api/v1/customers/route';
import { GET as siteGet, PATCH as sitePatch } from '@/app/api/v1/sites/[id]/route';
import { GET as sitesList, POST as sitesPost } from '@/app/api/v1/sites/route';
import { GET as vlansList, POST as vlansPost } from '@/app/api/v1/vlans/route';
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
vi.mock('@/server/auth/session-service', () => ({
  sessionService: { revokeAllForCustomer: vi.fn(async () => 0) },
}));

let f: TenantFixture;
beforeAll(async () => {
  f = await createTenantFixture();
});
beforeEach(() => {
  current.actor = staffActor('superadmin');
});

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

function call(handler: Handler, method: string, path: string, id?: number, body?: unknown) {
  const request = new NextRequest(`http://localhost${path}`, {
    method,
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handler(request, { params: Promise.resolve(id === undefined ? {} : { id: String(id) }) });
}

describe('Standorte', () => {
  it('POST legt an (201 + Location), GET liest, PATCH ändert', async () => {
    const created = await call(sitesPost, 'POST', '/api/v1/sites', undefined, {
      code: 'rt1',
      name: 'Route-Test',
    });
    expect(created.status).toBe(201);
    const site = (await created.json()) as { id: number; code: string };
    expect(site.code).toBe('RT1');
    expect(created.headers.get('location')).toBe(`/api/v1/sites/${site.id}`);

    const got = await call(siteGet, 'GET', `/api/v1/sites/${site.id}`, site.id);
    expect(got.status).toBe(200);
    const patched = await call(sitePatch, 'PATCH', `/api/v1/sites/${site.id}`, site.id, {
      city: 'Köln',
    });
    expect(((await patched.json()) as { city: string }).city).toBe('Köln');
  });

  it('unbekannte Felder ⇒ 400, doppelter Code ⇒ 409, Operator ⇒ 403, Kunde ⇒ 403', async () => {
    expect(
      (await call(sitesPost, 'POST', '/api/v1/sites', undefined, { code: 'X1', name: 'x', vrf: 1 }))
        .status,
    ).toBe(400);
    expect(
      (await call(sitesPost, 'POST', '/api/v1/sites', undefined, { code: 'FRA1', name: 'x' }))
        .status,
    ).toBe(409);
    current.actor = staffActor('operator');
    expect(
      (await call(sitesPost, 'POST', '/api/v1/sites', undefined, { code: 'OP1', name: 'x' }))
        .status,
    ).toBe(403);
    expect((await call(sitesList, 'GET', '/api/v1/sites')).status).toBe(200);
    current.actor = customerActor('customer_admin', f.customerA.id);
    expect((await call(sitesList, 'GET', '/api/v1/sites')).status).toBe(403);
  });

  it('Liste: includeDeleted=false bleibt falsch (kein Boolean-Coerce-Fehler)', async () => {
    const res = await call(sitesList, 'GET', '/api/v1/sites?includeDeleted=false&limit=5');
    expect(res.status).toBe(200);
  });
});

describe('VLANs', () => {
  it('Anlegen und Auflisten; Netzadmin mit Standort-Scope nur am eigenen Standort', async () => {
    const ok = await call(vlansPost, 'POST', '/api/v1/vlans', undefined, {
      siteId: f.siteB.id,
      vid: 301,
      name: 'Route',
    });
    expect(ok.status).toBe(201);
    current.actor = staffActor('netadmin', { siteId: f.siteA.id });
    const foreign = await call(vlansPost, 'POST', '/api/v1/vlans', undefined, {
      siteId: f.siteB.id,
      vid: 302,
      name: 'x',
    });
    expect(foreign.status).toBe(404);
    const list = await call(vlansList, 'GET', '/api/v1/vlans');
    const items = ((await list.json()) as { items: { site: { id: number } }[] }).items;
    expect(items.every((v) => v.site.id === f.siteA.id)).toBe(true);
  });
});

describe('Kunden', () => {
  it('Betreiber: anlegen, ändern (Teil-Update lässt andere Felder), sperren, löschen, wiederherstellen', async () => {
    const created = await call(customersPost, 'POST', '/api/v1/customers', undefined, {
      customerNo: 'RT-1',
      name: 'Route GmbH',
      require2fa: true,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    const patched = await call(customerPatch, 'PATCH', `/api/v1/customers/${id}`, id, {
      status: 'suspended',
    });
    expect(await patched.json()).toMatchObject({ status: 'suspended', require2fa: true });
    const renamed = await call(customerPatch, 'PATCH', `/api/v1/customers/${id}`, id, {
      name: 'Neu',
    });
    expect(await renamed.json()).toMatchObject({
      name: 'Neu',
      status: 'suspended',
      require2fa: true,
    });

    expect((await call(customerDelete, 'DELETE', `/api/v1/customers/${id}`, id)).status).toBe(204);
    expect((await call(customerGet, 'GET', `/api/v1/customers/${id}`, id)).status).toBe(200); // Papierkorb für Betreiber
    expect(
      (await call(customerRestore, 'POST', `/api/v1/customers/${id}/restore`, id)).status,
    ).toBe(200);
  });

  it('Kundenakteure: nur der eigene Mandant, DTO ohne interne Felder, fremder ⇒ 404, schreiben ⇒ 403', async () => {
    current.actor = customerActor('customer_user', f.customerA.id);
    const own = await call(
      customerGet,
      'GET',
      `/api/v1/customers/${f.customerA.id}`,
      f.customerA.id,
    );
    expect(await own.json()).toEqual({
      id: f.customerA.id,
      customerNo: f.customerA.customerNo,
      name: f.customerA.name,
    });
    expect(
      (await call(customerGet, 'GET', `/api/v1/customers/${f.customerB.id}`, f.customerB.id))
        .status,
    ).toBe(404);
    const list = await call(customersList, 'GET', '/api/v1/customers');
    expect(((await list.json()) as { items: { id: number }[] }).items.map((c) => c.id)).toEqual([
      f.customerA.id,
    ]);
    expect(
      (
        await call(customerPatch, 'PATCH', `/api/v1/customers/${f.customerA.id}`, f.customerA.id, {
          name: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(customersPost, 'POST', '/api/v1/customers', undefined, {
          customerNo: 'Z',
          name: 'z',
        })
      ).status,
    ).toBe(403);
  });

  it('Kunde mit unbekannter Rolle ohne Anmeldung ⇒ 401', async () => {
    current.actor = null;
    expect((await call(customersList, 'GET', '/api/v1/customers')).status).toBe(401);
  });
});
