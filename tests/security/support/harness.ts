/**
 * Geschirr der Sicherheits-Suite (AP-17, Plan B §4.2): echte Benutzer, echte Rollen aus
 * `role_assignments`, echte Sessions und API-Tokens – die Requests laufen durch dieselben
 * Wrapper (`withApi`, `authedAction`) wie im Betrieb. Ersetzt wird nur `next/headers`
 * (Cookies und Header des „aktuellen Requests“).
 *
 * In jeder Testdatei:
 *
 *   vi.mock('next/headers', async () =>
 *     (await import('../integration/auth/support')).nextHeadersMock(),
 *   );
 */
import path from 'node:path';
import { NextRequest } from 'next/server';
import { sessionCookieName, sessionService } from '@/server/auth/session-service';
import { API_ROUTES, type ApiRouteDef, type HttpMethod } from '@/server/contracts/api-routes';
import type { Role } from '@/server/contracts/enums';
import type { ActionResult } from '@/server/contracts/problem';
import type { RouteHandler } from '@/server/http/wrappers';
import { assignRole, createUser } from '@tests/factories';
import { CookieJar, requestScope } from '../../integration/auth/support';

export const ORIGIN = 'http://localhost:3000';
export const FOREIGN_ORIGIN = 'https://angreifer.example';
const API_ROOT = path.resolve(import.meta.dirname, '../../../src/app/api');

// --- Subjekte ---------------------------------------------------------------------------

export interface Subject {
  label: string;
  userId: number;
  email: string;
  type: 'staff' | 'customer';
  customerId: number | null;
  role: Role | null;
  /** Wert des Session-Cookies; `null` = keine Session. */
  sessionToken: string | null;
  sessionId: number | null;
  /** `Authorization: Bearer …` statt Cookie. */
  bearer?: string;
}

export const ANONYMOUS: Subject = {
  label: 'ohne Anmeldung',
  userId: 0,
  email: '',
  type: 'staff',
  customerId: null,
  role: null,
  sessionToken: null,
  sessionId: null,
};

let subjectCounter = 0;

/** Benutzer mit Rolle und aktiver Passwort-Session (wie nach einem Login). */
export async function createSubject(options: {
  label: string;
  role: Role | null;
  customerId?: number;
  siteId?: number;
  displayName?: string;
  email?: string;
}): Promise<Subject> {
  const n = ++subjectCounter;
  const email = options.email ?? `subject${n}@sec.example.test`;
  const user = await createUser({
    email,
    displayName: options.displayName ?? options.label,
    customerId: options.customerId ?? null,
    type: options.customerId ? 'customer' : 'staff',
  });
  if (options.role) {
    await assignRole(
      user.id,
      options.role,
      options.customerId
        ? { customerId: options.customerId }
        : options.siteId
          ? { siteId: options.siteId }
          : {},
    );
  }
  const { token, session } = await sessionService.create({
    userId: user.id,
    authMethod: 'password',
    stage: 'active',
    ip: '203.0.113.20',
    userAgent: 'security-suite',
  });
  return {
    label: options.label,
    userId: user.id,
    email,
    type: options.customerId ? 'customer' : 'staff',
    customerId: options.customerId ?? null,
    role: options.role,
    sessionToken: token,
    sessionId: session.id,
  };
}

/** Weitere Session desselben Benutzers (zweiter Browser). */
export async function newSession(subject: Subject): Promise<Subject> {
  const { token, session } = await sessionService.create({
    userId: subject.userId,
    authMethod: 'password',
    stage: 'active',
    ip: '203.0.113.21',
    userAgent: 'security-suite',
  });
  return { ...subject, sessionToken: token, sessionId: session.id };
}

/** Derselbe Benutzer, aber mit Bearer-Token statt Cookie. */
export const withBearer = (subject: Subject, token: string): Subject => ({
  ...subject,
  label: `${subject.label} (API-Token)`,
  sessionToken: null,
  sessionId: null,
  bearer: token,
});

// --- Requests ---------------------------------------------------------------------------

export interface CallOptions {
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON-Body. */
  body?: unknown;
  /** Multipart-Body (CSV-Upload). */
  form?: FormData;
  headers?: Record<string, string>;
  /** `Origin`-Header; Standard: eigene Herkunft bei schreibenden Requests. `null` = weglassen. */
  origin?: string | null;
}

export interface CallResult {
  status: number;
  /** Rohtext der Antwort (auch CSV). */
  text: string;
  /** Geparstes JSON oder `null`. */
  json: unknown;
  code: string | undefined;
  headers: Headers;
}

interface ResolvedRoute {
  def: ApiRouteDef;
  id: string | null;
}

const routePatterns = API_ROUTES.map((def) => ({
  def,
  pattern: new RegExp(`^${def.path.replace(/[.]/g, '\\.').replaceAll('[id]', '([^/]+)')}$`),
}));

/** Konkreter Pfad (`/v1/addresses/12/history`) → Eintrag der Routentabelle. */
export function resolveRoute(method: HttpMethod, concretePath: string): ResolvedRoute {
  // Feste Segmente haben Vorrang vor `[id]` (z. B. `/v1/addresses/bulk`).
  const exact = routePatterns.find(({ def }) => def.method === method && def.path === concretePath);
  if (exact) return { def: exact.def, id: null };
  for (const { def, pattern } of routePatterns) {
    if (def.method !== method) continue;
    const match = pattern.exec(concretePath);
    if (match) return { def, id: match[1] ?? null };
  }
  throw new Error(`Keine Route für ${method} ${concretePath} in API_ROUTES`);
}

const handlerCache = new Map<string, Promise<Record<string, RouteHandler>>>();

function loadRouteModule(def: ApiRouteDef): Promise<Record<string, RouteHandler>> {
  let cached = handlerCache.get(def.path);
  if (!cached) {
    cached = import(/* @vite-ignore */ path.join(API_ROOT, def.path, 'route.ts')) as Promise<
      Record<string, RouteHandler>
    >;
    handlerCache.set(def.path, cached);
  }
  return cached;
}

let requestCounter = 0;

/** Cookies und Header des „aktuellen Requests“ für `next/headers` setzen. */
export function enterRequest(subject: Subject, headers: Headers): void {
  const jar = new CookieJar();
  if (subject.sessionToken) jar.set(sessionCookieName(), subject.sessionToken);
  requestScope.jar = jar;
  requestScope.headers = headers;
}

/**
 * Ruft den Route Handler zu `method path` so auf, wie Next.js es täte. `path` ist der konkrete
 * Pfad ab `/api` (z. B. `/v1/prefixes/7/children`).
 */
export async function api(
  subject: Subject,
  method: HttpMethod,
  concretePath: string,
  options: CallOptions = {},
): Promise<CallResult> {
  const { def, id } = resolveRoute(method, concretePath);
  const routeModule = await loadRouteModule(def);
  const handler = routeModule[method];
  if (!handler) throw new Error(`${def.path}/route.ts exportiert ${method} nicht`);

  const url = new URL(`${ORIGIN}/api${concretePath}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const headers = new Headers({
    accept: 'application/json',
    host: new URL(ORIGIN).host,
    'user-agent': 'security-suite',
    'x-forwarded-for': '203.0.113.20',
    'x-request-id': `sec-${String(++requestCounter).padStart(8, '0')}`,
    ...options.headers,
  });
  const write = method !== 'GET';
  const origin = options.origin === undefined ? (write ? ORIGIN : null) : options.origin;
  if (origin !== null) headers.set('origin', origin);
  if (subject.bearer) headers.set('authorization', `Bearer ${subject.bearer}`);

  let body: BodyInit | undefined;
  if (method === 'GET') {
    // GET hat keinen Body – Aufrufer dürfen für alle Methoden dieselben Optionen übergeben.
  } else if (options.form) {
    body = options.form;
  } else if (options.body !== undefined) {
    body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    headers.set('content-type', 'application/json');
  }

  enterRequest(subject, headers);
  const request = new NextRequest(url, { method, headers, body });
  const response = await handler(request, {
    params: Promise.resolve(id === null ? {} : { id }),
  });
  const text = await response.text();
  let json: unknown = null;
  if (response.headers.get('content-type')?.includes('json') && text !== '') {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  const code = json && typeof json === 'object' && 'code' in json ? String(json.code) : undefined;
  return { status: response.status, text, json, code, headers: response.headers };
}

// --- Server Actions ---------------------------------------------------------------------

export type AnyAction = (input: unknown) => Promise<ActionResult<unknown>>;

/** Ruft eine Server Action als `subject` auf (Header wie ein Browser-Request der eigenen Seite). */
export async function action(
  subject: Subject,
  fn: AnyAction,
  input: unknown,
  options: { origin?: string | null; headers?: Record<string, string> } = {},
): Promise<ActionResult<unknown>> {
  const headers = new Headers({
    host: new URL(ORIGIN).host,
    'user-agent': 'security-suite',
    'x-forwarded-for': '203.0.113.20',
    'x-request-id': `sec-${String(++requestCounter).padStart(8, '0')}`,
    ...options.headers,
  });
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers.set('origin', origin);
  if (subject.bearer) headers.set('authorization', `Bearer ${subject.bearer}`);
  enterRequest(subject, headers);
  return fn(input);
}

export const actionCode = (result: ActionResult<unknown>): string =>
  result.ok ? 'ok' : result.error.code;
export const actionStatus = (result: ActionResult<unknown>): number =>
  result.ok ? 200 : result.error.status;

// --- Re-Authentifizierung ---------------------------------------------------------------

/** Setzt den Zeitpunkt der letzten Authentifizierung der Session um `minutes` zurück. */
export async function ageReauth(subject: Subject, minutes: number): Promise<void> {
  if (!subject.sessionId) throw new Error('ageReauth: Subjekt ohne Session');
  const { getDb } = await import('@/server/db/client');
  const { sql } = await import('drizzle-orm');
  await getDb().execute(
    sql`UPDATE sessions SET reauth_at = UTC_TIMESTAMP(3) - INTERVAL ${minutes} MINUTE WHERE id = ${subject.sessionId}`,
  );
}

/** Als hätte sich der Benutzer gerade erneut ausgewiesen. */
export async function refreshReauth(subject: Subject): Promise<void> {
  await ageReauth(subject, 0);
}
