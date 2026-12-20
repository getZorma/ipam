/**
 * Bausteine der Job-Abläufe: Preflight-Prüfungen, Images, Wartungsmodus, Backup/Restore,
 * Migrations-Job, Stack-Deploy mit Konvergenz-Wartezeit, Health-Verifikation, Aufräumen.
 * Jeder Baustein ist idempotent.
 */
import {
  IMAGE_SERVICES,
  isTerminalEvent,
  JOB_SERVICE_PREFIX,
  MIGRATE_COMMAND,
  MIGRATE_EXIT,
  migrateOutputSchema,
  releaseManifestSchema,
  type BackupMeta,
  type ImageService,
  type MigrateOutput,
  type ReleaseManifest,
} from '@zorma-ipam/updater-contract';
import { mkdir } from 'node:fs/promises';
import {
  DEFAULT_RETENTION,
  applyRetention,
  createBackup,
  findBackup,
  listBackups,
  restoreBackup,
  withBackupLock,
  type BackupKind,
} from '../backup/backup';
import { withDatabase } from '../db';
import type { Deps } from '../deps';
import type { ServiceStatus } from '../docker/client';
import { isReadyFor } from '../health';
import { listJobIds, readJournalEvents } from '../journal';
import {
  journalPath,
  listStoredVersions,
  loadStoredRelease,
  readCurrent,
  readPrevious,
} from '../state';
import { compareLooseVersion } from '../trust/verify';
import { redact } from '../redact';
import { CodedError, type JobContext } from './context';

export type Images = ReleaseManifest['images'];

// --- Preflight --------------------------------------------------------------------------

export async function checkDocker(deps: Deps, minVersion?: string): Promise<string> {
  const version = await deps.docker.serverVersion();
  if (minVersion && compareLooseVersion(version, minVersion) < 0) {
    throw new CodedError('docker_version_too_old', `Docker ${version} ist älter als ${minVersion}`);
  }
  return version;
}

export async function checkManager(deps: Deps): Promise<void> {
  const swarm = await deps.docker.swarmInfo();
  if (swarm.localNodeState !== 'active') throw new Error('Docker Swarm ist nicht aktiv');
  if (!swarm.controlAvailable) throw new Error('Dieser Knoten ist kein Swarm-Manager');
}

export async function checkDisk(deps: Deps): Promise<void> {
  await mkdir(deps.paths.backups, { recursive: true });
  const free = await deps.freeBytes(deps.paths.backups);
  const last = (await listBackups(deps.paths.backups))[0];
  const needed = Math.max(deps.config.minFreeBytes, (last?.sizeBytes ?? 0) * 3);
  if (free < needed) {
    throw new Error(
      `Zu wenig freier Plattenplatz unter backups/: ${free} Byte frei, ${needed} Byte benötigt`,
    );
  }
}

export async function checkDb(deps: Deps): Promise<void> {
  await withDatabase(deps.db, (db) => db.ping());
}

// --- Images -----------------------------------------------------------------------------

export async function pullImages(ctx: JobContext, images: Images): Promise<void> {
  for (const service of IMAGE_SERVICES) {
    await ctx.log('info', `Lade Image ${images[service]}`, 'pull_images');
    await ctx.deps.docker.pullImage(images[service]);
  }
}

// --- Wartungsmodus ----------------------------------------------------------------------

export async function setMaintenance(
  deps: Deps,
  enabled: boolean,
  reason: string | null,
  jobId: string,
): Promise<void> {
  await withDatabase(deps.db, async (db) => {
    const current = await db.getMaintenance();
    if (!enabled && current && !current.enabled) return;
    if (enabled && current?.enabled && current.jobId === jobId) return;
    await db.setMaintenance({
      enabled,
      reason: enabled ? reason : null,
      since: enabled ? deps.now().toISOString() : null,
      jobId: enabled ? jobId : null,
    });
  });
}

// --- Backup / Restore -------------------------------------------------------------------

export async function runBackup(
  deps: Deps,
  kind: BackupKind,
  options: {
    jobId: string | null;
    appVersion: string;
    fromVersion?: string | null;
    toVersion?: string | null;
  },
): Promise<BackupMeta> {
  await mkdir(deps.paths.backups, { recursive: true, mode: 0o750 });
  const schemaVersion = await withDatabase(
    deps.db,
    async (db) => (await db.getSchemaMeta())?.schemaVersion ?? 0,
  );
  return withBackupLock(deps.paths.backups, options.jobId ?? kind, () =>
    createBackup({
      dir: deps.paths.backups,
      kind,
      tool: deps.dumpTool,
      encryptor: deps.encryptor,
      ageRecipients: deps.config.backup.ageRecipients,
      appVersion: options.appVersion,
      schemaVersion,
      fromVersion: options.fromVersion ?? null,
      toVersion: options.toVersion ?? null,
      jobId: options.jobId,
      now: deps.now(),
    }),
  );
}

export async function runRestore(
  deps: Deps,
  file: string,
  owner: string,
  identityFile?: string,
): Promise<BackupMeta> {
  const meta = await findBackup(deps.paths.backups, file);
  if (!meta) throw new Error(`Backup ${file} nicht gefunden`);
  await withBackupLock(deps.paths.backups, owner, () =>
    restoreBackup({
      dir: deps.paths.backups,
      meta,
      tool: deps.dumpTool,
      encryptor: deps.encryptor,
      identityFile,
    }),
  );
  return meta;
}

/** Backups, die für einen Rollback noch gebraucht werden, nie automatisch löschen. */
export async function protectedBackups(deps: Deps): Promise<Set<string>> {
  const previous = await readPrevious(deps.paths);
  return new Set(previous?.backupFile ? [previous.backupFile] : []);
}

export async function retention(deps: Deps): Promise<string[]> {
  return applyRetention(
    deps.paths.backups,
    {
      daily: deps.config.backup.retentionDaily,
      weekly: deps.config.backup.retentionWeekly,
      ...DEFAULT_RETENTION,
    },
    await protectedBackups(deps),
  );
}

// --- Migration als Swarm-Job ------------------------------------------------------------

export interface MigrationResult {
  exitCode: number;
  output: MigrateOutput | null;
}

export function migrateServiceName(jobId: string): string {
  return `${JOB_SERVICE_PREFIX}${jobId}-mig`;
}

function parseMigrateOutput(logs: string): MigrateOutput | null {
  const lines = logs
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'));
  for (const line of lines.reverse()) {
    try {
      const parsed = migrateOutputSchema.safeParse(JSON.parse(line));
      if (parsed.success) return parsed.data;
    } catch {
      // keine JSON-Zeile
    }
  }
  return null;
}

/**
 * Startet `scripts/migrate.mjs` im App-Image der Zielversion als einmaligen Swarm-Job im Netz
 * `db_net` und wartet auf das Ergebnis. Läuft der Migrations-Job nach einer Wiederaufnahme
 * noch bzw. ist er schon fertig, wird sein Ergebnis übernommen statt neu zu starten.
 */
export async function runMigration(ctx: JobContext, appImage: string): Promise<MigrationResult> {
  const { deps } = ctx;
  const name = migrateServiceName(ctx.jobId);
  const { db } = deps.config;
  if (!(await deps.docker.serviceExists(name))) {
    await deps.docker.createJobService({
      name,
      image: appImage,
      args: [...MIGRATE_COMMAND],
      env: {
        DB_HOST: db.host,
        DB_PORT: String(db.port),
        DB_NAME: db.name,
        DB_MIGRATE_USER: db.user,
        DB_MIGRATE_PASSWORD_FILE: '/run/secrets/db_migrate_password',
        NODE_ENV: 'production',
      },
      mounts: [],
      secrets: deps.config.jobSecrets,
      networks: [deps.config.networks.db],
      labels: { 'ipam.job': ctx.jobId, 'ipam.job.role': 'migrate' },
      constraints: [],
    });
    await ctx.log('info', `Migrations-Job ${name} gestartet`, 'migrate');
  } else {
    await ctx.log(
      'info',
      `Migrations-Job ${name} existiert bereits – Ergebnis wird übernommen`,
      'migrate',
    );
  }

  const deadline = deps.now().getTime() + deps.config.timeouts.migrateMs;
  let task = await deps.docker.latestTask(name);
  while (!task || task.exitCode === null) {
    if (task && ['failed', 'rejected', 'shutdown', 'orphaned'].includes(task.state)) break;
    if (deps.now().getTime() > deadline) throw new Error('Zeitüberschreitung beim Migrations-Job');
    await deps.sleep(2000);
    task = await deps.docker.latestTask(name);
  }
  const logs = await deps.docker.serviceLogs(name).catch(() => '');
  for (const line of logs
    .split('\n')
    .filter((l) => l.startsWith('[migrate]'))
    .slice(-40)) {
    await ctx.log('debug', redact(line), 'migrate');
  }
  const exitCode = task.exitCode ?? MIGRATE_EXIT.MIGRATION_FAILED;
  if (task.exitCode === null) {
    await ctx.log(
      'error',
      `Migrations-Job endete ohne Exit-Code (${task.state}: ${task.error ?? ''})`,
      'migrate',
    );
  }
  await deps.docker.removeService(name).catch(() => {});
  return { exitCode, output: parseMigrateOutput(logs) };
}

// --- Stack-Deploy -----------------------------------------------------------------------

/** Variablen für die Interpolation von `stack.yml` (Vertrag mit AP-B5, siehe README). */
export function stackEnv(
  deps: Deps,
  version: string,
  images: Images,
  appReplicas: number,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(deps.config.stackEnv)) {
    if (/^[A-Z_][A-Z0-9_]*$/.test(k)) env[k] = v;
  }
  return {
    ...env,
    IPAM_HOME: deps.config.home,
    IPAM_VERSION: version,
    IPAM_IMAGE_APP: images.app,
    IPAM_IMAGE_UPDATER: images.updater,
    IPAM_IMAGE_PROXY: images.proxy,
    IPAM_IMAGE_MARIADB: images.mariadb,
    APP_REPLICAS: String(appReplicas),
  };
}

const SERVICE_IMAGE: Readonly<Record<string, ImageService>> = {
  app: 'app',
  updater: 'updater',
  backup: 'updater',
  proxy: 'proxy',
  mariadb: 'mariadb',
};

function digestOf(ref: string): string | null {
  return /@(sha256:[a-f0-9]{64})$/.exec(ref)?.[1] ?? null;
}

const FAILED_UPDATE_STATES = [
  'paused',
  'rollback_started',
  'rollback_paused',
  'rollback_completed',
];

/**
 * `docker stack deploy` und Warten, bis alle Dienste konvergiert sind: Spezifikation zeigt
 * auf die erwarteten Digests, gewünschte Replikate laufen mit dem neuen Image und kein Dienst
 * meldet ein Swarm-Rollback.
 */
export async function deployStack(
  ctx: JobContext,
  options: {
    version: string;
    images: Images;
    stackFile: string;
    appReplicas: number;
    step: 'deploy' | 'redeploy_previous' | 'start_db';
  },
): Promise<void> {
  const { deps } = ctx;
  const stack = deps.config.stackName;
  await deps.docker.stackDeploy({
    stackName: stack,
    stackFile: options.stackFile,
    env: stackEnv(deps, options.version, options.images, options.appReplicas),
    resolveImage: deps.config.resolveImage,
  });
  await ctx.log(
    'info',
    `Stack ${stack} mit Version ${options.version} ausgerollt – warte auf Konvergenz`,
    options.step,
  );
  await waitForStack(
    ctx,
    options.images,
    options.step,
    options.step === 'start_db' ? ['mariadb'] : null,
  );
}

export async function waitForStack(
  ctx: JobContext,
  images: Images,
  step: 'deploy' | 'redeploy_previous' | 'start_db',
  only: readonly string[] | null,
): Promise<ServiceStatus[]> {
  const { deps } = ctx;
  const stack = deps.config.stackName;
  const deadline = deps.now().getTime() + deps.config.timeouts.deployMs;
  let lastPending = '';
  for (;;) {
    const services = (await deps.docker.stackServices(stack)).filter(
      (s) => !only || only.includes(s.name.slice(stack.length + 1)),
    );
    const pending: string[] = [];
    for (const s of services) {
      const short = s.name.slice(stack.length + 1);
      if (s.updateState && FAILED_UPDATE_STATES.includes(s.updateState)) {
        throw new Error(
          `Dienst ${s.name}: Swarm-Update ${s.updateState}${s.updateMessage ? ` (${s.updateMessage})` : ''}`,
        );
      }
      const imageService = SERVICE_IMAGE[short];
      if (imageService && digestOf(s.image) !== digestOf(images[imageService])) {
        pending.push(`${s.name}: falsches Image`);
        continue;
      }
      if (s.updateState === 'updating') pending.push(`${s.name}: Update läuft`);
      else if (s.desiredReplicas !== null && s.runningTasks < s.desiredReplicas) {
        pending.push(`${s.name}: ${s.runningTasks}/${s.desiredReplicas}`);
      }
    }
    if (services.length === 0) pending.push('Stack hat keine Dienste');
    if (pending.length === 0) return services;
    if (deps.now().getTime() > deadline) {
      throw new Error(`Zeitüberschreitung beim Ausrollen: ${pending.join(', ')}`);
    }
    const summary = pending.join(', ');
    if (summary !== lastPending) {
      await ctx.log('debug', `Warte: ${summary}`, step);
      lastPending = summary;
    }
    await deps.sleep(3000);
  }
}

export async function waitForDbService(ctx: JobContext): Promise<void> {
  const { deps } = ctx;
  const name = `${deps.config.stackName}_mariadb`;
  const deadline = deps.now().getTime() + deps.config.timeouts.dbMs;
  for (;;) {
    const health = await deps.docker.serviceHealth(name);
    if (health === 'healthy' || health === null) return;
    if (deps.now().getTime() > deadline)
      throw new Error(`Datenbankdienst ${name} wird nicht gesund (${health})`);
    await deps.sleep(3000);
  }
}

// --- Verifikation -----------------------------------------------------------------------

/** `/api/health/ready` muss mehrfach in Folge die Zielversion mit kompatiblem Schema melden. */
export async function verifyHealthy(
  ctx: JobContext,
  version: string,
  step: 'verify' | 'redeploy_previous',
  consecutive = 3,
): Promise<void> {
  const { deps } = ctx;
  const deadline = deps.now().getTime() + deps.config.timeouts.verifyMs;
  let streak = 0;
  let last = 'keine Antwort';
  for (;;) {
    const health = await deps.health(deps.config.appHealthUrl);
    if (isReadyFor(health, version)) {
      streak++;
      if (streak >= consecutive) return;
    } else {
      streak = 0;
      last = health
        ? `version=${health.version} status=${health.status} schemaCompatible=${health.schemaCompatible}`
        : 'keine Antwort';
    }
    if (deps.now().getTime() > deadline) {
      throw new Error(`App meldet nicht Version ${version} als bereit (${last})`);
    }
    await deps.sleep(streak > 0 ? 2000 : 5000);
  }
}

// --- Aufräumen --------------------------------------------------------------------------

/** Entfernt Images von Releases außer aktuellem und Vorgänger sowie beendete Job-Dienste. */
export async function cleanup(ctx: JobContext): Promise<void> {
  const { deps } = ctx;
  const current = await readCurrent(deps.paths);
  const previous = await readPrevious(deps.paths);
  const keep = new Set<string>([
    ...Object.values(current?.images ?? {}),
    ...Object.values(previous?.images ?? {}),
  ]);
  if (deps.selfImage) keep.add(deps.selfImage);
  for (const version of await listStoredVersions(deps.paths)) {
    if (version === current?.version || version === previous?.version) continue;
    const stored = await loadStoredRelease(deps.paths, version);
    if (!stored) continue;
    const parsed = releaseManifestSchema.safeParse(JSON.parse(stored.manifestRaw));
    if (!parsed.success) continue;
    for (const ref of Object.values(parsed.data.images)) {
      if (!keep.has(ref) && (await deps.docker.removeImage(ref))) {
        await ctx.log('debug', `Image ${ref} entfernt`, 'finalize');
      }
    }
  }
  // Beendete Job-Dienste früherer Läufe (der eigene läuft noch und bleibt).
  const services = await deps.docker
    .listServices({ namePrefix: JOB_SERVICE_PREFIX })
    .catch(() => [] as string[]);
  const jobIds = new Set(await listJobIds(deps.paths));
  for (const name of services) {
    const id = name.slice(JOB_SERVICE_PREFIX.length).replace(/-mig$/, '');
    if (id === ctx.jobId || !jobIds.has(id)) continue;
    const { events } = await readJournalEvents(journalPath(deps.paths, id));
    if (events.some(isTerminalEvent)) await deps.docker.removeService(name).catch(() => {});
  }
}
