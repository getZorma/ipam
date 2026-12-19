/**
 * Vertrag Benutzer und Rollen (AP-06). Identitäten, Passwörter, Sessions und 2FA
 * gehören zum Auth-Vertrag (auth.ts, Plan B).
 */
import { z } from 'zod';
import type { Permission } from '../authz/permissions';
import type { Actor, DtoFor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  emailSchema,
  emptyToNull,
  idSchema,
  isoDateTimeSchema,
  pageQuerySchema,
  refSchema,
} from './common';
import {
  AUTH_METHODS,
  IDENTITY_PROVIDERS,
  ROLES,
  ROLE_SOURCES,
  USER_STATUSES,
  USER_TYPES,
} from './enums';

export const LOCALES = ['de', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'de';

export const scopeSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('global') }),
  z.strictObject({ type: z.literal('site'), siteId: idSchema }),
  z.strictObject({ type: z.literal('customer'), customerId: idSchema }),
]);
export type ScopeInput = z.infer<typeof scopeSchema>;

/** Eine Rollenzuweisung als Eingabe; zulässige Kombinationen: `isValidRoleScope()` (authz/roles). */
export const roleAssignmentInputSchema = z.strictObject({
  role: z.enum(ROLES),
  scope: scopeSchema,
});
export type RoleAssignmentInput = z.infer<typeof roleAssignmentInputSchema>;

export const roleAssignmentDtoSchema = z.object({
  role: z.enum(ROLES),
  scope: scopeSchema,
  /** Anzeigename des Scopes (Standortcode bzw. Kundenname); `null` bei global. */
  scopeLabel: z.string().nullable(),
  /** `entra_*` ist aus Entra synchronisiert und hier nicht änderbar. */
  source: z.enum(ROLE_SOURCES),
});
export type RoleAssignmentDto = z.infer<typeof roleAssignmentDtoSchema>;

/** Sicht des Kunde-Admin auf Benutzer des eigenen Kunden. */
export const userCustomerDtoSchema = z.object({
  id: idSchema,
  email: z.string(),
  displayName: z.string(),
  status: z.enum(USER_STATUSES),
  lastLoginAt: isoDateTimeSchema.nullable(),
  /** Nur Rollen beim eigenen Kunden. */
  roles: z.array(roleAssignmentDtoSchema),
  hasTotp: z.boolean(),
});
export type UserCustomerDto = z.infer<typeof userCustomerDtoSchema>;

export const userStaffDtoSchema = userCustomerDtoSchema.extend({
  type: z.enum(USER_TYPES),
  /** Heimat-Mandant; `null` = Betreiber. */
  customer: refSchema.nullable(),
  username: z.string().nullable(),
  locale: z.enum(LOCALES),
  hasPassword: z.boolean(),
  mustChangePassword: z.boolean(),
  entraLinkPending: z.boolean(),
  identities: z.array(
    z.object({
      provider: z.enum(IDENTITY_PROVIDERS),
      emailAtLink: z.string().nullable(),
      linkedAt: isoDateTimeSchema,
    }),
  ),
  deletedAt: isoDateTimeSchema.nullable(),
  ...auditStampSchema.shape,
});
export type UserStaffDto = z.infer<typeof userStaffDtoSchema>;

export type UserDtoFor<A extends Actor> = DtoFor<A, UserStaffDto, UserCustomerDto>;

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,63}$/, { message: 'invalid_username' });

/** Anlegen durch Betreiber (Recht `user.manage` für staff, `customer_user.manage` für customer). */
export const createUserInputSchema = z
  .strictObject({
    type: z.enum(USER_TYPES),
    /** Pflicht bei `type = 'customer'`, sonst `null`. */
    customerId: idSchema.nullable().default(null),
    email: emailSchema,
    displayName: z.string().trim().min(1).max(200),
    username: emptyToNull(usernameSchema.nullable()).default(null),
    locale: z.enum(LOCALES).default(DEFAULT_LOCALE),
    roles: z.array(roleAssignmentInputSchema).max(50).default([]),
    /** Einladung senden (ohne SMTP wird der Link einmalig zurückgegeben). */
    sendInvite: z.boolean().default(true),
    /** Konto für die Verknüpfung mit einer Entra-Identität vormerken (B §1.4). */
    entraLinkPending: z.boolean().default(false),
  })
  .refine((v) => (v.type === 'customer') === (v.customerId !== null), {
    path: ['customerId'],
    message: 'customer_id_required_for_customer_users',
  });
export type CreateUserInput = z.infer<typeof createUserInputSchema>;

/** Anlegen durch Kunde-Admin im Portal: nur Rollen KA/KB/RO beim eigenen Kunden. */
export const createCustomerUserInputSchema = z.strictObject({
  /** Bei mehreren betreuten Kunden (Reseller) Pflicht, sonst der eigene Kunde. */
  customerId: idSchema.optional(),
  email: emailSchema,
  displayName: z.string().trim().min(1).max(200),
  role: z.enum(['customer_admin', 'customer_user', 'readonly']),
  locale: z.enum(LOCALES).default(DEFAULT_LOCALE),
});
export type CreateCustomerUserInput = z.infer<typeof createCustomerUserInputSchema>;

export const updateUserInputSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(200).optional(),
  username: emptyToNull(usernameSchema.nullable()).optional(),
  locale: z.enum(LOCALES).optional(),
  /** `disabled` beendet alle Sessions und sperrt API-Tokens. */
  status: z.enum(['active', 'disabled']).optional(),
  entraLinkPending: z.boolean().optional(),
});
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;

/** Ersetzt alle manuellen Rollen (source = 'manual'); Entra-Rollen bleiben unberührt. */
export const setUserRolesInputSchema = z.strictObject({
  roles: z.array(roleAssignmentInputSchema).max(50),
});
export type SetUserRolesInput = z.infer<typeof setUserRolesInputSchema>;

/** Portal: Rolle eines Kundenbenutzers beim eigenen Kunden setzen. */
export const setCustomerUserRoleInputSchema = z.strictObject({
  customerId: idSchema.optional(),
  role: z.enum(['customer_admin', 'customer_user', 'readonly']),
});
export type SetCustomerUserRoleInput = z.infer<typeof setCustomerUserRoleInputSchema>;

export const userListQuerySchema = pageQuerySchema.extend({
  type: z.enum(USER_TYPES).optional(),
  customerId: idSchema.optional(),
  status: z.enum(USER_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

/** Ergebnis des Anlegens: Einladungslink nur, wenn kein SMTP konfiguriert ist. */
export interface CreateUserResult<D> {
  user: D;
  inviteLink: string | null;
}

/** `GET /api/v1/me`: Akteur, Rollen, Fähigkeiten. */
export const meDtoSchema = z.object({
  user: z.object({
    id: idSchema,
    type: z.enum(USER_TYPES),
    email: z.string(),
    displayName: z.string(),
    locale: z.enum(LOCALES),
    customerId: idSchema.nullable(),
  }),
  roles: z.array(roleAssignmentDtoSchema),
  /** Rechte, die in mindestens einem Scope vorliegen. */
  permissions: z.array(z.string()),
  /** Kunden, für die der Benutzer Rollen hat (Kundenumschalter im Portal). */
  customers: z.array(refSchema),
  authMethod: z.enum(AUTH_METHODS),
  mfa: z.boolean(),
});
export type MeDto = Omit<z.infer<typeof meDtoSchema>, 'permissions'> & {
  permissions: Permission[];
};

export interface UserService {
  me(actor: Actor): Promise<MeDto>;

  list(actor: Actor, query: UserListQuery): Promise<Page<UserStaffDto>>;
  get(actor: Actor, id: Id): Promise<UserStaffDto>;
  create(actor: Actor, input: CreateUserInput): Promise<CreateUserResult<UserStaffDto>>;
  update(actor: Actor, id: Id, input: UpdateUserInput): Promise<UserStaffDto>;
  /** Prüft `isValidRoleScope()`; der letzte lokale Superadmin bleibt erhalten (`last_superadmin`). */
  setRoles(actor: Actor, id: Id, input: SetUserRolesInput): Promise<UserStaffDto>;
  /** Soft-Delete; beendet Sessions; letzter lokaler Superadmin nicht löschbar. */
  remove(actor: Actor, id: Id): Promise<void>;
  /** Einladung erneut senden bzw. Link neu erzeugen. */
  resendInvite(actor: Actor, id: Id): Promise<{ inviteLink: string | null }>;

  // Portal (Kunde-Admin, Recht `customer_user.manage` im Kunden-Scope) – auch für Betreiber nutzbar.
  listCustomerUsers<A extends Actor>(
    actor: A,
    customerId: Id,
    query: UserListQuery,
  ): Promise<Page<UserDtoFor<A>>>;
  createCustomerUser<A extends Actor>(
    actor: A,
    input: CreateCustomerUserInput,
  ): Promise<CreateUserResult<UserDtoFor<A>>>;
  setCustomerUserRole<A extends Actor>(
    actor: A,
    userId: Id,
    input: SetCustomerUserRoleInput,
  ): Promise<UserDtoFor<A>>;
  setCustomerUserStatus<A extends Actor>(
    actor: A,
    userId: Id,
    status: 'active' | 'disabled',
  ): Promise<UserDtoFor<A>>;
}
