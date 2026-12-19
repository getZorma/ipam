/**
 * Test-Factories für Akteure. Tests bauen Akteure direkt – ohne Session, ohne Datenbank.
 *
 *   staffActor('netadmin')                         global
 *   staffActor('operator', { siteId: site.id })    Standort-Scope
 *   customerActor('customer_admin', customer.id)   Kunden-Scope
 *   actorsForMatrix({ siteId, customerId })        je Rolle ein Akteur (Matrix-Tests)
 */
import type { Permission } from '@/server/authz/permissions';
import type { Actor, CustomerActor, Grant, Scope, StaffActor } from '@/server/authz/types';
import type { Role } from '@/server/contracts/enums';

let sequence = 1000;
const nextUserId = () => ++sequence;

interface ActorOverrides {
  userId?: number;
  displayName?: string;
  authMethod?: Actor['authMethod'];
  mfa?: boolean;
  /** `null` = nie re-authentifiziert; Standard: jetzt. */
  reauthAt?: Date | null;
  tokenScopes?: readonly Permission[] | null;
  readOnlyToken?: boolean;
  ip?: string | null;
  requestId?: string;
}

function base(overrides: ActorOverrides, label: string) {
  return {
    userId: overrides.userId ?? nextUserId(),
    displayName: overrides.displayName ?? label,
    authMethod: overrides.authMethod ?? 'password',
    mfa: overrides.mfa ?? false,
    reauthAt: overrides.reauthAt === undefined ? new Date() : overrides.reauthAt,
    tokenScopes: overrides.tokenScopes ?? null,
    readOnlyToken: overrides.readOnlyToken ?? false,
    requestId: overrides.requestId ?? 'test-request',
    ip: overrides.ip ?? '192.0.2.10',
  } as const;
}

export type StaffRole = 'superadmin' | 'netadmin' | 'operator' | 'readonly';
export type CustomerRole = 'customer_admin' | 'customer_user' | 'readonly';

/** Betreiber-Akteur; ohne `siteId` mit globalem Scope. */
export function staffActor(
  role: StaffRole,
  options: { siteId?: number; siteIds?: number[] } & ActorOverrides = {},
): StaffActor {
  const siteIds = options.siteIds ?? (options.siteId ? [options.siteId] : []);
  const scopes: Scope[] = siteIds.length
    ? siteIds.map((siteId) => ({ type: 'site', siteId }))
    : [{ type: 'global' }];
  return {
    ...base(options, `Test ${role}`),
    type: 'staff',
    customerId: null,
    grants: scopes.map((scope) => ({ role, scope, source: 'manual' })),
  };
}

/** Kundenakteur; mehrere `customerIds` = Reseller. Der erste Kunde ist der Heimat-Mandant. */
export function customerActor(
  role: CustomerRole,
  customerIds: number | number[],
  overrides: ActorOverrides = {},
): CustomerActor {
  const ids = Array.isArray(customerIds) ? customerIds : [customerIds];
  if (ids.length === 0) throw new Error('customerActor: mindestens ein Kunde nötig');
  return {
    ...base(overrides, `Test ${role}`),
    type: 'customer',
    customerId: ids[0]!,
    grants: ids.map((customerId) => ({
      role,
      scope: { type: 'customer', customerId },
      source: 'manual',
    })),
  };
}

/** Akteur mit frei gewählten Grants (Sonderfälle). */
export function actorWithGrants(
  type: 'staff' | 'customer',
  grants: Grant[],
  overrides: ActorOverrides & { customerId?: number } = {},
): Actor {
  if (type === 'customer') {
    const customerId =
      overrides.customerId ??
      grants.flatMap((g) => (g.scope.type === 'customer' ? [g.scope.customerId] : []))[0];
    if (!customerId) throw new Error('Kundenakteur ohne Kunde');
    return { ...base(overrides, 'Test customer'), type, customerId, grants };
  }
  return { ...base(overrides, 'Test staff'), type, customerId: null, grants };
}

/** API-Token-Akteur auf Basis eines bestehenden Akteurs. */
export function asApiToken<A extends Actor>(
  actor: A,
  options: { scopes?: readonly Permission[]; readOnly?: boolean } = {},
): A {
  return {
    ...actor,
    authMethod: 'api_token',
    reauthAt: null,
    tokenScopes: options.scopes ?? [],
    readOnlyToken: options.readOnly ?? false,
  };
}

export const MATRIX_ROLES: readonly Role[] = [
  'superadmin',
  'netadmin',
  'operator',
  'readonly',
  'customer_admin',
  'customer_user',
];

/**
 * Je Rolle der Rechte-Matrix ein Akteur: Betreiberrollen global, Kundenrollen beim
 * angegebenen Kunden. Grundlage der Matrix-Tests (ein Test je Zelle, A §2.4).
 */
export function actorsForMatrix(fixture: { customerId: number }): Record<Role, Actor> {
  return {
    superadmin: staffActor('superadmin'),
    netadmin: staffActor('netadmin'),
    operator: staffActor('operator'),
    readonly: staffActor('readonly'),
    customer_admin: customerActor('customer_admin', fixture.customerId),
    customer_user: customerActor('customer_user', fixture.customerId),
  };
}
