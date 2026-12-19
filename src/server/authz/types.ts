/**
 * Actor, Scope und Grant (Plan A §2.4). Ein `Actor` entsteht ausschließlich in `actor.ts`
 * aus dem Auth-Kontext (B) plus `role_assignments` – niemals aus Client-Eingaben.
 * Frei von Server-Abhängigkeiten (nur Typen).
 */
import type { AuthMethod, Role, RoleSource } from '../contracts/enums';
import type { Permission } from './permissions';

type Id = number;

export type Scope =
  | { readonly type: 'global' }
  | { readonly type: 'site'; readonly siteId: Id }
  | { readonly type: 'customer'; readonly customerId: Id };

export interface Grant {
  readonly role: Role;
  readonly scope: Scope;
  readonly source: RoleSource;
}

interface ActorBase {
  readonly userId: Id;
  /** Anzeigename – wird als `actor_label` ins Audit-Log kopiert. */
  readonly displayName: string;
  readonly grants: readonly Grant[];
  readonly authMethod: AuthMethod;
  /** Zweiter Faktor in dieser Session bestanden. */
  readonly mfa: boolean;
  /** Letzte (Re-)Authentifizierung; Grundlage von `requireRecentAuth()`. */
  readonly reauthAt: Date | null;
  /** Nur bei API-Tokens: erlaubte Rechte (leer = alle Rechte des Benutzers). */
  readonly tokenScopes: readonly Permission[] | null;
  /** API-Token ohne Schreibrechte. */
  readonly readOnlyToken: boolean;
  readonly requestId: string;
  readonly ip: string | null;
}

/** Betreiber-Konto: Rollen mit Scope global oder Standort; erhält Staff-DTOs. */
export interface StaffActor extends ActorBase {
  readonly type: 'staff';
  readonly customerId: null;
}

/** Kundenkonto: Rollen nur mit Scope Kunde; erhält Kunden-DTOs. */
export interface CustomerActor extends ActorBase {
  readonly type: 'customer';
  /** Heimat-Mandant (`users.customer_id`). Weitere Kunden über `grants` (Reseller). */
  readonly customerId: Id;
}

export type Actor = StaffActor | CustomerActor;

/** Objektbezug einer Rechteprüfung: Standort und (effektiver) Kunde des Objekts. */
export interface ResourceRef {
  /** `null` = standortlos (nur mit globalem Scope änderbar). */
  readonly siteId?: Id | null;
  /** `effective_customer_id` des Netzes bzw. `customer_id` der Adresse. */
  readonly customerId?: Id | null;
}

/**
 * DTO-Auswahl nach Zielgruppe: Staff-Akteure erhalten `S`, Kundenakteure `C`.
 * Mit dem allgemeinen Typ `Actor` ergibt sich die Vereinigung `S | C`.
 */
export type DtoFor<A extends Actor, S, C> = A extends StaffActor
  ? S
  : A extends CustomerActor
    ? C
    : never;

export const isStaff = (actor: Actor): actor is StaffActor => actor.type === 'staff';
export const isCustomer = (actor: Actor): actor is CustomerActor => actor.type === 'customer';
