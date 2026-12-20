/**
 * Job-Abläufe nach Plan B §3.4 und docs/contracts/ipamctl.md §3 (Schritte `JOB_PLAN`).
 *
 * | Fehler in              | Folge                                                             |
 * | ---------------------- | ----------------------------------------------------------------- |
 * | preflight, pull_images | `job.failed` (clean) – nichts verändert                           |
 * | maintenance_on, backup | `maintenance_off`, `job.failed` (clean)                           |
 * | migrate                | Exit in `MIGRATE_EXIT_UNCHANGED` ⇒ wie oben; sonst `restore_db`,  |
 * |                        | `maintenance_off` ⇒ `job.rolled_back` (restore)                   |
 * | deploy, verify         | (`restore_db` bei Contract-/nicht reversiblem Release),            |
 * |                        | `redeploy_previous`, `maintenance_off` ⇒ `job.rolled_back`        |
 * | Fehlerpfad selbst      | `job.failed` (clean: false) – Wartungsmodus bleibt an             |
 */
import {
  MIGRATE_EXIT,
  MIGRATE_EXIT_UNCHANGED,
  installedReleaseSchema,
  releaseManifestSchema,
  type InstalledRelease,
  type ReleaseManifest,
} from '@zorma-ipam/updater-contract';
import { findBackup, verifyBackup } from '../backup/backup';
import { withDatabase } from '../db';
import { errorMessage } from '../errors';
import {
  installedFromManifest,
  loadStoredRelease,
  readCurrent,
  readPrevious,
  storeRelease,
  writeCurrent,
  writePrevious,
} from '../state';
import { persistNextKeys } from '../trust/keys';
import { verifyManifest, verifySignature } from '../trust/verify';
import { CodedError, Handoff, StepFailure, type JobContext } from './context';
import {
  checkDb,
  checkDisk,
  checkDocker,
  checkManager,
  cleanup,
  deployStack,
  pullImages,
  retention,
  runBackup,
  runMigration,
  runRestore,
  setMaintenance,
  verifyHealthy,
  waitForDbService,
} from './ops';
import type { JobRequest } from './request';

type Req<K extends JobRequest['kind']> = Extract<JobRequest, { kind: K }>;

function msg(error: unknown): string {
  return error instanceof StepFailure ? `${error.step}: ${error.message}` : errorMessage(error);
}

function rethrowHandoff(error: unknown): void {
  if (error instanceof Handoff) throw error;
}

/** Manifest nach (erneuter) Signaturprüfung parsen – nach einer Wiederaufnahme ohne Preflight. */
async function trustedManifest(
  ctx: JobContext,
  raw: string,
  signature: string,
): Promise<ReleaseManifest> {
  const sig = verifySignature(raw, signature, await ctx.deps.trustedKeys(), ctx.deps.now());
  if (!sig.ok) throw new CodedError('manifest_signature_invalid', sig.message);
  return releaseManifestSchema.parse(JSON.parse(raw));
}

function asInstalled(value: unknown): InstalledRelease {
  return installedReleaseSchema.parse(value);
}

function stripRollbackInfo(release: InstalledRelease): InstalledRelease {
  const { rollbackByImages: _r, backupFile: _b, ...rest } = release;
  return rest;
}

async function maintenanceOff(ctx: JobContext): Promise<boolean> {
  try {
    await ctx.step('maintenance_off', () => setMaintenance(ctx.deps, false, null, ctx.jobId));
    return true;
  } catch {
    return false;
  }
}

async function dbSchemaVersion(ctx: JobContext, fallback: number): Promise<number> {
  return withDatabase(
    ctx.deps.db,
    async (db) => (await db.getSchemaMeta())?.schemaVersion ?? fallback,
  ).catch(() => fallback);
}

async function bestEffort(
  ctx: JobContext,
  label: string,
  fn: () => Promise<unknown>,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    await ctx.log('warn', `${label}: ${errorMessage(error)}`, 'finalize');
  }
}

// --- update -----------------------------------------------------------------------------

export async function runUpdate(ctx: JobContext, req: Req<'update'>): Promise<void> {
  const { deps } = ctx;
  let from: InstalledRelease;
  let manifest: ReleaseManifest;
  try {
    const pre = await ctx.step('preflight', async () => {
      const current = await readCurrent(deps.paths);
      if (!current)
        throw new CodedError('usage', 'Keine Installation gefunden – zuerst `install` ausführen');
      const dockerVersion = await checkDocker(deps);
      const outcome = verifyManifest({
        manifestRaw: req.manifest,
        signature: req.signature,
        keys: await deps.trustedKeys(),
        current,
        dockerVersion,
        now: deps.now(),
      });
      if (!outcome.ok) throw new CodedError(outcome.code, outcome.message);
      if (!(await loadStoredRelease(deps.paths, current.version))) {
        throw new Error(
          `Release-Daten der installierten Version ${current.version} fehlen (state/releases) – kein Rollback möglich`,
        );
      }
      await checkManager(deps);
      await checkDisk(deps);
      await ctx.requireNetwork(deps.config.networks.db, 'Datenbankzugriff');
      await ctx.requireNetwork(deps.config.networks.updater, 'Health-Prüfung');
      await checkDb(deps);
      return { from: current, toVersion: outcome.manifest.version };
    });
    from = asInstalled(pre.from);
    manifest = await trustedManifest(ctx, req.manifest, req.signature);
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }
  const reason = `update ${from.version} → ${manifest.version}`;

  try {
    await ctx.step('pull_images', () => pullImages(ctx, manifest.images));
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }

  let backupFile: string;
  try {
    await ctx.step('maintenance_on', () => setMaintenance(deps, true, reason, ctx.jobId));
    const backup = await ctx.step('backup', async () => {
      const meta = await runBackup(deps, 'pre_update', {
        jobId: ctx.jobId,
        appVersion: from.version,
        fromVersion: from.version,
        toVersion: manifest.version,
      });
      return { backupFile: meta.file, sha256: meta.sha256, sizeBytes: meta.sizeBytes };
    });
    backupFile = String(backup.backupFile);
  } catch (error) {
    rethrowHandoff(error);
    const off = await maintenanceOff(ctx);
    await ctx.fail(msg(error), off);
    return;
  }

  let schemaVersion: number = manifest.db.schemaVersion;
  try {
    const migrated = await ctx.step('migrate', async () => {
      const result = await runMigration(ctx, manifest.images.app);
      if (result.exitCode !== MIGRATE_EXIT.OK) {
        const detail = result.output && !result.output.ok ? `: ${result.output.error}` : '';
        throw new CodedError(
          MIGRATE_EXIT_UNCHANGED.includes(result.exitCode) ? 'migrate_unchanged' : 'migrate_failed',
          `Migration fehlgeschlagen (Exit ${result.exitCode})${detail}`,
        );
      }
      return {
        schemaVersion: result.output?.ok ? result.output.schemaVersion : manifest.db.schemaVersion,
      };
    });
    schemaVersion = Number(migrated.schemaVersion);
  } catch (error) {
    rethrowHandoff(error);
    if (error instanceof StepFailure && error.code === 'migrate_unchanged') {
      // Datenbank garantiert unverändert – kein Restore nötig.
      const off = await maintenanceOff(ctx);
      await ctx.fail(msg(error), off);
      return;
    }
    try {
      await ctx.step('restore_db', async () => {
        await runRestore(deps, backupFile, ctx.jobId);
        return { backupFile };
      });
    } catch (restoreError) {
      await ctx.fail(`${msg(error)}; Restore fehlgeschlagen: ${msg(restoreError)}`, false);
      return;
    }
    const off = await maintenanceOff(ctx);
    if (!off) {
      await ctx.fail(`${msg(error)}; Wartungsmodus konnte nicht beendet werden`, false);
      return;
    }
    await ctx.rolledBack('restore', msg(error));
    return;
  }

  try {
    await ctx.step('deploy', async () => {
      const stored = await storeRelease(deps.paths, manifest.version, {
        manifestRaw: req.manifest,
        signature: req.signature,
        stackYaml: await deps.bundleStack(),
      });
      await deployStack(ctx, {
        version: manifest.version,
        images: manifest.images,
        stackFile: stored.stackFile,
        appReplicas: deps.config.appReplicas,
        step: 'deploy',
      });
    });
    await ctx.step('verify', () => verifyHealthy(ctx, manifest.version, 'verify'));
  } catch (error) {
    rethrowHandoff(error);
    await rollbackAfterDeploy(ctx, { from, manifest, backupFile, error: msg(error) });
    return;
  }

  try {
    await ctx.step('finalize', async () => {
      await writePrevious(deps.paths, {
        ...stripRollbackInfo(from),
        rollbackByImages: manifest.db.reversible && !manifest.db.contract,
        backupFile,
      });
      await writeCurrent(
        deps.paths,
        installedFromManifest(manifest, req.manifest, from.channel, deps.now(), schemaVersion),
      );
      if (manifest.nextKeys) await persistNextKeys(deps.paths.rotatedKeys, manifest.nextKeys);
      await setMaintenance(deps, false, null, ctx.jobId);
      await bestEffort(ctx, 'Aufbewahrung', () => retention(deps));
      await bestEffort(ctx, 'Aufräumen', () => cleanup(ctx));
      return { version: manifest.version, previousVersion: from.version };
    });
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), false);
    return;
  }
  await ctx.succeed();
}

async function rollbackAfterDeploy(
  ctx: JobContext,
  input: { from: InstalledRelease; manifest: ReleaseManifest; backupFile: string; error: string },
): Promise<void> {
  const { deps } = ctx;
  const { from, manifest, backupFile } = input;
  const needsRestore = manifest.db.contract || !manifest.db.reversible;
  try {
    if (needsRestore) {
      await ctx.step('restore_db', async () => {
        await runRestore(deps, backupFile, ctx.jobId);
        return { backupFile };
      });
    }
    await ctx.step('redeploy_previous', async () => {
      const stored = await loadStoredRelease(deps.paths, from.version);
      if (!stored) throw new Error(`Release-Daten von ${from.version} fehlen`);
      await deployStack(ctx, {
        version: from.version,
        images: from.images,
        stackFile: stored.stackFile,
        appReplicas: deps.config.appReplicas,
        step: 'redeploy_previous',
      });
      await verifyHealthy(ctx, from.version, 'redeploy_previous');
    });
  } catch (rollbackError) {
    await ctx.fail(`${input.error}; Rollback fehlgeschlagen: ${msg(rollbackError)}`, false);
    return;
  }
  if (!(await maintenanceOff(ctx))) {
    await ctx.fail(`${input.error}; Wartungsmodus konnte nicht beendet werden`, false);
    return;
  }
  await ctx.rolledBack(needsRestore ? 'restore' : 'images', input.error);
}

// --- install ----------------------------------------------------------------------------

export async function runInstall(ctx: JobContext, req: Req<'install'>): Promise<void> {
  const { deps } = ctx;
  let manifest: ReleaseManifest;
  try {
    await ctx.step('preflight', async () => {
      const current = await readCurrent(deps.paths);
      const peek = releaseManifestSchema.safeParse(JSON.parse(req.manifest));
      if (current) {
        if (peek.success && peek.data.version === current.version) {
          throw new CodedError('noop', `Version ${current.version} ist bereits installiert`);
        }
        throw new CodedError(
          'usage',
          `Bereits installiert (${current.version}) – \`update\` verwenden`,
        );
      }
      const dockerVersion = await checkDocker(deps);
      const outcome = verifyManifest({
        manifestRaw: req.manifest,
        signature: req.signature,
        keys: await deps.trustedKeys(),
        current: null,
        channel: deps.config.channel,
        dockerVersion,
        now: deps.now(),
      });
      if (!outcome.ok) throw new CodedError(outcome.code, outcome.message);
      await checkManager(deps);
      await checkDisk(deps);
      return { toVersion: outcome.manifest.version };
    });
    manifest = await trustedManifest(ctx, req.manifest, req.signature);
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }

  try {
    await ctx.step('pull_images', () => pullImages(ctx, manifest.images));
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }

  try {
    await ctx.step('start_db', async () => {
      const stored = await storeRelease(deps.paths, manifest.version, {
        manifestRaw: req.manifest,
        signature: req.signature,
        stackYaml: await deps.bundleStack(),
      });
      // Erst nur die Datenbank: App mit 0 Replikaten, bis das Schema steht.
      await deployStack(ctx, {
        version: manifest.version,
        images: manifest.images,
        stackFile: stored.stackFile,
        appReplicas: 0,
        step: 'start_db',
      });
      await waitForDbService(ctx);
    });

    let schemaVersion = manifest.db.schemaVersion;
    const migrated = await ctx.step('migrate', async () => {
      const deadline = deps.now().getTime() + deps.config.timeouts.dbMs;
      for (;;) {
        const result = await runMigration(ctx, manifest.images.app);
        if (result.exitCode === MIGRATE_EXIT.OK) {
          return {
            schemaVersion: result.output?.ok
              ? result.output.schemaVersion
              : manifest.db.schemaVersion,
          };
        }
        // Frisch gestartete Datenbank nimmt noch keine Verbindungen an ⇒ erneut versuchen.
        if (result.exitCode !== MIGRATE_EXIT.CONFIG || deps.now().getTime() > deadline) {
          const detail = result.output && !result.output.ok ? `: ${result.output.error}` : '';
          throw new Error(`Migration fehlgeschlagen (Exit ${result.exitCode})${detail}`);
        }
        await ctx.log('info', 'Datenbank noch nicht erreichbar – neuer Versuch in 5 s', 'migrate');
        await deps.sleep(5000);
      }
    });
    schemaVersion = Number(migrated.schemaVersion);

    await ctx.step('deploy', async () => {
      const stored = await loadStoredRelease(deps.paths, manifest.version);
      if (!stored) throw new Error('Release-Daten fehlen');
      await deployStack(ctx, {
        version: manifest.version,
        images: manifest.images,
        stackFile: stored.stackFile,
        appReplicas: deps.config.appReplicas,
        step: 'deploy',
      });
    });

    await ctx.requireNetwork(deps.config.networks.updater, 'Health-Prüfung');
    await ctx.step('verify', () => verifyHealthy(ctx, manifest.version, 'verify'));

    await ctx.step('finalize', async () => {
      await writeCurrent(
        deps.paths,
        installedFromManifest(
          manifest,
          req.manifest,
          deps.config.channel,
          deps.now(),
          schemaVersion,
        ),
      );
      await writePrevious(deps.paths, null);
      if (manifest.nextKeys) await persistNextKeys(deps.paths.rotatedKeys, manifest.nextKeys);
      return { version: manifest.version };
    });
  } catch (error) {
    rethrowHandoff(error);
    // Teilinstallation: `install` lässt sich erneut ausführen (alle Schritte idempotent).
    await ctx.fail(msg(error), false);
    return;
  }
  await ctx.succeed();
}

// --- backup -----------------------------------------------------------------------------

export async function runBackupJob(ctx: JobContext, req: Req<'backup'>): Promise<void> {
  const { deps } = ctx;
  let appVersion: string;
  try {
    const pre = await ctx.step('preflight', async () => {
      const current = await readCurrent(deps.paths);
      if (!current) throw new CodedError('usage', 'Keine Installation gefunden');
      await ctx.requireNetwork(deps.config.networks.db, 'Datenbankzugriff');
      await checkDb(deps);
      await checkDisk(deps);
      return { appVersion: current.version };
    });
    appVersion = String(pre.appVersion);
    await ctx.step('backup', async () => {
      const meta = await runBackup(
        deps,
        req.requestedBy.via === 'scheduler' ? 'scheduled' : 'manual',
        {
          jobId: ctx.jobId,
          appVersion,
        },
      );
      return {
        backupFile: meta.file,
        sha256: meta.sha256,
        sizeBytes: meta.sizeBytes,
        encrypted: meta.encrypted,
      };
    });
    await ctx.step('finalize', async () => ({ deleted: await retention(deps) }));
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }
  await ctx.succeed();
}

// --- rollback ---------------------------------------------------------------------------

export async function runRollback(ctx: JobContext, req: Req<'rollback'>): Promise<void> {
  const { deps } = ctx;
  let current: InstalledRelease;
  let previous: InstalledRelease;
  try {
    const pre = await ctx.step('preflight', async () => {
      const cur = await readCurrent(deps.paths);
      const prev = await readPrevious(deps.paths);
      if (!cur || !prev) throw new CodedError('rollback_unavailable', 'Keine Vorversion vorhanden');
      if (req.expectedPreviousVersion !== null && req.expectedPreviousVersion !== prev.version) {
        throw new CodedError(
          'rollback_unavailable',
          `Vorversion ist ${prev.version}, nicht ${req.expectedPreviousVersion}`,
        );
      }
      if (!(await loadStoredRelease(deps.paths, prev.version))) {
        throw new CodedError('rollback_unavailable', `Release-Daten von ${prev.version} fehlen`);
      }
      if (!prev.rollbackByImages) {
        const meta = prev.backupFile ? await findBackup(deps.paths.backups, prev.backupFile) : null;
        if (!meta)
          throw new CodedError('rollback_unavailable', 'Pre-Update-Backup für das Restore fehlt');
        await verifyBackup(deps.paths.backups, meta);
      }
      await checkManager(deps);
      await ctx.requireNetwork(deps.config.networks.db, 'Datenbankzugriff');
      await ctx.requireNetwork(deps.config.networks.updater, 'Health-Prüfung');
      await checkDb(deps);
      return { current: cur, previous: prev };
    });
    current = asInstalled(pre.current);
    previous = asInstalled(pre.previous);
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }

  try {
    await ctx.step('maintenance_on', () =>
      setMaintenance(deps, true, `rollback ${current.version} → ${previous.version}`, ctx.jobId),
    );
  } catch (error) {
    rethrowHandoff(error);
    const off = await maintenanceOff(ctx);
    await ctx.fail(msg(error), off);
    return;
  }

  try {
    if (!previous.rollbackByImages) {
      await ctx.step('restore_db', async () => {
        await runRestore(deps, previous.backupFile!, ctx.jobId);
        return { backupFile: previous.backupFile! };
      });
    }
    await ctx.step('redeploy_previous', async () => {
      const stored = await loadStoredRelease(deps.paths, previous.version);
      if (!stored) throw new Error(`Release-Daten von ${previous.version} fehlen`);
      await pullImages(ctx, previous.images);
      await deployStack(ctx, {
        version: previous.version,
        images: previous.images,
        stackFile: stored.stackFile,
        appReplicas: deps.config.appReplicas,
        step: 'redeploy_previous',
      });
    });
    await ctx.step('verify', () => verifyHealthy(ctx, previous.version, 'verify'));
    await ctx.step('finalize', async () => {
      const schemaVersion = await dbSchemaVersion(ctx, previous.schemaVersion);
      await writeCurrent(deps.paths, {
        ...stripRollbackInfo(previous),
        installedAt: deps.now().toISOString(),
        schemaVersion,
      });
      await writePrevious(deps.paths, null);
      await setMaintenance(deps, false, null, ctx.jobId);
      await bestEffort(ctx, 'Aufräumen', () => cleanup(ctx));
      return {
        version: previous.version,
        method: previous.rollbackByImages ? 'images' : 'restore',
      };
    });
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), false);
    return;
  }
  await ctx.succeed();
}

// --- restore (nur setup.sh) -------------------------------------------------------------

export async function runRestoreJob(ctx: JobContext, req: Req<'restore'>): Promise<void> {
  const { deps } = ctx;
  let target: InstalledRelease;
  let currentVersion: string;
  try {
    const pre = await ctx.step('preflight', async () => {
      const current = await readCurrent(deps.paths);
      if (!current) throw new CodedError('usage', 'Keine Installation gefunden');
      const meta = await findBackup(deps.paths.backups, req.file);
      if (!meta) throw new CodedError('usage', `Backup ${req.file} nicht gefunden`);
      await verifyBackup(deps.paths.backups, meta);
      if (meta.encrypted && !req.identityFile) {
        throw new CodedError(
          'usage',
          'Backup ist verschlüsselt – Schlüsseldatei mit --identity angeben',
        );
      }
      const stored = await loadStoredRelease(deps.paths, meta.appVersion);
      if (!stored)
        throw new Error(
          `Release-Daten der Backup-Version ${meta.appVersion} fehlen (state/releases)`,
        );
      const manifest = releaseManifestSchema.parse(JSON.parse(stored.manifestRaw));
      await checkManager(deps);
      await checkDisk(deps);
      await ctx.requireNetwork(deps.config.networks.db, 'Datenbankzugriff');
      await ctx.requireNetwork(deps.config.networks.updater, 'Health-Prüfung');
      await checkDb(deps);
      const release = installedFromManifest(
        manifest,
        stored.manifestRaw,
        current.channel,
        deps.now(),
        meta.schemaVersion,
      );
      return { target: release, currentVersion: current.version };
    });
    target = asInstalled(pre.target);
    currentVersion = String(pre.currentVersion);
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), true);
    return;
  }

  try {
    await ctx.step('scale_down', () => deps.docker.scaleService(`${deps.config.stackName}_app`, 0));
    await ctx.step('safety_backup', async () => {
      const meta = await runBackup(deps, 'safety', {
        jobId: ctx.jobId,
        appVersion: currentVersion,
      });
      return { backupFile: meta.file };
    });
    await ctx.step('restore_db', async () => {
      await runRestore(deps, req.file, ctx.jobId, req.identityFile ?? undefined);
      return { backupFile: req.file };
    });
    await ctx.step('deploy', async () => {
      const stored = await loadStoredRelease(deps.paths, target.version);
      if (!stored) throw new Error(`Release-Daten von ${target.version} fehlen`);
      await pullImages(ctx, target.images);
      await deployStack(ctx, {
        version: target.version,
        images: target.images,
        stackFile: stored.stackFile,
        appReplicas: deps.config.appReplicas,
        step: 'deploy',
      });
    });
    await ctx.step('verify', () => verifyHealthy(ctx, target.version, 'verify'));
    await ctx.step('finalize', async () => {
      await writeCurrent(deps.paths, { ...target, installedAt: deps.now().toISOString() });
      if (target.version !== currentVersion) await writePrevious(deps.paths, null);
      // Ein Pre-Update-Backup enthält den Wartungsmodus des damaligen Updates.
      await setMaintenance(deps, false, null, ctx.jobId);
      return { version: target.version };
    });
  } catch (error) {
    rethrowHandoff(error);
    await ctx.fail(msg(error), false);
    return;
  }
  await ctx.succeed();
}
