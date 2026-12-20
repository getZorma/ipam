/**
 * Rollen-Berechnung aus Entra-Claims (B §1.2, §1.4) – reine Funktionen, ohne DB.
 *
 * - Jedes Mapping (App-Rolle/Gruppe → Rolle + Scope) ergibt eine Zuweisung mit
 *   `source = 'entra_app_role' | 'entra_group'`.
 * - Kombinationen prüft ausschließlich `isValidRoleScope()`: Kundenkonten erben so nie
 *   Betreiberrollen, Betreiber nie Kundenrollen.
 * - Neue Benutzer (JIT): Betreiberrollen haben Vorrang; nur Kundenrollen ⇒ Kundenkonto beim
 *   ersten Kunden der Mappings. Ohne Mapping gilt die JIT-Standardrolle (nur Betreiberrollen
 *   mit globalem Scope), sonst kein Zugriff.
 */
import { isValidRoleScope } from '../../authz/roles';
import type { Scope } from '../../authz/types';
import type { EntraClaimType, Role, ScopeType, UserType } from '../../contracts/enums';

export interface MappingLike {
  claimType: EntraClaimType;
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
  /** Ziel gelöscht ⇒ Mapping wird ignoriert. */
  scopeDeleted?: boolean;
}

export interface EntraGrant {
  role: Role;
  scope: Scope;
  source: 'entra_app_role' | 'entra_group';
}

export interface ComputedAccess {
  userType: UserType;
  /** Heimat-Mandant (nur Kundenkonten). */
  customerId: number | null;
  grants: EntraGrant[];
}

function toScope(mapping: MappingLike): Scope | null {
  switch (mapping.scopeType) {
    case 'global':
      return { type: 'global' };
    case 'site':
      return mapping.siteId ? { type: 'site', siteId: mapping.siteId } : null;
    case 'customer':
      return mapping.customerId ? { type: 'customer', customerId: mapping.customerId } : null;
  }
}

const scopeKey = (scope: Scope) =>
  scope.type === 'site'
    ? `site:${scope.siteId}`
    : scope.type === 'customer'
      ? `customer:${scope.customerId}`
      : 'global';

function dedupe(grants: EntraGrant[]): EntraGrant[] {
  const seen = new Set<string>();
  return grants.filter((grant) => {
    const key = `${grant.role}@${scopeKey(grant.scope)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mappedGrants(mappings: readonly MappingLike[]): EntraGrant[] {
  const grants: EntraGrant[] = [];
  for (const mapping of mappings) {
    if (mapping.scopeDeleted) continue;
    const scope = toScope(mapping);
    if (!scope) continue;
    grants.push({
      role: mapping.role,
      scope,
      source: mapping.claimType === 'app_role' ? 'entra_app_role' : 'entra_group',
    });
  }
  return grants;
}

/** Ist `role` als JIT-Standardrolle zulässig? (nur Betreiberrolle mit globalem Scope) */
export function isValidJitDefaultRole(role: Role): boolean {
  return isValidRoleScope('staff', role, 'global');
}

function defaultGrant(jitDefaultRole: Role | null): EntraGrant[] {
  if (!jitDefaultRole || !isValidJitDefaultRole(jitDefaultRole)) return [];
  return [{ role: jitDefaultRole, scope: { type: 'global' }, source: 'entra_app_role' }];
}

/**
 * Zugriff eines (bestehenden oder neuen) Benutzers aus den gemappten Claims.
 * @param existing Benutzertyp und Mandant eines bestehenden Kontos; `null` = JIT-Neuanlage.
 * @returns `null`, wenn ein neuer Benutzer keinen Zugriff erhält.
 */
export function computeEntraAccess(
  mappings: readonly MappingLike[],
  jitDefaultRole: Role | null,
  existing: { type: UserType; customerId: number | null } | null,
): ComputedAccess | null {
  const all = mappedGrants(mappings);

  if (existing) {
    let grants = all.filter((g) => isValidRoleScope(existing.type, g.role, g.scope.type));
    if (grants.length === 0 && existing.type === 'staff') grants = defaultGrant(jitDefaultRole);
    return { userType: existing.type, customerId: existing.customerId, grants: dedupe(grants) };
  }

  const staff = all.filter((g) => isValidRoleScope('staff', g.role, g.scope.type));
  if (staff.length > 0) return { userType: 'staff', customerId: null, grants: dedupe(staff) };

  const customer = all.filter((g) => isValidRoleScope('customer', g.role, g.scope.type));
  const home = customer.find((g) => g.scope.type === 'customer')?.scope;
  if (home?.type === 'customer') {
    return { userType: 'customer', customerId: home.customerId, grants: dedupe(customer) };
  }

  const fallback = defaultGrant(jitDefaultRole);
  if (fallback.length > 0) return { userType: 'staff', customerId: null, grants: fallback };
  return null;
}

/** Claims als String-Liste (App-Rollen `roles`, Gruppen `groups`). */
export function claimList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128);
}
