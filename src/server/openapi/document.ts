/**
 * OpenAPI-3.1-Dokument der HTTP-API – vollständig aus den Zod-Schemata erzeugt.
 *
 * Quellen:
 * - `API_ROUTES` (contracts/api-routes.ts): jeder Endpunkt mit Recht, Zielgruppe, Zusammenfassung;
 * - die Route Handler selbst: `wrapperSchemas()` liefert genau die Schemata, mit denen der
 *   Wrapper Pfad, Query und Body prüft – die Dokumentation kann davon nicht abweichen;
 * - `ROUTE_RESPONSES` (responses.ts): Antwortformen aus den DTO-Schemata der Verträge.
 *
 * JSON Schema entsteht mit `z.toJSONSchema()` (Draft 2020-12, passend zu OpenAPI 3.1): Eingaben
 * in der Eingabesicht (`io: 'input'` – vor Transformationen und Defaults), Antworten in der
 * Ausgabesicht. Rechte, Zielgruppe und „nur Session“ stehen als `x-…`-Erweiterungen und im
 * Beschreibungstext jeder Operation.
 */
import { z } from 'zod';
import type { Actor } from '../authz/types';
import { API_ROUTES, type ApiRouteDef, type HttpMethod } from '../contracts/api-routes';
import { API_TOKEN_PREFIX, SESSION_COOKIE, SESSION_COOKIE_DEV } from '../contracts/auth';
import { PROBLEM_CONTENT_TYPE } from '../contracts/problem';
import { type WrapperSchemas, wrapperMeta, wrapperSchemas } from '../http/wrappers';
import { type BodyShape, COMPONENT_SCHEMAS, ROUTE_RESPONSES, type ResponseSpec } from './responses';

type Json = Record<string, unknown>;

/** Exporte einer `route.ts` (`GET`, `POST`, … plus Segment-Konfiguration). */
export type RouteModule = Record<string, unknown>;
/** Route-Module je Pfad aus `API_ROUTES` (z. B. `/v1/sites/[id]`). */
export type RouteModules = Readonly<Record<string, RouteModule>>;

export interface OpenApiOptions {
  version: string;
  /** Öffentliche Basis-URL der Installation (`BASE_URL`). */
  baseUrl?: string;
}

export const routeKey = (route: Pick<ApiRouteDef, 'method' | 'path'>): string =>
  `${route.method} ${route.path}`;

/** `/v1/sites/[id]` → `/api/v1/sites/{id}`. */
export const openApiPath = (path: string): string => `/api${path.replace(/\[([^\]]+)\]/g, '{$1}')}`;

// --- JSON Schema ------------------------------------------------------------------------

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): Json {
  const { $schema: _draft, ...rest } = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    reused: 'inline',
  }) as Json;
  return rest;
}

const componentNames = new Map<z.ZodType, string>(
  Object.entries(COMPONENT_SCHEMAS).map(([name, schema]) => [schema, name]),
);
const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });

/** Antwortschema: benannte DTOs als `$ref`, alles andere eingebettet. */
function outputSchema(schema: z.ZodType): Json {
  const name = componentNames.get(schema);
  return name ? ref(name) : jsonSchema(schema, 'output');
}

function shapeSchema(shape: BodyShape, staffOnly: boolean): Json {
  const item = (schema: z.ZodType, forCustomer: z.ZodType | undefined): Json =>
    forCustomer && !staffOnly
      ? {
          oneOf: [
            { title: 'Betreiber', ...outputSchema(schema) },
            { title: 'Kunde', ...outputSchema(forCustomer) },
          ],
        }
      : outputSchema(schema);

  switch (shape.kind) {
    case 'schema':
      return item(shape.schema, shape.forCustomer);
    case 'list':
      return { type: 'array', items: item(shape.schema, shape.forCustomer) };
    case 'page':
      return {
        type: 'object',
        properties: {
          items: { type: 'array', items: item(shape.schema, shape.forCustomer) },
          nextCursor: {
            type: ['string', 'null'],
            description: 'Cursor der nächsten Seite; `null` = letzte Seite.',
          },
        },
        required: ['items', 'nextCursor'],
      };
    case 'object': {
      const optional = new Set(shape.optional ?? []);
      return {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(shape.properties).map(([key, value]) => [
            key,
            shapeSchema(value, staffOnly),
          ]),
        ),
        required: Object.keys(shape.properties).filter((key) => !optional.has(key)),
      };
    }
    case 'oneOf':
      return { oneOf: shape.variants.map((variant) => shapeSchema(variant, staffOnly)) };
    case 'extend':
      return {
        allOf: [
          shapeSchema(shape.base, staffOnly),
          {
            type: 'object',
            properties: Object.fromEntries(
              Object.entries(shape.properties).map(([key, value]) => [
                key,
                shapeSchema(value, staffOnly),
              ]),
            ),
          },
        ],
      };
  }
}

// --- Parameter und Request-Body ---------------------------------------------------------

function parameters(schemas: WrapperSchemas | null, route: ApiRouteDef): Json[] {
  const result: Json[] = [];
  const pathNames = [...route.path.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]!);
  const pathSchema = schemas?.params ? jsonSchema(schemas.params, 'input') : null;
  const pathProps = (pathSchema?.properties ?? {}) as Record<string, Json>;
  for (const name of pathNames) {
    result.push({
      name,
      in: 'path',
      required: true,
      schema: pathProps[name] ?? { type: 'string' },
    });
  }
  if (schemas?.query) {
    const query = jsonSchema(schemas.query, 'input');
    const required = new Set((query.required as string[] | undefined) ?? []);
    for (const [name, schema] of Object.entries((query.properties ?? {}) as Record<string, Json>)) {
      const { description, ...rest } = schema as { description?: string };
      result.push({
        name,
        in: 'query',
        required: required.has(name),
        ...(description ? { description } : {}),
        schema: rest,
      });
    }
  }
  return result;
}

/** Akteur-Attrappe: Schema-Wähler (`SchemaFor`) unterscheiden nur nach der Zielgruppe. */
const audienceActor = (type: 'staff' | 'customer') => ({ type }) as unknown as Actor;

function requestBody(
  schemas: WrapperSchemas | null,
  spec: ResponseSpec,
  staffOnly: boolean,
): Json | undefined {
  if (spec.multipart) {
    const fields = jsonSchema(spec.multipart.fields, 'input');
    return {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            properties: {
              [spec.multipart.file]: { type: 'string', format: 'binary' },
              ...((fields.properties ?? {}) as Json),
            },
            required: [spec.multipart.file],
          },
        },
      },
    };
  }
  const body = schemas?.body;
  if (!body) return undefined;
  let schema: Json;
  if (typeof body === 'function') {
    const staff = jsonSchema(body(audienceActor('staff')), 'input');
    const customer = staffOnly ? null : jsonSchema(body(audienceActor('customer')), 'input');
    schema =
      customer && JSON.stringify(customer) !== JSON.stringify(staff)
        ? {
            oneOf: [
              { title: 'Betreiber', ...staff },
              { title: 'Kunde', ...customer },
            ],
          }
        : staff;
  } else {
    schema = jsonSchema(body, 'input');
  }
  return { required: true, content: { 'application/json': { schema } } };
}

// --- Antworten --------------------------------------------------------------------------

const problem = (description: string): Json => ({
  description,
  content: { [PROBLEM_CONTENT_TYPE]: { schema: ref('Problem') } },
});

const PROBLEM_RESPONSES = {
  '400': problem('Ungültige Eingabe (`validation_failed`) – `errors` nennt die Felder.'),
  '401': problem('Nicht angemeldet bzw. Token ungültig (`unauthenticated`, `mfa_required`).'),
  '403': problem(
    'Nicht erlaubt (`forbidden`, `csrf_failed`, `token_scope_insufficient`, `reauth_required`).',
  ),
  '404': problem('Nicht gefunden oder für den Akteur nicht sichtbar (`not_found`).'),
  '409': problem('Konflikt (z. B. `version_conflict`, `duplicate`, `gateway_protected`).'),
  '429': problem('Rate-Limit überschritten (`rate_limited`).'),
  '503': problem('Wartungsmodus oder abhängiger Dienst nicht erreichbar.'),
} as const;

function responses(route: ApiRouteDef, spec: ResponseSpec, hasInput: boolean): Json {
  const staffOnly = route.audience === 'staff';
  const status = spec.status ?? 200;
  const description =
    spec.description ?? (status === 201 ? 'Angelegt.' : status === 204 ? 'Kein Inhalt.' : 'OK');
  const success: Json = { description };
  if (spec.body) {
    success.content = { 'application/json': { schema: shapeSchema(spec.body, staffOnly) } };
  } else if (spec.contentType) {
    success.content = { [spec.contentType]: { schema: { type: 'string' } } };
  } else if (route.path === '/v1/openapi.json') {
    success.content = { 'application/json': { schema: { type: 'object' } } };
  }
  if (status === 201 || status === 303) {
    success.headers = { Location: { schema: { type: 'string' } } };
  }

  const result: Json = { [String(status)]: success };
  for (const extra of spec.alsoStatus ?? []) {
    result[String(extra)] = { ...success, description: `Wie ${status}, mit Status ${extra}.` };
  }
  if (route.permission === 'public') {
    if (hasInput) result['400'] = PROBLEM_RESPONSES['400'];
    return result;
  }
  const isWrite = route.method !== 'GET';
  const codes = ['401', '403', '429'] as string[];
  if (hasInput) codes.push('400');
  if (route.path.includes('[id]')) codes.push('404');
  if (isWrite) codes.push('409', '503');
  for (const code of codes.sort()) {
    result[code] ??= PROBLEM_RESPONSES[code as keyof typeof PROBLEM_RESPONSES];
  }
  return result;
}

// --- Operationen ------------------------------------------------------------------------

const TAGS: ReadonlyArray<readonly [prefix: string, tag: string, description: string]> = [
  ['/v1/sites', 'Standorte', 'Standorte (Stammdaten).'],
  ['/v1/vlans', 'VLANs', 'VLANs je Standort.'],
  ['/v1/customers', 'Kunden', 'Kunden, ihre Zuweisungen, Benutzer und Verläufe.'],
  ['/v1/prefixes', 'Prefixe', 'Prefix-Hierarchie: Container und Netze (IPv4/IPv6).'],
  ['/v1/networks', 'Netze', 'Netze mit Einstellungen, Gateways, DHCP-Bereichen und Adressen.'],
  ['/v1/addresses', 'Adressen', 'IP-Adressen netzübergreifend.'],
  ['/v1/assignments', 'Zuweisungen', 'Zuweisungshistorie.'],
  ['/v1/audit', 'Audit', 'Audit-Log.'],
  ['/v1/users', 'Benutzer', 'Benutzer und Rollen.'],
  ['/v1/me', 'Benutzer', 'Benutzer und Rollen.'],
  ['/v1/search', 'Suche und Statistik', 'Globale Suche und Auslastung.'],
  ['/v1/stats', 'Suche und Statistik', 'Globale Suche und Auslastung.'],
  ['/v1/export', 'Import/Export', 'CSV-Export und -Import.'],
  ['/v1/import', 'Import/Export', 'CSV-Export und -Import.'],
  [
    '/v1/vpn',
    'VPN',
    'Dokumentation von Site-to-Site-Tunneln, Transfernetz-Pools, Überschneidungen.',
  ],
  ['/v1/openapi.json', 'Meta', 'Beschreibung der API.'],
  ['/health', 'Health', 'Zustand der Anwendung (ohne Anmeldung).'],
  ['/auth', 'Anmeldung', 'Abmelden und Entra-ID-Login (Browser-Abläufe).'],
  [
    '/admin/system',
    'System',
    'Web-Updater: Versionen, Updates, Backups, Rollback (nur Superadmin).',
  ],
  ['/dev', 'Entwicklung', 'Nur in Entwicklungsumgebungen aktiv.'],
];

function tagOf(path: string): string {
  const found = TAGS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  return found?.[1] ?? 'Sonstiges';
}

function operationId(route: ApiRouteDef): string {
  const words = route.path
    .replace(/^\/v1\//, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) =>
      segment === '[id]'
        ? 'ById'
        : segment.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')),
    )
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1));
  return route.method.toLowerCase() + words.join('');
}

function describe(
  route: ApiRouteDef,
  spec: ResponseSpec,
  recentAuthMinutes: number | null,
): string {
  const lines: string[] = [];
  if (route.permission === 'public') lines.push('Ohne Anmeldung aufrufbar.');
  else if (route.permission === null) lines.push('Recht: keines – Anmeldung genügt.');
  else {
    const list = typeof route.permission === 'string' ? [route.permission] : route.permission;
    lines.push(
      `Recht: ${list.map((permission) => `\`${permission}\``).join(' oder ')} ` +
        '(Grobprüfung; der Service prüft zusätzlich am Objekt, nicht sichtbare Objekte ergeben 404).',
    );
  }
  if (route.audience === 'staff') lines.push('Nur für Betreiber-Konten.');
  else if (route.permission !== 'public') {
    lines.push('Für Betreiber und Kunden; Kunden erhalten Kunden-DTOs ohne interne Felder.');
  }
  if (route.sessionOnly) lines.push('Nur mit Browser-Session, nicht per API-Token.');
  if (recentAuthMinutes !== null) {
    lines.push(`Verlangt eine höchstens ${recentAuthMinutes} Minuten alte Anmeldung (Step-up).`);
  }
  if (spec.note) lines.push(spec.note);
  return lines.join('\n\n');
}

function operation(route: ApiRouteDef, modules: RouteModules): Json {
  const key = routeKey(route);
  const spec = ROUTE_RESPONSES[key];
  if (!spec) throw new Error(`OpenAPI: Antwort für ${key} fehlt in ROUTE_RESPONSES`);
  const handler = modules[route.path]?.[route.method];
  const meta = wrapperMeta(handler);
  if (!meta) throw new Error(`OpenAPI: Route Handler für ${key} fehlt im Verzeichnis der Module`);
  const schemas = wrapperSchemas(handler);

  const params = parameters(schemas, route);
  const body = requestBody(schemas, spec, route.audience === 'staff');
  const result: Json = {
    operationId: operationId(route),
    tags: [tagOf(route.path)],
    summary: route.summary,
    description: describe(route, spec, meta.recentAuthMinutes),
  };
  if (params.length > 0) result.parameters = params;
  if (body) result.requestBody = body;
  result.responses = responses(route, spec, params.length > 0 || body !== undefined);
  result.security =
    route.permission === 'public'
      ? []
      : route.sessionOnly
        ? [{ session: [] }]
        : [{ session: [] }, { apiToken: [] }];
  result['x-permission'] = route.permission;
  result['x-audience'] = route.audience ?? 'all';
  if (route.sessionOnly) result['x-session-only'] = true;
  return result;
}

const METHOD_ORDER: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function buildOpenApiDocument(modules: RouteModules, options: OpenApiOptions): Json {
  const paths: Record<string, Json> = {};
  for (const route of API_ROUTES) {
    const path = openApiPath(route.path);
    (paths[path] ??= {})[route.method.toLowerCase()] = operation(route, modules);
  }
  for (const [path, item] of Object.entries(paths)) {
    paths[path] = Object.fromEntries(
      METHOD_ORDER.map((method) => method.toLowerCase())
        .filter((method) => method in item)
        .map((method) => [method, item[method]]),
    );
  }

  const usedTags = new Set(API_ROUTES.map((route) => tagOf(route.path)));
  const tags = [...new Map(TAGS.map(([, name, description]) => [name, description]))]
    .filter(([name]) => usedTags.has(name))
    .map(([name, description]) => ({ name, description }));

  return {
    openapi: '3.1.0',
    info: {
      title: 'Zorma IPAM API',
      version: options.version,
      license: { name: 'AGPL-3.0-or-later', identifier: 'AGPL-3.0-or-later' },
      description: [
        'REST-API von Zorma IPAM. Dieses Dokument wird aus den Zod-Schemata der Anwendung erzeugt.',
        '**Anmeldung:** Browser-Session (Cookie) oder persönliches API-Token ' +
          `(\`Authorization: Bearer ${API_TOKEN_PREFIX}…\`, erstellt unter „Konto und Sicherheit“). ` +
          'Ein Token hat höchstens die Rechte seines Benutzers.',
        '**Schreiben mit Session:** Die Herkunft wird geprüft (`Origin`/`Sec-Fetch-Site`); ' +
          'Aufrufe per API-Token sind davon ausgenommen.',
        '**Fehler:** `application/problem+json` (RFC 7807) mit stabilem `code`; die Request-ID steht ' +
          'in `instance` und im Antwort-Header.',
        '**Paginierung:** Keyset – `nextCursor` der Antwort als `cursor` der nächsten Anfrage.',
        '**Versionierte Objekte:** `version` im Body oder Header `If-Match`; fehlt sie, antwortet ' +
          'die API mit 428, bei veralteter Version mit 409 `version_conflict`.',
        '**Eingaben sind strikt:** unbekannte Felder führen zu 400.',
      ].join('\n\n'),
    },
    servers: [{ url: options.baseUrl ?? '/' }],
    tags,
    paths,
    components: {
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: SESSION_COOKIE,
          description: `Session-Cookie nach der Anmeldung (ohne HTTPS in der Entwicklung: \`${SESSION_COOKIE_DEV}\`).`,
        },
        apiToken: {
          type: 'http',
          scheme: 'bearer',
          description: `Persönliches API-Token (\`${API_TOKEN_PREFIX}…\`).`,
        },
      },
      schemas: Object.fromEntries(
        Object.entries(COMPONENT_SCHEMAS).map(([name, schema]) => [
          name,
          jsonSchema(schema, 'output'),
        ]),
      ),
    },
  };
}
