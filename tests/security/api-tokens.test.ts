/**
 * API-Tokens (AP-17, Plan B §1.6): Wirksame Rechte = Schnittmenge aus Token-Scopes und den
 * aktuellen Rechten des Benutzers. Tokens erben die Kundenbindung, erreichen nie Updater,
 * Benutzerverwaltung oder Einstellungen und sterben mit dem Benutzer.
 *
 * Alle Tokens entstehen auf dem echten Weg (`createApiTokenAction` mit Session) und werden als
 * `Authorization: Bearer …` gegen die Route Handler geschickt.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PERMISSION_MATRIX } from '@/server/authz/permissions';
import { API_ROUTES } from '@/server/contracts/api-routes';
import { getDb } from '@/server/db/client';
import { apiTokens } from '@/server/db/schema';
import {
  type AnyAction,
  type Subject,
  action,
  actionCode,
  api,
  createSubject,
  withBearer,
} from './support/harness';
import { type World, createWorld, findLeaks, snapshotForeignState } from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

let world: World;
let account: Record<string, AnyAction>;

interface Issued {
  subject: Subject;
  token: string;
  id: number;
}

async function issue(
  owner: Subject,
  options: { scopes?: string[]; readOnly?: boolean; expiresInDays?: number } = {},
): Promise<Issued> {
  const result = await action(owner, account.createApiTokenAction!, {
    name: `Token ${owner.label}`,
    scopes: options.scopes ?? [],
    readOnly: options.readOnly ?? false,
    expiresInDays: options.expiresInDays ?? 30,
  });
  if (!result.ok) throw new Error(`Token nicht ausgestellt: ${JSON.stringify(result.error)}`);
  const data = result.data as { token: string; dto: { id: number } };
  return { subject: withBearer(owner, data.token), token: data.token, id: data.dto.id };
}

const pathOf = (path: string, id: number | string) => path.replace('[id]', String(id));

beforeAll(async () => {
  world = await createWorld();
  account = (await import('@/app/(account)/account/security/actions')) as Record<string, AnyAction>;
});

describe('Scopes', () => {
  it('ein Token mit Scope prefix.read liest Prefixe – und sonst nichts', async () => {
    const { subject } = await issue(world.subjects.sa, { scopes: ['prefix.read'] });
    expect((await api(subject, 'GET', '/v1/prefixes')).status).toBe(200);
    expect((await api(subject, 'GET', `/v1/prefixes/${world.netA.id}`)).status).toBe(200);

    for (const [method, path, body] of [
      ['GET', '/v1/sites', undefined],
      ['GET', '/v1/customers', undefined],
      ['GET', '/v1/addresses', undefined],
      ['GET', `/v1/networks/${world.netA.id}`, undefined],
      ['GET', '/v1/audit', undefined],
      ['GET', '/v1/export/addresses.csv', undefined],
      ['GET', '/v1/vpn/tunnels', undefined],
      ['POST', '/v1/prefixes', { cidr: '172.16.0.0/12' }],
      ['POST', '/v1/sites', { code: 'TOK1', name: 'Per Token' }],
      ['DELETE', `/v1/prefixes/${world.netB.id}`, {}],
    ] as const) {
      const res = await api(subject, method, path, { body });
      expect(res.status, `${method} ${path}: ${res.text.slice(0, 150)}`).toBe(403);
      expect(['token_scope_insufficient', 'forbidden']).toContain(res.code);
    }
  });

  it('Read-only-Token: jede schreibende Route der Tabelle antwortet 403', async () => {
    const { subject } = await issue(world.subjects.sa, { readOnly: true });
    expect((await api(subject, 'GET', '/v1/sites')).status).toBe(200);
    const before = await snapshotForeignState(world);
    for (const route of API_ROUTES.filter((r) => r.method !== 'GET' && r.permission !== 'public')) {
      const res = await api(subject, route.method, pathOf(route.path, world.netB.id), {
        body: {},
        origin: null,
      });
      expect(res.status, `${route.method} ${route.path}: ${res.text.slice(0, 150)}`).toBe(403);
    }
    expect(await snapshotForeignState(world)).toBe(before);
  });

  it('nie per Token: Updater, Benutzerverwaltung, Kundenbenutzer – auch mit vollem Superadmin-Token', async () => {
    const { subject } = await issue(world.subjects.sa);
    const sessionOnly = API_ROUTES.filter((route) => route.sessionOnly);
    expect(sessionOnly.length).toBeGreaterThanOrEqual(15);
    for (const route of sessionOnly) {
      const res = await api(subject, route.method, pathOf(route.path, world.customerA.id), {
        body: {},
      });
      expect(res.status, `${route.method} ${route.path}: ${res.text.slice(0, 150)}`).toBe(403);
      expect(res.code).toBe('token_scope_insufficient');
    }
    // Kontrolle: Dasselbe Token darf alles andere, was ein Superadmin darf.
    expect((await api(subject, 'GET', '/v1/audit')).status).toBe(200);
    expect(
      (await api(subject, 'POST', '/v1/sites', { body: { code: 'TOK2', name: 'Per Token' } }))
        .status,
    ).toBe(201);
  });

  it('token-gesperrte Rechte lassen sich nicht als Scope wählen', async () => {
    const forbidden = PERMISSION_MATRIX.filter((row) => row.tokenForbidden).map(
      (row) => row.permission,
    );
    expect(forbidden).toEqual(
      expect.arrayContaining([
        'system.update',
        'system.settings',
        'user.manage',
        'customer_user.manage',
      ]),
    );
    for (const scope of forbidden) {
      const result = await action(world.subjects.sa, account.createApiTokenAction!, {
        name: 'gesperrter Scope',
        scopes: [scope],
        readOnly: false,
        expiresInDays: 1,
      });
      expect(actionCode(result), scope).toBe('validation_failed');
    }
    const unknown = await action(world.subjects.sa, account.createApiTokenAction!, {
      name: 'erfundener Scope',
      scopes: ['alles'],
      readOnly: false,
      expiresInDays: 1,
    });
    expect(actionCode(unknown)).toBe('validation_failed');
  });

  it('ein Token gibt nie mehr Rechte als der Benutzer hat', async () => {
    const operator = await createSubject({ label: 'Operator mit Token', role: 'operator' });
    // Scope, den die Rolle nicht hat: entweder schon beim Anlegen abgelehnt oder wirkungslos.
    const result = await action(operator, account.createApiTokenAction!, {
      name: 'zu viel',
      scopes: ['prefix.write', 'prefix.read'],
      readOnly: false,
      expiresInDays: 1,
    });
    if (result.ok) {
      const token = (result.data as { token: string }).token;
      const res = await api(withBearer(operator, token), 'POST', '/v1/prefixes', {
        body: { cidr: '172.20.0.0/16' },
      });
      expect(res.status, res.text).toBe(403);
    } else {
      expect(['validation_failed', 'forbidden']).toContain(result.error.code);
    }
    const full = await issue(operator);
    const create = await api(full.subject, 'POST', '/v1/prefixes', {
      body: { cidr: '172.21.0.0/16' },
    });
    expect(create.status).toBe(403);
    const audit = await api(full.subject, 'GET', '/v1/audit');
    expect(audit.status).toBe(403);
  });

  it('Rolle nach Ausstellung entzogen: das Token verliert das Recht sofort', async () => {
    const user = await createSubject({ label: 'Netzadmin mit Token', role: 'netadmin' });
    const { subject } = await issue(user);
    expect(
      (await api(subject, 'POST', '/v1/sites', { body: { code: 'TOK3', name: 'vorher' } })).status,
    ).toBe(201);
    const res = await api(world.subjects.sa, 'PUT', `/v1/users/${user.userId}/roles`, {
      body: { roles: [{ role: 'readonly', scope: { type: 'global' } }] },
    });
    expect(res.status, res.text).toBe(200);
    const after = await api(subject, 'POST', '/v1/sites', {
      body: { code: 'TOK4', name: 'nachher' },
    });
    expect([401, 403]).toContain(after.status);
  });
});

describe('Kundenbindung', () => {
  it('Token eines Kundenbenutzers: fremde Objekte 404, Listen ohne fremde Werte', async () => {
    const { subject } = await issue(world.subjects.aAdmin);
    expect((await api(subject, 'GET', `/v1/networks/${world.netA.id}`)).status).toBe(200);
    for (const path of [
      `/v1/prefixes/${world.netB.id}`,
      `/v1/networks/${world.netB.id}`,
      `/v1/networks/${world.netB.id}/addresses`,
      `/v1/addresses/${world.addressB.id}`,
      `/v1/addresses/${world.sharedB.id}`,
      `/v1/customers/${world.customerB.id}`,
      `/v1/networks/${world.netInternal.id}`,
    ]) {
      const res = await api(subject, 'GET', path);
      expect(res.status, `${path}: ${res.text.slice(0, 120)}`).toBe(404);
    }
    for (const path of [
      '/v1/prefixes',
      '/v1/addresses',
      '/v1/customers',
      '/v1/export/addresses.csv',
      '/v1/export/prefixes.csv',
      '/v1/stats/overview',
    ]) {
      const res = await api(subject, 'GET', path);
      expect(res.status, path).toBe(200);
      expect(findLeaks(res.text), path).toEqual([]);
    }
    // Betreiber-Endpunkte bleiben zu – das Token ändert die Zielgruppe nicht.
    expect((await api(subject, 'GET', '/v1/sites')).status).toBe(403);
    expect((await api(subject, 'GET', '/v1/audit')).status).toBe(403);
    const write = await api(subject, 'PATCH', `/v1/addresses/${world.addressB.id}`, {
      body: { version: 1, description: 'per Token' },
    });
    expect(write.status).toBe(404);
  });

  it('Kunde gesperrt: die Tokens seiner Benutzer sind tot', async () => {
    const { subject } = await issue(world.subjects.bAdmin);
    expect((await api(subject, 'GET', '/v1/prefixes')).status).toBe(200);
    const res = await api(world.subjects.sa, 'PATCH', `/v1/customers/${world.customerB.id}`, {
      body: { status: 'suspended' },
    });
    expect(res.status, res.text).toBe(200);
    expect((await api(subject, 'GET', '/v1/prefixes')).status).toBe(401);
  });
});

describe('Lebenszyklus', () => {
  it('widerrufen, abgelaufen, Benutzer gesperrt ⇒ 401', async () => {
    const user = await createSubject({ label: 'Token-Lebenszyklus', role: 'readonly' });

    const revoked = await issue(user);
    expect((await api(revoked.subject, 'GET', '/v1/me')).status).toBe(200);
    const result = await action(user, account.revokeApiTokenAction!, { id: revoked.id });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect((await api(revoked.subject, 'GET', '/v1/me')).status).toBe(401);

    const expired = await issue(user, { expiresInDays: 1 });
    await getDb()
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, expired.id));
    expect((await api(expired.subject, 'GET', '/v1/me')).status).toBe(401);

    const alive = await issue(user);
    expect((await api(alive.subject, 'GET', '/v1/me')).status).toBe(200);
    const disabled = await api(world.subjects.sa, 'PATCH', `/v1/users/${user.userId}`, {
      body: { status: 'disabled' },
    });
    expect(disabled.status).toBe(200);
    expect((await api(alive.subject, 'GET', '/v1/me')).status).toBe(401);
  });

  it('Ablauf ist Pflicht und höchstens 365 Tage', async () => {
    for (const expiresInDays of [0, 366, 10_000, -1]) {
      const result = await action(world.subjects.sa, account.createApiTokenAction!, {
        name: 'zu lange',
        scopes: [],
        readOnly: false,
        expiresInDays,
      });
      expect(actionCode(result), String(expiresInDays)).toBe('validation_failed');
    }
  });

  it('Ausstellen verlangt eine frische Anmeldung und eine Session (kein Token erzeugt Tokens)', async () => {
    const user = await createSubject({ label: 'alte Anmeldung', role: 'netadmin' });
    const { ageReauth } = await import('./support/harness');
    await ageReauth(user, 6);
    const stale = await action(user, account.createApiTokenAction!, {
      name: 'ohne Re-Auth',
      scopes: [],
      readOnly: false,
      expiresInDays: 1,
    });
    expect(actionCode(stale)).toBe('reauth_required');

    const { subject } = await issue(world.subjects.sa);
    const viaToken = await action(subject, account.createApiTokenAction!, {
      name: 'Token aus Token',
      scopes: [],
      readOnly: false,
      expiresInDays: 1,
    });
    expect(actionCode(viaToken)).toBe('forbidden');
  });

  it('erfundene und verstümmelte Tokens: 401 – auch mit gültiger Token-ID', async () => {
    const real = await issue(world.subjects.ro);
    const [, , tokenId, secret] = real.token.split('_');
    const candidates = [
      'ipam_pat_',
      `ipam_pat_${tokenId}`,
      `ipam_pat_${tokenId}_`,
      `ipam_pat_${tokenId}_${'A'.repeat(43)}`,
      `ipam_pat_${tokenId}_${secret!.slice(0, -1)}`,
      `ipam_pat_${tokenId}_${secret}x`,
      `ipam_pat_${'0'.repeat(16)}_${secret}`,
      real.token.toUpperCase(),
      `xxxx_${real.token}`,
      "ipam_pat_' OR 1=1 --",
    ];
    for (const candidate of candidates) {
      const res = await api(
        { ...world.subjects.ro, sessionToken: null, bearer: candidate },
        'GET',
        '/v1/me',
      );
      expect(res.status, candidate).toBe(401);
    }
    // Als Query-Parameter oder Cookie zählt ein Token nicht.
    const anonymous = { ...world.subjects.ro, sessionToken: null };
    const viaQuery = await api(anonymous, 'GET', '/v1/me', {
      query: { access_token: real.token, token: real.token },
    });
    expect(viaQuery.status).toBe(401);
    const viaCookie = await api(
      { ...world.subjects.ro, sessionToken: real.token },
      'GET',
      '/v1/me',
    );
    expect(viaCookie.status).toBe(401);
    expect((await api(real.subject, 'GET', '/v1/me')).status).toBe(200);
  });

  it('in der Datenbank steht nur der Hash; die Liste zeigt nie den Klartext', async () => {
    const issued = await issue(world.subjects.ro);
    const rows = await getDb().select().from(apiTokens).where(eq(apiTokens.id, issued.id));
    const secret = issued.token.split('_')[3]!;
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(rows[0]!.tokenHash).toHaveLength(32);
  });
});
