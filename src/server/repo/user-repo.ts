/**
 * Repo Benutzer und Rollenzuordnung (AP-06). Lesende Funktionen verlangen `Visibility`;
 * Schreiben nur in `withTx()`.
 *
 * Sichtbarkeit: Betreiber mit globalem Scope sehen alle Benutzer (`staffUsers = true`, Recht
 * `user.manage`) bzw. nur Kundenbenutzer (`staffUsers = false`, Recht `customer_user.manage`).
 * Kundenakteure sehen Benutzer, deren Heimat-Mandant zu ihren Kunden gehört. Betreiber mit
 * Standort-Scope verwalten keine Benutzer.
 */
import 'server-only';
import {
  type SQL,
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { Role, ScopeType, UserStatus, UserType } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import { customers, roleAssignments, sites, userIdentities, userTotp, users } from '../db/schema';
import type { RoleAssignmentRow, UserRow } from './rows';
import { likeEscape } from './site-repo';

const NOTHING = sql`FALSE`;

/** Filter, der festlegt, welche Benutzer ein Akteur überhaupt sieht. */
export function userVisibility(visibility: Visibility, staffUsers: boolean): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return staffUsers ? undefined : eq(users.type, 'customer');
    case 'customers':
      return inArray(users.customerId, [...visibility.customerIds]);
    case 'sites':
    case 'none':
      return NOTHING;
  }
}

export interface UserListFilter {
  type?: UserType;
  customerId?: number;
  status?: UserStatus;
  q?: string;
  includeDeleted?: boolean;
  limit: number;
  after?: { email: string; id: number } | null;
}

export async function listUsers(
  db: DbOrTx,
  visibility: Visibility,
  staffUsers: boolean,
  filter: UserListFilter,
): Promise<UserRow[]> {
  const conditions: (SQL | undefined)[] = [userVisibility(visibility, staffUsers)];
  if (!filter.includeDeleted) conditions.push(isNull(users.deletedAt));
  if (filter.type) conditions.push(eq(users.type, filter.type));
  if (filter.customerId) conditions.push(eq(users.customerId, filter.customerId));
  if (filter.status) conditions.push(eq(users.status, filter.status));
  if (filter.q) {
    const escaped = likeEscape(filter.q);
    conditions.push(
      or(
        like(users.email, `${escaped}%`),
        like(users.displayName, `%${escaped}%`),
        like(users.username, `${escaped}%`),
      ),
    );
  }
  if (filter.after) {
    conditions.push(
      or(
        sql`${users.email} > ${filter.after.email}`,
        and(eq(users.email, filter.after.email), sql`${users.id} > ${filter.after.id}`),
      ),
    );
  }
  return db
    .select()
    .from(users)
    .where(and(...conditions))
    .orderBy(asc(users.email), asc(users.id))
    .limit(filter.limit + 1);
}

/** Sichtbarer, nicht gelöschter Benutzer oder `null` (⇒ 404). */
export async function findUser(
  db: DbOrTx,
  visibility: Visibility,
  staffUsers: boolean,
  id: number,
): Promise<UserRow | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt), userVisibility(visibility, staffUsers)))
    .limit(1);
  return row ?? null;
}

/** Eigener Datensatz des angemeldeten Benutzers (`/me`); ohne Sichtbarkeitsfilter, nur nach ID. */
export async function findOwnUser(db: DbOrTx, id: number): Promise<UserRow | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .limit(1);
  return row ?? null;
}

export async function lockUser(tx: Tx, id: number): Promise<UserRow | null> {
  const [row] = await tx.select().from(users).where(eq(users.id, id)).for('update');
  return row ?? null;
}

export interface NewUser {
  type: UserType;
  customerId: number | null;
  email: string;
  username: string | null;
  displayName: string;
  locale: string;
  status: UserStatus;
  entraLinkPending: boolean;
}

export async function insertUser(tx: Tx, row: NewUser, actorId: number | null): Promise<number> {
  const [result] = await tx
    .insert(users)
    .values({ ...row, createdBy: actorId, updatedBy: actorId })
    .$returningId();
  return result!.id;
}

export async function updateUser(
  tx: Tx,
  id: number,
  patch: Partial<
    Pick<NewUser, 'username' | 'displayName' | 'locale' | 'status' | 'entraLinkPending'>
  >,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(users)
    .set({ ...patch, updatedBy: actorId })
    .where(eq(users.id, id));
}

export async function setUserDeleted(tx: Tx, id: number, actorId: number | null): Promise<void> {
  await tx
    .update(users)
    .set({ deletedAt: new Date(), deletedBy: actorId, updatedBy: actorId })
    .where(eq(users.id, id));
}

// --- Rollen ----------------------------------------------------------------------------

export interface RoleWithLabel {
  row: RoleAssignmentRow;
  /** Standortcode bzw. Kundenname; `null` bei global. */
  scopeLabel: string | null;
}

/** Rollen mehrerer Benutzer samt Anzeigename des Scopes. */
export async function rolesForUsers(
  db: DbOrTx,
  userIds: readonly number[],
): Promise<Map<number, RoleWithLabel[]>> {
  const result = new Map<number, RoleWithLabel[]>(userIds.map((id) => [id, []]));
  if (userIds.length === 0) return result;
  const rows = await db
    .select({ row: roleAssignments, siteCode: sites.code, customerName: customers.name })
    .from(roleAssignments)
    .leftJoin(sites, eq(sites.id, roleAssignments.siteId))
    .leftJoin(customers, eq(customers.id, roleAssignments.customerId))
    .where(inArray(roleAssignments.userId, [...userIds]))
    .orderBy(asc(roleAssignments.id));
  for (const r of rows) {
    result
      .get(r.row.userId)
      ?.push({ row: r.row, scopeLabel: r.siteCode ?? r.customerName ?? null });
  }
  return result;
}

export interface NewRoleAssignment {
  role: Role;
  scopeType: ScopeType;
  siteId: number | null;
  customerId: number | null;
}

/** Rollen des Benutzers sperren und lesen (für Änderungen). */
export async function lockRolesOfUser(tx: Tx, userId: number): Promise<RoleAssignmentRow[]> {
  return tx
    .select()
    .from(roleAssignments)
    .where(eq(roleAssignments.userId, userId))
    .orderBy(asc(roleAssignments.id))
    .for('update');
}

export async function deleteRoleAssignments(tx: Tx, ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.delete(roleAssignments).where(inArray(roleAssignments.id, [...ids]));
}

export async function insertRoleAssignments(
  tx: Tx,
  userId: number,
  rows: readonly NewRoleAssignment[],
  actorId: number | null,
): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .insert(roleAssignments)
    .values(rows.map((r) => ({ ...r, userId, source: 'manual' as const, createdBy: actorId })));
}

/** Wird jeder Standort/Kunde noch benötigt? Aktive (nicht gelöschte) Standorte. */
export async function liveSiteIds(db: DbOrTx, ids: readonly number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(inArray(sites.id, [...ids]), isNull(sites.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

export async function liveCustomerIds(db: DbOrTx, ids: readonly number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(inArray(customers.id, [...ids]), isNull(customers.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

export async function siteCodes(db: DbOrTx, ids: readonly number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: sites.id, code: sites.code })
    .from(sites)
    .where(inArray(sites.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.code]));
}

export async function customerLabels(
  db: DbOrTx,
  ids: readonly number[],
): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: customers.id, name: customers.name })
    .from(customers)
    .where(inArray(customers.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// --- Anhang für DTOs --------------------------------------------------------------------

export interface UserExtras {
  hasTotp: boolean;
  identities: { provider: 'entra'; emailAtLink: string | null; linkedAt: Date }[];
}

export async function extrasForUsers(
  db: DbOrTx,
  userIds: readonly number[],
): Promise<Map<number, UserExtras>> {
  const result = new Map<number, UserExtras>(
    userIds.map((id) => [id, { hasTotp: false, identities: [] }]),
  );
  if (userIds.length === 0) return result;
  const list = [...userIds];
  const totp = await db
    .select({ userId: userTotp.userId })
    .from(userTotp)
    .where(and(inArray(userTotp.userId, list), isNotNull(userTotp.confirmedAt)));
  for (const t of totp) result.get(t.userId)!.hasTotp = true;
  const identities = await db
    .select()
    .from(userIdentities)
    .where(inArray(userIdentities.userId, list))
    .orderBy(asc(userIdentities.id));
  for (const i of identities) {
    result.get(i.userId)!.identities.push({
      provider: i.provider,
      emailAtLink: i.emailAtLink,
      linkedAt: i.linkedAt,
    });
  }
  return result;
}

/** Hat der Benutzer ein Passwort oder eine verknüpfte Identität? (⇒ Anmeldung möglich, nicht mehr „eingeladen“.) */
export async function canSignIn(db: DbOrTx, user: UserRow): Promise<boolean> {
  if (user.passwordHash) return true;
  const [row] = await db
    .select({ n: count() })
    .from(userIdentities)
    .where(eq(userIdentities.userId, user.id));
  return (row?.n ?? 0) > 0;
}

// --- Letzter lokaler Superadmin ---------------------------------------------------------

/**
 * IDs der lokalen Superadmins: aktive, nicht gelöschte Betreiberkonten mit Passwort und einer
 * manuell vergebenen globalen Superadmin-Rolle. Entra-Rollen (`source = 'entra_*'`) zählen
 * nicht – der Notfallzugang muss ohne Entra funktionieren (Gesamtplan §3).
 *
 * Sperrt die betroffenen Rollenzeilen (`FOR UPDATE`), damit zwei gleichzeitige Änderungen an
 * verschiedenen Superadmins nicht beide „es gibt ja noch einen anderen“ annehmen.
 */
export async function lockLocalSuperadmins(tx: Tx): Promise<number[]> {
  const rows = await tx
    .select({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.role, 'superadmin'),
        eq(roleAssignments.source, 'manual'),
        eq(users.type, 'staff'),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
        isNotNull(users.passwordHash),
      ),
    )
    .for('update');
  return [...new Set(rows.map((r) => r.userId))];
}
