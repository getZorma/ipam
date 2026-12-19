/**
 * Das eine Wrapper-Paar für alle Einstiegspunkte (Gesamtplan §3, Plan A §2.4, Plan B §1.5):
 *
 *   withApi(options, handler)       Route Handler unter `src/app/api/**`
 *   authedAction(options, handler)  Server Actions (`'use server'`)
 *   publicApi / publicAction        die wenigen Endpunkte ohne Anmeldung (Login, Health, Callback)
 *
 * Ablauf: Request-ID → Authentifizierung (B) → Zielgruppe → CSRF (nur Cookie-Auth, nicht-GET)
 * → Wartungsmodus (schreibend) → Rate-Limit → Recht (Grobprüfung, A) → Eingabevalidierung (Zod)
 * → Re-Auth → Handler → Antwort bzw. problem+json.
 *
 * Die Wrapper prüfen ein Recht nur grob („liegt es in irgendeinem Scope vor?“). Die
 * objektbezogene Prüfung und die Sichtbarkeit setzt der Service am geladenen Objekt durch –
 * IDs und Mandant aus dem Client werden nie übernommen.
 *
 * Regel (statischer Test in AP-02): Jede `route.ts` und jede `'use server'`-Datei exportiert
 * ausschließlich Wrapper-Ergebnisse (erkennbar an {@link WRAPPER_BRAND}) – Ausnahme:
 * Route-Segment-Konfiguration wie `dynamic`, `runtime`, `maxDuration`.
 *
 * Grundfassung aus AP-00; Besitzer AP-02 (Rechte/Sichtbarkeit) und AP-B1 (Session, CSRF, Limits).
 */
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import type { NextRequest } from 'next/server';
import type { z } from 'zod';
import { requireRecentAuth } from '../auth/context';
import { assertSameOrigin } from '../auth/csrf';
import { assertAudience, getActor } from '../authz/actor';
import { can } from '../authz/can';
import type { Permission } from '../authz/permissions';
import type { Actor } from '../authz/types';
import type { RateLimitRule, RequestMeta } from '../contracts/auth';
import type { ActionResult } from '../contracts/problem';
import {
  ForbiddenError,
  PreconditionFailedError,
  UnauthenticatedError,
  ValidationError,
} from '../errors';
import { assertWritable, enforceRateLimit } from './guards';
import { parseOrThrow, problemResponse, toProblem } from './problem';
import { REQUEST_ID_HEADER, getRequestMeta, requestMetaFromHeaders } from './request-meta';

export const WRAPPER_BRAND: unique symbol = Symbol.for('zorma-ipam.wrapper');
export type WrapperKind = 'api' | 'public-api' | 'action' | 'public-action';

function brand<F extends object>(fn: F, kind: WrapperKind): F {
  Object.defineProperty(fn, WRAPPER_BRAND, { value: kind, enumerable: false });
  return fn;
}

/** Ist `value` das Ergebnis eines Wrappers? (für den statischen Test) */
export function wrapperKind(value: unknown): WrapperKind | null {
  if (typeof value !== 'function') return null;
  return (value as { [WRAPPER_BRAND]?: WrapperKind })[WRAPPER_BRAND] ?? null;
}

/** Ein Recht, mehrere Rechte (eines genügt) oder `null` = nur angemeldet. */
export type PermissionSpec = Permission | readonly Permission[] | null;

/** Schema oder Funktion, die das Schema der Zielgruppe wählt (z. B. `addressSchemasFor`). */
export type SchemaFor<T> = z.ZodType<T> | ((actor: Actor) => z.ZodType<T>);

function checkPermission(actor: Actor, permission: PermissionSpec): void {
  if (permission === null) return;
  const list = typeof permission === 'string' ? [permission] : permission;
  if (!list.some((p) => can(actor, p))) {
    throw new ForbiddenError({ details: { permission: list.join('|') } });
  }
}

const resolveSchema = <T>(schema: SchemaFor<T>, actor: Actor): z.ZodType<T> =>
  typeof schema === 'function' ? schema(actor) : schema;

// --- Route Handler ----------------------------------------------------------------------

type RouteParams = Record<string, string | string[] | undefined>;

export type RouteHandler = (
  request: NextRequest,
  context: { params: Promise<RouteParams> },
) => Promise<Response>;

interface CommonOptions {
  /** Nur diese Zielgruppe zulassen (sonst 403). Standard: beide. */
  audience?: 'staff' | 'customer';
  /** Step-up: letzte Authentifizierung höchstens so viele Minuten alt. */
  recentAuthMinutes?: number;
  /** Zusätzliches Rate-Limit; Schlüssel = Benutzer-ID. */
  rateLimit?: RateLimitRule;
}

export interface ApiOptions<P, Q, B> extends CommonOptions {
  permission: PermissionSpec;
  /** Pfad-Parameter (`[id]` → `idParamsSchema`). */
  params?: z.ZodType<P>;
  /** Query-String (Werte kommen als Strings – Schemata mit `z.coerce`). */
  query?: z.ZodType<Q>;
  /** JSON-Body. Ohne Angabe wird der Body nicht gelesen (Uploads: `ctx.request.formData()`). */
  body?: SchemaFor<B>;
  /** `false`: nicht per API-Token aufrufbar (nur Session). Standard: `true`. */
  allowToken?: boolean;
}

export interface ApiContext<P, Q, B> {
  actor: Actor;
  params: P;
  query: Q;
  body: B;
  request: NextRequest;
  requestId: string;
  /** Version aus dem Header `If-Match: "<n>"`; `null`, wenn nicht gesendet. */
  ifMatch: number | null;
}

/** Ergebnis: `Response` wird durchgereicht, `undefined` ⇒ 204, alles andere ⇒ 200 mit JSON. */
export type ApiHandler<P, Q, B> = (ctx: ApiContext<P, Q, B>) => Promise<unknown>;

function parseIfMatch(request: Request): number | null {
  const header = request.headers.get('if-match');
  if (!header) return null;
  const match = /^(?:W\/)?"?(\d+)"?$/.exec(header.trim());
  if (!match) throw new PreconditionFailedError({ detail: 'If-Match erwartet die Versionsnummer' });
  return Number(match[1]);
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError([{ path: '', code: 'invalid_json', message: 'invalid_json' }]);
  }
}

function toResponse(result: unknown, requestId: string): Response {
  if (result instanceof Response) {
    if (!result.headers.has(REQUEST_ID_HEADER)) {
      try {
        result.headers.set(REQUEST_ID_HEADER, requestId);
      } catch {
        // unveränderliche Header (z. B. Redirect) – ohne Request-ID weiterreichen
      }
    }
    return result;
  }
  const headers = { [REQUEST_ID_HEADER]: requestId, 'cache-control': 'no-store' };
  if (result === undefined) return new Response(null, { status: 204, headers });
  return Response.json(result, { status: 200, headers });
}

export function withApi<P = unknown, Q = unknown, B = unknown>(
  options: ApiOptions<P, Q, B>,
  handler: ApiHandler<P, Q, B>,
): RouteHandler {
  return brand(async (request, context) => {
    const meta = requestMetaFromHeaders(request.headers);
    try {
      const actor = await getActor();
      if (!actor) throw new UnauthenticatedError();
      if (actor.authMethod === 'api_token' && options.allowToken === false) {
        throw new ForbiddenError({ code: 'token_scope_insufficient' });
      }
      assertAudience(actor, options.audience);
      const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
      if (actor.authMethod !== 'api_token') assertSameOrigin(request);
      if (isWrite) await assertWritable();
      if (options.rateLimit) await enforceRateLimit(options.rateLimit, String(actor.userId));
      checkPermission(actor, options.permission);

      const params = options.params
        ? parseOrThrow(options.params, await context.params)
        : (undefined as P);
      const query = options.query
        ? parseOrThrow(options.query, Object.fromEntries(request.nextUrl.searchParams))
        : (undefined as Q);
      const body = options.body
        ? parseOrThrow(resolveSchema(options.body, actor), await readJson(request))
        : (undefined as B);
      if (options.recentAuthMinutes !== undefined) {
        requireRecentAuth(actor, options.recentAuthMinutes);
      }

      const result = await handler({
        actor,
        params,
        query,
        body,
        request,
        requestId: meta.requestId,
        ifMatch: parseIfMatch(request),
      });
      return toResponse(result, meta.requestId);
    } catch (error) {
      unstable_rethrow(error);
      return problemResponse(error, meta.requestId);
    }
  }, 'api');
}

export interface PublicApiOptions<P, Q, B> {
  params?: z.ZodType<P>;
  query?: z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** Rate-Limit; Schlüssel = Client-IP. */
  rateLimit?: RateLimitRule;
  /** Origin-Prüfung für nicht-GET (Standard: an). Aus nur für Maschinen-Endpunkte. */
  csrf?: boolean;
}

export interface PublicApiContext<P, Q, B> {
  params: P;
  query: Q;
  body: B;
  request: NextRequest;
  meta: RequestMeta;
}

/**
 * Route Handler OHNE Anmeldung. Nur für die Ausnahmeliste aus Plan B §1.5:
 * Login/Logout, OIDC-Start/-Callback, Passwort vergessen/zurücksetzen, Einladung, Health.
 */
export function publicApi<P = unknown, Q = unknown, B = unknown>(
  options: PublicApiOptions<P, Q, B>,
  handler: (ctx: PublicApiContext<P, Q, B>) => Promise<unknown>,
): RouteHandler {
  return brand(async (request, context) => {
    const meta = requestMetaFromHeaders(request.headers);
    try {
      if (options.csrf !== false) assertSameOrigin(request);
      if (options.rateLimit) await enforceRateLimit(options.rateLimit, meta.ip ?? 'unknown');
      const params = options.params
        ? parseOrThrow(options.params, await context.params)
        : (undefined as P);
      const query = options.query
        ? parseOrThrow(options.query, Object.fromEntries(request.nextUrl.searchParams))
        : (undefined as Q);
      const body = options.body
        ? parseOrThrow(options.body, await readJson(request))
        : (undefined as B);
      return toResponse(await handler({ params, query, body, request, meta }), meta.requestId);
    } catch (error) {
      unstable_rethrow(error);
      return problemResponse(error, meta.requestId);
    }
  }, 'public-api');
}

// --- Server Actions ---------------------------------------------------------------------

export interface ActionOptions<I> extends CommonOptions {
  permission: PermissionSpec;
  /** Eingabeschema (strikt). Aufruf mit einem einfachen Objekt, nicht mit `FormData`. */
  input: SchemaFor<I>;
}

export interface ActionContext {
  actor: Actor;
  requestId: string;
  meta: RequestMeta;
}

/**
 * Server Actions liefern immer ein `ActionResult` und werfen nie (Fehler würden in Produktion
 * maskiert). `redirect()`/`notFound()` im Handler funktionieren wie gewohnt.
 */
export type ServerAction<R> = (input: unknown) => Promise<ActionResult<R>>;

export function authedAction<I, R>(
  options: ActionOptions<I>,
  handler: (ctx: ActionContext, input: I) => Promise<R>,
): ServerAction<R> {
  return brand(async (rawInput: unknown): Promise<ActionResult<R>> => {
    const meta = await getRequestMeta();
    try {
      const actor = await getActor();
      if (!actor) throw new UnauthenticatedError();
      // Server Actions sind Browser-Endpunkte; API-Tokens haben hier nichts verloren.
      if (actor.authMethod === 'api_token') throw new ForbiddenError();
      assertAudience(actor, options.audience);
      await assertWritable();
      if (options.rateLimit) await enforceRateLimit(options.rateLimit, String(actor.userId));
      checkPermission(actor, options.permission);
      const input = parseOrThrow(resolveSchema(options.input, actor), rawInput);
      if (options.recentAuthMinutes !== undefined) {
        requireRecentAuth(actor, options.recentAuthMinutes);
      }
      return { ok: true, data: await handler({ actor, requestId: meta.requestId, meta }, input) };
    } catch (error) {
      unstable_rethrow(error);
      return { ok: false, error: toProblem(error, meta.requestId) };
    }
  }, 'action');
}

/** Server Action OHNE Anmeldung (Login, Passwort vergessen, Einladung annehmen). */
export function publicAction<I, R>(
  options: { input: z.ZodType<I>; rateLimit?: RateLimitRule },
  handler: (ctx: { meta: RequestMeta }, input: I) => Promise<R>,
): ServerAction<R> {
  return brand(async (rawInput: unknown): Promise<ActionResult<R>> => {
    const meta = await getRequestMeta();
    try {
      if (options.rateLimit) await enforceRateLimit(options.rateLimit, meta.ip ?? 'unknown');
      const input = parseOrThrow(options.input, rawInput);
      return { ok: true, data: await handler({ meta }, input) };
    } catch (error) {
      unstable_rethrow(error);
      return { ok: false, error: toProblem(error, meta.requestId) };
    }
  }, 'public-action');
}

// --- Antwort-Helfer ---------------------------------------------------------------------

/** 201 Created mit optionalem `Location`-Header. */
export function created(data: unknown, location?: string): Response {
  return Response.json(data, {
    status: 201,
    headers: location ? { location, 'cache-control': 'no-store' } : { 'cache-control': 'no-store' },
  });
}

/** Version für versionierte Schreibzugriffe: Body-Feld `version` oder Header `If-Match`. */
export function requireVersion(bodyVersion: number | undefined, ifMatch: number | null): number {
  const version = bodyVersion ?? ifMatch;
  if (version == null) {
    throw new ValidationError([
      { path: 'version', code: 'precondition_required', message: 'version oder If-Match fehlt' },
    ]);
  }
  if (bodyVersion != null && ifMatch != null && bodyVersion !== ifMatch) {
    throw new PreconditionFailedError();
  }
  return version;
}
