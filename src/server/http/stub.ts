/** Platzhalter für Route Handler, deren Arbeitspaket noch aussteht (AP-00). */
import 'server-only';
import type { Permission } from '../authz/permissions';
import { NotImplementedError } from '../errors';
import { type RouteHandler, publicApi, withApi } from './wrappers';

/**
 * Antwortet mit 501 `not_implemented` (nach Anmeldung und Grobprüfung des Rechts).
 * Das zuständige Paket ersetzt den Export durch `withApi(…)` mit echtem Handler.
 */
export function notImplementedRoute(
  workPackage: string,
  permission: Permission | readonly Permission[] | null,
): RouteHandler {
  return withApi(
    { permission },
    async ({ request }) => {
      throw new NotImplementedError(workPackage, `${request.method} ${request.nextUrl.pathname}`);
    },
    { stub: true },
  );
}

/** Wie {@link notImplementedRoute}, aber für Endpunkte ohne Anmeldung. */
export function notImplementedPublicRoute(workPackage: string): RouteHandler {
  return publicApi(
    { csrf: false },
    async ({ request }) => {
      throw new NotImplementedError(workPackage, `${request.method} ${request.nextUrl.pathname}`);
    },
    { stub: true },
  );
}
