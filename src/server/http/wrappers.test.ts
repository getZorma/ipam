/**
 * Wrapper `withApi` / `publicApi` / `authedAction` / `publicAction` (AP-02 + AP-B1):
 * Reihenfolge und Wirkung der Vorprüfungen – ohne Datenbank (Akteur, Wartungsmodus und
 * Rate-Limit sind hier gesetzt; die echten Bausteine prüft tests/integration/auth).
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { asApiToken, customerActor, staffActor } from '@tests/factories/actors';
import { rateLimiter } from '../auth/rate-limiter';
import type * as ActorModuleNs from '../authz/actor';
import type { Actor } from '../authz/types';
import { RATE_LIMITS } from '../contracts/auth';
import { ConflictError, NotFoundError } from '../errors';
import { systemStateService } from '../services/system-state';

type ActorModule = typeof ActorModuleNs;

const state = vi.hoisted(() => ({
  actor: null as unknown,
  headers: new Headers(),
  actorCalls: 0,
  /** Akteure, deren Konto erzwungenes 2FA erst einrichten muss. */
  mfaSetupPending: new WeakSet<object>(),
}));

vi.mock('../authz/actor', async (importOriginal) => ({
  ...(await importOriginal<ActorModule>()),
  getActor: async () => {
    state.actorCalls++;
    return state.actor;
  },
  isMfaSetupPending: (actor: object) => state.mfaSetupPending.has(actor),
}));

vi.mock('next/headers', () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));

const {
  authedAction,
  created,
  publicAction,
  publicApi,
  requireVersion,
  withApi,
  wrapperKind,
  wrapperMeta,
} = await import('./wrappers');

const ORIGIN = 'http://localhost:3000';
const context = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

function request(
  method: string,
  options: {
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
    url?: string;
  } = {},
) {
  const headers: Record<string, string> = { ...options.headers };
  if (method !== 'GET' && headers.origin === undefined && headers.authorization === undefined) {
    headers.origin = ORIGIN;
  }
  const body =
    options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  return new NextRequest(options.url ?? `${ORIGIN}/api/v1/things/7`, { method, headers, body });
}

const as = (actor: Actor | null) => {
  state.actor = actor;
};

let maintenance: boolean | Error;

beforeEach(() => {
  as(staffActor('superadmin'));
  state.headers = new Headers({ host: 'localhost:3000' });
  state.actorCalls = 0;
  maintenance = false;
  vi.restoreAllMocks();
  vi.spyOn(systemStateService, 'isMaintenance').mockImplementation(async () => {
    if (maintenance instanceof Error) throw maintenance;
    return maintenance;
  });
  vi.spyOn(rateLimiter, 'hit').mockResolvedValue({
    allowed: true,
    remaining: 10,
    retryAfterSeconds: 0,
  });
});

const problem = async (response: Response) => ({
  status: response.status,
  type: response.headers.get('content-type'),
  body: (await response.json()) as {
    code: string;
    status: number;
    details?: Record<string, unknown>;
    errors?: unknown[];
  },
});

describe('withApi – Anmeldung, Zielgruppe, Recht', () => {
  const handler = vi.fn(async () => ({ ok: true }));
  const route = withApi({ permission: 'prefix.write' }, handler);

  beforeEach(() => {
    handler.mockClear();
  });

  it('ohne Anmeldung: 401 als problem+json mit Request-ID, Handler läuft nicht', async () => {
    as(null);
    const response = await route(request('GET'), context());
    const result = await problem(response);
    expect(result.status).toBe(401);
    expect(result.type).toContain('application/problem+json');
    expect(result.body.code).toBe('unauthenticated');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(handler).not.toHaveBeenCalled();
  });

  it('Recht fehlt: 403 mit Kennzeichen der Grobprüfung', async () => {
    as(staffActor('operator'));
    const result = await problem(await route(request('POST', { body: {} }), context()));
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('forbidden');
    expect(result.body.details).toMatchObject({ permission: 'prefix.write', check: 'entrypoint' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('Recht vorhanden: Handler läuft, Antwort ohne Cache', async () => {
    as(staffActor('netadmin'));
    const response = await route(request('POST', { body: {} }), context());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('mehrere Rechte: eines genügt; `null` = nur angemeldet; leere Liste = niemand', async () => {
    const either = withApi({ permission: ['audit.read', 'history.read'] }, async () => 1);
    as(staffActor('operator')); // history.read ja, audit.read nein
    expect((await either(request('GET'), context())).status).toBe(200);
    as(customerActor('customer_user', 5));
    expect((await either(request('GET'), context())).status).toBe(200);

    const anyone = withApi({ permission: null }, async () => 1);
    expect((await anyone(request('GET'), context())).status).toBe(200);

    const nobody = withApi({ permission: [] }, async () => 1);
    as(staffActor('superadmin'));
    expect((await nobody(request('GET'), context())).status).toBe(403);
  });

  it('Zielgruppe: Kundenbenutzer erreichen keine Betreiber-Endpunkte – und umgekehrt', async () => {
    const staffOnly = withApi({ permission: 'customer.read', audience: 'staff' }, async () => 1);
    const customerOnly = withApi(
      { permission: 'customer.read', audience: 'customer' },
      async () => 1,
    );
    as(customerActor('customer_admin', 5));
    expect((await problem(await staffOnly(request('GET'), context()))).body).toMatchObject({
      code: 'forbidden',
      details: { check: 'entrypoint', audience: 'staff' },
    });
    expect((await customerOnly(request('GET'), context())).status).toBe(200);
    as(staffActor('readonly'));
    expect((await staffOnly(request('GET'), context())).status).toBe(200);
    expect((await customerOnly(request('GET'), context())).status).toBe(403);
  });

  it('API-Token: Rechte als Schnittmenge; `allowToken: false` sperrt Tokens ganz', async () => {
    const tokenHeaders = { authorization: 'Bearer ipam_pat_abc_def' };
    as(asApiToken(staffActor('superadmin'), { readOnly: true }));
    expect(
      (await route(request('POST', { body: {}, headers: tokenHeaders }), context())).status,
    ).toBe(403);
    as(asApiToken(staffActor('superadmin')));
    expect(
      (await route(request('POST', { body: {}, headers: tokenHeaders }), context())).status,
    ).toBe(200);

    const sessionOnly = withApi({ permission: 'prefix.read', allowToken: false }, async () => 1);
    const result = await problem(
      await sessionOnly(request('GET', { headers: tokenHeaders }), context()),
    );
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('token_scope_insufficient');
  });

  it('Step-up: `recentAuthMinutes` verlangt eine frische Anmeldung', async () => {
    const sensitive = withApi({ permission: 'system.update', recentAuthMinutes: 5 }, async () => 1);
    as(staffActor('superadmin', { reauthAt: new Date(Date.now() - 6 * 60_000) }));
    const result = await problem(await sensitive(request('POST', { body: {} }), context()));
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({ code: 'reauth_required', details: { maxAgeMinutes: 5 } });
    as(staffActor('superadmin', { reauthAt: new Date() }));
    expect((await sensitive(request('POST', { body: {} }), context())).status).toBe(200);
  });
});

describe('Erzwungenes 2FA ohne Einrichtung', () => {
  const pending = () => {
    // So liefert `getActor()` ein solches Konto: angemeldet, aber ohne Rollen.
    const actor = { ...staffActor('superadmin'), grants: [] };
    state.mfaSetupPending.add(actor);
    return actor;
  };

  it('Route Handler: alles außer der Einrichtung antwortet mit 401 mfa_required', async () => {
    as(pending());
    for (const route of [
      withApi({ permission: null }, async () => 1),
      withApi({ permission: 'prefix.read' }, async () => 1),
      withApi({ permission: 'system.update', allowDuringMaintenance: true }, async () => 1),
    ]) {
      const result = await problem(await route(request('GET'), context()));
      expect(result.status).toBe(401);
      expect(result.body).toMatchObject({
        code: 'mfa_required',
        details: { setup: true, check: 'entrypoint' },
      });
    }
    const setup = withApi({ permission: null, allowDuringMfaSetup: true }, async () => 'ok');
    expect((await setup(request('POST', { body: {} }), context())).status).toBe(200);
  });

  it('Server Actions: nur Vorgänge mit allowDuringMfaSetup laufen', async () => {
    as(pending());
    const other = authedAction({ permission: null, input: z.strictObject({}) }, async () => 'ok');
    expect(await other({})).toMatchObject({
      ok: false,
      error: { code: 'mfa_required', status: 401 },
    });
    const setup = authedAction(
      { permission: null, input: z.strictObject({}), allowDuringMfaSetup: true },
      async () => 'ok',
    );
    expect(await setup({})).toEqual({ ok: true, data: 'ok' });
    // Die Freigabe ersetzt keine Rechte: ohne Rollen bleibt ein geschützter Vorgang verboten.
    const guarded = authedAction(
      { permission: 'prefix.write', input: z.strictObject({}), allowDuringMfaSetup: true },
      async () => 'ok',
    );
    expect(await guarded({})).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('andere Konten sind nicht betroffen', async () => {
    as(staffActor('netadmin'));
    expect(
      (await withApi({ permission: 'prefix.read' }, async () => 1)(request('GET'), context()))
        .status,
    ).toBe(200);
  });
});

describe('withApi – CSRF', () => {
  const route = withApi({ permission: 'prefix.write' }, async () => 1);

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s von fremder Herkunft: 403 csrf_failed – mit und ohne Session gleich',
    async (method) => {
      const handler = vi.fn(async () => 1);
      const guarded = withApi({ permission: 'prefix.write' }, handler);
      const foreign = () => request(method, { headers: { origin: 'https://evil.example' } });
      const withSession = await problem(await guarded(foreign(), context()));
      expect(withSession.status).toBe(403);
      expect(withSession.body.code).toBe('csrf_failed');
      // Ohne Session dieselbe Antwort: Der fremde Ursprung erfährt nicht, ob eine besteht.
      as(null);
      const withoutSession = await problem(await guarded(foreign(), context()));
      expect(withoutSession.status).toBe(403);
      expect(withoutSession.body.code).toBe('csrf_failed');
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('API-Token-Akteure sind von der Herkunftsprüfung ausgenommen', async () => {
    as(asApiToken(staffActor('netadmin')));
    const noOrigin = new NextRequest(`${ORIGIN}/api/v1/things`, { method: 'POST' });
    expect((await route(noOrigin, context())).status).toBe(200);
  });

  it('ohne Origin abgelehnt; GET nicht betroffen', async () => {
    const noOrigin = new NextRequest(`${ORIGIN}/api/v1/things`, { method: 'POST' });
    expect((await problem(await route(noOrigin, context()))).body.code).toBe('csrf_failed');
    const read = withApi({ permission: 'prefix.read' }, async () => 1);
    expect(
      (await read(request('GET', { headers: { origin: 'https://evil.example' } }), context()))
        .status,
    ).toBe(200);
  });

  it('Bearer-Requests brauchen keinen Origin', async () => {
    as(asApiToken(staffActor('netadmin')));
    const response = await route(
      request('POST', { body: {}, headers: { authorization: 'Bearer ipam_pat_abc_def' } }),
      context(),
    );
    expect(response.status).toBe(200);
  });
});

describe('withApi – Wartungsmodus', () => {
  const write = withApi({ permission: 'prefix.write' }, async () => 1);
  const read = withApi({ permission: 'prefix.read' }, async () => 1);

  it('schreibende Requests ⇒ 503 maintenance, Lesen bleibt möglich', async () => {
    maintenance = true;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const result = await problem(await write(request(method, { body: {} }), context()));
      expect(result.status, method).toBe(503);
      expect(result.body.code).toBe('maintenance');
    }
    expect((await read(request('GET'), context())).status).toBe(200);
  });

  it('wer nicht darf, erhält auch im Wartungsmodus 403 (nicht 503)', async () => {
    maintenance = true;
    as(staffActor('operator'));
    expect((await write(request('POST', { body: {} }), context())).status).toBe(403);
  });

  it('Updater-Endpunkte (Recht system.update) bleiben bedienbar – nur für Berechtigte', async () => {
    maintenance = true;
    const rollback = withApi(
      { permission: 'system.update', audience: 'staff', allowToken: false },
      async () => 1,
    );
    expect((await rollback(request('POST', { body: {} }), context())).status).toBe(200);
    as(staffActor('netadmin'));
    expect((await rollback(request('POST', { body: {} }), context())).status).toBe(403);
    // Ein Endpunkt, der auch mit einem anderen Recht erreichbar ist, ist nicht ausgenommen.
    as(staffActor('superadmin'));
    const mixed = withApi({ permission: ['system.update', 'prefix.write'] }, async () => 1);
    expect((await mixed(request('POST', { body: {} }), context())).status).toBe(503);
  });

  it('`allowDuringMaintenance` nimmt einzelne Vorgänge aus', async () => {
    maintenance = true;
    const reauth = withApi({ permission: null, allowDuringMaintenance: true }, async () => 1);
    expect((await reauth(request('POST', { body: {} }), context())).status).toBe(200);
  });

  it('Zustand nicht lesbar ⇒ gesperrt (fail-closed)', async () => {
    maintenance = new Error('db down');
    expect((await write(request('POST', { body: {} }), context())).status).toBe(503);
    expect((await read(request('GET'), context())).status).toBe(200);
  });
});

describe('withApi – Rate-Limit, Eingaben, Antworten', () => {
  it('Rate-Limit je Benutzer ⇒ 429 mit Retry-After', async () => {
    const actor = staffActor('superadmin');
    as(actor);
    const hit = vi.spyOn(rateLimiter, 'hit').mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 42,
    });
    const route = withApi(
      { permission: 'system.update', rateLimit: RATE_LIMITS.backupCreate },
      async () => 1,
    );
    const response = await route(request('POST', { body: {} }), context());
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect((await response.json()).code).toBe('rate_limited');
    expect(hit).toHaveBeenCalledWith(RATE_LIMITS.backupCreate, String(actor.userId));
  });

  it('validiert Pfad, Query und Body strikt (400 mit Feldliste)', async () => {
    const handler = vi.fn(async (ctx: { params: unknown; query: unknown; body: unknown }) => ctx);
    const route = withApi(
      {
        permission: 'prefix.write',
        params: z.strictObject({ id: z.coerce.number().int().positive() }),
        query: z.strictObject({ limit: z.coerce.number().int().max(100).default(50) }),
        body: z.strictObject({ name: z.string().min(1) }),
      },
      handler as never,
    );

    const ok = await route(
      request('POST', { body: { name: 'x' }, url: `${ORIGIN}/api/v1/things/7?limit=10` }),
      context({ id: '7' }),
    );
    expect(ok.status).toBe(200);
    expect(handler.mock.calls[0]![0]).toMatchObject({
      params: { id: 7 },
      query: { limit: 10 },
      body: { name: 'x' },
    });

    const cases: Array<[string, Response]> = [
      ['Pfad', await route(request('POST', { body: { name: 'x' } }), context({ id: 'abc' }))],
      [
        'Query',
        await route(
          request('POST', { body: { name: 'x' }, url: `${ORIGIN}/x?limit=1000` }),
          context({ id: '7' }),
        ),
      ],
      [
        'unbekanntes Feld',
        await route(
          request('POST', { body: { name: 'x', status: 'gateway' } }),
          context({ id: '7' }),
        ),
      ],
      ['kein JSON', await route(request('POST', { rawBody: '{kaputt' }), context({ id: '7' }))],
    ];
    for (const [label, response] of cases) {
      const result = await problem(response);
      expect(result.status, label).toBe(400);
      expect(result.body.code, label).toBe('validation_failed');
      expect(result.body.errors?.length, label).toBeGreaterThan(0);
    }
  });

  it('Schema je Zielgruppe (`SchemaFor`)', async () => {
    const route = withApi(
      {
        permission: 'address.write',
        body: (actor) =>
          actor.type === 'staff'
            ? z.strictObject({ hostname: z.string(), internalNote: z.string().optional() })
            : z.strictObject({ hostname: z.string() }),
      },
      async ({ body }) => body,
    );
    const body = { hostname: 'a', internalNote: 'intern' };
    as(staffActor('operator'));
    expect((await route(request('POST', { body }), context())).status).toBe(200);
    as(customerActor('customer_user', 5));
    expect((await route(request('POST', { body }), context())).status).toBe(400);
  });

  it('zu große Bodys ⇒ 413', async () => {
    const route = withApi(
      { permission: 'prefix.write', body: z.object({}).loose(), maxBodyBytes: 100 },
      async () => 1,
    );
    const big = await route(request('POST', { body: { text: 'x'.repeat(500) } }), context());
    expect(big.status).toBe(413);
    expect((await big.json()).code).toBe('payload_too_large');
    expect((await route(request('POST', { body: { text: 'x' } }), context())).status).toBe(200);
  });

  it('Rückgaben: undefined ⇒ 204, Objekt ⇒ 200, Response wird durchgereicht', async () => {
    expect(
      (await withApi({ permission: null }, async () => undefined)(request('GET'), context()))
        .status,
    ).toBe(204);
    const passthrough = await withApi({ permission: null }, async () =>
      created({ id: 1 }, '/api/v1/things/1'),
    )(request('POST'), context());
    expect(passthrough.status).toBe(201);
    expect(passthrough.headers.get('location')).toBe('/api/v1/things/1');
    expect(passthrough.headers.get('x-request-id')).toBeTruthy();
  });

  it('If-Match und requireVersion', async () => {
    const route = withApi({ permission: null }, async ({ ifMatch }) => ({ ifMatch }));
    const version = async (header?: string) =>
      (await (
        await route(request('GET', { headers: header ? { 'if-match': header } : {} }), context())
      ).json()) as {
        ifMatch: number | null;
      };
    expect((await version('"7"')).ifMatch).toBe(7);
    expect((await version('W/"12"')).ifMatch).toBe(12);
    expect((await version()).ifMatch).toBeNull();
    expect(
      (await route(request('GET', { headers: { 'if-match': 'abc' } }), context())).status,
    ).toBe(412);
    expect(requireVersion(3, null)).toBe(3);
    expect(requireVersion(undefined, 4)).toBe(4);
    expect(() => requireVersion(3, 4)).toThrow();
    expect(() => requireVersion(undefined, null)).toThrow();
  });

  it('Fehler aus dem Handler: AppError mit Status, alles andere als 500 ohne Einzelheiten', async () => {
    const notFound = await withApi({ permission: null }, async () => {
      throw new NotFoundError('prefix');
    })(request('GET'), context());
    expect(notFound.status).toBe(404);
    const conflict = await withApi({ permission: null }, async () => {
      throw new ConflictError('gateway_protected');
    })(request('GET'), context());
    expect((await conflict.json()).code).toBe('gateway_protected');

    const crash = await withApi({ permission: null }, async () => {
      throw new Error('SELECT * FROM users WHERE password = geheim');
    })(request('GET'), context());
    expect(crash.status).toBe(500);
    const text = await crash.text();
    expect(text).toContain('"code":"internal"');
    expect(text).not.toContain('geheim');
    expect(text).not.toContain('SELECT');
  });

  it('übernimmt eine gültige Request-ID', async () => {
    const route = withApi({ permission: null }, async ({ requestId }) => ({ requestId }));
    const response = await route(
      request('GET', { headers: { 'x-request-id': 'req-12345678' } }),
      context(),
    );
    expect(response.headers.get('x-request-id')).toBe('req-12345678');
    expect(await response.json()).toEqual({ requestId: 'req-12345678' });
  });
});

describe('publicApi', () => {
  it('ohne Anmeldung erreichbar, aber mit Herkunftsprüfung und Rate-Limit je Client-IP', async () => {
    const hit = vi.spyOn(rateLimiter, 'hit');
    const route = publicApi(
      { rateLimit: RATE_LIMITS.loginIp, body: z.strictObject({ a: z.number() }) },
      async ({ body }) => body,
    );
    as(null);
    const ok = await route(
      request('POST', { body: { a: 1 }, headers: { 'x-forwarded-for': '203.0.113.9' } }),
      context(),
    );
    expect(ok.status).toBe(200);
    expect(hit).toHaveBeenCalledWith(RATE_LIMITS.loginIp, '203.0.113.9');
    expect(state.actorCalls).toBe(0);

    const foreign = await route(
      request('POST', { body: { a: 1 }, headers: { origin: 'https://evil.example' } }),
      context(),
    );
    expect((await foreign.json()).code).toBe('csrf_failed');
    // Maschinen-Endpunkte schalten die Herkunftsprüfung ausdrücklich ab.
    const machine = publicApi({ csrf: false }, async () => ({ live: true }));
    expect(
      (await machine(new NextRequest(`${ORIGIN}/api/health/live`, { method: 'POST' }), context()))
        .status,
    ).toBe(200);
  });
});

describe('authedAction', () => {
  const handler = vi.fn(async (_ctx: unknown, input: { name: string }) => ({ saved: input.name }));
  const action = authedAction(
    { permission: 'vlan.write', input: z.strictObject({ name: z.string().min(1) }) },
    handler,
  );

  beforeEach(() => {
    handler.mockClear();
  });

  it('liefert immer ein ActionResult und wirft nie', async () => {
    as(staffActor('netadmin'));
    await expect(action({ name: 'x' })).resolves.toEqual({ ok: true, data: { saved: 'x' } });

    as(null);
    expect(await action({ name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'unauthenticated', status: 401 },
    });
    as(staffActor('operator'));
    expect(await action({ name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden', status: 403 },
    });
    as(staffActor('netadmin'));
    expect(await action({ name: '' })).toMatchObject({
      ok: false,
      error: { code: 'validation_failed' },
    });
    expect(await action({ name: 'x', siteId: 5 })).toMatchObject({
      ok: false,
      error: { code: 'validation_failed' },
    });
    expect(await action(undefined)).toMatchObject({
      ok: false,
      error: { code: 'validation_failed' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('API-Tokens haben in Server Actions nichts verloren', async () => {
    as(asApiToken(staffActor('superadmin')));
    expect(await action({ name: 'x' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('jede Action gilt als schreibend: im Wartungsmodus 503 – außer Updater und Freigaben', async () => {
    maintenance = true;
    as(staffActor('netadmin'));
    expect(await action({ name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'maintenance', status: 503 },
    });

    as(staffActor('superadmin'));
    const start = authedAction(
      { permission: 'system.update', input: z.strictObject({}) },
      async () => 'job',
    );
    expect(await start({})).toEqual({ ok: true, data: 'job' });
    const reauth = authedAction(
      { permission: null, input: z.strictObject({}), allowDuringMaintenance: true },
      async () => 'ok',
    );
    expect(await reauth({})).toEqual({ ok: true, data: 'ok' });
  });

  it('fremder Origin ⇒ csrf_failed (zusätzlich zur Prüfung von Next.js)', async () => {
    as(staffActor('netadmin'));
    state.headers = new Headers({ host: 'localhost:3000', origin: 'https://evil.example' });
    expect(await action({ name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'csrf_failed', status: 403 },
    });
    expect(state.actorCalls).toBe(0);
    state.headers = new Headers({ host: 'localhost:3000', origin: ORIGIN });
    expect(await action({ name: 'x' })).toMatchObject({ ok: true });
  });

  it('Zielgruppe, Step-up und unerwartete Fehler', async () => {
    const portalOnly = authedAction(
      { permission: null, audience: 'customer', input: z.strictObject({}) },
      async () => 1,
    );
    as(staffActor('superadmin'));
    expect(await portalOnly({})).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const sensitive = authedAction(
      { permission: 'network.gateways', recentAuthMinutes: 15, input: z.strictObject({}) },
      async () => 1,
    );
    as(staffActor('netadmin', { reauthAt: null }));
    expect(await sensitive({})).toMatchObject({ ok: false, error: { code: 'reauth_required' } });

    const crash = authedAction({ permission: null, input: z.strictObject({}) }, async () => {
      throw new Error('geheim');
    });
    const result = await crash({});
    expect(result).toMatchObject({ ok: false, error: { code: 'internal', status: 500 } });
    expect(JSON.stringify(result)).not.toContain('geheim');
  });
});

describe('publicAction', () => {
  it('ohne Anmeldung, mit Rate-Limit je Client-IP und Eingabeprüfung', async () => {
    as(null);
    state.headers = new Headers({ host: 'localhost:3000', 'x-forwarded-for': '203.0.113.9' });
    const hit = vi.spyOn(rateLimiter, 'hit');
    const action = publicAction(
      { input: z.strictObject({ email: z.email() }), rateLimit: RATE_LIMITS.resetIp },
      async ({ meta }, input) => ({
        ip: meta.ip,
        email: input.email,
      }),
    );
    expect(await action({ email: 'a@example.test' })).toEqual({
      ok: true,
      data: { ip: '203.0.113.9', email: 'a@example.test' },
    });
    expect(hit).toHaveBeenCalledWith(RATE_LIMITS.resetIp, '203.0.113.9');
    expect(await action({ email: 'kein-mail' })).toMatchObject({
      ok: false,
      error: { code: 'validation_failed' },
    });

    hit.mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterSeconds: 60 });
    expect(await action({ email: 'a@example.test' })).toMatchObject({
      ok: false,
      error: { code: 'rate_limited', status: 429, details: { retryAfterSeconds: 60 } },
    });
  });
});

describe('Kennzeichen der Wrapper', () => {
  it('jedes Ergebnis trägt Art und Vorprüfungen', () => {
    const api = withApi(
      {
        permission: ['a', 'b'] as never,
        audience: 'staff',
        allowToken: false,
        recentAuthMinutes: 5,
      },
      async () => 1,
    );
    expect(wrapperKind(api)).toBe('api');
    expect(wrapperMeta(api)).toEqual({
      kind: 'api',
      permission: ['a', 'b'],
      audience: 'staff',
      allowToken: false,
      recentAuthMinutes: 5,
      stub: false,
    });
    expect(wrapperKind(publicApi({}, async () => 1))).toBe('public-api');
    expect(
      wrapperKind(authedAction({ permission: null, input: z.object({}) }, async () => 1)),
    ).toBe('action');
    expect(wrapperKind(publicAction({ input: z.object({}) }, async () => 1))).toBe('public-action');
    expect(Object.isFrozen(wrapperMeta(api))).toBe(true);
  });
});
