/**
 * Route × Rolle (AP-02, Plan B §4.2): Für jeden Endpunkt aus `API_ROUTES` und jede Rolle wird
 * der erwartete Status der Grobprüfung im Wrapper geprüft – 401 ohne Anmeldung, 403 ohne Recht
 * bzw. für die falsche Zielgruppe, sonst erreicht der Request den Handler.
 *
 * Die objektbezogene Prüfung (Scope, Mandant) liegt in den Services und wird dort mit
 * `describeMatrix()` getestet; hier geht es um die Einstiegspunkte. Eine neue Route ohne Eintrag
 * in `API_ROUTES` lässt `tests/unit/api-routes.test.ts` fehlschlagen.
 */
import path from 'node:path';
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActorModuleNs from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import type { Actor } from '@/server/authz/types';
import { API_ROUTES, type ApiRouteDef } from '@/server/contracts/api-routes';
import { type RouteHandler, type WrapperMeta, wrapperMeta } from '@/server/http/wrappers';
import {
  asApiToken,
  createCustomer,
  createSite,
  customerActor,
  staffActor,
} from '@tests/factories';

type ActorModule = typeof ActorModuleNs;

const state = vi.hoisted(() => ({
  actor: null as unknown,
  /** Akteure, deren Konto erzwungenes 2FA erst einrichten muss. */
  mfaSetupPending: new WeakSet<object>(),
}));

vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<ActorModule>()),
  getActor: async () => state.actor,
  isMfaSetupPending: (actor: object) => state.mfaSetupPending.has(actor),
}));
vi.mock('next/headers', async () => (await import('../auth/support')).nextHeadersMock());

const apiRoot = path.resolve(import.meta.dirname, '../../../src/app/api');
const ORIGIN = 'http://localhost:3000';
/** ID, die es nicht gibt: Der Handler soll – wenn er erreicht wird – höchstens 404 liefern. */
const UNKNOWN_ID = '999999';

type Outcome = 'unauthenticated' | 'forbidden' | 'handler' | 'mfa_setup';

interface Subject {
  label: string;
  actor: () => Actor | null;
  token?: boolean;
  /** Konto mit erzwungenem, aber noch nicht eingerichtetem 2FA. */
  mfaSetupPending?: boolean;
}

let siteId: number;
let customerId: number;

beforeAll(async () => {
  siteId = (await createSite()).id;
  customerId = (await createCustomer()).id;
});

const subjects: Subject[] = [
  { label: 'ohne Anmeldung', actor: () => null },
  { label: 'SA Superadmin', actor: () => staffActor('superadmin') },
  { label: 'NA Netzadmin', actor: () => staffActor('netadmin') },
  { label: 'OP Operator', actor: () => staffActor('operator') },
  { label: 'RO Leser (Betreiber)', actor: () => staffActor('readonly') },
  { label: 'KA Kunde-Admin', actor: () => customerActor('customer_admin', customerId) },
  { label: 'KB Kunde-Benutzer', actor: () => customerActor('customer_user', customerId) },
  { label: 'RO Leser (Kunde)', actor: () => customerActor('readonly', customerId) },
  { label: 'NA mit Standort-Scope', actor: () => staffActor('netadmin', { siteId }) },
  { label: 'ohne Rollen', actor: () => ({ ...staffActor('readonly'), grants: [] }) },
  {
    label: '2FA-Einrichtung ausstehend (Superadmin)',
    // So liefert `getActor()` ein solches Konto: angemeldet, ohne Rollen, markiert.
    actor: () => ({ ...staffActor('superadmin'), grants: [] }),
    mfaSetupPending: true,
  },
  {
    label: 'API-Token (Superadmin)',
    actor: () => asApiToken(staffActor('superadmin')),
    token: true,
  },
  {
    label: 'API-Token read-only (Superadmin)',
    actor: () => asApiToken(staffActor('superadmin'), { readOnly: true }),
    token: true,
  },
];

/** Erwartung allein aus der Routentabelle und der Rechte-Matrix. */
function expected(
  route: ApiRouteDef,
  actor: Actor | null,
  meta: WrapperMeta,
  mfaSetupPending = false,
): Outcome {
  if (route.permission === 'public') return 'handler';
  if (!actor) return 'unauthenticated';
  // Kein Endpunkt der REST-API dient der 2FA-Einrichtung – sie läuft über Server Actions.
  if (mfaSetupPending) return 'mfa_setup';
  // Platzhalter aus AP-00 kennen Zielgruppe und Token-Sperre noch nicht (nur das Recht).
  if (!meta.stub) {
    if (route.sessionOnly && actor.authMethod === 'api_token') return 'forbidden';
    if (route.audience === 'staff' && actor.type !== 'staff') return 'forbidden';
  }
  if (route.permission === null) return 'handler';
  const permissions = typeof route.permission === 'string' ? [route.permission] : route.permission;
  return permissions.some((permission) => can(actor, permission)) ? 'handler' : 'forbidden';
}

async function call(route: ApiRouteDef, subject: Subject, handler: RouteHandler) {
  const hasId = route.path.includes('[id]');
  const url = `${ORIGIN}/api${route.path.replaceAll('[id]', UNKNOWN_ID)}`;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (route.method !== 'GET') headers.origin = ORIGIN;
  if (subject.token) headers.authorization = 'Bearer ipam_pat_test_secret';
  const response = await handler(new NextRequest(url, { method: route.method, headers }), {
    params: Promise.resolve(hasId ? { id: UNKNOWN_ID } : {}),
  });
  let body: { code?: string; details?: Record<string, unknown> } = {};
  if (response.headers.get('content-type')?.includes('json')) {
    body = (await response.json().catch(() => ({}))) as typeof body;
  }
  return { status: response.status, body };
}

beforeEach(() => {
  state.actor = null;
});

describe.each(API_ROUTES.map((route) => [`${route.method} /api${route.path}`, route] as const))(
  '%s',
  (_name, route) => {
    let handler: RouteHandler;
    let meta: WrapperMeta;

    beforeAll(async () => {
      const routeModule = (await import(
        /* @vite-ignore */ path.join(apiRoot, route.path, 'route.ts')
      )) as Record<string, RouteHandler>;
      handler = routeModule[route.method]!;
      meta = wrapperMeta(handler)!;
      expect(meta, 'Wrapper-Ergebnis').not.toBeNull();
    });

    it.each(subjects.map((subject) => [subject.label, subject] as const))(
      '%s',
      async (_label, subject) => {
        const actor = subject.actor();
        state.actor = actor;
        if (actor && subject.mfaSetupPending) state.mfaSetupPending.add(actor);
        const outcome = expected(route, actor, meta, subject.mfaSetupPending);
        const { status, body } = await call(route, subject, handler);
        const entrypointDenial = status === 403 && body.details?.check === 'entrypoint';

        switch (outcome) {
          case 'unauthenticated':
            expect(status).toBe(401);
            expect(body.code).toBe('unauthenticated');
            break;
          case 'mfa_setup':
            expect(status).toBe(401);
            expect(body.code).toBe('mfa_required');
            expect(body.details).toMatchObject({ setup: true });
            break;
          case 'forbidden':
            expect(status).toBe(403);
            expect(['forbidden', 'token_scope_insufficient']).toContain(body.code);
            expect(entrypointDenial, 'Ablehnung durch die Grobprüfung').toBe(true);
            break;
          case 'handler':
            // Der Request hat die Vorprüfungen passiert: keine 401, keine Ablehnung der
            // Grobprüfung. Was der Handler antwortet (200, 400, 404, 501 …), ist Sache des Service.
            expect(status).not.toBe(401);
            expect(entrypointDenial, `unerwartete Ablehnung: ${JSON.stringify(body)}`).toBe(false);
            break;
        }
      },
    );
  },
);

describe('Routentabelle und Matrix zusammen', () => {
  it('kein Endpunkt ohne Anmeldung außer den ausdrücklich öffentlichen', () => {
    const open = API_ROUTES.filter((route) => route.permission === 'public').map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(open.sort()).toEqual(
      [
        'GET /health/live',
        'GET /health/ready',
        'POST /auth/logout',
        'GET /auth/entra/start',
        'GET /auth/entra/callback',
        'GET /dev/login',
      ].sort(),
    );
  });

  it('Kundenrollen erreichen keinen Endpunkt der Zielgruppe „staff“', () => {
    const kunden = [
      customerActor('customer_admin', 1),
      customerActor('customer_user', 1),
      customerActor('readonly', 1),
    ];
    for (const route of API_ROUTES.filter((r) => r.audience === 'staff')) {
      for (const actor of kunden) {
        const fake: WrapperMeta = {
          kind: 'api',
          permission: null,
          audience: 'staff',
          allowToken: true,
          recentAuthMinutes: null,
          stub: false,
        };
        expect(expected(route, actor, fake), `${route.method} ${route.path}`).toBe('forbidden');
      }
    }
  });

  it('Updater, Benutzerverwaltung und Einstellungen sind per API-Token nie erreichbar', () => {
    const token = asApiToken(staffActor('superadmin'));
    for (const route of API_ROUTES) {
      if (route.permission === 'public' || route.permission === null) continue;
      const permissions =
        typeof route.permission === 'string' ? [route.permission] : route.permission;
      const sensitive = permissions.every((p) =>
        ['system.update', 'system.settings', 'user.manage', 'customer_user.manage'].includes(p),
      );
      if (sensitive) {
        expect(
          permissions.some((p) => can(token, p)),
          `${route.method} ${route.path}`,
        ).toBe(false);
      }
    }
  });
});
