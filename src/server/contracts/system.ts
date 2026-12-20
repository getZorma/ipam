/**
 * Vertrag System: `system_state`, Wartungsmodus, Health, Web-Updater (B5, B8).
 * Die Schemata für Manifest, Updater-API, Journal und Health stammen aus
 * `@zorma-ipam/updater-contract` und werden hier nur für die App-Seite ergänzt.
 */
import {
  type BackupMeta,
  type JobDetail,
  type JobSummary,
  type JournalEvent,
  MAINTENANCE_STATE_KEY,
  type MaintenanceState,
  SCHEMA_META_STATE_KEY,
  type SchemaMeta,
  maintenanceStateSchema,
  schemaMetaSchema,
  versionSchema as releaseVersionSchema,
} from '@zorma-ipam/updater-contract/schemas';
import { z } from 'zod';
import type { Actor } from '../authz/types';
import { isoDateTimeSchema } from './common';

export type { HealthLive, HealthReady } from '@zorma-ipam/updater-contract/schemas';
export { healthLiveSchema, healthReadySchema } from '@zorma-ipam/updater-contract/schemas';

// --- system_state -----------------------------------------------------------------------

export const authPolicySchema = z.object({
  /** 2FA für Betreiber-Konten erzwingen (Standard: aus; Gesamtplan §3). */
  requireStaff2fa: z.boolean().default(false),
});
export type AuthPolicy = z.infer<typeof authPolicySchema>;

export const updateCheckStateSchema = z.object({
  checkedAt: isoDateTimeSchema.nullable(),
  /** Neueste Version des Kanals laut Index; `null` = unbekannt. */
  latestVersion: releaseVersionSchema.nullable(),
  /** Fehler des letzten Checks (z. B. kein Internet). */
  error: z.string().nullable(),
});
export type UpdateCheckState = z.infer<typeof updateCheckStateSchema>;

/**
 * Bekannte Schlüssel von `system_state` mit Wert-Schema. `maintenance` und `schema_meta`
 * schreiben `ipamctl` bzw. `scripts/migrate.mjs` direkt per SQL – ihre Schemata sind Teil
 * des Updater-Vertrags.
 */
export const SYSTEM_STATE_SCHEMAS = {
  [MAINTENANCE_STATE_KEY]: maintenanceStateSchema,
  [SCHEMA_META_STATE_KEY]: schemaMetaSchema,
  auth_policy: authPolicySchema,
  update_check: updateCheckStateSchema,
} as const;

export type SystemStateKey = keyof typeof SYSTEM_STATE_SCHEMAS;
export interface SystemStateValues {
  maintenance: MaintenanceState;
  schema_meta: SchemaMeta;
  auth_policy: AuthPolicy;
  update_check: UpdateCheckState;
}

export interface SystemStateService {
  /** `null`, wenn der Schlüssel fehlt. Kein Actor: mandantenunabhängige Systemdaten. */
  get<K extends SystemStateKey>(key: K): Promise<SystemStateValues[K] | null>;
  set<K extends SystemStateKey>(
    key: K,
    value: SystemStateValues[K],
    updatedBy: number | null,
  ): Promise<void>;
  /** Kurz gecacht (≤ 5 s) – wird bei jedem schreibenden Request gefragt. */
  isMaintenance(): Promise<boolean>;
}

// --- Systemeinstellungen (`/admin/settings`) --------------------------------------------

export const systemSettingsDtoSchema = z.object({
  baseUrl: z.string(),
  version: z.string(),
  schemaVersion: z.number().int().nullable(),
  smtp: z.object({
    configured: z.boolean(),
    host: z.string().nullable(),
    port: z.number().int().nullable(),
    security: z.enum(['none', 'starttls', 'tls']),
    from: z.string().nullable(),
  }),
  authPolicy: authPolicySchema,
  auditRetentionDays: z.number().int(),
});
export type SystemSettingsDto = z.infer<typeof systemSettingsDtoSchema>;

export const updateSystemSettingsInputSchema = z.strictObject({
  authPolicy: authPolicySchema.optional(),
});
export type UpdateSystemSettingsInput = z.infer<typeof updateSystemSettingsInputSchema>;

export interface SystemSettingsService {
  /** Recht `system.settings`. SMTP/URL kommen aus der Umgebung und sind hier nur lesbar. */
  get(actor: Actor): Promise<SystemSettingsDto>;
  update(actor: Actor, input: UpdateSystemSettingsInput): Promise<SystemSettingsDto>;
  sendTestMail(actor: Actor, to: string): Promise<{ ok: boolean; error?: string }>;
}

// --- Web-Updater (`/admin/system/updates`, B §3.7) --------------------------------------

/** Re-Auth-Fenster für Update, Backup-Start und Rollback (Gesamtplan §3). */
export const UPDATE_REAUTH_MINUTES = 5;

export const availableReleaseDtoSchema = z.object({
  version: releaseVersionSchema,
  publishedAt: isoDateTimeSchema,
  securityFix: z.boolean(),
  /** Contract-Release: nicht ohne Restore rückrollbar. */
  contract: z.boolean(),
  /** Direkt installierbar; sonst nennt `path` die nötigen Zwischenversionen. */
  installable: z.boolean(),
  path: z.array(releaseVersionSchema).nullable(),
  /** Markdown aus dem Manifest (unsanitisiert – die UI sanitisiert beim Rendern). */
  changelog: z.string().nullable(),
});
export type AvailableReleaseDto = z.infer<typeof availableReleaseDtoSchema>;

export const updateOverviewDtoSchema = z.object({
  installedVersion: z.string().nullable(),
  channel: z.enum(['stable', 'beta']),
  checkEnabled: z.boolean(),
  lastCheckAt: isoDateTimeSchema.nullable(),
  lastCheckError: z.string().nullable(),
  available: z.array(availableReleaseDtoSchema),
  updaterReachable: z.boolean(),
  busy: z.boolean(),
  rollback: z.object({
    available: z.boolean(),
    previousVersion: z.string().nullable(),
    method: z.enum(['images', 'restore']).nullable(),
  }),
  lastBackupAt: isoDateTimeSchema.nullable(),
});
export type UpdateOverviewDto = z.infer<typeof updateOverviewDtoSchema>;

export const startUpdateInputSchema = z.strictObject({
  version: releaseVersionSchema,
  /** Bestätigung durch Eintippen der Zielversion – muss `version` entsprechen. */
  confirmVersion: z.string(),
});
export type StartUpdateInput = z.infer<typeof startUpdateInputSchema>;

export const rollbackInputSchema = z.strictObject({
  /** Bestätigung durch Eintippen der Vorversion. */
  confirmVersion: z.string(),
});
export type RollbackInput = z.infer<typeof rollbackInputSchema>;

/**
 * App-seitiger Dienst des Web-Updaters. Die App hat keinen Docker-Socket: Sie lädt Manifest
 * und Signatur herunter und reicht sie an den Updater durch, der selbst verifiziert.
 * Alle schreibenden Methoden: Recht `system.update`, nie per API-Token, Re-Auth ≤ 5 min.
 */
export interface UpdateService {
  overview(actor: Actor): Promise<UpdateOverviewDto>;
  /** Kanal-Index laden (höchstens 1×/min), Ergebnis in `system_state.update_check`. */
  checkNow(actor: Actor): Promise<UpdateOverviewDto>;
  /** Für den Banner: gibt es eine neuere Version? (liest nur `system_state`.) */
  pendingVersion(): Promise<string | null>;
  start(actor: Actor, input: StartUpdateInput): Promise<{ jobId: string }>;
  rollback(actor: Actor, input: RollbackInput): Promise<{ jobId: string }>;
  listJobs(actor: Actor): Promise<JobSummary[]>;
  getJob(actor: Actor, jobId: string): Promise<JobDetail>;
  /** Grundlage des SSE-Streams; `since` = `Last-Event-ID`. */
  jobEvents(
    actor: Actor,
    jobId: string,
    since: number,
  ): Promise<{ events: JournalEvent[]; lastSeq: number; done: boolean }>;
  listBackups(actor: Actor): Promise<BackupMeta[]>;
  startBackup(actor: Actor): Promise<{ jobId: string }>;
}
