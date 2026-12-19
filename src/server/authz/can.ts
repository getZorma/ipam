/**
 * `can()` – die einzige Rechteprüfung (Plan A §2.4).
 *
 * AP-00 liefert eine funktionsfähige Grundfassung, damit Service-Pakete von Anfang an
 * gegen echte Prüfungen arbeiten. Besitzer ist AP-02 (härten, Matrix-Tests je Zelle).
 *
 * Scope-Regeln (A §2.1):
 * - global: alle Objekte.
 * - Standort: schreiben nur an Objekten des eigenen Standorts; lesen zusätzlich standortlose
 *   Objekte (Kontext). Objekte ohne Standort sind nur mit globalem Scope änderbar.
 * - Kunde: nur Objekte des eigenen Mandanten.
 * - `readonly` mit Kunden-Scope entspricht dem Leseanteil von `customer_user`.
 * - API-Token: Schnittmenge aus Token-Scopes und Benutzerrechten; nie `tokenForbidden`-Rechte.
 */
import { ForbiddenError } from '../errors';
import { type Permission, PERMISSIONS, ROLE_PERMISSIONS, matrixRow } from './permissions';
import type { Actor, Grant, ResourceRef } from './types';

function grantAllows(grant: Grant, permission: Permission, resource?: ResourceRef): boolean {
  const row = matrixRow(permission);
  if (!ROLE_PERMISSIONS[grant.role].has(permission)) return false;

  switch (grant.scope.type) {
    case 'global':
      // Kundenrollen gibt es nur mit Kunden-Scope.
      return grant.role !== 'customer_admin' && grant.role !== 'customer_user';

    case 'site': {
      if (row.globalOnly?.includes(grant.role)) return false;
      if (!resource) return true;
      // Ohne Standortangabe gilt das Objekt als standortlos (z. B. Kunden).
      const siteId = resource.siteId ?? null;
      if (siteId === grant.scope.siteId) return true;
      return row.access === 'read' && siteId === null;
    }

    case 'customer': {
      if (grant.role === 'readonly') {
        // Lesender Kundenbenutzer: nur, was auch Kunde-Benutzer lesen dürfen.
        if (row.access !== 'read' || row.cells.customer_user === 'deny') return false;
      }
      if (!resource) return true;
      return resource.customerId != null && resource.customerId === grant.scope.customerId;
    }
  }
}

/**
 * Darf der Akteur die Aktion ausführen?
 *
 * @param resource Objektbezug. Ohne Angabe wird nur geprüft, ob das Recht in irgendeinem
 *   Scope vorliegt (Grobprüfung in `withApi`/`authedAction`, Navigation). Services prüfen
 *   immer mit dem geladenen Objekt – nie mit IDs aus dem Client.
 */
export function can(actor: Actor, permission: Permission, resource?: ResourceRef): boolean {
  const row = matrixRow(permission);

  if (actor.authMethod === 'api_token') {
    if (row.tokenForbidden) return false;
    if (actor.readOnlyToken && row.access !== 'read') return false;
    if (
      actor.tokenScopes &&
      actor.tokenScopes.length > 0 &&
      !actor.tokenScopes.includes(permission)
    ) {
      return false;
    }
  }

  return actor.grants.some((grant) => grantAllows(grant, permission, resource));
}

/** Wie {@link can}, wirft aber `ForbiddenError` (403). */
export function requirePermission(
  actor: Actor,
  permission: Permission,
  resource?: ResourceRef,
): void {
  if (!can(actor, permission, resource)) {
    throw new ForbiddenError({ details: { permission } });
  }
}

/** Alle Rechte, die der Akteur in mindestens einem Scope hat (für `/me` und die Bedienführung). */
export function listPermissions(actor: Actor): Permission[] {
  return PERMISSIONS.filter((permission) => can(actor, permission));
}
