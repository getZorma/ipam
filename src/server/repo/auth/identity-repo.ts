/**
 * Externe Identitäten (`user_identities`) und die Benutzer-Abfragen, die Entra-Login,
 * JIT-Provisioning und Rollen-Sync brauchen. Besitzer: AP-B2.
 *
 * Identitätsschlüssel ist immer `(provider, tenant_id, subject)` – nie die E-Mail (B §1.2).
 */
import 'server-only';
import { and, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Scope } from '../../authz/types';
import type {
  CustomerStatus,
  IdentityProvider,
  Role,
  RoleSource,
  UserStatus,
  UserType,
} from '../../contracts/enums';
import type { DbOrTx, Tx } from '../../db/client';
import { customers, roleAssignments, userIdentities, users } from '../../db/schema';

export type IdentityRow = typeof userIdentities.$inferSelect;

/** Benutzer mit den Feldern, die eine Anmeldung prüft. */
export interface AuthUserRow {
  id: number;
  type: UserType;
  customerId: number | null;
  email: string;
  displayName: string;
  locale: string;
  status: UserStatus;
  hasPassword: boolean;
  entraLinkPending: boolean;
  deleted: boolean;
  customerStatus: CustomerStatus | null;
  customerDeleted: boolean;
}

const authUserSelection = {
  id: users.id,
  type: users.type,
  customerId: users.customerId,
  email: users.email,
  displayName: users.displayName,
  locale: users.locale,
  status: users.status,
  passwordHash: users.passwordHash,
  entraLinkPending: users.entraLinkPending,
  deletedAt: users.deletedAt,
  customerStatus: customers.status,
  customerDeletedAt: customers.deletedAt,
};

type RawAuthUser = {
  id: number;
  type: UserType;
  customerId: number | null;
  email: string;
  displayName: string;
  locale: string;
  status: UserStatus;
  passwordHash: string | null;
  entraLinkPending: boolean;
  deletedAt: Date | null;
  customerStatus: CustomerStatus | null;
  customerDeletedAt: Date | null;
};

function toAuthUser(raw: RawAuthUser): AuthUserRow {
  return {
    id: raw.id,
    type: raw.type,
    customerId: raw.customerId,
    email: raw.email,
    displayName: raw.displayName,
    locale: raw.locale,
    status: raw.status,
    hasPassword: raw.passwordHash !== null,
    entraLinkPending: raw.entraLinkPending,
    deleted: raw.deletedAt !== null,
    customerStatus: raw.customerStatus,
    customerDeleted: raw.customerDeletedAt !== null,
  };
}

function authUserQuery(db: DbOrTx) {
  return db
    .select(authUserSelection)
    .from(users)
    .leftJoin(customers, eq(customers.id, users.customerId));
}

/** Darf sich dieser Benutzer anmelden? (aktiv, nicht gelöscht, Kunde aktiv) */
export function isLoginAllowed(user: AuthUserRow): boolean {
  if (user.deleted || user.status !== 'active') return false;
  if (user.type === 'customer') {
    return user.customerStatus === 'active' && !user.customerDeleted;
  }
  return true;
}

export async function findAuthUserById(db: DbOrTx, userId: number): Promise<AuthUserRow | null> {
  const [row] = await authUserQuery(db).where(eq(users.id, userId)).limit(1);
  return row ? toAuthUser(row) : null;
}

/** Lebender Benutzer mit dieser (normalisierten) E-Mail-Adresse. */
export async function findLiveUserByEmail(db: DbOrTx, email: string): Promise<AuthUserRow | null> {
  const [row] = await authUserQuery(db)
    .where(and(eq(users.email, email.toLowerCase()), isNull(users.deletedAt)))
    .limit(1);
  return row ? toAuthUser(row) : null;
}

export async function findIdentity(
  db: DbOrTx,
  provider: IdentityProvider,
  tenantId: string,
  subject: string,
): Promise<{ identity: IdentityRow; user: AuthUserRow } | null> {
  const [row] = await db
    .select({ identity: userIdentities, user: authUserSelection })
    .from(userIdentities)
    .innerJoin(users, eq(users.id, userIdentities.userId))
    .leftJoin(customers, eq(customers.id, users.customerId))
    .where(
      and(
        eq(userIdentities.provider, provider),
        eq(userIdentities.tenantId, tenantId),
        eq(userIdentities.subject, subject),
      ),
    )
    .limit(1);
  return row ? { identity: row.identity, user: toAuthUser(row.user) } : null;
}

export async function listIdentitiesForUser(db: DbOrTx, userId: number): Promise<IdentityRow[]> {
  return db.select().from(userIdentities).where(eq(userIdentities.userId, userId));
}

export async function insertIdentity(
  tx: Tx,
  values: {
    userId: number;
    provider: IdentityProvider;
    tenantId: string;
    subject: string;
    emailAtLink: string | null;
  },
): Promise<number> {
  const [result] = await tx
    .insert(userIdentities)
    .values({ ...values, lastLoginAt: null })
    .$returningId();
  return result!.id;
}

export async function deleteIdentities(
  tx: Tx,
  userId: number,
  provider: IdentityProvider,
): Promise<number> {
  const [result] = await tx
    .delete(userIdentities)
    .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, provider)));
  return result.affectedRows;
}

export async function touchIdentityLogin(tx: Tx, identityId: number, now: Date): Promise<void> {
  await tx
    .update(userIdentities)
    .set({ lastLoginAt: now })
    .where(eq(userIdentities.id, identityId));
}

/** Legt einen per Entra provisionierten Benutzer an (aktiv, ohne lokales Passwort). */
export async function insertEntraUser(
  tx: Tx,
  values: {
    type: UserType;
    customerId: number | null;
    email: string;
    displayName: string;
  },
): Promise<number> {
  const [result] = await tx
    .insert(users)
    .values({
      type: values.type,
      customerId: values.customerId,
      email: values.email.toLowerCase(),
      displayName: values.displayName,
      status: 'active',
      passwordHash: null,
      entraLinkPending: false,
    })
    .$returningId();
  return result!.id;
}

/** Name (und ggf. E-Mail), letzte Anmeldung, Vormerkung löschen – nach erfolgreichem Login. */
export async function updateUserAfterEntraLogin(
  tx: Tx,
  userId: number,
  values: { displayName: string; email?: string; now: Date },
): Promise<void> {
  await tx
    .update(users)
    .set({
      displayName: values.displayName,
      ...(values.email ? { email: values.email.toLowerCase() } : {}),
      entraLinkPending: false,
      lastLoginAt: values.now,
    })
    .where(eq(users.id, userId));
}

export async function setEntraLinkPending(tx: Tx, userId: number, pending: boolean): Promise<void> {
  await tx.update(users).set({ entraLinkPending: pending }).where(eq(users.id, userId));
}

/** Ist die E-Mail-Adresse von einem anderen lebenden Benutzer belegt? */
export async function isEmailTaken(
  db: DbOrTx,
  email: string,
  exceptUserId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.email, email.toLowerCase()),
        isNull(users.deletedAt),
        sql`${users.id} <> ${exceptUserId}`,
      ),
    )
    .limit(1);
  return !!row;
}

// --- Rollen aus Entra -------------------------------------------------------------------

export interface GrantRow {
  role: Role;
  scope: Scope;
  source: RoleSource;
}

function scopeColumns(scope: Scope) {
  return {
    scopeType: scope.type,
    siteId: scope.type === 'site' ? scope.siteId : null,
    customerId: scope.type === 'customer' ? scope.customerId : null,
  };
}

export async function listRoleAssignments(db: DbOrTx, userId: number): Promise<GrantRow[]> {
  const rows = await db
    .select({
      role: roleAssignments.role,
      scopeType: roleAssignments.scopeType,
      siteId: roleAssignments.siteId,
      customerId: roleAssignments.customerId,
      source: roleAssignments.source,
    })
    .from(roleAssignments)
    .where(eq(roleAssignments.userId, userId));
  return rows.map((row) => ({
    role: row.role,
    source: row.source,
    scope:
      row.scopeType === 'site'
        ? { type: 'site', siteId: row.siteId! }
        : row.scopeType === 'customer'
          ? { type: 'customer', customerId: row.customerId! }
          : { type: 'global' },
  }));
}

/**
 * Ersetzt alle Rollen mit `source = 'entra_*'` durch `grants`. Manuelle Zuweisungen bleiben
 * unberührt; eine Entra-Rolle, die es manuell schon gibt, wird nicht doppelt angelegt.
 */
export async function replaceEntraRoles(
  tx: Tx,
  userId: number,
  grants: readonly { role: Role; scope: Scope; source: 'entra_app_role' | 'entra_group' }[],
): Promise<void> {
  await tx
    .delete(roleAssignments)
    .where(
      and(
        eq(roleAssignments.userId, userId),
        inArray(roleAssignments.source, ['entra_app_role', 'entra_group']),
      ),
    );
  if (grants.length === 0) return;
  await tx
    .insert(roleAssignments)
    .values(
      grants.map((grant) => ({
        userId,
        role: grant.role,
        source: grant.source,
        ...scopeColumns(grant.scope),
      })),
    )
    // Manuell vorhandene Kombination (UNIQUE) bleibt manuell.
    .onDuplicateKeyUpdate({ set: { source: sql`${roleAssignments.source}` } });
}

/** Lebende, aktive Superadmins mit lokalem Passwort und manueller Rolle (Notfallzugang). */
export async function countLocalSuperadmins(db: DbOrTx): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(users)
    .innerJoin(roleAssignments, eq(roleAssignments.userId, users.id))
    .where(
      and(
        isNull(users.deletedAt),
        eq(users.status, 'active'),
        eq(users.type, 'staff'),
        isNotNull(users.passwordHash),
        eq(roleAssignments.role, 'superadmin'),
        eq(roleAssignments.source, 'manual'),
      ),
    );
  return row?.n ?? 0;
}
