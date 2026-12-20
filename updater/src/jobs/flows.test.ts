import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPAMCTL_EXIT, JOB_PLAN, type JournalEvent } from '@zorma-ipam/updater-contract';
import { listBackups } from '../backup/backup';
import { Journal } from '../journal';
import { readLock } from '../lock';
import { readCurrent, readPrevious } from '../state';
import {
  createTestEnv,
  installRelease,
  manifestFor,
  signedManifest,
  type TestEnv,
} from '../testing/fakes';
import { MAX_LAUNCHES, jobServiceName, prepareJob, superviseJob } from './launch';
import type { JobRequest } from './request';
import { runJob } from './runner';

const requestedBy = { via: 'cli' as const, userId: null, label: 'root' };
let env: TestEnv;

beforeEach(async () => {
  env = await createTestEnv();
});
afterEach(async () => {
  await env.cleanup();
});

async function events(jobId: string): Promise<readonly JournalEvent[]> {
  return (await Journal.open(env.deps.paths, jobId)).events;
}

function stepsOf(
  evts: readonly JournalEvent[],
  type: JournalEvent['type'] = 'step.succeeded',
): string[] {
  return evts.filter((e) => e.type === type).map((e) => (e as { step: string }).step);
}

async function startUpdate(version = '1.3.0', overrides: Parameters<typeof manifestFor>[1] = {}) {
  await installRelease(env, manifestFor('1.2.0', {}, '2'));
  const target = signedManifest(manifestFor(version, overrides, '3'), env.key);
  const request: JobRequest = {
    kind: 'update',
    requestedBy,
    manifest: target.raw,
    signature: target.signature,
    createdAt: new Date(env.clock.now).toISOString(),
  };
  const jobId = await prepareJob(
    env.deps,
    request,
    'ghcr.io/getzorma/ipam-updater@sha256:' + '3'.repeat(64),
  );
  return { jobId, target };
}

describe('Update', () => {
  it('läuft alle Schritte in der Vertragsreihenfolge und schreibt current/previous', async () => {
    const { jobId } = await startUpdate();
    const result = await runJob(env.deps, jobId);
    expect(result).toEqual({ exitCode: IPAMCTL_EXIT.OK, handoff: false });

    const evts = await events(jobId);
    expect(stepsOf(evts)).toEqual(JOB_PLAN.update);
    expect(evts.at(-1)?.type).toBe('job.succeeded');
    expect(evts[0]).toMatchObject({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
    });

    expect((await readCurrent(env.deps.paths))?.version).toBe('1.3.0');
    expect((await readCurrent(env.deps.paths))?.schemaVersion).toBe(3);
    const previous = await readPrevious(env.deps.paths);
    expect(previous).toMatchObject({ version: '1.2.0', rollbackByImages: true });
    expect(previous?.backupFile).toMatch(/^pre-update-1\.2\.0-1\.3\.0-\d{8}T\d{6}Z\.sql\.zst$/);

    // Wartungsmodus an → aus; Backup vorhanden; Lock frei.
    expect(env.db.maintenanceHistory).toEqual([true, false]);
    const backups = await listBackups(env.deps.paths.backups);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({
      kind: 'pre_update',
      appVersion: '1.2.0',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      jobId,
    });
    expect(await readLock(env.deps.paths)).toBeNull();

    // Migration im App-Image der Zielversion, Deploy mit Digests der Zielversion.
    const migrate = env.docker.callsOf('createJobService')[0]!.args[0] as {
      image: string;
      args: string[];
      networks: string[];
    };
    expect(migrate.image).toContain('ipam-app@sha256:3333');
    expect(migrate.args).toEqual(['node', 'scripts/migrate.mjs', '--json']);
    expect(migrate.networks).toEqual(['ipam_db_net']);
    const deploy = env.docker.callsOf('stackDeploy')[0]!.args[0] as { env: Record<string, string> };
    expect(deploy.env.IPAM_IMAGE_APP).toContain('sha256:3333');
    expect(deploy.env.IPAM_VERSION).toBe('1.3.0');
    expect(
      await readFile(path.join(env.deps.paths.releases, '1.3.0', 'release.json'), 'utf8'),
    ).toContain('"version": "1.3.0"');
  });

  it('bricht bei einem ungültigen Manifest ab, ohne etwas zu verändern (Exit 4)', async () => {
    const { jobId } = await startUpdate('1.1.0');
    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.MANIFEST_REJECTED);
    const evts = await events(jobId);
    expect(evts.at(-1)).toMatchObject({ type: 'job.failed', clean: true });
    expect(env.docker.callsOf('pullImage')).toHaveLength(0);
    expect(env.db.maintenanceHistory).toEqual([]);
  });

  it('Preflight: Datenbank nicht erreichbar ⇒ Exit 3, nichts verändert', async () => {
    env.db.pingFails = true;
    const { jobId } = await startUpdate();
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.PREFLIGHT_FAILED);
    expect(env.docker.callsOf('pullImage')).toHaveLength(0);
  });

  it('Migration fehlgeschlagen ⇒ Restore aus dem Pre-Update-Backup, Wartung aus, Exit 6', async () => {
    env.docker.options.migrateExit = 1;
    const before = env.db.content;
    const { jobId } = await startUpdate();
    // Die „Migration“ verändert die Datenbank teilweise …
    const realCreate = env.docker.createJobService.bind(env.docker);
    env.docker.createJobService = async (spec) => {
      if (spec.name.endsWith('-mig')) env.db.content = 'HALB MIGRIERT';
      return realCreate(spec);
    };
    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.FAILED_ROLLED_BACK);
    const evts = await events(jobId);
    expect(stepsOf(evts, 'step.failed')).toEqual(['migrate']);
    expect(stepsOf(evts)).toEqual([
      'preflight',
      'pull_images',
      'maintenance_on',
      'backup',
      'restore_db',
      'maintenance_off',
    ]);
    expect(evts.at(-1)).toMatchObject({ type: 'job.rolled_back', method: 'restore' });
    // … das Restore stellt den Stand vor dem Update wieder her.
    expect(env.db.content).toBe(before);
    expect(env.db.maintenance?.enabled).toBe(false);
    expect(env.docker.callsOf('stackDeploy')).toHaveLength(0);
    expect((await readCurrent(env.deps.paths))?.version).toBe('1.2.0');
  });

  it('Migration mit „unverändert“-Exit (Lock-Timeout) ⇒ kein Restore', async () => {
    env.docker.options.migrateExit = 3;
    const { jobId } = await startUpdate();
    await runJob(env.deps, jobId);
    const evts = await events(jobId);
    expect(stepsOf(evts)).not.toContain('restore_db');
    expect(env.dump.restores).toHaveLength(0);
    expect(evts.at(-1)).toMatchObject({ type: 'job.failed', clean: true });
  });

  it('Deploy fehlgeschlagen (Swarm-Rollback) ⇒ Redeploy der Vorversion, reversibel nur Images', async () => {
    env.docker.options.onDeploy = (o, fake) => {
      env.health.version = o.env.IPAM_VERSION ?? null;
      if (o.env.IPAM_VERSION === '1.3.0') {
        const app = fake.stack.find((s) => s.name === 'ipam_app')!;
        app.updateState = 'rollback_completed';
        app.updateMessage = 'update rolled back';
      }
    };
    const { jobId } = await startUpdate();
    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.FAILED_ROLLED_BACK);
    const evts = await events(jobId);
    expect(stepsOf(evts, 'step.failed')).toEqual(['deploy']);
    expect(stepsOf(evts)).toContain('redeploy_previous');
    expect(stepsOf(evts)).not.toContain('restore_db');
    expect(evts.at(-1)).toMatchObject({ type: 'job.rolled_back', method: 'images' });
    const deploys = env.docker
      .callsOf('stackDeploy')
      .map((c) => (c.args[0] as { env: Record<string, string> }).env.IPAM_VERSION);
    expect(deploys).toEqual(['1.3.0', '1.2.0']);
    expect((await readCurrent(env.deps.paths))?.version).toBe('1.2.0');
    expect(env.db.maintenance?.enabled).toBe(false);
  });

  it('Verifikation fehlgeschlagen bei Contract-Release ⇒ Restore + Redeploy', async () => {
    env.docker.options.onDeploy = (o) => {
      // Die neue Version wird nie bereit, die alte schon.
      env.health.version = o.env.IPAM_VERSION === '1.3.0' ? null : (o.env.IPAM_VERSION ?? null);
    };
    const { jobId } = await startUpdate('1.3.0', {
      db: { schemaVersion: 3, reversible: false, contract: true },
    });
    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.FAILED_ROLLED_BACK);
    const evts = await events(jobId);
    expect(stepsOf(evts, 'step.failed')).toEqual(['verify']);
    expect(stepsOf(evts).slice(-3)).toEqual(['restore_db', 'redeploy_previous', 'maintenance_off']);
    expect(evts.at(-1)).toMatchObject({ type: 'job.rolled_back', method: 'restore' });
    expect(env.dump.restores).toHaveLength(1);
  });

  it('Rollback selbst fehlgeschlagen ⇒ Exit 7, Wartungsmodus bleibt an', async () => {
    env.docker.options.onDeploy = () => {
      env.health.version = null;
    };
    const { jobId } = await startUpdate();
    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.FAILED_UNRECOVERED);
    const evts = await events(jobId);
    expect(evts.at(-1)).toMatchObject({ type: 'job.failed', clean: false });
    expect(env.db.maintenance?.enabled).toBe(true);
    expect(await readLock(env.deps.paths)).toBeNull();
  });

  it('übernimmt nextKeys nach erfolgreichem Update', async () => {
    const next = {
      id: 'next',
      key: env.key.trusted.key.replace(/^./, env.key.trusted.key[0] === 'A' ? 'B' : 'A'),
    };
    const { jobId } = await startUpdate('1.3.0', { nextKeys: [next] });
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    const stored = JSON.parse(await readFile(env.deps.paths.rotatedKeys, 'utf8')) as {
      keys: { id: string }[];
    };
    expect(stored.keys.map((k) => k.id)).toEqual(['next']);
  });
});

describe('Lock', () => {
  it('erlaubt nur einen Job zur Zeit', async () => {
    await startUpdate();
    await expect(
      prepareJob(
        env.deps,
        { kind: 'backup', requestedBy, createdAt: new Date().toISOString() },
        null,
      ),
    ).rejects.toMatchObject({ code: 'busy', exitCode: IPAMCTL_EXIT.BUSY });
  });

  it('job-run ohne eigenen Lock verändert nichts', async () => {
    const { jobId } = await startUpdate();
    const { rm } = await import('node:fs/promises');
    await rm(env.deps.paths.lock);
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.BUSY);
    expect(await events(jobId)).toHaveLength(0);
  });
});

describe('Wiederaufnahme über das Journal', () => {
  it('setzt nach einem Absturz beim unterbrochenen Schritt fort und wiederholt nichts', async () => {
    const { jobId } = await startUpdate();
    // Erster Lauf „stürzt“ während des Deploys ab: Der Prozess endet einfach.
    const crash = new Error('SIGKILL');
    env.docker.options.onDeploy = () => {
      throw crash;
    };
    const original = env.deps.docker.stackDeploy.bind(env.deps.docker);
    let first = true;
    let reached!: () => void;
    const crashed$ = new Promise<void>((r) => (reached = r));
    env.deps.docker.stackDeploy = async (o) => {
      if (first) {
        first = false;
        reached();
        // Simulierter Prozessabbruch: Promise, das nie erfüllt wird.
        return new Promise<void>(() => {});
      }
      return original(o);
    };
    void runJob(env.deps, jobId);
    await crashed$;
    const crashed = await events(jobId);
    expect(stepsOf(crashed)).toEqual([
      'preflight',
      'pull_images',
      'maintenance_on',
      'backup',
      'migrate',
    ]);
    expect(crashed.at(-1)).toMatchObject({ type: 'step.started', step: 'deploy' });

    env.docker.options.onDeploy = (o) => {
      env.health.version = o.env.IPAM_VERSION ?? null;
    };
    const pulls = env.docker.callsOf('pullImage').length;
    const dumps = env.dump.dumps;
    const migrations = env.docker.callsOf('createJobService').length;

    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.OK);
    expect(env.docker.callsOf('pullImage')).toHaveLength(pulls);
    expect(env.dump.dumps).toBe(dumps);
    expect(env.docker.callsOf('createJobService')).toHaveLength(migrations);

    const evts = await events(jobId);
    expect(evts.map((e) => e.seq)).toEqual(evts.map((_, i) => i + 1));
    expect(evts.filter((e) => e.type === 'job.started')).toHaveLength(1);
    expect(evts.some((e) => e.type === 'log' && e.message.includes('fortgesetzt'))).toBe(true);
    expect(stepsOf(evts)).toEqual(JOB_PLAN.update);
  });

  it('wiederholt eine fehlgeschlagene Migration nach Neustart nicht, sondern führt den Fehlerpfad zu Ende', async () => {
    const { jobId } = await startUpdate();
    const j = await Journal.open(env.deps.paths, jobId);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      requestedBy,
    });
    // Schritte bis zum Backup „echt“ laufen lassen, dann den Fehler der Migration vorgeben.
    env.docker.options.migrateExit = 1;
    const realCreate = env.docker.createJobService.bind(env.docker);
    let migrateStarts = 0;
    env.docker.createJobService = async (spec) => {
      if (spec.name.endsWith('-mig')) migrateStarts++;
      return realCreate(spec);
    };
    const realRestore = env.dump.restore.bind(env.dump);
    let restoreCalls = 0;
    let reached!: () => void;
    const crashed$ = new Promise<void>((r) => (reached = r));
    env.dump.restore = async (sql) => {
      restoreCalls++;
      if (restoreCalls === 1) {
        reached();
        return new Promise<void>(() => {}); // Absturz während des Restores
      }
      return realRestore(sql);
    };
    void runJob(env.deps, jobId);
    await crashed$;
    expect(stepsOf(await events(jobId), 'step.failed')).toEqual(['migrate']);

    const result = await runJob(env.deps, jobId);
    expect(result.exitCode).toBe(IPAMCTL_EXIT.FAILED_ROLLED_BACK);
    expect(migrateStarts).toBe(1);
    expect(restoreCalls).toBe(2);
    expect((await events(jobId)).at(-1)).toMatchObject({
      type: 'job.rolled_back',
      method: 'restore',
    });
  });

  it('ein abgeschlossenes Journal wird nicht erneut ausgeführt', async () => {
    const { jobId } = await startUpdate();
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    const deploys = env.docker.callsOf('stackDeploy').length;
    const { acquireLock } = await import('../lock');
    await expect(
      acquireLock(env.deps.paths, { jobId, kind: 'update', createdAt: new Date().toISOString() }),
    ).resolves.toBeTruthy();
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    expect(env.docker.callsOf('stackDeploy')).toHaveLength(deploys);
  });

  it('Aufsicht startet einen beendeten, unvollständigen Job neu und gibt nach zu vielen Starts auf', async () => {
    const { jobId } = await startUpdate();
    const name = jobServiceName(jobId);
    // Job-Container lief und ist beendet, Journal unvollständig.
    env.docker.services.set(name, {
      task: { state: 'failed', exitCode: 137, error: 'OOM' },
      logs: '',
    });
    expect(await superviseJob(env.deps, jobId)).toBe('relaunched');
    const spec = env.docker.callsOf('createJobService').at(-1)!.args[0] as {
      name: string;
      args: string[];
      networks: string[];
      mounts: { source: string }[];
    };
    expect(spec.name).toBe(name);
    expect(spec.args).toEqual(['job-run', jobId]);
    expect(spec.networks).toEqual(['ipam_db_net', 'ipam_updater_net']);
    expect(spec.mounts.map((m) => m.source)).toContain('/var/run/docker.sock');
    expect(await superviseJob(env.deps, jobId)).toBe('running');

    for (let i = 0; i < MAX_LAUNCHES; i++) {
      env.docker.services.set(name, {
        task: { state: 'failed', exitCode: 1, error: null },
        logs: '',
      });
      await superviseJob(env.deps, jobId);
    }
    const evts = await events(jobId);
    expect(evts.at(-1)).toMatchObject({ type: 'job.failed', clean: true });
    expect(await readLock(env.deps.paths)).toBeNull();
  });
});

describe('Installation', () => {
  it('übergibt vor der Health-Prüfung an einen Job mit Netzanbindung und setzt dort fort', async () => {
    env.deps.attachedNetworks = [];
    const target = signedManifest(manifestFor('1.2.0', {}, '2'), env.key);
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'install',
        requestedBy,
        manifest: target.raw,
        signature: target.signature,
        createdAt: new Date().toISOString(),
      },
      'ghcr.io/getzorma/ipam-updater@sha256:' + '2'.repeat(64),
    );
    const first = await runJob(env.deps, jobId);
    expect(first).toEqual({ exitCode: IPAMCTL_EXIT.OK, handoff: true });
    let evts = await events(jobId);
    expect(stepsOf(evts)).toEqual(['preflight', 'pull_images', 'start_db', 'migrate', 'deploy']);
    expect(evts.some((e) => e.type === 'job.succeeded')).toBe(false);
    expect(await readLock(env.deps.paths)).not.toBeNull();
    const startDb = env.docker.callsOf('stackDeploy')[0]!.args[0] as {
      env: Record<string, string>;
    };
    expect(startDb.env.APP_REPLICAS).toBe('0');

    env.deps.attachedNetworks = ['ipam_db_net', 'ipam_updater_net'];
    const second = await runJob(env.deps, jobId);
    expect(second).toEqual({ exitCode: IPAMCTL_EXIT.OK, handoff: false });
    evts = await events(jobId);
    expect(stepsOf(evts)).toEqual(JOB_PLAN.install);
    expect(env.docker.callsOf('stackDeploy')).toHaveLength(2);
    expect((await readCurrent(env.deps.paths))?.version).toBe('1.2.0');
    expect(await readLock(env.deps.paths)).toBeNull();
  });

  it('ist auf einer bestehenden Installation derselben Version ein NOOP', async () => {
    const m = manifestFor('1.2.0', {}, '2');
    const signed = await installRelease(env, m);
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'install',
        requestedBy,
        manifest: signed.raw,
        signature: signed.signature,
        createdAt: new Date().toISOString(),
      },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.NOOP);
  });
});

describe('Rollback', () => {
  async function updated(overrides: Parameters<typeof manifestFor>[1] = {}) {
    const { jobId } = await startUpdate('1.3.0', overrides);
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
  }

  it('reversibles Release: nur Images zurück', async () => {
    await updated();
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'rollback',
        requestedBy,
        expectedPreviousVersion: '1.2.0',
        createdAt: new Date().toISOString(),
      },
      null,
    );
    const restoresBefore = env.dump.restores.length;
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    const evts = await events(jobId);
    expect(stepsOf(evts)).toEqual(JOB_PLAN.rollback);
    expect(env.dump.restores).toHaveLength(restoresBefore);
    expect((await readCurrent(env.deps.paths))?.version).toBe('1.2.0');
    expect(await readPrevious(env.deps.paths)).toBeNull();
    expect(env.db.maintenance?.enabled).toBe(false);
  });

  it('Contract-Release: Restore des Pre-Update-Backups', async () => {
    await updated({ db: { schemaVersion: 3, reversible: false, contract: true } });
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'rollback',
        requestedBy,
        expectedPreviousVersion: null,
        createdAt: new Date().toISOString(),
      },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    expect(stepsOf(await events(jobId))).toEqual([
      'preflight',
      'maintenance_on',
      'restore_db',
      'redeploy_previous',
      'verify',
      'finalize',
    ]);
    expect(env.dump.restores).toHaveLength(1);
  });

  it('lehnt eine veraltete Ansicht (falsche Vorversion) ab', async () => {
    await updated();
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'rollback',
        requestedBy,
        expectedPreviousVersion: '1.1.0',
        createdAt: new Date().toISOString(),
      },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.USAGE);
    expect((await readCurrent(env.deps.paths))?.version).toBe('1.3.0');
  });
});

describe('Backup und Restore', () => {
  it('Backup-Job erzeugt ein geprüftes Backup', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    const jobId = await prepareJob(
      env.deps,
      { kind: 'backup', requestedBy, createdAt: new Date().toISOString() },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    const evts = await events(jobId);
    expect(stepsOf(evts)).toEqual(JOB_PLAN.backup);
    const backups = await listBackups(env.deps.paths.backups);
    expect(backups[0]).toMatchObject({
      kind: 'manual',
      appVersion: '1.2.0',
      schemaVersion: 2,
      encrypted: false,
    });
  });

  it('Restore: App auf 0, Sicherheits-Dump, Import, passendes Release deployen', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    const bak = await prepareJob(
      env.deps,
      { kind: 'backup', requestedBy, createdAt: new Date().toISOString() },
      null,
    );
    await runJob(env.deps, bak);
    const file = (await listBackups(env.deps.paths.backups))[0]!.file;
    const saved = env.db.content;
    env.db.content = 'SPÄTERE ÄNDERUNGEN\n';

    env.clock.now += 60_000;
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'restore',
        requestedBy,
        file,
        identityFile: null,
        createdAt: new Date().toISOString(),
      },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.OK);
    expect(stepsOf(await events(jobId))).toEqual(JOB_PLAN.restore);
    expect(env.docker.callsOf('scaleService')[0]!.args).toEqual(['ipam_app', 0]);
    expect(env.db.content).toBe(saved);
    const kinds = (await listBackups(env.deps.paths.backups)).map((b) => b.kind).sort();
    expect(kinds).toEqual(['manual', 'safety']);
  });

  it('Restore eines manipulierten Backups wird im Preflight abgelehnt', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    const bak = await prepareJob(
      env.deps,
      { kind: 'backup', requestedBy, createdAt: new Date().toISOString() },
      null,
    );
    await runJob(env.deps, bak);
    const meta = (await listBackups(env.deps.paths.backups))[0]!;
    const { appendFile } = await import('node:fs/promises');
    await appendFile(path.join(env.deps.paths.backups, meta.file), 'x');
    const jobId = await prepareJob(
      env.deps,
      {
        kind: 'restore',
        requestedBy,
        file: meta.file,
        identityFile: null,
        createdAt: new Date().toISOString(),
      },
      null,
    );
    expect((await runJob(env.deps, jobId)).exitCode).toBe(IPAMCTL_EXIT.PREFLIGHT_FAILED);
    expect(env.docker.callsOf('scaleService')).toHaveLength(0);
  });
});
