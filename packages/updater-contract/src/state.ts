/**
 * Zustandsdateien unter `<IPAM_HOME>/state/` und Backup-Metadaten (Plan B §3.1, §3.8).
 *
 * Host-Layout (`IPAM_HOME`, Standard `/opt/zorma-ipam`):
 *   config/ipam.env                 Konfiguration (0600)
 *   state/current.json              installiertes Release
 *   state/previous.json             Vorgänger (Ziel von „Auf Vorversion zurück“)
 *   state/releases/<version>/       Kopie von stack.yml + release.json + release.json.sig
 *   state/jobs/<jobId>.jsonl        Job-Journale
 *   state/job.lock                  Job-Lock (ein Job zur Zeit)
 *   backups/<datei>.sql.zst[.age]   Dumps, daneben <datei>.meta.json
 */
import { z } from 'zod';
import { imageRefSchema } from './manifest';
import { channelSchema, versionSchema } from './version';

export const DEFAULT_IPAM_HOME = '/opt/zorma-ipam';
export const STACK_NAME = 'ipam';

export const installedReleaseSchema = z.strictObject({
  version: versionSchema,
  channel: channelSchema,
  installedAt: z.iso.datetime(),
  /** SHA-256 (hex) der signierten `release.json`. */
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  images: z.strictObject({
    app: imageRefSchema,
    updater: imageRefSchema,
    proxy: imageRefSchema,
    mariadb: imageRefSchema,
  }),
  schemaVersion: z.number().int().nonnegative(),
  /** Aus `db.reversible` des Releases, das diesen Stand abgelöst hat (nur `previous.json`). */
  rollbackByImages: z.boolean().optional(),
  /** Pre-Update-Backup, das zu diesem Stand zurückführt (nur `previous.json`). */
  backupFile: z.string().nullable().optional(),
});
export type InstalledRelease = z.infer<typeof installedReleaseSchema>;

export const BACKUP_KINDS = ['scheduled', 'pre_update', 'manual', 'safety'] as const;

export const backupMetaSchema = z.strictObject({
  /** Dateiname ohne Pfad, z. B. `pre-update-1.2.0-1.3.0-20261219T101500Z.sql.zst`. */
  file: z.string().regex(/^[A-Za-z0-9._-]+$/),
  kind: z.enum(BACKUP_KINDS),
  createdAt: z.iso.datetime(),
  appVersion: versionSchema,
  schemaVersion: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** Mit `age` verschlüsselt (`BACKUP_AGE_RECIPIENTS`). */
  encrypted: z.boolean(),
  /** Nur `pre_update`. */
  fromVersion: versionSchema.nullable(),
  toVersion: versionSchema.nullable(),
  jobId: z.string().nullable(),
});
export type BackupMeta = z.infer<typeof backupMetaSchema>;
