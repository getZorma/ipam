/**
 * `entra_role_mappings` – Entra-Claim (App-Rolle/Gruppe) → Rolle + Scope. Besitzer: AP-B2.
 */
import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { EntraClaimType, Role, ScopeType } from '../../contracts/enums';
import type { DbOrTx, Tx } from '../../db/client';
import { customers, entraRoleMappings, sites } from '../../db/schema';

export interface EntraMappingRow {
  id: number;
  claimType: EntraClaimType;
  claimValue: string;
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
  /** Standortcode bzw. Kundenname; `null` bei globalem Scope oder gelöschtem Ziel. */
  scopeLabel: string | null;
  /** Ziel des Scopes ist gelöscht (Soft-Delete) – Mapping wird beim Login ignoriert. */
  scopeDeleted: boolean;
}

const selection = {
  id: entraRoleMappings.id,
  claimType: entraRoleMappings.claimType,
  claimValue: entraRoleMappings.claimValue,
  role: entraRoleMappings.role,
  scopeType: entraRoleMappings.scopeType,
  siteId: entraRoleMappings.siteId,
  customerId: entraRoleMappings.customerId,
  siteCode: sites.code,
  siteDeletedAt: sites.deletedAt,
  customerName: customers.name,
  customerDeletedAt: customers.deletedAt,
};

type RawRow = {
  id: number;
  claimType: EntraClaimType;
  claimValue: string;
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
  siteCode: string | null;
  siteDeletedAt: Date | null;
  customerName: string | null;
  customerDeletedAt: Date | null;
};

function toRow(raw: RawRow): EntraMappingRow {
  return {
    id: raw.id,
    claimType: raw.claimType,
    claimValue: raw.claimValue,
    role: raw.role,
    scopeType: raw.scopeType,
    siteId: raw.siteId,
    customerId: raw.customerId,
    scopeLabel:
      raw.scopeType === 'site'
        ? (raw.siteCode ?? null)
        : raw.scopeType === 'customer'
          ? (raw.customerName ?? null)
          : null,
    scopeDeleted:
      (raw.scopeType === 'site' && (raw.siteCode === null || raw.siteDeletedAt !== null)) ||
      (raw.scopeType === 'customer' &&
        (raw.customerName === null || raw.customerDeletedAt !== null)),
  };
}

function baseQuery(db: DbOrTx) {
  return db
    .select(selection)
    .from(entraRoleMappings)
    .leftJoin(sites, eq(sites.id, entraRoleMappings.siteId))
    .leftJoin(customers, eq(customers.id, entraRoleMappings.customerId));
}

export async function listEntraMappings(db: DbOrTx): Promise<EntraMappingRow[]> {
  const rows = await baseQuery(db).orderBy(
    asc(entraRoleMappings.claimType),
    asc(entraRoleMappings.claimValue),
    asc(entraRoleMappings.id),
  );
  return rows.map(toRow);
}

export async function findEntraMapping(db: DbOrTx, id: number): Promise<EntraMappingRow | null> {
  const [row] = await baseQuery(db).where(eq(entraRoleMappings.id, id)).limit(1);
  return row ? toRow(row) : null;
}

/** Mappings, deren Claim im Token steht (App-Rollen und/oder Gruppen). */
export async function findEntraMappingsForClaims(
  db: DbOrTx,
  claims: { appRoles: readonly string[]; groups: readonly string[] },
): Promise<EntraMappingRow[]> {
  const conditions = [];
  if (claims.appRoles.length > 0) {
    conditions.push(
      and(
        eq(entraRoleMappings.claimType, 'app_role'),
        inArray(entraRoleMappings.claimValue, [...claims.appRoles]),
      ),
    );
  }
  if (claims.groups.length > 0) {
    conditions.push(
      and(
        eq(entraRoleMappings.claimType, 'group'),
        inArray(entraRoleMappings.claimValue, [...claims.groups]),
      ),
    );
  }
  if (conditions.length === 0) return [];
  const rows = await baseQuery(db)
    .where(or(...conditions))
    .orderBy(asc(entraRoleMappings.id));
  return rows.map(toRow);
}

export interface NewEntraMapping {
  claimType: EntraClaimType;
  claimValue: string;
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
}

export async function insertEntraMapping(
  tx: Tx,
  values: NewEntraMapping,
  userId: number | null,
): Promise<number> {
  const [result] = await tx
    .insert(entraRoleMappings)
    .values({ ...values, createdBy: userId, updatedBy: userId })
    .$returningId();
  return result!.id;
}

export async function deleteEntraMapping(tx: Tx, id: number): Promise<boolean> {
  const [result] = await tx.delete(entraRoleMappings).where(eq(entraRoleMappings.id, id));
  return result.affectedRows > 0;
}

/** Existiert ein lebender Standort bzw. Kunde für den Scope eines neuen Mappings? */
export async function scopeTargetExists(
  db: DbOrTx,
  scope: { type: 'site'; id: number } | { type: 'customer'; id: number },
): Promise<string | null> {
  if (scope.type === 'site') {
    const [row] = await db
      .select({ label: sites.code })
      .from(sites)
      .where(and(eq(sites.id, scope.id), isNull(sites.deletedAt)))
      .limit(1);
    return row?.label ?? null;
  }
  const [row] = await db
    .select({ label: customers.name })
    .from(customers)
    .where(and(eq(customers.id, scope.id), isNull(customers.deletedAt)))
    .limit(1);
  return row?.label ?? null;
}
