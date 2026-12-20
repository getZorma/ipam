/**
 * `ipamctl backup-scheduler` – Dauerdienst `backup` im Stack (ohne Docker-Socket, nur
 * `backups/` und Netz `db_net`):
 *
 * - Geplante Backups nach `BACKUP_CRON` (UTC), Aufbewahrung `BACKUP_RETENTION_DAILY`/`_WEEKLY`
 *   (nur Art `scheduled` – Pre-Update-Backups verwalten die Jobs, die `state/` sehen).
 * - Danach der Audit-Löschlauf (`AUDIT_RETENTION_DAYS`, 0 = unbegrenzt aufbewahren).
 */
import { readFile } from 'node:fs/promises';
import { installedReleaseSchema, versionSchema } from '@zorma-ipam/updater-contract';
import { DEFAULT_RETENTION, applyRetention, type BackupKind } from './backup/backup';
import { nextRun, parseCron } from './cron';
import { withDatabase } from './db';
import type { Deps } from './deps';
import { errorMessage } from './errors';
import { runBackup } from './jobs/ops';

export type Logger = (
  level: 'info' | 'warn' | 'error',
  message: string,
  extra?: Record<string, unknown>,
) => void;

/** Installierte Version: `IPAM_VERSION` (vom Stack gesetzt) oder `state/current.json`. */
export async function installedVersion(
  deps: Deps,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const fromEnv = versionSchema.safeParse(env.IPAM_VERSION);
  if (fromEnv.success) return fromEnv.data;
  try {
    return installedReleaseSchema.parse(JSON.parse(await readFile(deps.paths.current, 'utf8')))
      .version;
  } catch {
    throw new Error('Installierte Version unbekannt (IPAM_VERSION bzw. state/current.json fehlt)');
  }
}

export async function scheduledBackup(
  deps: Deps,
  log: Logger,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const meta = await runBackup(deps, 'scheduled', {
    jobId: null,
    appVersion: await installedVersion(deps, env),
  });
  log('info', 'Geplantes Backup erstellt', {
    file: meta.file,
    sizeBytes: meta.sizeBytes,
    encrypted: meta.encrypted,
  });
  const deleted = await applyRetention(
    deps.paths.backups,
    {
      daily: deps.config.backup.retentionDaily,
      weekly: deps.config.backup.retentionWeekly,
      ...DEFAULT_RETENTION,
    },
    new Set(),
    ['scheduled'] satisfies BackupKind[],
  );
  if (deleted.length > 0) log('info', 'Alte Backups gelöscht', { files: deleted });
}

export async function auditPurge(deps: Deps, days: number): Promise<number> {
  return withDatabase(deps.db, (db) => db.purgeAudit(days));
}

export async function runScheduler(
  deps: Deps,
  options: { signal: AbortSignal; log: Logger; env?: NodeJS.ProcessEnv },
): Promise<void> {
  const schedule = parseCron(deps.config.backup.cron);
  const { log, signal } = options;
  log('info', 'Backup-Scheduler gestartet', {
    cron: deps.config.backup.cron,
    auditRetentionDays: deps.config.auditRetentionDays,
  });
  while (!signal.aborted) {
    const next = nextRun(schedule, deps.now());
    log('info', 'Nächstes Backup', { at: next.toISOString() });
    // In Häppchen schlafen: robust gegen Uhrsprünge und schnell abbrechbar.
    while (!signal.aborted && deps.now().getTime() < next.getTime()) {
      await deps.sleep(Math.min(60_000, next.getTime() - deps.now().getTime()));
    }
    if (signal.aborted) break;
    try {
      await scheduledBackup(deps, log, options.env);
    } catch (error) {
      log('error', 'Geplantes Backup fehlgeschlagen', { error: errorMessage(error) });
    }
    if (deps.config.auditRetentionDays > 0) {
      try {
        const deleted = await auditPurge(deps, deps.config.auditRetentionDays);
        log('info', 'Audit-Löschlauf', { deleted, retentionDays: deps.config.auditRetentionDays });
      } catch (error) {
        log('error', 'Audit-Löschlauf fehlgeschlagen', { error: errorMessage(error) });
      }
    }
  }
  log('info', 'Backup-Scheduler beendet');
}
