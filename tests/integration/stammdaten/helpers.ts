import { eq, and, desc } from 'drizzle-orm';
import { PERMISSION_MATRIX } from '@/server/authz/permissions';
import type { Permission } from '@/server/authz/permissions';
import type { Role } from '@/server/contracts/enums';
import { getDb } from '@/server/db/client';
import { auditLog } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { actorsForMatrix } from '@tests/factories';

/** Letzter Audit-Eintrag zu Objekt und Aktion. */
export async function lastAudit(entityType: string, entityId: number, action?: string) {
  const [row] = await getDb()
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, entityType as never),
        eq(auditLog.entityId, entityId),
        action ? eq(auditLog.action, action) : undefined,
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(1);
  return row;
}

export const isAllowedByMatrix = (permission: Permission, role: Role) =>
  PERMISSION_MATRIX.find((r) => r.permission === permission)!.cells[role] !== 'deny';

/**
 * Prüft je Rolle der Matrix: Zelle `deny` ⇒ `ForbiddenError`, sonst kein Fehler.
 * `run` führt die Aktion mit dem Akteur aus.
 */
export async function expectMatrix(
  permission: Permission,
  customerId: number,
  run: (actor: ReturnType<typeof actorsForMatrix>[Role], role: Role) => Promise<unknown>,
  options: { allowedRoles?: readonly Role[] } = {},
) {
  const actors = actorsForMatrix({ customerId });
  const results: Record<string, string> = {};
  for (const [role, actor] of Object.entries(actors) as [Role, (typeof actors)[Role]][]) {
    try {
      await run(actor, role);
      results[role] = 'allowed';
    } catch (error) {
      if (error instanceof ForbiddenError) results[role] = 'forbidden';
      else if (error instanceof NotFoundError) results[role] = 'not_found';
      else throw error;
    }
  }
  const expected = Object.fromEntries(
    (Object.keys(actors) as Role[]).map((role) => [
      role,
      (
        options.allowedRoles
          ? options.allowedRoles.includes(role)
          : isAllowedByMatrix(permission, role)
      )
        ? 'allowed'
        : 'forbidden',
    ]),
  );
  return { results, expected };
}
