/**
 * Rollen und Scopes (Plan A §2.1). Feste Rollen im Code; die Zuordnung
 * Benutzer ↔ Rolle ↔ Scope liegt in `role_assignments`.
 * Frei von Server-Abhängigkeiten – darf im Client importiert werden.
 */
import {
  ROLES,
  type Role,
  SCOPE_TYPES,
  type ScopeType,
  USER_TYPES,
  type UserType,
} from '../contracts/enums';

export { ROLES, SCOPE_TYPES, USER_TYPES };
export type { Role, ScopeType, UserType };

export interface RoleDefinition {
  /** Kürzel aus der Rechte-Matrix (A §2.2). */
  short: 'SA' | 'NA' | 'OP' | 'RO' | 'KA' | 'KB';
  /** i18n-Schlüssel im Namespace `users` (`roles.<role>`). */
  labelKey: string;
  userTypes: readonly UserType[];
  scopeTypes: readonly ScopeType[];
  purpose: string;
}

export const ROLE_DEFINITIONS: Readonly<Record<Role, RoleDefinition>> = {
  superadmin: {
    short: 'SA',
    labelKey: 'roles.superadmin',
    userTypes: ['staff'],
    scopeTypes: ['global'],
    purpose: 'Alles inkl. interne Benutzer, Rollen, Systemeinstellungen',
  },
  netadmin: {
    short: 'NA',
    labelKey: 'roles.netadmin',
    userTypes: ['staff'],
    scopeTypes: ['global', 'site'],
    purpose: 'Struktur: Prefixe/Netze anlegen, Netz bearbeiten, Gateways, VLANs',
  },
  operator: {
    short: 'OP',
    labelKey: 'roles.operator',
    userTypes: ['staff'],
    scopeTypes: ['global', 'site'],
    purpose: 'Tagesgeschäft: Adressen pflegen, Kunden zuweisen; keine Netzeinstellungen',
  },
  readonly: {
    short: 'RO',
    labelKey: 'roles.readonly',
    userTypes: ['staff', 'customer'],
    scopeTypes: ['global', 'site', 'customer'],
    purpose: 'Nur lesen',
  },
  customer_admin: {
    short: 'KA',
    labelKey: 'roles.customer_admin',
    userTypes: ['customer'],
    scopeTypes: ['customer'],
    purpose: 'Adressen in eigenen Netzen pflegen, eigene Kundenbenutzer verwalten',
  },
  customer_user: {
    short: 'KB',
    labelKey: 'roles.customer_user',
    userTypes: ['customer'],
    scopeTypes: ['customer'],
    purpose: 'Adressen in eigenen Netzen pflegen',
  },
};

/** Scope-Typen je Benutzertyp: staff ⇒ nur global/Standort, customer ⇒ nur Kunde (A §1.2). */
export const USER_TYPE_SCOPES: Readonly<Record<UserType, readonly ScopeType[]>> = {
  staff: ['global', 'site'],
  customer: ['customer'],
};

/**
 * Zulässige Kombination aus Benutzertyp, Rolle und Scope-Typ (A §1.2):
 * `superadmin` nur global; `netadmin`/`operator` global oder Standort; `readonly` global,
 * Standort oder Kunde; `customer_*` nur Kunde. Einzige Quelle dieser Regel für
 * Benutzerverwaltung (A06) und Entra-Rollen-Mapping (B2).
 */
export function isValidRoleScope(userType: UserType, role: Role, scopeType: ScopeType): boolean {
  const def = ROLE_DEFINITIONS[role];
  return (
    def.userTypes.includes(userType) &&
    def.scopeTypes.includes(scopeType) &&
    USER_TYPE_SCOPES[userType].includes(scopeType)
  );
}

/** Rollen, die ein Kunde-Admin beim eigenen Kunden vergeben darf (A §2.2, Fußnote 5). */
export const CUSTOMER_ASSIGNABLE_ROLES = [
  'customer_admin',
  'customer_user',
  'readonly',
] as const satisfies readonly Role[];

/** Rollen für Betreiber-Konten. */
export const STAFF_ROLES = [
  'superadmin',
  'netadmin',
  'operator',
  'readonly',
] as const satisfies readonly Role[];
