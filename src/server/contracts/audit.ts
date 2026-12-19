/**
 * Vertrag Audit-Log (AP-03). Eine Tabelle `audit_log` für A und B (Gesamtplan §3).
 * Der Eintrag wird in derselben Transaktion wie die Änderung geschrieben:
 * `audit.record(tx, actor, entry)` aus `@/server/audit/record`.
 */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import { type Id, type Page, idSchema, isoDateTimeSchema, pageQuerySchema } from './common';
import { AUDIT_ACTOR_TYPES, AUTH_METHODS } from './enums';

export const AUDIT_ENTITY_TYPES = [
  'site',
  'vlan',
  'customer',
  'prefix',
  'network',
  'address',
  'user',
  'session',
  'api_token',
  'auth_provider',
  'entra_mapping',
  'vpn_pool',
  'vpn_tunnel',
  'import_job',
  'export',
  'system',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/**
 * Alle Aktionen des Systems. Neue Aktionen ergänzt der Koordinator hier (geteilte Datei).
 * Übersetzungen: `src/i18n/messages/<locale>/audit.json` unter `actions.<action>`.
 */
export const AUDIT_ACTIONS = [
  // Stammdaten (AP-04)
  'site.create',
  'site.update',
  'site.delete',
  'site.restore',
  'vlan.create',
  'vlan.update',
  'vlan.delete',
  'vlan.restore',
  'customer.create',
  'customer.update',
  'customer.delete',
  'customer.restore',
  // Prefixe (AP-07)
  'prefix.create',
  'prefix.update',
  'prefix.reparent',
  'prefix.delete',
  'prefix.restore',
  'prefix.split',
  'prefix.allocate',
  // Netze (AP-08)
  'network.create',
  'network.update',
  'network.gateways.update',
  'network.delete',
  // Adressen (AP-09)
  'address.create',
  'address.update',
  'address.release',
  'address.allocate',
  'address.bulk_update',
  'address.bulk_release',
  // Zuweisungen (AP-10)
  'assignment.prefix.assign',
  'assignment.prefix.release',
  'assignment.address.assign',
  'assignment.address.release',
  // Benutzer und Rollen (AP-06)
  'user.create',
  'user.update',
  'user.disable',
  'user.enable',
  'user.delete',
  'user.roles.update',
  'user.invited',
  // Auth (B1–B3, B §3.9)
  'auth.login.success',
  'auth.login.failure',
  'auth.logout',
  'auth.password.changed',
  'auth.password.reset',
  'auth.password.reset_requested',
  'auth.2fa.enabled',
  'auth.2fa.disabled',
  'auth.2fa.recovery_used',
  'auth.identity.linked',
  'auth.identity.unlinked',
  'auth.token.created',
  'auth.token.revoked',
  'auth.session.revoked',
  'auth.account.locked',
  'auth.email.changed',
  'auth.provider.changed',
  'auth.mapping.changed',
  'auth.entra.denied',
  // System (B5, B8)
  'system.settings.changed',
  'system.maintenance.changed',
  'system.update.started',
  'system.update.succeeded',
  'system.update.failed',
  'system.update.rolled_back',
  'system.backup.created',
  // VPN (B4)
  'vpn.pool.create',
  'vpn.pool.update',
  'vpn.pool.delete',
  'vpn.tunnel.create',
  'vpn.tunnel.update',
  'vpn.tunnel.delete',
  'vpn.overlap.overridden',
  // Import/Export (AP-16)
  'import.validated',
  'import.committed',
  'export.created',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * Differenz: `{ feld: [alt, neu] }`; bei Löschung vollständiger Snapshot unter `snapshot`.
 * Nur JSON-Werte; Secrets, Passwörter und Tokens gehören nie hinein.
 */
export type AuditDiff = Record<string, unknown>;

/** Eingabe für `audit.record()`. */
export interface AuditEntryInput {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: Id | null;
  /** Lesbare Bezeichnung zum Zeitpunkt, z. B. `10.1.2.3` oder `10.1.0.0/24`. */
  entityLabel?: string | null;
  /** Effektiver Mandant/Standort zum Zeitpunkt – Grundlage gefilterter Ansichten. */
  customerId?: Id | null;
  siteId?: Id | null;
  diff?: AuditDiff | null;
  /** Pflicht bei Gateway-Änderungen. */
  reason?: string | null;
}

/**
 * Akteur eines Eintrags: ein `Actor`, ein Systemkontext (Job, Migration, Updater) oder ein
 * nicht angemeldeter Aufrufer (fehlgeschlagener Login).
 */
export type AuditActorRef =
  | Actor
  | { readonly kind: 'system'; readonly label: string; readonly requestId?: string }
  | {
      readonly kind: 'anonymous';
      /** z. B. die eingegebene E-Mail-Adresse. */
      readonly label: string;
      readonly ip: string | null;
      readonly requestId?: string;
    };

/** Kundensicht: nur eigene Objekte; interne Akteure erscheinen als „Betreiber“ (Fußnote 6). */
export const auditCustomerDtoSchema = z.object({
  id: idSchema,
  ts: isoDateTimeSchema,
  /** Name des Kundenbenutzers oder die Konstante `operator`. */
  actorLabel: z.string(),
  actorIsOperator: z.boolean(),
  action: z.enum(AUDIT_ACTIONS),
  entityType: z.enum(AUDIT_ENTITY_TYPES),
  entityId: idSchema.nullable(),
  entityLabel: z.string().nullable(),
  /** Ohne interne Felder (internal_note, staff_locked …). */
  diff: z.record(z.string(), z.unknown()).nullable(),
});
export type AuditCustomerDto = z.infer<typeof auditCustomerDtoSchema>;

export const auditStaffDtoSchema = auditCustomerDtoSchema.extend({
  actorUserId: idSchema.nullable(),
  actorType: z.enum(AUDIT_ACTOR_TYPES),
  authMethod: z.enum(AUTH_METHODS).nullable(),
  ip: z.string().nullable(),
  requestId: z.string().nullable(),
  customerId: idSchema.nullable(),
  siteId: idSchema.nullable(),
  reason: z.string().nullable(),
});
export type AuditStaffDto = z.infer<typeof auditStaffDtoSchema>;

export type AuditDtoFor<A extends Actor> = DtoFor<A, AuditStaffDto, AuditCustomerDto>;

export const auditQuerySchema = pageQuerySchema.extend({
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: idSchema.optional(),
  actorUserId: idSchema.optional(),
  /** Exakte Aktion oder Präfix mit `*`, z. B. `auth.*`. */
  action: z.string().max(64).optional(),
  customerId: idSchema.optional(),
  siteId: idSchema.optional(),
  from: isoDateTimeSchema.optional(),
  to: isoDateTimeSchema.optional(),
  q: z.string().trim().max(100).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** Objekte mit Verlaufsansicht (`GET /{prefixes,addresses,customers}/{id}/history`). */
export const HISTORY_ENTITY_TYPES = [
  'prefix',
  'network',
  'address',
  'customer',
  'site',
  'vlan',
  'user',
] as const;
export type HistoryEntityType = (typeof HISTORY_ENTITY_TYPES)[number];

export interface AuditService {
  /** Gesamtes Audit-Log durchsuchen (Recht `audit.read`, nur Betreiber). */
  search(actor: Actor, query: AuditQuery): Promise<Page<AuditStaffDto>>;
  /**
   * Verlauf eines sichtbaren Objekts (Recht `history.read`). Das Objekt muss für den Akteur
   * sichtbar sein, sonst 404. Netz-Verlauf (`network`) umfasst Einträge zu `prefix` und `network`.
   */
  history<A extends Actor>(
    actor: A,
    entityType: HistoryEntityType,
    entityId: Id,
    query: { cursor?: string; limit: number },
  ): Promise<Page<AuditDtoFor<A>>>;
  /** Letzte Änderungen für das Dashboard (gefiltert nach Sichtbarkeit). */
  recent<A extends Actor>(actor: A, limit: number): Promise<AuditDtoFor<A>[]>;
}
