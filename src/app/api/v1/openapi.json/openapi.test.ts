/**
 * OpenAPI-Dokument: jeder Endpunkt der Routentabelle ist enthalten, die Eingaben stammen aus
 * den Schemata der Route Handler, alle Verweise lösen auf.
 */
import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import type * as ActorModule from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import { API_ROUTES } from '@/server/contracts/api-routes';
import { buildOpenApiDocument, openApiPath, routeKey } from '@/server/openapi/document';
import { COMPONENT_SCHEMAS, ROUTE_RESPONSES } from '@/server/openapi/responses';

let currentActor: Actor | null = null;
vi.mock('@/server/authz/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof ActorModule>()),
  getActor: async () => currentActor,
}));

const { ROUTE_MODULES } = await import('./route-modules');
const openapiRoute = await import('./route');

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const modules = { ...ROUTE_MODULES, '/v1/openapi.json': openapiRoute };
const doc = buildOpenApiDocument(modules, {
  version: '1.2.3',
  baseUrl: 'https://ipam.example',
}) as Json;
const op = (method: string, path: string): Json => doc.paths[path]?.[method.toLowerCase()];

describe('OpenAPI-Dokument', () => {
  it('ist OpenAPI 3.1 mit Version, Server und Sicherheits-Schemata', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject({ title: 'Zorma IPAM API', version: '1.2.3' });
    expect(doc.servers).toEqual([{ url: 'https://ipam.example' }]);
    expect(Object.keys(doc.components.securitySchemes).sort()).toEqual(['apiToken', 'session']);
    // Reines JSON: lässt sich verlustfrei serialisieren.
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it.each(API_ROUTES.map((route) => [routeKey(route), route] as const))(
    'enthält %s',
    (_key, route) => {
      const operation = op(route.method, openApiPath(route.path));
      expect(operation, 'Operation fehlt').toBeDefined();
      expect(operation.summary).toBe(route.summary);
      expect(operation['x-permission']).toEqual(route.permission);
      expect(operation['x-audience']).toBe(route.audience ?? 'all');
      expect(Object.keys(operation.responses).length).toBeGreaterThan(0);
      // Jedes dynamische Segment ist als Pfad-Parameter beschrieben.
      const pathParams = (operation.parameters ?? []).filter((p: Json) => p.in === 'path');
      expect(pathParams.map((p: Json) => p.name)).toEqual(
        [...route.path.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]),
      );
      // Sicherheit folgt der Routentabelle.
      if (route.permission === 'public') expect(operation.security).toEqual([]);
      else if (route.sessionOnly) expect(operation.security).toEqual([{ session: [] }]);
      else expect(operation.security).toEqual([{ session: [] }, { apiToken: [] }]);
    },
  );

  it('enthält genau die Endpunkte der Routentabelle – nicht mehr, nicht weniger', () => {
    const documented = Object.entries(doc.paths as Record<string, Json>).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    const declared = API_ROUTES.map((route) => `${route.method} ${openApiPath(route.path)}`);
    expect(documented.sort()).toEqual([...declared].sort());
  });

  it('Antworttabelle und Modulverzeichnis decken sich mit der Routentabelle', () => {
    const keys = API_ROUTES.map(routeKey);
    expect(Object.keys(ROUTE_RESPONSES).sort()).toEqual([...keys].sort());
    const paths = new Set(API_ROUTES.map((route) => route.path));
    expect(Object.keys(modules).sort()).toEqual([...paths].sort());
  });

  it('operationIds sind eindeutig', () => {
    const ids = Object.values(doc.paths as Record<string, Json>).flatMap((item) =>
      Object.values(item).map((operation) => (operation as Json).operationId as string),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('getSitesById');
    expect(ids).toContain('putNetworksByIdSettings');
  });

  it('alle $ref lösen auf, und jedes benannte Schema wird verwendet', () => {
    const refs = new Set<string>();
    JSON.stringify(doc.paths, (_key, value) => {
      if (value && typeof value === 'object' && typeof value.$ref === 'string')
        refs.add(value.$ref);
      return value;
    });
    for (const ref of refs) {
      const name = ref.replace('#/components/schemas/', '');
      expect(doc.components.schemas[name], ref).toBeDefined();
    }
    const used = new Set([...refs].map((ref) => ref.replace('#/components/schemas/', '')));
    expect(Object.keys(COMPONENT_SCHEMAS).filter((name) => !used.has(name))).toEqual([]);
  });

  it('Eingaben stammen aus den Schemata der Route Handler', () => {
    const createNetwork = op('POST', '/api/v1/networks');
    const body = createNetwork.requestBody.content['application/json'].schema;
    expect(body.required).toContain('cidr');
    expect(body.properties.settings.properties.gateways.maxItems).toBe(16);
    expect(body.additionalProperties).toBe(false);

    const list = op('GET', '/api/v1/prefixes');
    const query = Object.fromEntries(list.parameters.map((p: Json) => [p.name, p]));
    expect(Object.keys(query)).toEqual(
      expect.arrayContaining(['cursor', 'limit', 'family', 'siteId', 'kind', 'q', 'withUsage']),
    );
    expect(query.limit.schema).toMatchObject({ type: 'integer', maximum: 500, default: 50 });
    expect(query.cursor.required).toBe(false);

    const getSite = op('GET', '/api/v1/sites/{id}');
    expect(getSite.parameters).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: expect.objectContaining({ type: 'integer' }),
      },
    ]);
    expect(op('GET', '/api/v1/assignments/history').parameters[0]).toMatchObject({
      name: 'ip',
      in: 'query',
      required: true,
    });
  });

  it('Zielgruppen: getrennte Eingabe- und Antwortschemata für Betreiber und Kunden', () => {
    const patch = op('PATCH', '/api/v1/addresses/{id}');
    const variants = patch.requestBody.content['application/json'].schema.oneOf as Json[];
    expect(variants.map((v) => v.title)).toEqual(['Betreiber', 'Kunde']);
    expect(Object.keys(variants[0]!.properties)).toContain('internalNote');
    expect(Object.keys(variants[1]!.properties)).not.toContain('internalNote');
    expect(variants[1]!.properties.status.enum).toEqual(['reserved', 'assigned']);

    const response = patch.responses['200'].content['application/json'].schema;
    expect(response.oneOf.map((v: Json) => v.$ref)).toEqual([
      '#/components/schemas/Address',
      '#/components/schemas/AddressForCustomer',
    ]);
    // Nur für Betreiber: kein Kunden-DTO in der Antwort.
    const site = op('GET', '/api/v1/sites/{id}').responses['200'].content['application/json'];
    expect(site.schema).toEqual({ $ref: '#/components/schemas/Site' });
    // Kunden-DTO ohne interne Felder.
    const customerPrefix = doc.components.schemas.PrefixForCustomer;
    expect(Object.keys(customerPrefix.properties)).not.toContain('internalNote');
  });

  it('Sonderfälle: 201 mit Hinweisen, 204, Upload, CSV, Step-up, Fehler als Problem-Dokument', () => {
    const created = op('POST', '/api/v1/networks').responses['201'];
    expect(created.headers.Location).toBeDefined();
    expect(JSON.stringify(created.content['application/json'].schema)).toContain('PrefixWarnings');
    expect(op('DELETE', '/api/v1/sites/{id}').responses['204'].content).toBeUndefined();

    const upload = op('POST', '/api/v1/import/{id}').requestBody.content['multipart/form-data'];
    expect(upload.schema.properties.file).toEqual({ type: 'string', format: 'binary' });
    expect(Object.keys(upload.schema.properties)).toContain('delimiter');

    expect(Object.keys(op('GET', '/api/v1/export/{id}').responses['200'].content)).toEqual([
      'text/csv',
    ]);
    expect(op('POST', '/api/admin/system/updates').description).toContain('5 Minuten');
    expect(op('GET', '/api/health/ready').responses['503']).toBeDefined();

    const errors = op('PATCH', '/api/v1/sites/{id}').responses;
    expect(Object.keys(errors)).toEqual(
      expect.arrayContaining(['200', '400', '401', '403', '404', '409', '429']),
    );
    expect(errors['403'].content['application/problem+json'].schema).toEqual({
      $ref: '#/components/schemas/Problem',
    });
  });
});

describe('GET /api/v1/openapi.json', () => {
  const request = () => new NextRequest('http://localhost/api/v1/openapi.json');
  const context = { params: Promise.resolve({}) };

  it('liefert das Dokument für angemeldete Akteure – auch für Kunden', async () => {
    currentActor = {
      type: 'customer',
      customerId: 7,
      userId: 1,
      displayName: 'Kunde',
      grants: [
        { role: 'customer_user', scope: { type: 'customer', customerId: 7 }, source: 'manual' },
      ],
      authMethod: 'password',
      mfa: false,
      reauthAt: null,
      tokenScopes: null,
      readOnlyToken: false,
      requestId: 'test',
      ip: null,
    };
    const response = await openapiRoute.GET(request(), context);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.openapi).toBe('3.1.0');
    expect(Object.keys(body.paths)).toHaveLength(Object.keys(doc.paths).length);
    expect(body.paths['/api/v1/openapi.json'].get).toBeDefined();
  });

  it('ohne Anmeldung: 401', async () => {
    currentActor = null;
    const response = await openapiRoute.GET(request(), context);
    expect(response.status).toBe(401);
  });
});
