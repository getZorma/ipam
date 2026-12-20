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
 *
 * Fail-closed: unbekannte Rechte, unbekannte Rollen und Grants, die nicht zum Benutzertyp
 * passen (`isValidRoleScope()`), gewähren nichts – auch wenn sie durch einen Fehler in einen
 * Actor gelangt sein sollten.
 */
import { ForbiddenError } from '../errors';
import {
  type MatrixRow,
  type Permission,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  isPermission,
  matrixRow,
} from './permissions';
import { isValidRoleScope } from './roles';
import type { Actor, Grant, ResourceRef } from './types';

function grantAllows(
  actor: Actor,
  grant: Grant,
  row: MatrixRow,
  permission: Permission,
  resource?: ResourceRef,
): boolean {
  if (!ROLE_PERMISSIONS[grant.role]?.has(permission)) return false;
  // Betreiberrollen nur an Betreiber-Konten (global/Standort), Kundenrollen nur an
  // Kundenkonten (Kunden-Scope).
  if (!isValidRoleScope(actor.type, grant.role, grant.scope.type)) return false;

  switch (grant.scope.type) {
    case 'global':
      // Kundenrollen gibt es nur mit Kunden-Scope (bereits durch isValidRoleScope abgedeckt).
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

    default:
      return false;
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
  if (!isPermission(permission)) return false;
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
  } else if (actor.readOnlyToken) {
    // Das Kennzeichen gibt es nur an API-Tokens; an einer Session wirkt es dennoch einschränkend.
    if (row.access !== 'read') return false;
  }

  return actor.grants.some((grant) => grantAllows(actor, grant, row, permission, resource));
}

/**
 * Mindestens eines der Rechte liegt vor (Grobprüfung der Wrapper bei mehreren zulässigen
 * Rechten, z. B. `history.read` oder `audit.read`).
 */
export function canAny(
  actor: Actor,
  permissions: readonly Permission[],
  resource?: ResourceRef,
): boolean {
  return permissions.some((permission) => can(actor, permission, resource));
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
