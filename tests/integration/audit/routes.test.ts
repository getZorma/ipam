/**
 * AP-03: Route Handler `/api/v1/audit` und `/api/v1/{prefixes,networks,addresses,customers}/[id]/history`.
 * Der Akteur wird über `getActor()` eingeschleust (ohne Session).
 */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as addressHistory } from '@/app/api/v1/addresses/[id]/history/route';
import { GET as auditSearch } from '@/app/api/v1/audit/route';
import { GET as customerHistory } from '@/app/api/v1/customers/[id]/history/route';
import { GET as networkHistory } from '@/app/api/v1/networks/[id]/history/route';
import { GET as prefixHistory } from '@/app/api/v1/prefixes/[id]/history/route';
import { audit } from '@/server/audit';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import { withTx } from '@/server/db/tx';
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
  await withTx(async (tx) => {
    await audit.record(tx, staffActor('netadmin'), {
      action: 'network.update',
      entityType: 'network',
      entityId: f.netA.id,
      entityLabel: f.netA.cidr,
      customerId: f.customerA.id,
      siteId: f.siteA.id,
      diff: { name: ['a', 'b'], internalNote: ['x', 'y'] },
    });
    await audit.record(tx, staffActor('netadmin'), {
      action: 'address.update',
      entityType: 'address',
      entityId: f.addressA.id,
      entityLabel: '10.1.1.10',
      customerId: f.customerA.id,
      siteId: f.siteA.id,
      diff: { hostname: ['a', 'b'] },
    });
  });
});

beforeEach(() => {
  current.actor = null;
});

const call = (handler: typeof auditSearch, path: string, params: Record<string, string> = {}) =>
  handler(new NextRequest(`http://localhost${path}`), { params: Promise.resolve(params) });

describe('GET /api/v1/audit', () => {
  it('ohne Anmeldung 401', async () => {
    expect((await call(auditSearch, '/api/v1/audit')).status).toBe(401);
  });

  it('Operator und Kunden 403', async () => {
    current.actor = staffActor('operator');
    expect((await call(auditSearch, '/api/v1/audit')).status).toBe(403);
    current.actor = customerActor('customer_admin', f.customerA.id);
    expect((await call(auditSearch, '/api/v1/audit')).status).toBe(403);
  });

  it('Readonly liest mit Filtern und Paginierung', async () => {
    current.actor = staffActor('readonly');
    const response = await call(auditSearch, '/api/v1/audit?entityType=network&limit=1');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { action: string }[];
      nextCursor: string | null;
    };
    expect(body.items.map((i) => i.action)).toEqual(['network.update']);
    expect(body.nextCursor).toBeNull();
  });

  it('ungültige Abfrage 400', async () => {
    current.actor = staffActor('superadmin');
    expect((await call(auditSearch, '/api/v1/audit?limit=0')).status).toBe(400);
    expect((await call(auditSearch, '/api/v1/audit?cursor=kaputt')).status).toBe(400);
  });
});

describe('GET …/[id]/history', () => {
  it('Netz-Verlauf für Kunde A in Kundenform', async () => {
    current.actor = customerActor('customer_user', f.customerA.id);
    const response = await call(networkHistory, `/api/v1/networks/${f.netA.id}/history`, {
      id: String(f.netA.id),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Record<string, unknown>[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ actorLabel: 'operator', diff: { name: ['a', 'b'] } });
    expect(body.items[0]).not.toHaveProperty('ip');
  });

  it('fremder Mandant 404', async () => {
    current.actor = customerActor('customer_user', f.customerB.id);
    for (const [handler, path] of [
      [networkHistory, `/api/v1/networks/${f.netA.id}/history`],
      [prefixHistory, `/api/v1/prefixes/${f.netA.id}/history`],
      [addressHistory, `/api/v1/addresses/${f.addressA.id}/history`],
    ] as const) {
      const id = path.split('/')[4]!;
      expect((await call(handler, path, { id })).status, path).toBe(404);
    }
    expect(
      (
        await call(customerHistory, `/api/v1/customers/${f.customerA.id}/history`, {
          id: String(f.customerA.id),
        })
      ).status,
    ).toBe(404);
  });

  it('Adress- und Kundenverlauf für Betreiber', async () => {
    current.actor = staffActor('operator');
    const address = await call(addressHistory, `/api/v1/addresses/${f.addressA.id}/history`, {
      id: String(f.addressA.id),
    });
    expect(address.status).toBe(200);
    const customer = await call(customerHistory, `/api/v1/customers/${f.customerA.id}/history`, {
      id: String(f.customerA.id),
    });
    expect(((await customer.json()) as { items: unknown[] }).items).toHaveLength(2);
  });

  it('ungültige ID 400', async () => {
    current.actor = staffActor('operator');
    expect((await call(prefixHistory, '/api/v1/prefixes/abc/history', { id: 'abc' })).status).toBe(
      400,
    );
  });
});
