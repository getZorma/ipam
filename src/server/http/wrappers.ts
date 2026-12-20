/**
 * Das eine Wrapper-Paar für alle Einstiegspunkte (Gesamtplan §3, Plan A §2.4, Plan B §1.5):
 *
 *   withApi(options, handler)       Route Handler unter `src/app/api/**`
 *   authedAction(options, handler)  Server Actions (`'use server'`)
 *   publicApi / publicAction        die wenigen Endpunkte ohne Anmeldung (Login, Health, Callback)
 *
 * Ablauf: Request-ID → Authentifizierung (B) → CSRF (Herkunft; nur Cookie-Auth, nicht-GET) →
 * erzwungenes 2FA eingerichtet? → Zielgruppe → Recht (Grobprüfung, A) → Wartungsmodus
 * (schreibend) → Rate-Limit →
 * Eingabevalidierung (Zod) → Re-Auth → Handler → Antwort bzw. problem+json.
 *
 * Wer nicht darf, erhält immer 401/403 – unabhängig von Wartungsmodus, Rate-Limit oder
 * Eingabefehlern (keine Rückschlüsse auf Endpunkte, für die das Recht fehlt).
 *
 * Die Wrapper prüfen ein Recht nur grob („liegt es in irgendeinem Scope vor?“). Die
 * objektbezogene Prüfung und die Sichtbarkeit setzt der Service am geladenen Objekt durch –
 * IDs und Mandant aus dem Client werden nie übernommen.
 *
 * Regel (statischer Test in AP-02): Jede `route.ts` und jede `'use server'`-Datei exportiert
 * ausschließlich Wrapper-Ergebnisse (erkennbar an {@link WRAPPER_BRAND}) – Ausnahme:
 * Route-Segment-Konfiguration wie `dynamic`, `runtime`, `maxDuration`.
 *
 * Besitzer: AP-02 (Rechte/Sichtbarkeit) und AP-B1 (Session, CSRF, Limits).
 */
import 'server-only';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import type { NextRequest } from 'next/server';
import type { z } from 'zod';
import { requireRecentAuth } from '../auth/context';
import { assertActionOrigin, assertSameOrigin } from '../auth/csrf';
import { assertAudience, getActor, isMfaSetupPending } from '../authz/actor';
import { can } from '../authz/can';
import type { Permission } from '../authz/permissions';
import type { Actor } from '../authz/types';
import type { RateLimitRule, RequestMeta } from '../contracts/auth';
import type { ActionResult } from '../contracts/problem';
import {
  ForbiddenError,
  MfaRequiredError,
  PayloadTooLargeError,
  PreconditionFailedError,
  PreconditionRequiredError,
  UnauthenticatedError,
  ValidationError,
} from '../errors';
import { assertWritable, enforceRateLimit } from './guards';
import { parseOrThrow, problemResponse, toProblem } from './problem';
import { REQUEST_ID_HEADER, requestMetaFromHeaders } from './request-meta';

export const WRAPPER_BRAND: unique symbol = Symbol.for('zorma-ipam.wrapper');
const WRAPPER_META: unique symbol = Symbol.for('zorma-ipam.wrapper.meta');
const WRAPPER_SCHEMAS: unique symbol = Symbol.for('zorma-ipam.wrapper.schemas');
export type WrapperKind = 'api' | 'public-api' | 'action' | 'public-action';

/** Ein Recht, mehrere Rechte (eines genügt) oder `null` = nur angemeldet. */
export type PermissionSpec = Permission | readonly Permission[] | null;

/**
 * Was ein Wrapper-Ergebnis über sich preisgibt – Grundlage der Tests „Route × Rolle“ und des
 * Abgleichs mit `API_ROUTES`. Enthält nur die Vorprüfungen, nie den Handler.
 */
export interface WrapperMeta {
  kind: WrapperKind;
  /** `null` = nur angemeldet; bei `public-*` immer `null`. */
  permission: PermissionSpec;
  audience: 'staff' | 'customer' | null;
  /** Per API-Token aufrufbar (nur `api`). */
  allowToken: boolean;
  recentAuthMinutes: number | null;
  /** Platzhalter aus AP-00 (`notImplementedRoute`). */
  stub: boolean;
}

/**
 * Eingabeschemata eines Route Handlers – Grundlage der OpenAPI-Erzeugung (`src/server/openapi`).
 * `body` kann je Zielgruppe verschieden sein ({@link SchemaFor}).
 */
export interface WrapperSchemas {
  params: z.ZodType | null;
  query: z.ZodType | null;
  body: SchemaFor<unknown> | null;
}

function brand<F extends object>(fn: F, meta: WrapperMeta, schemas?: WrapperSchemas): F {
  Object.defineProperty(fn, WRAPPER_BRAND, { value: meta.kind, enumerable: false });
  Object.defineProperty(fn, WRAPPER_META, { value: Object.freeze(meta), enumerable: false });
  if (schemas) {
    Object.defineProperty(fn, WRAPPER_SCHEMAS, {
      value: Object.freeze(schemas),
      enumerable: false,
    });
  }
  return fn;
}

/** Ist `value` das Ergebnis eines Wrappers? (für den statischen Test) */
export function wrapperKind(value: unknown): WrapperKind | null {
  if (typeof value !== 'function') return null;
  return (value as { [WRAPPER_BRAND]?: WrapperKind })[WRAPPER_BRAND] ?? null;
}

/** Vorprüfungen eines Wrapper-Ergebnisses oder `null`, wenn `value` keines ist. */
export function wrapperMeta(value: unknown): WrapperMeta | null {
  if (typeof value !== 'function') return null;
  return (value as { [WRAPPER_META]?: WrapperMeta })[WRAPPER_META] ?? null;
}

/** Eingabeschemata eines `withApi`-/`publicApi`-Ergebnisses oder `null`, wenn `value` keines ist. */
export function wrapperSchemas(value: unknown): WrapperSchemas | null {
  if (typeof value !== 'function') return null;
  return (value as { [WRAPPER_SCHEMAS]?: WrapperSchemas })[WRAPPER_SCHEMAS] ?? null;
}

/** Schema oder Funktion, die das Schema der Zielgruppe wählt (z. B. `addressSchemasFor`). */
export type SchemaFor<T> = z.ZodType<T> | ((actor: Actor) => z.ZodType<T>);

const permissionList = (permission: PermissionSpec): readonly Permission[] =>
  permission === null ? [] : typeof permission === 'string' ? [permission] : permission;

/**
 * Grobprüfung: Liegt das Recht in irgendeinem Scope vor? `details.check = 'entrypoint'`
 * unterscheidet diese Ablehnung von der objektbezogenen Prüfung im Service.
 */
function checkPermission(actor: Actor, permission: PermissionSpec): void {
  if (permission === null) return;
  const list = permissionList(permission);
  // Eine leere Liste ist ein Programmierfehler – dann gilt: niemand.
  if (!list.some((p) => can(actor, p))) {
    throw new ForbiddenError({ details: { permission: list.join('|'), check: 'entrypoint' } });
  }
}

/**
 * Endpunkte des Web-Updaters (einziges Recht: `system.update`) bleiben im Wartungsmodus
 * bedienbar – sonst ließe sich ein hängendes Update nicht per Rollback beenden (B §3.7).
 */
function isMaintenanceExempt(
  actor: Actor,
  options: CommonOptions & { permission: PermissionSpec },
) {
  if (options.allowDuringMaintenance === true) return true;
  const list = permissionList(options.permission);
  return list.length > 0 && list.every((p) => p === 'system.update') && can(actor, 'system.update');
}

/**
 * Erzwungenes 2FA ohne Einrichtung: Die Session ist auf die Einrichtung beschränkt
 * (`allowDuringMfaSetup`). Abmelden läuft über `publicApi` und bleibt möglich.
 */
function assertMfaSetupDone(actor: Actor, options: CommonOptions): void {
  if (isMfaSetupPending(actor) && options.allowDuringMfaSetup !== true) {
    throw new MfaRequiredError({ details: { setup: true, check: 'entrypoint' } });
  }
}

function assertAudienceOf(actor: Actor, audience: 'staff' | 'customer' | undefined): void {
  try {
    assertAudience(actor, audience);
  } catch (error) {
    if (error instanceof ForbiddenError) {
      throw new ForbiddenError({ details: { audience, check: 'entrypoint' } });
    }
    throw error;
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
  /**
   * Auch im Wartungsmodus ausführbar. Nur für Vorgänge, die keine Fachdaten ändern und zum
   * Bedienen des Updaters nötig sind (z. B. Re-Authentifizierung). Endpunkte mit dem Recht
   * `system.update` sind automatisch ausgenommen.
   */
  allowDuringMaintenance?: boolean;
  /**
   * Auch für Konten ausführbar, die erzwungenes 2FA erst einrichten müssen. Nur für die
   * Einrichtung selbst (TOTP beginnen/bestätigen) – alles andere antwortet solchen Konten mit
   * 401 `mfa_required`.
   */
  allowDuringMfaSetup?: boolean;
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
  /** Obergrenze des JSON-Bodys in Bytes (Standard 1 MiB) ⇒ 413 `payload_too_large`. */
  maxBodyBytes?: number;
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

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Ergebnis der Herkunftsprüfung als Wert: `null` = in Ordnung. */
function originFailure(request: Request): ForbiddenError | null {
  try {
    assertSameOrigin(request);
    return null;
  } catch (error) {
    if (error instanceof ForbiddenError) return error;
    throw error;
  }
}

function parseIfMatch(request: Request): number | null {
  const header = request.headers.get('if-match');
  if (!header) return null;
  const match = /^(?:W\/)?"?(\d+)"?$/.exec(header.trim());
  if (!match) throw new PreconditionFailedError({ detail: 'If-Match erwartet die Versionsnummer' });
  return Number(match[1]);
}

/** Standard-Obergrenze für JSON-Bodys; Uploads lesen ihren Body selbst (`request.formData()`). */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

async function readJson(request: Request, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<unknown> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new PayloadTooLargeError();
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
  /** Nur für `notImplementedRoute()`: kennzeichnet den Platzhalter in {@link WrapperMeta}. */
  internal: { stub?: boolean } = {},
): RouteHandler {
  return brand(
    async (request, context) => {
      const meta = requestMetaFromHeaders(request.headers);
      try {
        // Herkunftsprüfung für Cookie-Authentifizierung. API-Tokens sind CSRF-frei (der
        // Browser schickt das Token nie von selbst mit). Ein Request fremder Herkunft erhält
        // immer `csrf_failed` – auch ohne Session; er erfährt nicht, ob eine besteht.
        const csrfFailure = originFailure(request);
        const actor = await getActor();
        if (csrfFailure && actor?.authMethod !== 'api_token') throw csrfFailure;
        if (!actor) throw new UnauthenticatedError();
        if (actor.authMethod === 'api_token' && options.allowToken === false) {
          throw new ForbiddenError({
            code: 'token_scope_insufficient',
            details: { check: 'entrypoint' },
          });
        }
        assertMfaSetupDone(actor, options);
        assertAudienceOf(actor, options.audience);
        checkPermission(actor, options.permission);
        const isWrite = !SAFE_METHODS.has(request.method);
        if (isWrite) await assertWritable({ exempt: isMaintenanceExempt(actor, options) });
        if (options.rateLimit) await enforceRateLimit(options.rateLimit, String(actor.userId));

        const params = options.params
          ? parseOrThrow(options.params, await context.params)
          : (undefined as P);
        const query = options.query
          ? parseOrThrow(options.query, Object.fromEntries(request.nextUrl.searchParams))
          : (undefined as Q);
        const body = options.body
          ? parseOrThrow(
              resolveSchema(options.body, actor),
              await readJson(request, options.maxBodyBytes),
            )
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
    },
    {
      kind: 'api',
      permission: options.permission,
      audience: options.audience ?? null,
      allowToken: options.allowToken !== false,
      recentAuthMinutes: options.recentAuthMinutes ?? null,
      stub: internal.stub === true,
    },
    {
      params: options.params ?? null,
      query: options.query ?? null,
      body: (options.body as SchemaFor<unknown> | undefined) ?? null,
    },
  );
}

export interface PublicApiOptions<P, Q, B> {
  params?: z.ZodType<P>;
  query?: z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** Rate-Limit; Schlüssel = Client-IP. */
  rateLimit?: RateLimitRule;
  /** Origin-Prüfung für nicht-GET (Standard: an). Aus nur für Maschinen-Endpunkte. */
  csrf?: boolean;
  /** Obergrenze des JSON-Bodys in Bytes (Standard 1 MiB). */
  maxBodyBytes?: number;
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
  /** Nur für `notImplementedPublicRoute()`. */
  internal: { stub?: boolean } = {},
): RouteHandler {
  return brand(
    async (request, context) => {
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
          ? parseOrThrow(options.body, await readJson(request, options.maxBodyBytes))
          : (undefined as B);
        return toResponse(await handler({ params, query, body, request, meta }), meta.requestId);
      } catch (error) {
        unstable_rethrow(error);
        return problemResponse(error, meta.requestId);
      }
    },
    {
      kind: 'public-api',
      permission: null,
      audience: null,
      allowToken: false,
      recentAuthMinutes: null,
      stub: internal.stub === true,
    },
    { params: options.params ?? null, query: options.query ?? null, body: options.body ?? null },
  );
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

/**
 * Request-Metadaten einer Server Action samt Herkunftsprüfung. Next.js vergleicht `Origin` und
 * Host selbst (`serverActions.allowedOrigins`); diese zweite Prüfung gegen `BASE_URL` greift
 * auch dann, wenn die Next-Konfiguration einmal abweicht.
 */
async function actionMeta(): Promise<RequestMeta> {
  const headerList = await headers();
  assertActionOrigin(headerList);
  return requestMetaFromHeaders(headerList);
}

export function authedAction<I, R>(
  options: ActionOptions<I>,
  handler: (ctx: ActionContext, input: I) => Promise<R>,
): ServerAction<R> {
  return brand(
    async (rawInput: unknown): Promise<ActionResult<R>> => {
      let meta: RequestMeta | undefined;
      try {
        meta = await actionMeta();
        const actor = await getActor();
        if (!actor) throw new UnauthenticatedError();
        // Server Actions sind Browser-Endpunkte; API-Tokens haben hier nichts verloren.
        if (actor.authMethod === 'api_token') {
          throw new ForbiddenError({ details: { check: 'entrypoint' } });
        }
        assertMfaSetupDone(actor, options);
        assertAudienceOf(actor, options.audience);
        checkPermission(actor, options.permission);
        await assertWritable({ exempt: isMaintenanceExempt(actor, options) });
        if (options.rateLimit) await enforceRateLimit(options.rateLimit, String(actor.userId));
        const input = parseOrThrow(resolveSchema(options.input, actor), rawInput);
        if (options.recentAuthMinutes !== undefined) {
          requireRecentAuth(actor, options.recentAuthMinutes);
        }
        return { ok: true, data: await handler({ actor, requestId: meta.requestId, meta }, input) };
      } catch (error) {
        unstable_rethrow(error);
        return { ok: false, error: toProblem(error, meta?.requestId) };
      }
    },
    {
      kind: 'action',
      permission: options.permission,
      audience: options.audience ?? null,
      allowToken: false,
      recentAuthMinutes: options.recentAuthMinutes ?? null,
      stub: false,
    },
  );
}

/** Server Action OHNE Anmeldung (Login, Passwort vergessen, Einladung annehmen). */
export function publicAction<I, R>(
  options: { input: z.ZodType<I>; rateLimit?: RateLimitRule },
  handler: (ctx: { meta: RequestMeta }, input: I) => Promise<R>,
): ServerAction<R> {
  return brand(
    async (rawInput: unknown): Promise<ActionResult<R>> => {
      let meta: RequestMeta | undefined;
      try {
        meta = await actionMeta();
        if (options.rateLimit) await enforceRateLimit(options.rateLimit, meta.ip ?? 'unknown');
        const input = parseOrThrow(options.input, rawInput);
        return { ok: true, data: await handler({ meta }, input) };
      } catch (error) {
        unstable_rethrow(error);
        return { ok: false, error: toProblem(error, meta?.requestId) };
      }
    },
    {
      kind: 'public-action',
      permission: null,
      audience: null,
      allowToken: false,
      recentAuthMinutes: null,
      stub: false,
    },
  );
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
    throw new PreconditionRequiredError();
  }
  if (bodyVersion != null && ifMatch != null && bodyVersion !== ifMatch) {
    throw new PreconditionFailedError();
  }
  return version;
}
