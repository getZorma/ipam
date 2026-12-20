/**
 * `userService` (AP-06): Benutzer, Rollen und Scopes.
 *
 * Wer darf was (Matrix Zeilen 20 und 21):
 *  - Betreiberkonten und Rollen verwaltet nur der Superadmin (`user.manage`).
 *  - Kundenbenutzer verwalten Superadmin und Netzadmin (global) sowie der Kunde-Admin im
 *    eigenen Mandanten (`customer_user.manage`, dort nur die Rollen KA/KB/RO).
 *  - Der Operator verwaltet keine Benutzer. Nicht sichtbare Benutzer ⇒ 404.
 *
 * Kombinationen aus Benutzertyp, Rolle und Scope prüft ausschließlich `isValidRoleScope()`
 * (⇒ 409 `invalid_role_scope`). Der letzte lokale Superadmin bleibt immer erhalten
 * (`last_superadmin`); Rollen aus Entra (`source = 'entra_*'`) sind nicht änderbar
 * (`managed_by_entra`). Deaktivieren, Löschen und Rollenänderung beenden die Sessions.
 */
import 'server-only';
import { audit } from '../audit';
import { accountService } from '../auth/account-service';
import { sessionService } from '../auth/session-service';
import { can, listPermissions, requirePermission } from '../authz/can';
import { CUSTOMER_ASSIGNABLE_ROLES, isValidRoleScope } from '../authz/roles';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { Id, Page } from '../contracts/common';
import type { UserStatus, UserType } from '../contracts/enums';
import {
  type CreateCustomerUserInput,
  type CreateUserInput,
  type CreateUserResult,
  type MeDto,
  type RoleAssignmentDto,
  type RoleAssignmentInput,
  type SetCustomerUserRoleInput,
  type SetUserRolesInput,
  type UpdateUserInput,
  type UserCustomerDto,
  type UserDtoFor,
  type UserListQuery,
  type UserService,
  type UserStaffDto,
  DEFAULT_LOCALE,
  LOCALES,
  type Locale,
} from '../contracts/users';
import type { DbOrTx, Tx } from '../db/client';
import { isDuplicateEntry, mapDbError } from '../db/errors';
import { withTx } from '../db/tx';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UpstreamUnavailableError,
  ValidationError,
} from '../errors';
import { getEnv } from '../config/env';
import { buildPage, decodeCursor } from '../http/pagination';
import { logger } from '../log';
import { withMockFallback } from '../mocks/fallback';
import { findCustomer, readDb } from '../repo/base';
import type { RoleAssignmentRow, UserRow } from '../repo/rows';
import {
  type NewRoleAssignment,
  type RoleWithLabel,
  type UserExtras,
  canSignIn,
  customerLabels,
  deleteRoleAssignments,
  extrasForUsers,
  findOwnUser,
  findUser,
  insertRoleAssignments,
  insertUser,
  listUsers,
  liveCustomerIds,
  liveSiteIds,
  lockLocalSuperadmins,
  lockRolesOfUser,
  lockUser,
  rolesForUsers,
  setUserDeleted,
  siteCodes,
  updateUser,
} from '../repo/user-repo';
import { actorId, iso, isoOrNull, userCursorSchema } from './stammdaten-shared';

// --- DTOs -------------------------------------------------------------------------------

const asLocale = (value: string): Locale =>
  (LOCALES as readonly string[]).includes(value) ? (value as Locale) : DEFAULT_LOCALE;

function scopeOf(row: Pick<RoleAssignmentRow, 'scopeType' | 'siteId' | 'customerId'>) {
  if (row.scopeType === 'site') return { type: 'site' as const, siteId: row.siteId! };
  if (row.scopeType === 'customer')
    return { type: 'customer' as const, customerId: row.customerId! };
  return { type: 'global' as const };
}

const toRoleDto = ({ row, scopeLabel }: RoleWithLabel): RoleAssignmentDto => ({
  role: row.role,
  scope: scopeOf(row),
  scopeLabel,
  source: row.source,
});

export function toUserStaffDto(
  row: UserRow,
  roles: readonly RoleWithLabel[],
  extras: UserExtras,
  customerName: string | null,
): UserStaffDto {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    status: row.status,
    lastLoginAt: isoOrNull(row.lastLoginAt),
    roles: roles.map(toRoleDto),
    hasTotp: extras.hasTotp,
    type: row.type,
    customer:
      row.customerId !== null
        ? { id: row.customerId, label: customerName ?? String(row.customerId) }
        : null,
    username: row.username,
    locale: asLocale(row.locale),
    hasPassword: row.passwordHash !== null,
    mustChangePassword: row.mustChangePassword,
    entraLinkPending: row.entraLinkPending,
    identities: extras.identities.map((i) => ({
      provider: i.provider,
      emailAtLink: i.emailAtLink,
      linkedAt: iso(i.linkedAt),
    })),
    deletedAt: isoOrNull(row.deletedAt),
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

/** Kundensicht: nur Rollen bei Kunden des Akteurs, keine Betreiberfelder. */
export function toUserCustomerDto(
  row: UserRow,
  roles: readonly RoleWithLabel[],
  extras: UserExtras,
  visibleCustomerIds: readonly number[],
): UserCustomerDto {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    status: row.status,
    lastLoginAt: isoOrNull(row.lastLoginAt),
    roles: roles
      .filter(
        (r) => r.row.scopeType === 'customer' && visibleCustomerIds.includes(r.row.customerId!),
      )
      .map(toRoleDto),
    hasTotp: extras.hasTotp,
  };
}

/** Baut die DTOs zu Zeilen (Rollen, 2FA, Identitäten und Kundennamen in je einer Abfrage). */
async function buildDtos<A extends Actor>(
  db: DbOrTx,
  actor: A,
  rows: readonly UserRow[],
): Promise<UserDtoFor<A>[]> {
  const ids = rows.map((r) => r.id);
  const [roles, extras, labels] = await Promise.all([
    rolesForUsers(db, ids),
    extrasForUsers(db, ids),
    customerLabels(
      db,
      rows.flatMap((r) => (r.customerId !== null ? [r.customerId] : [])),
    ),
  ]);
  const visibleCustomerIds = actor.grants.flatMap((g) =>
    g.scope.type === 'customer' ? [g.scope.customerId] : [],
  );
  return rows.map((row) => {
    const rowRoles = roles.get(row.id) ?? [];
    const rowExtras = extras.get(row.id) ?? { hasTotp: false, identities: [] };
    return (
      actor.type === 'staff'
        ? toUserStaffDto(row, rowRoles, rowExtras, labels.get(row.customerId ?? -1) ?? null)
        : toUserCustomerDto(row, rowRoles, rowExtras, visibleCustomerIds)
    ) as UserDtoFor<A>;
  });
}

async function buildDto<A extends Actor>(db: DbOrTx, actor: A, row: UserRow) {
  return (await buildDtos(db, actor, [row]))[0]!;
}

// --- Rechte und Laden -------------------------------------------------------------------

const managesUsers = (actor: Actor) => can(actor, 'user.manage');
const managesAny = (actor: Actor) =>
  can(actor, 'user.manage') || can(actor, 'customer_user.manage');

/** Recht, das für dieses Benutzerkonto nötig ist (Zeile 21 für Betreiber, Zeile 20 für Kunden). */
function requireManage(actor: Actor, target: Pick<UserRow, 'type' | 'customerId'>): void {
  if (target.type === 'staff') {
    requirePermission(actor, 'user.manage');
  } else {
    requirePermission(actor, 'customer_user.manage', {
      siteId: null,
      customerId: target.customerId,
    });
  }
}

/** Sichtbaren Benutzer laden (sonst 404) und das Verwaltungsrecht am geladenen Objekt prüfen. */
async function loadManaged(actor: Actor, id: Id): Promise<UserRow> {
  if (!managesAny(actor)) throw new ForbiddenError({ details: { permission: 'user.manage' } });
  const row = await findUser(readDb(), visibilityFor(actor), managesUsers(actor), id);
  if (!row) throw new NotFoundError('user');
  requireManage(actor, row);
  return row;
}

async function loadCustomerForManage(actor: Actor, customerId: Id) {
  const customer = await findCustomer(readDb(), visibilityFor(actor), customerId);
  if (!customer) throw new NotFoundError('customer');
  requirePermission(actor, 'customer_user.manage', { siteId: null, customerId: customer.id });
  return customer;
}

const missing = (path: string): ValidationError =>
  new ValidationError([{ path, code: 'required', message: 'required' }]);

// --- Rollenprüfung ----------------------------------------------------------------------

interface ResolvedRole extends NewRoleAssignment {
  key: string;
}

const roleKey = (role: string, scopeType: string, scopeId: number | null) =>
  `${role}|${scopeType}|${scopeId ?? 0}`;

/**
 * Prüft Rollen eines Benutzertyps: Kombination (`isValidRoleScope`), Existenz der Standorte und
 * Kunden (IDs kommen aus dem Client) und entfernt Dubletten.
 */
async function resolveRoles(
  db: DbOrTx,
  userType: UserType,
  inputs: readonly RoleAssignmentInput[],
): Promise<ResolvedRole[]> {
  const siteIds: number[] = [];
  const customerIds: number[] = [];
  for (const { role, scope } of inputs) {
    if (!isValidRoleScope(userType, role, scope.type)) {
      throw new ConflictError('invalid_role_scope', { details: { role, scope: scope.type } });
    }
    if (scope.type === 'site') siteIds.push(scope.siteId);
    if (scope.type === 'customer') customerIds.push(scope.customerId);
  }
  const [liveSites, liveCustomers] = await Promise.all([
    liveSiteIds(db, siteIds),
    liveCustomerIds(db, customerIds),
  ]);
  const result = new Map<string, ResolvedRole>();
  for (const { role, scope } of inputs) {
    const siteId = scope.type === 'site' ? scope.siteId : null;
    const customerId = scope.type === 'customer' ? scope.customerId : null;
    if (siteId !== null && !liveSites.has(siteId)) throw new NotFoundError('site');
    if (customerId !== null && !liveCustomers.has(customerId)) throw new NotFoundError('customer');
    const key = roleKey(role, scope.type, siteId ?? customerId);
    result.set(key, { key, role, scopeType: scope.type, siteId, customerId });
  }
  return [...result.values()];
}

const keyOfRow = (row: RoleAssignmentRow) =>
  roleKey(row.role, row.scopeType, row.siteId ?? row.customerId);

const describeRoles = (
  rows: readonly {
    role: string;
    scopeType: string;
    siteId: number | null;
    customerId: number | null;
  }[],
) =>
  rows
    .map(
      (r) =>
        `${r.role}@${r.scopeType}${(r.siteId ?? r.customerId) ? `:${r.siteId ?? r.customerId}` : ''}`,
    )
    .sort();

/** Der letzte lokale Superadmin darf weder verschwinden noch seine Rolle verlieren. */
async function assertSuperadminRemains(tx: Tx, targetId: Id): Promise<void> {
  const local = await lockLocalSuperadmins(tx);
  if (local.includes(targetId) && local.every((id) => id === targetId)) {
    throw new ConflictError('last_superadmin');
  }
}

// --- Schreiben --------------------------------------------------------------------------

function mapUserWriteError(error: unknown): never {
  if (isDuplicateEntry(error)) {
    const message = String(
      (error as { cause?: { sqlMessage?: string }; sqlMessage?: string })?.cause?.sqlMessage ??
        (error as { sqlMessage?: string })?.sqlMessage ??
        '',
    );
    throw new ConflictError('duplicate', {
      details: { field: message.includes('username') ? 'username' : 'email' },
      cause: error,
    });
  }
  throw mapDbError(error) ?? error;
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) throw error;
    return mapUserWriteError(error);
  }
}

/** Beendet Sessions nach dem Commit. Ein Fehler macht die Änderung nicht rückgängig (B1 prüft den Status je Request). */
async function revokeSessions(userId: Id): Promise<void> {
  try {
    await sessionService.revokeAllForUser(userId);
  } catch (error) {
    logger.error({ err: error, userId }, 'Sessions des Benutzers konnten nicht beendet werden');
  }
}

/** Versendet die Einladung; das Konto existiert dann bereits. */
async function invite(actor: Actor, userId: Id): Promise<string | null> {
  try {
    // Bis AP-B3 gemergt ist, liefert der Mock-Modus (`IPAM_UI_MOCKS=1`) einen Scheinlink.
    const result = await withMockFallback(
      () => accountService.createInvite(userId, actorId(actor)),
      () => ({
        mailed: false,
        inviteLink: `${getEnv().BASE_URL}/invite/mock-${userId}`,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      }),
    );
    return result.inviteLink;
  } catch (error) {
    logger.error({ err: error, userId }, 'Einladung konnte nicht erzeugt werden');
    throw new UpstreamUnavailableError({
      detail: 'Das Konto wurde angelegt, die Einladung konnte aber nicht erzeugt werden.',
      details: { userCreated: true, userId },
      cause: error,
    });
  }
}

const userAuditFields = (row: UserRow) => ({
  email: row.email,
  displayName: row.displayName,
  username: row.username,
  type: row.type,
  customerId: row.customerId,
  locale: row.locale,
  status: row.status,
  entraLinkPending: row.entraLinkPending,
});

async function createUserRow(
  tx: Tx,
  actor: Actor,
  input: {
    type: UserType;
    customerId: number | null;
    email: string;
    username: string | null;
    displayName: string;
    locale: string;
    entraLinkPending: boolean;
  },
  roles: readonly ResolvedRole[],
): Promise<UserRow> {
  const id = await insertUser(tx, { ...input, status: 'invited' }, actorId(actor));
  await insertRoleAssignments(tx, id, roles, actorId(actor));
  const row = (await lockUser(tx, id))!;
  await audit.record(tx, actor, {
    action: 'user.create',
    entityType: 'user',
    entityId: id,
    entityLabel: row.email,
    customerId: row.customerId,
    diff: audit.snapshot('created', { ...userAuditFields(row), roles: describeRoles(roles) }),
  });
  return row;
}

// --- Service ----------------------------------------------------------------------------

async function me(actor: Actor): Promise<MeDto> {
  const row = await findOwnUser(readDb(), actor.userId);
  const customerIds = [
    ...new Set(
      actor.grants.flatMap((g) => (g.scope.type === 'customer' ? [g.scope.customerId] : [])),
    ),
  ];
  const siteIds = actor.grants.flatMap((g) => (g.scope.type === 'site' ? [g.scope.siteId] : []));
  const [labels, siteLabels] = await Promise.all([
    customerLabels(readDb(), customerIds),
    siteCodes(readDb(), siteIds),
  ]);
  return {
    user: {
      id: actor.userId,
      type: actor.type,
      email: row?.email ?? '',
      displayName: row?.displayName ?? actor.displayName,
      locale: row ? asLocale(row.locale) : DEFAULT_LOCALE,
      customerId: actor.customerId,
    },
    roles: actor.grants.map((g) => ({
      role: g.role,
      scope: g.scope,
      scopeLabel:
        g.scope.type === 'customer'
          ? (labels.get(g.scope.customerId) ?? null)
          : g.scope.type === 'site'
            ? (siteLabels.get(g.scope.siteId) ?? null)
            : null,
      source: g.source,
    })),
    permissions: listPermissions(actor),
    customers: customerIds.map((id) => ({ id, label: labels.get(id) ?? String(id) })),
    authMethod: actor.authMethod,
    mfa: actor.mfa,
  };
}

async function list(actor: Actor, query: UserListQuery): Promise<Page<UserStaffDto>> {
  if (actor.type !== 'staff' || !managesAny(actor)) {
    throw new ForbiddenError({ details: { permission: 'user.manage' } });
  }
  const rows = await listUsers(readDb(), visibilityFor(actor), managesUsers(actor), {
    type: query.type,
    customerId: query.customerId,
    status: query.status,
    q: query.q,
    limit: query.limit,
    after: decodeCursor(query.cursor, userCursorSchema),
  });
  const dtos = (await buildDtos(readDb(), actor, rows.slice(0, query.limit))) as UserStaffDto[];
  const byId = new Map(dtos.map((d) => [d.id, d]));
  return buildPage(
    rows,
    query.limit,
    (row) => byId.get(row.id)!,
    (row) => ({ email: row.email, id: row.id }),
  );
}

async function get(actor: Actor, id: Id): Promise<UserStaffDto> {
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'user.manage' } });
  const row = await loadManaged(actor, id);
  return (await buildDto(readDb(), actor, row)) as UserStaffDto;
}

async function create(
  actor: Actor,
  input: CreateUserInput,
): Promise<CreateUserResult<UserStaffDto>> {
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'user.manage' } });
  if (input.type === 'staff') {
    requirePermission(actor, 'user.manage');
  } else {
    if (input.customerId === null) throw missing('customerId');
    await loadCustomerForManage(actor, input.customerId);
  }
  const roles = await resolveRoles(readDb(), input.type, input.roles);

  const row = await guarded(() =>
    withTx((tx) =>
      createUserRow(
        tx,
        actor,
        {
          type: input.type,
          customerId: input.type === 'customer' ? input.customerId : null,
          email: input.email,
          username: input.username,
          displayName: input.displayName,
          locale: input.locale,
          entraLinkPending: input.entraLinkPending,
        },
        roles,
      ),
    ),
  );
  const inviteLink = input.sendInvite ? await invite(actor, row.id) : null;
  return { user: (await buildDto(readDb(), actor, row)) as UserStaffDto, inviteLink };
}

async function update(actor: Actor, id: Id, input: UpdateUserInput): Promise<UserStaffDto> {
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'user.manage' } });
  await loadManaged(actor, id);

  const { row, revoke } = await guarded(() =>
    withTx(async (tx) => {
      const before = await lockUser(tx, id);
      if (!before || before.deletedAt) throw new NotFoundError('user');

      let status: UserStatus | undefined;
      if (input.status === 'disabled' && before.status !== 'disabled') {
        await assertSuperadminRemains(tx, id);
        status = 'disabled';
      } else if (input.status === 'active' && before.status === 'disabled') {
        // Wieder freischalten: wer sich nie angemeldet hat, bleibt „eingeladen“.
        status = (await canSignIn(tx, before)) ? 'active' : 'invited';
      }
      const patch = {
        ...(input.displayName !== undefined && { displayName: input.displayName }),
        ...(input.username !== undefined && { username: input.username }),
        ...(input.locale !== undefined && { locale: input.locale }),
        ...(status !== undefined && { status }),
        ...(input.entraLinkPending !== undefined && { entraLinkPending: input.entraLinkPending }),
      };
      const diff = audit.diff(userAuditFields(before), patch);
      if (!diff) return { row: before, revoke: false };

      await updateUser(tx, id, patch, actorId(actor));
      const after = (await lockUser(tx, id))!;
      await audit.record(tx, actor, {
        action:
          status === 'disabled'
            ? 'user.disable'
            : status !== undefined
              ? 'user.enable'
              : 'user.update',
        entityType: 'user',
        entityId: id,
        entityLabel: after.email,
        customerId: after.customerId,
        diff,
      });
      return { row: after, revoke: status === 'disabled' };
    }),
  );
  if (revoke) await revokeSessions(id);
  return (await buildDto(readDb(), actor, row)) as UserStaffDto;
}

async function setRoles(actor: Actor, id: Id, input: SetUserRolesInput): Promise<UserStaffDto> {
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'user.manage' } });
  const target = await loadManaged(actor, id);
  const wanted = await resolveRoles(readDb(), target.type, input.roles);

  const { row, changed } = await guarded(() =>
    withTx(async (tx) => {
      const user = await lockUser(tx, id);
      if (!user || user.deletedAt) throw new NotFoundError('user');
      const existing = await lockRolesOfUser(tx, id);
      const manual = existing.filter((r) => r.source === 'manual');
      const entraKeys = new Set(existing.filter((r) => r.source !== 'manual').map(keyOfRow));

      // Eine Rolle, die bereits aus Entra stammt, lässt sich nicht zusätzlich manuell vergeben.
      const clash = wanted.find((r) => entraKeys.has(r.key));
      if (clash) {
        throw new ConflictError('managed_by_entra', {
          details: { role: clash.role, scope: clash.scopeType },
        });
      }

      const wantedKeys = new Set(wanted.map((r) => r.key));
      const manualKeys = new Set(manual.map(keyOfRow));
      const removed = manual.filter((r) => !wantedKeys.has(keyOfRow(r)));
      const added = wanted.filter((r) => !manualKeys.has(r.key));
      if (removed.length === 0 && added.length === 0) return { row: user, changed: false };

      if (removed.some((r) => r.role === 'superadmin')) await assertSuperadminRemains(tx, id);

      await deleteRoleAssignments(
        tx,
        removed.map((r) => r.id),
      );
      await insertRoleAssignments(tx, id, added, actorId(actor));
      await audit.record(tx, actor, {
        action: 'user.roles.update',
        entityType: 'user',
        entityId: id,
        entityLabel: user.email,
        customerId: user.customerId,
        diff: {
          roles: [describeRoles(manual), describeRoles(wanted)],
        },
      });
      return { row: user, changed: true };
    }),
  );
  if (changed) await revokeSessions(id);
  return (await buildDto(readDb(), actor, row)) as UserStaffDto;
}

async function remove(actor: Actor, id: Id): Promise<void> {
  await loadManaged(actor, id);
  await guarded(() =>
    withTx(async (tx) => {
      const row = await lockUser(tx, id);
      if (!row || row.deletedAt) throw new NotFoundError('user');
      await assertSuperadminRemains(tx, id);
      await setUserDeleted(tx, id, actorId(actor));
      await audit.record(tx, actor, {
        action: 'user.delete',
        entityType: 'user',
        entityId: id,
        entityLabel: row.email,
        customerId: row.customerId,
        diff: audit.snapshot('snapshot', userAuditFields(row)),
      });
    }),
  );
  await revokeSessions(id);
}

async function resendInvite(actor: Actor, id: Id): Promise<{ inviteLink: string | null }> {
  const row = await loadManaged(actor, id);
  if (row.status !== 'invited') {
    throw new ConflictError('conflict', { detail: 'Das Konto wurde bereits aktiviert.' });
  }
  return { inviteLink: await invite(actor, row.id) };
}

// --- Portal: Kundenbenutzer -------------------------------------------------------------

async function listCustomerUsers<A extends Actor>(
  actor: A,
  customerId: Id,
  query: UserListQuery,
): Promise<Page<UserDtoFor<A>>> {
  await loadCustomerForManage(actor, customerId);
  const rows = await listUsers(readDb(), visibilityFor(actor), false, {
    customerId,
    status: query.status,
    q: query.q,
    limit: query.limit,
    after: decodeCursor(query.cursor, userCursorSchema),
  });
  const dtos = await buildDtos(readDb(), actor, rows.slice(0, query.limit));
  const byId = new Map<number, UserDtoFor<A>>(
    rows.slice(0, query.limit).map((r, i) => [r.id, dtos[i]!]),
  );
  return buildPage<UserRow, UserDtoFor<A>>(
    rows,
    query.limit,
    (row) => byId.get(row.id)!,
    (row) => ({ email: row.email, id: row.id }),
  );
}

/** Rollen, die Kunde-Admins vergeben dürfen (Fußnote 5). */
function assertAssignableRole(role: string): void {
  if (!(CUSTOMER_ASSIGNABLE_ROLES as readonly string[]).includes(role)) {
    throw new ForbiddenError({ details: { role } });
  }
}

function targetCustomerId(actor: Actor, requested: number | undefined): number {
  const id = requested ?? (actor.type === 'customer' ? actor.customerId : undefined);
  if (id === undefined) throw missing('customerId');
  return id;
}

async function createCustomerUser<A extends Actor>(
  actor: A,
  input: CreateCustomerUserInput,
): Promise<CreateUserResult<UserDtoFor<A>>> {
  assertAssignableRole(input.role);
  const customer = await loadCustomerForManage(actor, targetCustomerId(actor, input.customerId));
  const roles = await resolveRoles(readDb(), 'customer', [
    { role: input.role, scope: { type: 'customer', customerId: customer.id } },
  ]);
  const row = await guarded(() =>
    withTx((tx) =>
      createUserRow(
        tx,
        actor,
        {
          type: 'customer',
          customerId: customer.id,
          email: input.email,
          username: null,
          displayName: input.displayName,
          locale: input.locale,
          entraLinkPending: false,
        },
        roles,
      ),
    ),
  );
  const inviteLink = await invite(actor, row.id);
  return { user: await buildDto(readDb(), actor, row), inviteLink };
}

/** Lädt einen Kundenbenutzer des Mandanten, den der Akteur verwaltet (fremder Kunde ⇒ 404). */
async function loadCustomerUser(actor: Actor, userId: Id, customerId: Id): Promise<UserRow> {
  await loadCustomerForManage(actor, customerId);
  const row = await findUser(readDb(), visibilityFor(actor), false, userId);
  if (!row || row.type !== 'customer' || row.customerId !== customerId) {
    throw new NotFoundError('user');
  }
  return row;
}

/** Kundenbenutzer über Kundenkontext finden: der Mandant ist der Heimat-Mandant des Benutzers. */
async function customerIdForUser(actor: Actor, userId: Id, requested: number | undefined) {
  if (requested !== undefined) return requested;
  if (actor.type === 'customer') return actor.customerId;
  // Betreiber ohne Angabe: der Heimat-Mandant des (sichtbaren) Benutzers.
  const row = await findUser(readDb(), visibilityFor(actor), false, userId);
  if (!row || row.customerId === null) throw new NotFoundError('user');
  return row.customerId;
}

async function setCustomerUserRole<A extends Actor>(
  actor: A,
  userId: Id,
  input: SetCustomerUserRoleInput,
): Promise<UserDtoFor<A>> {
  assertAssignableRole(input.role);
  const customerId = await customerIdForUser(actor, userId, input.customerId);
  await loadCustomerUser(actor, userId, customerId);

  const { row, changed } = await guarded(() =>
    withTx(async (tx) => {
      const user = await lockUser(tx, userId);
      if (!user || user.deletedAt) throw new NotFoundError('user');
      const existing = (await lockRolesOfUser(tx, userId)).filter(
        (r) => r.scopeType === 'customer' && r.customerId === customerId,
      );
      if (existing.some((r) => r.source !== 'manual')) throw new ConflictError('managed_by_entra');
      if (existing.length === 1 && existing[0]!.role === input.role) {
        return { row: user, changed: false };
      }

      await deleteRoleAssignments(
        tx,
        existing.map((r) => r.id),
      );
      await insertRoleAssignments(
        tx,
        userId,
        [{ role: input.role, scopeType: 'customer', siteId: null, customerId }],
        actorId(actor),
      );
      await audit.record(tx, actor, {
        action: 'user.roles.update',
        entityType: 'user',
        entityId: userId,
        entityLabel: user.email,
        customerId,
        diff: {
          roles: [
            describeRoles(existing),
            describeRoles([{ role: input.role, scopeType: 'customer', siteId: null, customerId }]),
          ],
        },
      });
      return { row: user, changed: true };
    }),
  );
  if (changed) await revokeSessions(userId);
  return buildDto(readDb(), actor, row);
}

async function setCustomerUserStatus<A extends Actor>(
  actor: A,
  userId: Id,
  status: 'active' | 'disabled',
): Promise<UserDtoFor<A>> {
  const customerId = await customerIdForUser(actor, userId, undefined);
  await loadCustomerUser(actor, userId, customerId);

  const { row, revoke } = await guarded(() =>
    withTx(async (tx) => {
      const before = await lockUser(tx, userId);
      if (!before || before.deletedAt) throw new NotFoundError('user');
      let next: UserStatus | null = null;
      if (status === 'disabled' && before.status !== 'disabled') next = 'disabled';
      if (status === 'active' && before.status === 'disabled') {
        next = (await canSignIn(tx, before)) ? 'active' : 'invited';
      }
      if (next === null) return { row: before, revoke: false };
      await updateUser(tx, userId, { status: next }, actorId(actor));
      await audit.record(tx, actor, {
        action: next === 'disabled' ? 'user.disable' : 'user.enable',
        entityType: 'user',
        entityId: userId,
        entityLabel: before.email,
        customerId: before.customerId,
        diff: { status: [before.status, next] },
      });
      return { row: (await lockUser(tx, userId))!, revoke: next === 'disabled' };
    }),
  );
  if (revoke) await revokeSessions(userId);
  return buildDto(readDb(), actor, row);
}

export const userService: UserService = {
  me,
  list,
  get,
  create,
  update,
  setRoles,
  remove,
  resendInvite,
  listCustomerUsers,
  createCustomerUser,
  setCustomerUserRole,
  setCustomerUserStatus,
};
