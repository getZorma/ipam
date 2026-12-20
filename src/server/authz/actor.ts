/**
 * Aufbau des `Actor` (Plan A §2.4) – Besitzer AP-02.
 *
 * Ein Actor entsteht nur hier: aus dem Auth-Kontext (B liefert `userId`, `authMethod` …) plus
 * `role_assignments`. Client-Eingaben fließen nie ein. Die Dev-Attrappe aus AP-00 liefert die
 * Grants direkt mit (nur mit `IPAM_DEV_AUTH=1` außerhalb der Produktion).
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { MFA_SETUP_PATH, getAuthContext, requiresMfaSetup } from '../auth/context';
import { isDevAuthEnabled } from '../auth/dev-auth';
import type { AuthContext } from '../contracts/auth';
import type { UserType } from '../contracts/enums';
import { ForbiddenError, UnauthenticatedError } from '../errors';
import { type RoleGrantRow, listRoleGrants } from '../repo/role-assignment-repo';
import { isValidRoleScope } from './roles';
import type { Actor, CustomerActor, Grant, Scope, StaffActor } from './types';

function buildActor(context: AuthContext, grants: readonly Grant[]): Actor {
  const base = {
    userId: context.userId,
    displayName: context.displayName,
    grants,
    authMethod: context.authMethod,
    mfa: context.mfa,
    reauthAt: context.reauthAt,
    tokenScopes: context.tokenScopes,
    readOnlyToken: context.readOnlyToken,
    requestId: context.requestId,
    ip: context.ip,
  };
  if (context.userType === 'customer') {
    if (context.customerId === null) throw new Error('Kundenbenutzer ohne customerId');
    return { ...base, type: 'customer', customerId: context.customerId };
  }
  if (context.customerId !== null) throw new Error('Betreiber-Konto mit customerId');
  return { ...base, type: 'staff', customerId: null };
}

function scopeOf(row: RoleGrantRow): Scope | null {
  switch (row.scopeType) {
    case 'global':
      return row.siteId === null && row.customerId === null ? { type: 'global' } : null;
    case 'site':
      return row.siteId !== null && row.customerId === null && !row.siteDeleted
        ? { type: 'site', siteId: row.siteId }
        : null;
    case 'customer':
      return row.customerId !== null && row.siteId === null && !row.customerDeleted
        ? { type: 'customer', customerId: row.customerId }
        : null;
    default:
      return null;
  }
}

const scopeKey = (scope: Scope): string =>
  scope.type === 'global'
    ? 'global'
    : scope.type === 'site'
      ? `site:${scope.siteId}`
      : `customer:${scope.customerId}`;

/**
 * Zeilen aus `role_assignments` → wirksame Grants. Verworfen werden (fail-closed):
 * - Kombinationen, die nicht zum Benutzertyp passen (`isValidRoleScope()`), z. B. eine
 *   Betreiberrolle an einem Kundenkonto oder ein Kunden-Scope an einem Betreiber-Konto;
 * - Zuweisungen, deren Standort bzw. Kunde gelöscht ist;
 * - widersprüchliche Scope-Spalten und Dubletten.
 */
export function grantsFromRows(userType: UserType, rows: readonly RoleGrantRow[]): Grant[] {
  const seen = new Set<string>();
  const grants: Grant[] = [];
  for (const row of rows) {
    if (!isValidRoleScope(userType, row.role, row.scopeType)) continue;
    const scope = scopeOf(row);
    if (!scope) continue;
    const key = `${row.role}@${scopeKey(scope)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    grants.push({ role: row.role, scope, source: row.source });
  }
  return grants;
}

/**
 * Lädt die Rollen des Benutzers und baut den Actor: `role_assignments` lesen, nur Grants, die
 * zu `userType` passen, gelöschte Standorte/Kunden ausgefiltert. Ein Benutzer ohne wirksame
 * Grants ist angemeldet, darf und sieht aber nichts.
 */
export async function loadActor(context: AuthContext): Promise<Actor> {
  if (context.devGrants) {
    // Grants ohne Datenbank gibt es ausschließlich in der Dev-Attrappe.
    if (!isDevAuthEnabled()) throw new UnauthenticatedError();
    return buildActor(context, grantsFromDev(context.userType, context.devGrants));
  }
  const rows = await listRoleGrants(context.userId);
  return buildActor(context, grantsFromRows(context.userType, rows));
}

/** Auch Dev-Grants laufen durch dieselbe Typprüfung. */
function grantsFromDev(userType: UserType, grants: readonly Grant[]): Grant[] {
  return grants.filter((grant) => isValidRoleScope(userType, grant.role, grant.scope.type));
}

/** Akteure, deren Konto 2FA erst einrichten muss (erzwungen, aber noch nicht eingerichtet). */
const mfaSetupPending = new WeakSet<Actor>();

/**
 * Muss dieser Akteur 2FA erst einrichten? Solche Akteure sind angemeldet, tragen aber keine
 * Rollen (dürfen und sehen nichts) – die Wrapper lassen für sie nur Vorgänge mit
 * `allowDuringMfaSetup` zu, die Seiten leiten zur Einrichtung.
 */
export function isMfaSetupPending(actor: Actor): boolean {
  return mfaSetupPending.has(actor);
}

/** Actor des aktuellen Requests oder `null`; je Request gecacht. */
export const getActor = cache(async (): Promise<Actor | null> => {
  const context = await getAuthContext();
  if (!context) return null;
  if (requiresMfaSetup(context)) {
    // Ohne Rollen: Auch Code, der an den Wrappern vorbei einen Service aufruft (Seiten),
    // erhält für dieses Konto weder Rechte noch Daten.
    const restricted = buildActor(context, []);
    mfaSetupPending.add(restricted);
    return restricted;
  }
  return loadActor(context);
});

/** Für Services/Handler: wirft `UnauthenticatedError` (401). */
export async function requireActor(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) throw new UnauthenticatedError();
  return actor;
}

/**
 * Für Seiten und Layouts der Route-Group `(staff)`: leitet Unangemeldete zum Login und
 * Kundenbenutzer ins Portal. Dient der Bedienführung – die Sicherheit liegt in den Services.
 */
export async function requireStaffPage(): Promise<StaffActor> {
  const actor = await getActor();
  if (!actor) redirect('/login');
  if (isMfaSetupPending(actor)) redirect(MFA_SETUP_PATH);
  if (actor.type !== 'staff') redirect('/portal');
  return actor;
}

/** Für Seiten und Layouts der Route-Group `(portal)`. */
export async function requirePortalPage(): Promise<CustomerActor> {
  const actor = await getActor();
  if (!actor) redirect('/login');
  if (isMfaSetupPending(actor)) redirect(MFA_SETUP_PATH);
  if (actor.type !== 'customer') redirect('/');
  return actor;
}

/**
 * Für Seiten beider Zielgruppen (z. B. `/account/security`). Auch für Konten erreichbar, die
 * 2FA erst einrichten müssen – dort findet die Einrichtung statt.
 */
export async function requireAnyPage(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) redirect('/login');
  return actor;
}

/**
 * Systemakteur für Jobs und Skripte (Scheduler, Import-Commit im Hintergrund, Seed).
 * Jeder Aufruf nennt den Grund; im Audit erscheint er als `actor_type = 'system'`.
 */
export function systemActor(reason: string, requestId = 'system'): StaffActor {
  if (!reason.trim()) throw new Error('systemActor() verlangt eine Begründung');
  return {
    type: 'staff',
    customerId: null,
    userId: 0,
    displayName: `System: ${reason}`,
    grants: [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
    authMethod: 'system',
    mfa: false,
    reauthAt: null,
    tokenScopes: null,
    readOnlyToken: false,
    requestId,
    ip: null,
  };
}

/** Zielgruppen-Prüfung für Wrapper. */
export function assertAudience(actor: Actor, audience: 'staff' | 'customer' | undefined): void {
  if (audience && actor.type !== audience) throw new ForbiddenError();
}
