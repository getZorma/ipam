/**
 * AP-15 – Route Handler über den echten Wrapper (`withApi`): Suche und Statistik je Zielgruppe.
 * Der Akteur kommt per Mock (API-Token ⇒ ohne CSRF-Prüfung).
 */
import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import type { SearchResultDto } from '@/server/contracts/search';
import {
  type TenantFixture,
  asApiToken,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';

let currentActor: Actor | null = null;
vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => currentActor,
}));

const searchRoute = await import('@/app/api/v1/search/route');
const overviewRoute = await import('@/app/api/v1/stats/overview/route');
const siteStatsRoute = await import('@/app/api/v1/stats/sites/[id]/route');
const customerStatsRoute = await import('@/app/api/v1/stats/customers/[id]/route');

let f: TenantFixture;
beforeAll(async () => {
  f = await createTenantFixture();
});

const get = (url: string) => new NextRequest(`http://localhost${url}`, { method: 'GET' });
const noParams = { params: Promise.resolve({}) };
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

describe('GET /api/v1/search', () => {
  it('Kunde B erhält über die API keine Treffer von Kunde A', async () => {
    currentActor = asApiToken(customerActor('customer_user', f.customerB.id));
    const response = await searchRoute.GET(get('/api/v1/search?q=web.&limit=10'), noParams);
    expect(response.status).toBe(200);
    const body = (await response.json()) as SearchResultDto;
    expect(body.hits.map((h) => h.label)).toEqual(['10.1.2.10']);
    expect(body.hits[0]!.href).toMatch(/^\/portal\//);
  });

  it('ungültige Abfrage ⇒ 400; ohne Anmeldung ⇒ 401', async () => {
    currentActor = asApiToken(staffActor('operator'));
    expect((await searchRoute.GET(get('/api/v1/search?q='), noParams)).status).toBe(400);
    expect((await searchRoute.GET(get('/api/v1/search?q=x&limit=500'), noParams)).status).toBe(400);
    currentActor = null;
    expect((await searchRoute.GET(get('/api/v1/search?q=web'), noParams)).status).toBe(401);
  });
});

describe('GET /api/v1/stats/*', () => {
  it('Dashboard für alle Zielgruppen', async () => {
    currentActor = asApiToken(customerActor('customer_admin', f.customerA.id));
    const response = await overviewRoute.GET(get('/api/v1/stats/overview'), noParams);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ siteCount: null, customerCount: null });
  });

  it('Standortstatistik nur für Betreiber (Kunden ⇒ 403)', async () => {
    currentActor = asApiToken(customerActor('customer_admin', f.customerA.id));
    expect(
      (await siteStatsRoute.GET(get(`/api/v1/stats/sites/${f.siteA.id}`), ctx(f.siteA.id))).status,
    ).toBe(403);
    currentActor = asApiToken(staffActor('readonly'));
    expect(
      (await siteStatsRoute.GET(get(`/api/v1/stats/sites/${f.siteA.id}`), ctx(f.siteA.id))).status,
    ).toBe(200);
  });

  it('Kundenstatistik: fremder Kunde ⇒ 404', async () => {
    currentActor = asApiToken(customerActor('customer_user', f.customerB.id));
    const foreign = await customerStatsRoute.GET(
      get(`/api/v1/stats/customers/${f.customerA.id}`),
      ctx(f.customerA.id),
    );
    expect(foreign.status).toBe(404);
    const own = await customerStatsRoute.GET(
      get(`/api/v1/stats/customers/${f.customerB.id}`),
      ctx(f.customerB.id),
    );
    expect(own.status).toBe(200);
  });
});
