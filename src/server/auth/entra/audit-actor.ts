/**
 * Audit-Akteur für Vorgänge ohne angemeldete Session (Login, Einladung annehmen, Passwort-Reset):
 * Der Eintrag nennt den betroffenen Benutzer als Akteur (`actor_user_id`), ohne ihm Rechte zu geben.
 * Dieses Objekt dient ausschließlich `audit.record()` – nie einer Rechteprüfung.
 */
import 'server-only';
import type { Actor } from '../../authz/types';
import type { AuthMethod, UserType } from '../../contracts/enums';

export function userAuditActor(
  user: { id: number; type: UserType; customerId: number | null; displayName: string },
  meta: { ip: string | null; requestId: string },
  authMethod: AuthMethod = 'password',
): Actor {
  const base = {
    userId: user.id,
    displayName: user.displayName,
    grants: [],
    authMethod,
    mfa: false,
    reauthAt: null,
    tokenScopes: null,
    readOnlyToken: false,
    requestId: meta.requestId,
    ip: meta.ip,
  } as const;
  return user.type === 'customer' && user.customerId !== null
    ? { ...base, type: 'customer', customerId: user.customerId }
    : { ...base, type: 'staff', customerId: null };
}
