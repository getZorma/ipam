/** AP-06: Route Handler Benutzer, Rollen, `/me` und Kundenbenutzer. */
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET as customerUsersList,
  POST as customerUsersPost,
} from '@/app/api/v1/customers/[id]/users/route';
import { GET as meGet } from '@/app/api/v1/me/route';
import { PUT as rolesPut } from '@/app/api/v1/users/[id]/roles/route';
import {
  GET as userGet,
  PATCH as userPatch,
  DELETE as userDelete,
} from '@/app/api/v1/users/[id]/route';
import { GET as usersList, POST as usersPost } from '@/app/api/v1/users/route';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import {
  type TenantFixture,
  asApiToken,
  assignRole,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';

const current = vi.hoisted(() => ({ actor: null as Actor | null }));

vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => current.actor,
}));
vi.mock('@/server/auth/session-service', () => ({
  sessionService: { revokeAllForUser: vi.fn(async () => 0) },
}));
vi.mock('@/server/auth/account-service', () => ({
  accountService: {
    createInvite: vi.fn(async (id: number) => ({
      mailed: false,
      inviteLink: `https://ipam.test/invite/${id}`,
      expiresAt: new Date(),
    })),
  },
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

describe('Benutzer', () => {
  it('POST legt an, GET/PATCH/PUT/DELETE bedienen das Konto', async () => {
    const created = await call(usersPost, 'POST', '/api/v1/users', undefined, {
      type: 'staff',
      email: 'Route.User@Example.test',
      displayName: 'Route User',
      roles: [{ role: 'operator', scope: { type: 'site', siteId: f.siteA.id } }],
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      user: { id: number; email: string };
      inviteLink: string;
    };
    expect(body.user.email).toBe('route.user@example.test');
    expect(body.inviteLink).toBe(`https://ipam.test/invite/${body.user.id}`);
    const id = body.user.id;

    expect((await call(userGet, 'GET', `/api/v1/users/${id}`, id)).status).toBe(200);
    const patched = await call(userPatch, 'PATCH', `/api/v1/users/${id}`, id, {
      displayName: 'Neu',
    });
    expect(((await patched.json()) as { displayName: string }).displayName).toBe('Neu');
    const roles = await call(rolesPut, 'PUT', `/api/v1/users/${id}/roles`, id, {
      roles: [{ role: 'readonly', scope: { type: 'global' } }],
    });
    expect(
      ((await roles.json()) as { roles: { role: string }[] }).roles.map((r) => r.role),
    ).toEqual(['readonly']);
    const bad = await call(rolesPut, 'PUT', `/api/v1/users/${id}/roles`, id, {
      roles: [{ role: 'superadmin', scope: { type: 'site', siteId: f.siteA.id } }],
    });
    expect(bad.status).toBe(409);
    expect(((await bad.json()) as { code: string }).code).toBe('invalid_role_scope');
    expect((await call(userDelete, 'DELETE', `/api/v1/users/${id}`, id)).status).toBe(204);
    expect((await call(userGet, 'GET', `/api/v1/users/${id}`, id)).status).toBe(404);
  });

  it('Rollen-Eingabe mit unbekannten Feldern ⇒ 400', async () => {
    const res = await call(usersPost, 'POST', '/api/v1/users', undefined, {
      type: 'staff',
      email: 'x@example.test',
      displayName: 'x',
      isAdmin: true,
    });
    expect(res.status).toBe(400);
  });

  it('Rechte: Operator 403, Kunde 403, API-Token 403, ohne Anmeldung 401', async () => {
    for (const actor of [
      staffActor('operator'),
      customerActor('customer_admin', f.customerA.id),
      asApiToken(staffActor('superadmin')),
    ]) {
      current.actor = actor;
      expect((await call(usersList, 'GET', '/api/v1/users')).status).toBe(403);
    }
    current.actor = null;
    expect((await call(usersList, 'GET', '/api/v1/users')).status).toBe(401);
  });

  it('Netzadmin: Liste enthält nur Kundenbenutzer', async () => {
    const customerUser = await createUser({ type: 'customer', customerId: f.customerA.id });
    current.actor = staffActor('netadmin');
    const res = await call(usersList, 'GET', '/api/v1/users?limit=500');
    const items = ((await res.json()) as { items: { id: number; type: string }[] }).items;
    expect(items.map((u) => u.id)).toContain(customerUser.id);
    expect(items.every((u) => u.type === 'customer')).toBe(true);
  });
});

describe('/me', () => {
  it('liefert Rollen und Rechte; ohne Anmeldung 401', async () => {
    current.actor = customerActor('customer_admin', f.customerA.id);
    const res = await call(meGet, 'GET', '/api/v1/me');
    expect(res.status).toBe(200);
    const me = (await res.json()) as { roles: { role: string }[]; permissions: string[] };
    expect(me.roles.map((r) => r.role)).toEqual(['customer_admin']);
    expect(me.permissions).toContain('customer_user.manage');
    current.actor = null;
    expect((await call(meGet, 'GET', '/api/v1/me')).status).toBe(401);
  });
});

describe('/customers/[id]/users', () => {
  it('Kunde-Admin: eigene Benutzer lesen und anlegen; fremder Kunde 404; KB 403', async () => {
    const user = await createUser({ type: 'customer', customerId: f.customerA.id });
    await assignRole(user.id, 'customer_user', { customerId: f.customerA.id });
    current.actor = customerActor('customer_admin', f.customerA.id);

    const list = await call(
      customerUsersList,
      'GET',
      `/api/v1/customers/${f.customerA.id}/users`,
      f.customerA.id,
    );
    expect(((await list.json()) as { items: { id: number }[] }).items.map((u) => u.id)).toContain(
      user.id,
    );

    const created = await call(
      customerUsersPost,
      'POST',
      `/api/v1/customers/${f.customerA.id}/users`,
      f.customerA.id,
      {
        email: 'portal.route@example.test',
        displayName: 'Portal',
        role: 'customer_user',
      },
    );
    expect(created.status).toBe(201);

    // Rolle aus dem Pfad hat Vorrang vor dem Body: ein anderer Kunde im Body ist ein Fehler
    const mismatch = await call(
      customerUsersPost,
      'POST',
      `/api/v1/customers/${f.customerA.id}/users`,
      f.customerA.id,
      {
        customerId: f.customerB.id,
        email: 'x2@example.test',
        displayName: 'x',
        role: 'readonly',
      },
    );
    expect(mismatch.status).toBe(400);

    const foreign = await call(
      customerUsersList,
      'GET',
      `/api/v1/customers/${f.customerB.id}/users`,
      f.customerB.id,
    );
    expect(foreign.status).toBe(404);
    const betreiberRole = await call(
      customerUsersPost,
      'POST',
      `/api/v1/customers/${f.customerA.id}/users`,
      f.customerA.id,
      {
        email: 'x3@example.test',
        displayName: 'x',
        role: 'netadmin',
      },
    );
    expect(betreiberRole.status).toBe(400);

    current.actor = customerActor('customer_user', f.customerA.id);
    expect(
      (
        await call(
          customerUsersList,
          'GET',
          `/api/v1/customers/${f.customerA.id}/users`,
          f.customerA.id,
        )
      ).status,
    ).toBe(403);
  });
});
