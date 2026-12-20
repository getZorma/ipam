/**
 * Lesezugriff auf `role_assignments` für den Aufbau des `Actor` (Plan A §2.4) – Besitzer AP-02.
 *
 * Diese Abfrage ist bewusst die einzige Stelle, die Rollen ohne `Visibility` liest: Sie läuft,
 * bevor es einen Akteur (und damit eine Sicht) gibt. Schreibzugriffe auf Rollen gehören zu
 * AP-06 (`user-repo`) bzw. AP-B2 (Entra-Sync).
 */
import 'server-only';
import { asc, eq } from 'drizzle-orm';
import type { Role, RoleSource, ScopeType } from '../contracts/enums';
import { type DbOrTx, getDb } from '../db/client';
import { customers, roleAssignments, sites } from '../db/schema';

export interface RoleGrantRow {
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
  source: RoleSource;
  /** Standort des Scopes ist gelöscht (Soft-Delete). */
  siteDeleted: boolean;
  /** Kunde des Scopes ist gelöscht (Soft-Delete). */
  customerDeleted: boolean;
}

/**
 * Alle Rollenzuweisungen eines Benutzers samt Zustand des Scope-Objekts. Die fachliche
 * Filterung (passender Benutzertyp, gelöschte Scopes) macht `loadActor()`, damit sie an
 * einer Stelle steht und ohne Datenbank testbar ist.
 */
export async function listRoleGrants(
  userId: number,
  db: DbOrTx = getDb(),
): Promise<RoleGrantRow[]> {
  const rows = await db
    .select({
      role: roleAssignments.role,
      scopeType: roleAssignments.scopeType,
      siteId: roleAssignments.siteId,
      customerId: roleAssignments.customerId,
      source: roleAssignments.source,
      siteDeletedAt: sites.deletedAt,
      customerDeletedAt: customers.deletedAt,
    })
    .from(roleAssignments)
    .leftJoin(sites, eq(sites.id, roleAssignments.siteId))
    .leftJoin(customers, eq(customers.id, roleAssignments.customerId))
    .where(eq(roleAssignments.userId, userId))
    .orderBy(asc(roleAssignments.id));

  return rows.map((row) => ({
    role: row.role,
    scopeType: row.scopeType,
    siteId: row.siteId,
    customerId: row.customerId,
    source: row.source,
    siteDeleted: row.siteDeletedAt !== null,
    customerDeleted: row.customerDeletedAt !== null,
  }));
}
