/**
 * ipamctl – Einstiegspunkt (AP-B6). Eine Implementierung der Update-Logik für beide Auslöser
 * (Web-Updater und setup.sh). CLI-Vertrag: docs/contracts/ipamctl.md · Schemata:
 * @zorma-ipam/updater-contract.
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  IPAMCTL_COMMANDS,
  IPAMCTL_EXIT,
  compareVersions,
  type JournalEvent,
  type RequestedBy,
} from '@zorma-ipam/updater-contract';
import { loadConfig, readSecretFile, type Config } from './config';
import { UpdaterCore } from './core';
import { realDeps, type Deps } from './deps';
import { PreflightError, UpdaterError, UsageError, errorMessage } from './errors';
import { followJob, prepareJob, launchJobService, abandonJob, superviseJob } from './jobs/launch';
import type { JobRequest } from './jobs/request';
import { runJob } from './jobs/runner';
import { activeLock } from './lock';
import { redact } from './redact';
import { auditPurge, runScheduler, type Logger } from './scheduler';
import { createUpdaterServer } from './server';
import { readCurrent } from './state';
import { verifyManifest } from './trust/verify';
import { UPDATER_VERSION } from './version';

export { UPDATER_VERSION };

/** `audit-purge` steht inzwischen im Vertrag; bleibt als Export für die Tests erhalten. */
export const EXTRA_COMMANDS = ['audit-purge'] as const;
const ALL_COMMANDS: readonly string[] = [
  ...new Set<string>([...IPAMCTL_COMMANDS, ...EXTRA_COMMANDS]),
];

const OPTIONS = {
  'ipam-home': { type: 'string' },
  json: { type: 'boolean', default: false },
  yes: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  manifest: { type: 'string' },
  signature: { type: 'string' },
  kind: { type: 'string' },
  listen: { type: 'string' },
  identity: { type: 'string' },
  days: { type: 'string' },
  'current-version': { type: 'string' },
  'expected-previous': { type: 'string' },
  /** Job im eigenen Prozess statt als Swarm-Job ausführen (Entwicklung/Tests). */
  inline: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>['values'];

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const defaultIo: CliIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

export interface CliRuntime {
  io?: CliIo;
  env?: NodeJS.ProcessEnv;
  /** Für Tests: Abhängigkeiten ersetzen. */
  deps?: (config: Config) => Deps;
}

function usage(): string {
  return [
    'Aufruf: ipamctl <befehl> [optionen]',
    '',
    `Befehle: ${ALL_COMMANDS.join(', ')}`,
    'Optionen: --ipam-home <pfad> --json --yes --dry-run',
    'Siehe docs/contracts/ipamctl.md',
  ].join('\n');
}

function cliRequester(env: NodeJS.ProcessEnv, via: RequestedBy['via'] = 'cli'): RequestedBy {
  const user =
    env.SUDO_USER ||
    env.USER ||
    (() => {
      try {
        return os.userInfo().username;
      } catch {
        return 'ipamctl';
      }
    })();
  return { via, userId: null, label: String(user).slice(0, 255) };
}

function formatEvent(e: JournalEvent): string {
  const time = e.ts.slice(11, 19);
  switch (e.type) {
    case 'job.started':
      return `${time} ● Job ${e.jobId} (${e.kind}${e.toVersion ? ` → ${e.toVersion}` : ''})`;
    case 'step.started':
      return `${time} ▶ ${e.step}`;
    case 'step.succeeded':
      return `${time} ✔ ${e.step}`;
    case 'step.skipped':
      return `${time} ↷ ${e.step} (${e.reason})`;
    case 'step.failed':
      return `${time} ✘ ${e.step}: ${e.error}`;
    case 'log':
      return `${time}   ${e.level === 'info' ? '' : `[${e.level}] `}${e.message}`;
    case 'job.succeeded':
      return `${time} ● erfolgreich abgeschlossen`;
    case 'job.failed':
      return `${time} ● fehlgeschlagen${e.clean ? ' (nichts verändert)' : ' – manuelles Eingreifen nötig'}: ${e.error}`;
    case 'job.rolled_back':
      return `${time} ● fehlgeschlagen, zurückgerollt (${e.method}): ${e.error}`;
  }
}

async function readManifestFiles(values: Values): Promise<{ manifest: string; signature: string }> {
  if (!values.manifest || !values.signature)
    throw new UsageError('--manifest und --signature sind erforderlich');
  const bytes = await readFile(values.manifest).catch(() => {
    throw new UsageError(`Manifest nicht lesbar: ${values.manifest}`);
  });
  const manifest = bytes.toString('utf8');
  if (!Buffer.from(manifest, 'utf8').equals(bytes))
    throw new UsageError('Manifest ist kein gültiges UTF-8');
  const signature = (
    await readFile(values.signature, 'utf8').catch(() => {
      throw new UsageError(`Signatur nicht lesbar: ${values.signature}`);
    })
  ).trim();
  return { manifest, signature };
}

class Cli {
  constructor(
    private readonly deps: Deps,
    private readonly values: Values,
    private readonly io: CliIo,
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  private print(event: JournalEvent): void {
    this.io.out(this.values.json ? JSON.stringify(event) : formatEvent(event));
  }

  private result(obj: Record<string, unknown>, human: string): void {
    this.io.out(this.values.json ? JSON.stringify(obj) : human);
  }

  /** Bereitet einen Job vor, startet ihn (Swarm-Job oder inline) und verfolgt ihn bis zum Ende. */
  async execute(request: JobRequest, image: string | null): Promise<number> {
    const { deps } = this;
    if (this.values.inline) {
      const jobId = await prepareJob(deps, request, image);
      const result = await runJob(deps, jobId, { sink: (e) => this.print(e) });
      if (result.handoff) {
        this.io.err(
          'Job braucht Netzanbindung – inline nicht fortsetzbar; `ipamctl job-run` im Stack-Netz ausführen',
        );
        return IPAMCTL_EXIT.ERROR;
      }
      return result.exitCode;
    }
    if (!image) throw new UsageError('Kein Updater-Image bekannt');
    const jobId = await prepareJob(deps, request, image);
    try {
      await launchJobService(deps, jobId);
    } catch (error) {
      await abandonJob(
        deps,
        jobId,
        request.kind,
        request,
        `Job konnte nicht gestartet werden: ${errorMessage(error)}`,
      );
    }
    if (!this.values.json) this.io.err(`Job ${jobId} gestartet (Swarm-Job ipam-job-${jobId})`);
    return followJob(deps, jobId, { onEvent: (e) => this.print(e) });
  }

  async installOrUpdate(kind: 'install' | 'update'): Promise<number> {
    const { deps, values } = this;
    const { manifest, signature } = await readManifestFiles(values);
    const current = await readCurrent(deps.paths);
    if (kind === 'update' && !current)
      throw new UsageError('Keine Installation gefunden – zuerst `install` ausführen');
    const outcome = verifyManifest({
      manifestRaw: manifest,
      signature,
      keys: await deps.trustedKeys(),
      current: kind === 'update' ? current : null,
      channel: deps.config.channel,
      dockerVersion: await deps.docker.serverVersion().catch(() => undefined),
      now: deps.now(),
    });
    if (!outcome.ok) {
      if (outcome.code === 'version_not_newer' && current) {
        const peek = JSON.parse(manifest) as { version?: string };
        if (peek.version && compareVersions(peek.version, current.version) === 0) {
          this.result(
            { ok: true, noop: true, version: current.version },
            `Version ${current.version} ist bereits installiert`,
          );
          return IPAMCTL_EXIT.NOOP;
        }
      }
      this.io.err(`Manifest abgelehnt (${outcome.code}): ${outcome.message}`);
      return IPAMCTL_EXIT.MANIFEST_REJECTED;
    }
    if (kind === 'install' && current) {
      if (current.version === outcome.manifest.version) {
        this.result(
          { ok: true, noop: true, version: current.version },
          `Version ${current.version} ist bereits installiert`,
        );
        return IPAMCTL_EXIT.NOOP;
      }
      throw new UsageError(`Bereits installiert (${current.version}) – \`update\` verwenden`);
    }
    const lock = await activeLock(deps.paths, deps.now());
    if (lock) {
      this.io.err(`Es läuft bereits ein Job (${lock.jobId})`);
      return IPAMCTL_EXIT.BUSY;
    }
    if (values['dry-run']) {
      this.result(
        {
          ok: true,
          dryRun: true,
          kind,
          from: current?.version ?? null,
          to: outcome.manifest.version,
          plan: kind === 'update' ? 'update' : 'install',
          keyId: outcome.keyId,
        },
        `Preflight ok: ${kind} ${current?.version ?? '–'} → ${outcome.manifest.version} (Schlüssel ${outcome.keyId})`,
      );
      return IPAMCTL_EXIT.OK;
    }
    return this.execute(
      {
        kind,
        requestedBy: cliRequester(this.env),
        manifest,
        signature,
        createdAt: deps.now().toISOString(),
      },
      outcome.manifest.images.updater,
    );
  }

  async rollback(): Promise<number> {
    const current = await readCurrent(this.deps.paths);
    if (!current) throw new UsageError('Keine Installation gefunden');
    const expected = this.values['expected-previous'] ?? null;
    if (this.values['dry-run']) {
      const status = await new UpdaterCore(this.deps).status();
      this.result(
        {
          ok: status.rollback.available,
          ...status.rollback,
          previousVersion: status.previousVersion,
        },
        `Rollback ${status.rollback.available ? 'möglich' : 'nicht möglich'}: ${status.previousVersion ?? '–'} (${status.rollback.method ?? '–'})`,
      );
      return status.rollback.available ? IPAMCTL_EXIT.OK : IPAMCTL_EXIT.USAGE;
    }
    return this.execute(
      {
        kind: 'rollback',
        requestedBy: cliRequester(this.env),
        expectedPreviousVersion: expected,
        createdAt: this.deps.now().toISOString(),
      },
      current.images.updater,
    );
  }

  async backup(): Promise<number> {
    const kind = this.values.kind ?? 'manual';
    if (kind !== 'manual' && kind !== 'scheduled')
      throw new UsageError('--kind muss manual oder scheduled sein');
    const current = await readCurrent(this.deps.paths);
    if (!current) throw new UsageError('Keine Installation gefunden');
    if (this.values['dry-run']) {
      this.result({ ok: true, dryRun: true }, 'Preflight: Backup würde gestartet');
      return IPAMCTL_EXIT.OK;
    }
    return this.execute(
      {
        kind: 'backup',
        requestedBy: cliRequester(this.env, kind === 'scheduled' ? 'scheduler' : 'cli'),
        createdAt: this.deps.now().toISOString(),
      },
      current.images.updater,
    );
  }

  async restore(file: string | undefined): Promise<number> {
    if (!file) throw new UsageError('restore <datei> – Dateiname aus backups/');
    const name = path.basename(file);
    const current = await readCurrent(this.deps.paths);
    if (!current) throw new UsageError('Keine Installation gefunden');
    const identity = this.values.identity ? path.resolve(this.values.identity) : null;
    if (this.values['dry-run']) {
      this.result(
        { ok: true, dryRun: true, file: name },
        `Preflight: Restore von ${name} würde gestartet`,
      );
      return IPAMCTL_EXIT.OK;
    }
    return this.execute(
      {
        kind: 'restore',
        requestedBy: cliRequester(this.env),
        file: name,
        identityFile: identity,
        createdAt: this.deps.now().toISOString(),
      },
      current.images.updater,
    );
  }

  async status(): Promise<number> {
    const status = await new UpdaterCore(this.deps).status();
    if (this.values.json) {
      this.io.out(JSON.stringify(status));
    } else {
      this.io.out(
        [
          `Installiert:   ${status.version ?? '–'} (${status.channel})`,
          `Vorversion:    ${status.previousVersion ?? '–'}${status.rollback.available ? ` (Rollback: ${status.rollback.method})` : ''}`,
          `Zustand:       ${status.state}${status.currentJob ? ` – ${status.currentJob.id} (${status.currentJob.currentStep ?? '…'})` : ''}`,
          `Letzter Job:   ${status.lastJob ? `${status.lastJob.id} ${status.lastJob.status}` : '–'}`,
          `Letztes Backup: ${status.lastBackupAt ?? '–'}`,
          `Updater:       ${status.updaterVersion}`,
        ].join('\n'),
      );
    }
    return IPAMCTL_EXIT.OK;
  }

  async verifyManifestCommand(): Promise<number> {
    const { manifest, signature } = await readManifestFiles(this.values);
    const currentVersion = this.values['current-version'];
    const current = currentVersion
      ? { version: currentVersion, channel: this.deps.config.channel }
      : await readCurrent(this.deps.paths).catch(() => null);
    const outcome = verifyManifest({
      manifestRaw: manifest,
      signature,
      keys: await this.deps.trustedKeys(),
      current: current ?? undefined,
      now: this.deps.now(),
    });
    if (!outcome.ok) {
      this.result(
        { ok: false, code: outcome.code, message: outcome.message },
        `Abgelehnt (${outcome.code}): ${outcome.message}`,
      );
      return IPAMCTL_EXIT.MANIFEST_REJECTED;
    }
    const m = outcome.manifest;
    this.result(
      {
        ok: true,
        version: m.version,
        channel: m.channel,
        keyId: outcome.keyId,
        sha256: outcome.sha256,
        contract: m.db.contract,
        reversible: m.db.reversible,
        securityFix: m.securityFix,
      },
      `Manifest gültig: ${m.version} (${m.channel}), signiert mit ${outcome.keyId}, sha256 ${outcome.sha256}`,
    );
    return IPAMCTL_EXIT.OK;
  }

  async serve(): Promise<number> {
    const { deps } = this;
    const secret = await readSecretFile(deps.config.updaterTokenFile, 'Updater-Token');
    const listen = this.values.listen ?? deps.config.listen;
    const m = /^(.*):(\d{1,5})$/.exec(listen);
    if (!m) throw new UsageError('--listen erwartet <adresse>:<port>');
    const log = (line: string) =>
      this.io.err(JSON.stringify({ ts: new Date().toISOString(), msg: redact(line) }));
    const server = createUpdaterServer({ api: new UpdaterCore(deps), secret, log });

    // Aufsicht: abgebrochene/übergebene Jobs fortsetzen (z. B. nach Neustart des Updaters).
    const supervise = async () => {
      const lock = await activeLock(deps.paths, deps.now()).catch(() => null);
      if (!lock) return;
      const result = await superviseJob(deps, lock.jobId).catch((e: unknown) => {
        log(`Aufsicht ${lock.jobId}: ${errorMessage(e)}`);
        return null;
      });
      if (result === 'relaunched' || result === 'abandoned') log(`Job ${lock.jobId}: ${result}`);
    };
    const timer = setInterval(() => void supervise(), 15_000);
    void supervise();

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(m[2]), m[1] || '0.0.0.0', () => resolve());
    });
    log(`Updater-API lauscht auf ${listen} (Updater ${deps.updaterVersion})`);
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearInterval(timer);
        server.close(() => resolve());
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
    return IPAMCTL_EXIT.OK;
  }

  async backupScheduler(): Promise<number> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    const log: Logger = (level, message, extra) =>
      this.io.err(
        JSON.stringify({ ts: new Date().toISOString(), level, msg: redact(message), ...extra }),
      );
    const deps: Deps = {
      ...this.deps,
      sleep: (ms) => delay(ms, undefined, { signal: controller.signal }).catch(() => {}),
    };
    await runScheduler(deps, { signal: controller.signal, log, env: this.env });
    return IPAMCTL_EXIT.OK;
  }

  async auditPurgeCommand(): Promise<number> {
    const raw = this.values.days;
    const days = raw === undefined ? this.deps.config.auditRetentionDays : Number(raw);
    if (!Number.isInteger(days) || days < 0)
      throw new UsageError('--days muss eine ganze Zahl ≥ 0 sein');
    if (days === 0) {
      this.result(
        { ok: true, noop: true, deleted: 0 },
        'AUDIT_RETENTION_DAYS = 0 – Audit-Log wird unbegrenzt aufbewahrt',
      );
      return IPAMCTL_EXIT.NOOP;
    }
    if (this.values['dry-run']) {
      this.result(
        { ok: true, dryRun: true, days },
        `Würde Audit-Einträge älter als ${days} Tage löschen`,
      );
      return IPAMCTL_EXIT.OK;
    }
    const deleted = await auditPurge(this.deps, days);
    this.result(
      { ok: true, deleted, days },
      `${deleted} Audit-Einträge älter als ${days} Tage gelöscht`,
    );
    return IPAMCTL_EXIT.OK;
  }

  async jobRun(jobId: string | undefined): Promise<number> {
    if (!jobId) throw new UsageError('job-run <jobId>');
    const result = await runJob(this.deps, jobId, { sink: (e) => this.io.out(JSON.stringify(e)) });
    return result.exitCode;
  }
}

export async function main(argv: string[], runtime: CliRuntime = {}): Promise<number> {
  const io = runtime.io ?? defaultIo;
  const env = runtime.env ?? process.env;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    io.err(`${errorMessage(error)}\n\n${usage()}`);
    return IPAMCTL_EXIT.USAGE;
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (!command || !ALL_COMMANDS.includes(command) || values.help) {
    io.err(usage());
    return values.help ? IPAMCTL_EXIT.OK : IPAMCTL_EXIT.USAGE;
  }
  if (command === 'version') {
    io.out(UPDATER_VERSION);
    return IPAMCTL_EXIT.OK;
  }

  try {
    const config = await loadConfig({ home: values['ipam-home'], env });
    const deps = runtime.deps ? runtime.deps(config) : realDeps(config, env);
    const cli = new Cli(deps, values, io, env);
    switch (command) {
      case 'install':
        return await cli.installOrUpdate('install');
      case 'update':
        return await cli.installOrUpdate('update');
      case 'rollback':
        return await cli.rollback();
      case 'backup':
        return await cli.backup();
      case 'restore':
        return await cli.restore(positionals[1]);
      case 'status':
        return await cli.status();
      case 'verify-manifest':
        return await cli.verifyManifestCommand();
      case 'serve':
        return await cli.serve();
      case 'backup-scheduler':
        return await cli.backupScheduler();
      case 'audit-purge':
        return await cli.auditPurgeCommand();
      case 'job-run':
        return await cli.jobRun(positionals[1]);
      default:
        io.err(usage());
        return IPAMCTL_EXIT.USAGE;
    }
  } catch (error) {
    io.err(redact(`ipamctl ${command}: ${errorMessage(error)}`));
    if (error instanceof UsageError) return IPAMCTL_EXIT.USAGE;
    if (error instanceof PreflightError) return IPAMCTL_EXIT.PREFLIGHT_FAILED;
    if (error instanceof UpdaterError) return error.exitCode;
    return IPAMCTL_EXIT.ERROR;
  }
}
