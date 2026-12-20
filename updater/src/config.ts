/**
 * Konfiguration von ipamctl: Standardwerte ← `<IPAM_HOME>/config/ipam.env` ← Prozessumgebung.
 *
 * Secrets stehen nie in Variablen, sondern in Dateien (`*_FILE`, Docker-Secrets unter
 * `/run/secrets/`). Gelesene Secrets werden für die Log-Maskierung registriert (redact.ts).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CHANNELS,
  DEFAULT_IPAM_HOME,
  IPAMCTL_ENV,
  STACK_NAME,
  UPDATER_DEFAULT_PORT,
  type Channel,
} from '@zorma-ipam/updater-contract';
import { UsageError } from './errors';
import { registerSecret } from './redact';

export interface DbConfig {
  host: string;
  port: number;
  name: string;
  /** Benutzer für Wartungsmodus, Dump, Restore und Audit-Löschlauf (`ipam_migrate`). */
  user: string;
  passwordFile: string;
}

export interface Config {
  /** Host-Pfad von IPAM_HOME. Container binden `state/`, `backups/`, `config/` unter demselben Pfad ein. */
  home: string;
  stackName: string;
  /** Kanal vor der Erstinstallation; danach gilt `current.json`. */
  channel: Channel;
  db: DbConfig;
  updaterTokenFile: string;
  /** `/v1/…`-API, Standard `0.0.0.0:9000`. */
  listen: string;
  /** Readiness der App aus Sicht eines Jobs im Netz `updater_net`. */
  appHealthUrl: string;
  appReplicas: number;
  backup: {
    cron: string;
    retentionDaily: number;
    retentionWeekly: number;
    ageRecipients: string[];
  };
  auditRetentionDays: number;
  /** Swarm-Secret-Namen, die Jobs eingebunden bekommen (Ziel: `/run/secrets/<target>`). */
  jobSecrets: { source: string; target: string }[];
  /** Stack-Netze, an die Jobs angebunden werden, sobald sie existieren. */
  networks: { db: string; updater: string };
  /** Verzeichnis mit `stack.yml` im Updater-Image. */
  bundleDir: string;
  minFreeBytes: number;
  /** `--resolve-image` für `docker stack deploy` (`always` | `changed` | `never`). */
  resolveImage: 'always' | 'changed' | 'never';
  timeouts: { deployMs: number; verifyMs: number; migrateMs: number; dbMs: number };
  /** Inhalt von `config/ipam.env` (ohne Prozessumgebung) – Variablen für `docker stack deploy`. */
  stackEnv: Record<string, string>;
}

/** Einfacher Parser für `KEY=VALUE`-Dateien (Kommentare, optionale Anführungszeichen, `export`). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    if (value.length >= 2 && (value.startsWith('"') || value.startsWith("'"))) {
      const quote = value[0]!;
      const end = value.lastIndexOf(quote);
      value = end > 0 ? value.slice(1, end) : value.slice(1);
      if (quote === '"') value = value.replace(/\\(["\\$`])/g, '$1').replace(/\\n/g, '\n');
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    out[match[1]!] = value;
  }
  return out;
}

function int(value: string | undefined, fallback: number, name: string, min = 0): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min) {
    throw new UsageError(`${name} muss eine ganze Zahl ≥ ${min} sein`);
  }
  return Number(value);
}

export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export interface LoadConfigOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<Config> {
  const env = options.env ?? process.env;
  const home = path.resolve(options.home ?? env[IPAMCTL_ENV.home] ?? DEFAULT_IPAM_HOME);
  let fileEnv: Record<string, string> = {};
  try {
    fileEnv = parseEnvFile(await readFile(path.join(home, 'config', 'ipam.env'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return buildConfig(home, fileEnv, env);
}

export function buildConfig(
  home: string,
  fileEnv: Record<string, string>,
  env: NodeJS.ProcessEnv = {},
): Config {
  const get = (key: string): string | undefined => env[key] ?? fileEnv[key];
  const stackName = get('IPAM_STACK_NAME') ?? STACK_NAME;
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(stackName)) throw new UsageError('IPAM_STACK_NAME ungültig');

  const channel = get(IPAMCTL_ENV.channel) ?? 'stable';
  if (!(CHANNELS as readonly string[]).includes(channel)) {
    throw new UsageError(`${IPAMCTL_ENV.channel} muss stable oder beta sein`);
  }

  const ageRecipients = splitList(get(IPAMCTL_ENV.backupAgeRecipients));
  for (const r of ageRecipients) {
    if (!/^age1[02-9ac-hj-np-z]{58}$/.test(r)) {
      throw new UsageError(`${IPAMCTL_ENV.backupAgeRecipients}: ungültiger age-Empfänger`);
    }
  }

  const resolveImage = get('IPAM_RESOLVE_IMAGE') ?? 'always';
  if (!['always', 'changed', 'never'].includes(resolveImage)) {
    throw new UsageError('IPAM_RESOLVE_IMAGE muss always, changed oder never sein');
  }

  const dbHost = get('IPAM_JOB_DB_HOST') ?? get('DB_HOST') ?? `${stackName}_mariadb`;

  return {
    home,
    stackName,
    channel: channel as Channel,
    db: {
      host: dbHost,
      port: int(get('DB_PORT'), 3306, 'DB_PORT', 1),
      name: get('DB_NAME') ?? 'ipam',
      user: get('DB_MIGRATE_USER') ?? 'ipam_migrate',
      passwordFile: get(IPAMCTL_ENV.dbMigratePasswordFile) ?? '/run/secrets/db_migrate_password',
    },
    updaterTokenFile: get(IPAMCTL_ENV.updaterTokenFile) ?? '/run/secrets/updater_token',
    listen: get('UPDATER_LISTEN') ?? `0.0.0.0:${UPDATER_DEFAULT_PORT}`,
    appHealthUrl: get('IPAM_APP_HEALTH_URL') ?? `http://${stackName}_app:3000/api/health/ready`,
    appReplicas: int(get('APP_REPLICAS'), 1, 'APP_REPLICAS', 1),
    backup: {
      cron: get(IPAMCTL_ENV.backupCron) ?? '0 2 * * *',
      retentionDaily: int(
        get(IPAMCTL_ENV.backupRetentionDaily),
        14,
        IPAMCTL_ENV.backupRetentionDaily,
      ),
      retentionWeekly: int(
        get(IPAMCTL_ENV.backupRetentionWeekly),
        8,
        IPAMCTL_ENV.backupRetentionWeekly,
      ),
      ageRecipients,
    },
    auditRetentionDays: int(get('AUDIT_RETENTION_DAYS'), 0, 'AUDIT_RETENTION_DAYS'),
    jobSecrets: [
      {
        source: get('IPAM_SECRET_DB_MIGRATE') ?? 'ipam_db_migrate_password_v1',
        target: 'db_migrate_password',
      },
    ],
    networks: {
      db: get('IPAM_NETWORK_DB') ?? `${stackName}_db_net`,
      updater: get('IPAM_NETWORK_UPDATER') ?? `${stackName}_updater_net`,
    },
    bundleDir: get('IPAM_BUNDLE_DIR') ?? '/bundle',
    minFreeBytes: int(get('IPAM_MIN_FREE_BYTES'), 1024 ** 3, 'IPAM_MIN_FREE_BYTES'),
    resolveImage: resolveImage as Config['resolveImage'],
    timeouts: {
      deployMs: int(get('IPAM_DEPLOY_TIMEOUT'), 600, 'IPAM_DEPLOY_TIMEOUT', 1) * 1000,
      verifyMs: int(get('IPAM_VERIFY_TIMEOUT'), 300, 'IPAM_VERIFY_TIMEOUT', 1) * 1000,
      migrateMs: int(get('IPAM_MIGRATE_TIMEOUT'), 900, 'IPAM_MIGRATE_TIMEOUT', 1) * 1000,
      dbMs: int(get('IPAM_DB_TIMEOUT'), 180, 'IPAM_DB_TIMEOUT', 1) * 1000,
    },
    stackEnv: { ...fileEnv },
  };
}

/** Liest ein Secret aus einer Datei und registriert es für die Log-Maskierung. */
export async function readSecretFile(file: string, label: string): Promise<string> {
  let value: string;
  try {
    value = (await readFile(file, 'utf8')).replace(/\r?\n$/, '');
  } catch {
    throw new UsageError(`${label}: Secret-Datei nicht lesbar (${file})`);
  }
  if (!value) throw new UsageError(`${label}: Secret-Datei ist leer (${file})`);
  registerSecret(value);
  return value;
}
