// OpenAPI-Dokument der API – erzeugt aus den Zod-Schemata (siehe src/server/openapi/document.ts).
import { appVersion } from '@/app/api/health/_lib/readiness';
import { getEnv } from '@/server/config/env';
import { withApi } from '@/server/http/wrappers';
import { buildOpenApiDocument } from '@/server/openapi/document';
import { ROUTE_MODULES } from './route-modules';

let cached: Record<string, unknown> | undefined;

/** OpenAPI-Dokument (aus den Zod-Schemata) */
export const GET = withApi({ permission: null }, async () => {
  // Schemata und Routentabelle ändern sich zur Laufzeit nicht – einmal je Prozess erzeugen.
  cached ??= buildOpenApiDocument(
    { ...ROUTE_MODULES, '/v1/openapi.json': { GET } },
    { version: appVersion(), baseUrl: getEnv().BASE_URL },
  );
  return cached;
});
