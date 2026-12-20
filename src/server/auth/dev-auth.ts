/**
 * DEV-ATTRAPPE (AP-00) – ersetzt bis zur Fertigstellung von AP-B1 die echte Anmeldung.
 *
 * Aktiv nur mit `IPAM_DEV_AUTH=1` UND `NODE_ENV !== 'production'`. Der Akteur kommt aus
 * (in dieser Reihenfolge): Cookie `ipam_dev_actor`, Header `x-ipam-dev-actor`, Umgebungsvariable
 * `IPAM_DEV_ACTOR`. Umschalten im Browser: `/api/dev/login?as=<spec>`.
 *
 * Spezifikation: kommagetrennte Rollen mit optionalem Scope
 *   superadmin
 *   netadmin@site:1
 *   operator@site:1,readonly
 *   customer_admin@customer:1
 *   customer_user@customer:1,customer_user@customer:2      (Reseller)
 *
 * AP-B1 löscht diese Datei, die Route `/api/dev/login` und `AuthContext.devGrants`.
 */
import 'server-only';
import { isValidRoleScope } from '../authz/roles';
import type { Grant, Scope } from '../authz/types';
import { getEnv } from '../config/env';
import type { AuthContext, RequestMeta } from '../contracts/auth';
import { ROLES, type Role, type UserType } from '../contracts/enums';

export const DEV_ACTOR_COOKIE = 'ipam_dev_actor';
export const DEV_ACTOR_HEADER = 'x-ipam-dev-actor';

export function isDevAuthEnabled(): boolean {
  const env = getEnv();
  return env.IPAM_DEV_AUTH && env.NODE_ENV !== 'production';
}

/** @throws Error bei ungültiger Spezifikation */
export function parseDevActorSpec(spec: string): { userType: UserType; grants: Grant[] } {
  const grants: Grant[] = [];
  for (const part of spec
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const [roleText, scopeText] = part.split('@');
    if (!(ROLES as readonly string[]).includes(roleText ?? '')) {
      throw new Error(`Unbekannte Rolle in Dev-Akteur: ${roleText}`);
    }
    const role = roleText as Role;
    let scope: Scope = { type: 'global' };
    if (scopeText) {
      const [type, idText] = scopeText.split(':');
      const id = Number(idText);
      if (!Number.isInteger(id) || id < 1) throw new Error(`Ungültiger Scope: ${scopeText}`);
      if (type === 'site') scope = { type: 'site', siteId: id };
      else if (type === 'customer') scope = { type: 'customer', customerId: id };
      else throw new Error(`Ungültiger Scope: ${scopeText}`);
    }
    grants.push({ role, scope, source: 'manual' });
  }
  if (grants.length === 0) throw new Error('Leerer Dev-Akteur');
  const userType: UserType = grants.some((g) => g.scope.type === 'customer') ? 'customer' : 'staff';
  for (const grant of grants) {
    if (!isValidRoleScope(userType, grant.role, grant.scope.type)) {
      throw new Error(`Unzulässige Kombination: ${grant.role}@${grant.scope.type} (${userType})`);
    }
  }
  return { userType, grants };
}

/** Feste Pseudo-IDs; die Attrappe legt keine Benutzer an. */
export const DEV_STAFF_USER_ID = 900_001;
export const DEV_CUSTOMER_USER_ID = 900_002;

export function devAuthContext(spec: string, meta: RequestMeta): AuthContext {
  const { userType, grants } = parseDevActorSpec(spec);
  const firstCustomer = grants.find((g) => g.scope.type === 'customer')?.scope;
  return {
    userId: userType === 'staff' ? DEV_STAFF_USER_ID : DEV_CUSTOMER_USER_ID,
    userType,
    customerId: firstCustomer?.type === 'customer' ? firstCustomer.customerId : null,
    displayName: `Dev (${spec})`,
    locale: 'de',
    authMethod: 'password',
    sessionId: null,
    mfa: true,
    reauthAt: new Date(),
    tokenScopes: null,
    readOnlyToken: false,
    requestId: meta.requestId,
    ip: meta.ip,
    devGrants: grants,
  };
}
