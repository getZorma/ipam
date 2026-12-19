/**
 * Aufbau des `Actor` (Plan A §2.4) – Besitzer AP-02.
 *
 * Ein Actor entsteht nur hier: aus dem Auth-Kontext (B liefert `userId`, `authMethod` …) plus
 * `role_assignments`. Die Dev-Attrappe aus AP-00 liefert die Grants direkt mit.
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getAuthContext } from '../auth/context';
import type { AuthContext } from '../contracts/auth';
import { ForbiddenError, NotImplementedError, UnauthenticatedError } from '../errors';
import type { Actor, CustomerActor, Grant, StaffActor } from './types';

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
  return { ...base, type: 'staff', customerId: null };
}

/**
 * Lädt die Rollen des Benutzers und baut den Actor. AP-02: `role_assignments` lesen
 * (nur Grants, die zu `userType` passen – `isValidRoleScope()`), gelöschte Standorte/Kunden
 * ausfiltern.
 */
export async function loadActor(context: AuthContext): Promise<Actor> {
  if (context.devGrants) return buildActor(context, context.devGrants);
  throw new NotImplementedError('AP-02', 'loadActor');
}

/** Actor des aktuellen Requests oder `null`; je Request gecacht. */
export const getActor = cache(async (): Promise<Actor | null> => {
  const context = await getAuthContext();
  return context ? loadActor(context) : null;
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
  if (actor.type !== 'staff') redirect('/portal');
  return actor;
}

/** Für Seiten und Layouts der Route-Group `(portal)`. */
export async function requirePortalPage(): Promise<CustomerActor> {
  const actor = await getActor();
  if (!actor) redirect('/login');
  if (actor.type !== 'customer') redirect('/');
  return actor;
}

/** Für Seiten beider Zielgruppen (z. B. `/account/security`). */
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
