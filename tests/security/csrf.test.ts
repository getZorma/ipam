/**
 * CSRF (AP-17, Plan B §1.5): Cookie-Sessions schreiben nur von der eigenen Herkunft. Für JEDE
 * schreibende Route der Routentabelle gilt: ohne `Origin`, mit fremdem `Origin`, mit
 * `Origin: null` oder mit `Sec-Fetch-Site: cross-site` ⇒ 403 `csrf_failed` – bevor irgendetwas
 * geprüft oder ausgeführt wird. API-Tokens sind davon ausgenommen (der Browser schickt sie nie
 * von selbst), ein ungültiges Token fällt aber nicht auf das Cookie zurück.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionService } from '@/server/auth/session-service';
import { API_ROUTES } from '@/server/contracts/api-routes';
import {
  ANONYMOUS,
  type AnyAction,
  type CallOptions,
  FOREIGN_ORIGIN,
  ORIGIN,
  action,
  api,
  withBearer,
} from './support/harness';
import { type World, createWorld, snapshotForeignState, snapshotGateways } from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

let world: World;
let stateBefore: string;
let token: string;

const writeRoutes = API_ROUTES.filter((route) => route.method !== 'GET');
const pathOf = (path: string, id: number | string) => path.replace('[id]', String(id));

/** Varianten eines Requests, der nicht von der eigenen Seite stammt. */
const FORGED: [string, CallOptions][] = [
  ['ohne Origin', { origin: null }],
  ['fremder Origin', { origin: FOREIGN_ORIGIN }],
  ['Origin: null', { origin: 'null' }],
  ['anderes Schema', { origin: ORIGIN.replace('http://', 'https://') }],
  ['anderer Port', { origin: 'http://localhost:3001' }],
  ['Subdomain', { origin: 'http://evil.localhost:3000' }],
  ['Origin als Präfix', { origin: `${ORIGIN}.angreifer.example` }],
  ['Sec-Fetch-Site: cross-site', { origin: ORIGIN, headers: { 'sec-fetch-site': 'cross-site' } }],
  ['Sec-Fetch-Site: same-site', { origin: ORIGIN, headers: { 'sec-fetch-site': 'same-site' } }],
  [
    'ohne Origin, Sec-Fetch-Site: cross-site',
    { origin: null, headers: { 'sec-fetch-site': 'cross-site' } },
  ],
  ['Referer statt Origin', { origin: null, headers: { referer: `${ORIGIN}/prefixes` } }],
];

beforeAll(async () => {
  world = await createWorld();
  const account = (await import('@/app/(account)/account/security/actions')) as Record<
    string,
    AnyAction
  >;
  const created = await action(world.subjects.sa, account.createApiTokenAction!, {
    name: 'CSRF-Kontrolle',
    scopes: [],
    readOnly: false,
    expiresInDays: 1,
  });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  token = (created as { ok: true; data: { token: string } }).data.token;
  stateBefore = (await snapshotForeignState(world)) + (await snapshotGateways());
});

describe('jede schreibende Route', () => {
  it('die Routentabelle enthält schreibende Routen aller Bereiche', () => {
    expect(writeRoutes.length).toBeGreaterThanOrEqual(45);
  });

  describe.each(writeRoutes.map((route) => [`${route.method} /api${route.path}`, route] as const))(
    '%s',
    (_name, route) => {
      it.each(FORGED)('%s ⇒ 403 csrf_failed (Superadmin-Session)', async (_label, options) => {
        const res = await api(world.subjects.sa, route.method, pathOf(route.path, world.netB.id), {
          body: {},
          ...options,
        });
        expect(res.status, res.text).toBe(403);
        expect(res.code).toBe('csrf_failed');
      });

      it('ohne Session und von fremder Herkunft: ebenfalls csrf_failed (kein Hinweis auf Sessions)', async () => {
        const res = await api(ANONYMOUS, route.method, pathOf(route.path, world.netB.id), {
          body: {},
          origin: FOREIGN_ORIGIN,
        });
        expect(res.status).toBe(403);
        expect(res.code).toBe('csrf_failed');
      });

      it('Kontrolle: von der eigenen Herkunft scheitert derselbe Request nicht an CSRF', async () => {
        const res = await api(world.subjects.sa, route.method, pathOf(route.path, 987_654_321), {
          body: {},
        });
        expect(res.code).not.toBe('csrf_failed');
        const sameOriginFetch = await api(
          world.subjects.sa,
          route.method,
          pathOf(route.path, 987_654_321),
          { body: {}, origin: null, headers: { 'sec-fetch-site': 'same-origin' } },
        );
        expect(sameOriginFetch.code).not.toBe('csrf_failed');
      });
    },
  );
});

describe('API-Token und Cookie', () => {
  it('Bearer-Requests brauchen keinen Origin', async () => {
    const bearer = withBearer(world.subjects.sa, token);
    const res = await api(bearer, 'POST', '/v1/sites', {
      origin: null,
      body: { code: 'CSRF1', name: 'Per Token angelegt' },
    });
    expect(res.status, res.text).toBe(201);
  });

  it('ungültiges Token + gültiges Cookie + fremde Herkunft: kein Rückfall auf das Cookie', async () => {
    const mixed = { ...world.subjects.sa, bearer: 'ipam_pat_00000000_falsch' };
    for (const origin of [FOREIGN_ORIGIN, null, ORIGIN]) {
      const res = await api(mixed, 'POST', '/v1/sites', {
        origin,
        body: { code: 'CSRF2', name: 'Darf nicht entstehen' },
      });
      expect([401, 403], `${origin}: ${res.text}`).toContain(res.status);
    }
    const list = await api(world.subjects.sa, 'GET', '/v1/sites', { query: { q: 'CSRF2' } });
    expect(list.text).not.toContain('Darf nicht entstehen');
  });

  it('anderes Auth-Schema im Header hebelt die Prüfung nicht aus', async () => {
    for (const authorization of ['Basic dXNlcjpwdw==', 'bearer', 'Bearer', 'Token abc']) {
      const res = await api(world.subjects.sa, 'POST', '/v1/sites', {
        origin: FOREIGN_ORIGIN,
        headers: { authorization },
        body: { code: 'CSRF3', name: 'Darf nicht entstehen' },
      });
      expect([401, 403], `${authorization}: ${res.text}`).toContain(res.status);
    }
    const list = await api(world.subjects.sa, 'GET', '/v1/sites', { query: { q: 'CSRF3' } });
    expect(list.text).not.toContain('Darf nicht entstehen');
  });
});

describe('Abmelden und lesende Requests', () => {
  it('Logout von fremder Herkunft beendet die Session nicht', async () => {
    const { ro } = world.subjects;
    const res = await api(ro, 'POST', '/auth/logout', { origin: FOREIGN_ORIGIN });
    expect(res.status).toBe(403);
    expect(res.code).toBe('csrf_failed');
    expect(await sessionService.validate(ro.sessionToken!)).not.toBeNull();
  });

  it('keine CORS-Freigabe: Antworten tragen nie Access-Control-Allow-*', async () => {
    for (const [method, path] of [
      ['GET', '/v1/prefixes'],
      ['GET', '/v1/me'],
      ['POST', '/v1/sites'],
      ['GET', '/health/live'],
    ] as const) {
      const res = await api(world.subjects.sa, method, path, {
        origin: FOREIGN_ORIGIN,
        body: method === 'POST' ? {} : undefined,
      });
      for (const header of [
        'access-control-allow-origin',
        'access-control-allow-credentials',
        'access-control-allow-headers',
      ]) {
        expect(res.headers.get(header), `${method} ${path} ${header}`).toBeNull();
      }
    }
  });

  it('GET-Routen schreiben nicht – auch nicht mit Methoden-Override', async () => {
    const before = (await snapshotForeignState(world)) + (await snapshotGateways());
    for (const route of API_ROUTES.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/'))) {
      await api(world.subjects.sa, 'GET', pathOf(route.path, world.netB.id), {
        origin: FOREIGN_ORIGIN,
        query: { _method: 'DELETE', q: 'x', ip: '10.66.2.10', prefixLen: 30 },
        headers: { 'x-http-method-override': 'DELETE', 'x-method-override': 'DELETE' },
      });
    }
    expect((await snapshotForeignState(world)) + (await snapshotGateways())).toBe(before);
  });
});

describe('Nachher', () => {
  it('kein gefälschter Request hat etwas verändert', async () => {
    expect((await snapshotForeignState(world)) + (await snapshotGateways())).toBe(stateBefore);
  });
});
