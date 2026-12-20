/**
 * Attrappen für Tests: Docker, Datenbank, Dump-Werkzeug, Health – plus signierte Manifeste.
 * Wird nur von `*.test.ts` importiert (nicht Teil des Bündels).
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type {
  HealthReady,
  MaintenanceState,
  ReleaseManifest,
  SchemaMeta,
} from '@zorma-ipam/updater-contract';
import { DUMP_TRAILER, type DumpTool } from '../backup/backup';
import { buildConfig, type Config } from '../config';
import type { Database } from '../db';
import type { Deps } from '../deps';
import type {
  DockerClient,
  JobServiceSpec,
  ServiceStatus,
  StackDeployOptions,
  SwarmInfo,
  TaskStatus,
} from '../docker/client';
import { installedFromManifest, pathsFor, storeRelease, writeCurrent } from '../state';
import { rawPublicKeyBase64, type TrustedKey } from '../trust/keys';

export const DIGEST = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}`;

export function images(tag: string): ReleaseManifest['images'] {
  return {
    app: `ghcr.io/getzorma/ipam-app@${DIGEST(tag)}`,
    updater: `ghcr.io/getzorma/ipam-updater@${DIGEST(tag)}`,
    proxy: `docker.io/library/caddy@${DIGEST('c')}`,
    mariadb: `docker.io/library/mariadb@${DIGEST('d')}`,
  };
}

export function manifestFor(
  version: string,
  overrides: Partial<ReleaseManifest> = {},
  imageTag = version.replace(/\D/g, '').slice(-1) || '0',
): ReleaseManifest {
  return {
    schema: 1,
    version,
    channel: version.includes('-beta') ? 'beta' : 'stable',
    publishedAt: '2026-12-01T10:00:00.000Z',
    images: images(String(Number(imageTag) % 10 || 1)),
    minUpgradeFrom: '1.0.0',
    minDockerVersion: '24.0.0',
    db: { schemaVersion: 2, reversible: true, contract: false },
    securityFix: false,
    changelog: `# ${version}`,
    ...overrides,
  };
}

export interface SigningKey {
  privateKey: KeyObject;
  trusted: TrustedKey;
}

export function signingKey(id = 'test-primary', validUntil?: string): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    trusted: { id, key: rawPublicKeyBase64(publicKey), ...(validUntil ? { validUntil } : {}) },
  };
}

export function signRaw(raw: string, key: SigningKey): string {
  return sign(null, Buffer.from(raw, 'utf8'), key.privateKey).toString('base64');
}

export function signedManifest(
  manifest: ReleaseManifest,
  key: SigningKey,
): { raw: string; signature: string } {
  const raw = `${JSON.stringify(manifest, null, 2)}\n`;
  return { raw, signature: signRaw(raw, key) };
}

// --- Docker -----------------------------------------------------------------------------

export interface FakeDockerOptions {
  version?: string;
  swarm?: SwarmInfo;
  /** Exit-Code des Migrations-Jobs (Standard 0). */
  migrateExit?: number;
  /** Wird bei jedem stack deploy aufgerufen; kann Dienstzustände verändern oder werfen. */
  onDeploy?: (options: StackDeployOptions, fake: FakeDocker) => void;
}

export class FakeDocker implements DockerClient {
  calls: { method: string; args: unknown[] }[] = [];
  services = new Map<string, { spec?: JobServiceSpec; task: TaskStatus | null; logs: string }>();
  stack: ServiceStatus[] = [];
  networks = new Set<string>();
  options: FakeDockerOptions;

  constructor(options: FakeDockerOptions = {}) {
    this.options = options;
  }

  private record(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
  }

  callsOf(method: string) {
    return this.calls.filter((c) => c.method === method);
  }

  async serverVersion() {
    this.record('serverVersion');
    return this.options.version ?? '29.1.2';
  }
  async swarmInfo() {
    this.record('swarmInfo');
    return this.options.swarm ?? { localNodeState: 'active', controlAvailable: true };
  }
  async pullImage(ref: string) {
    this.record('pullImage', ref);
  }
  async removeImage(ref: string) {
    this.record('removeImage', ref);
    return true;
  }
  async networkExists(name: string) {
    return this.networks.has(name);
  }
  async createJobService(spec: JobServiceSpec) {
    this.record('createJobService', spec);
    if (this.services.has(spec.name)) throw new Error(`service ${spec.name} exists`);
    const isMigrate = spec.name.endsWith('-mig');
    const exit = isMigrate ? (this.options.migrateExit ?? 0) : null;
    const logs = isMigrate
      ? exit === 0
        ? '[migrate] ok\n{"ok":true,"schemaVersion":3,"latestVersion":3,"applied":["a","b","c"],"pending":[],"ahead":false,"minAppVersion":"0.1.0","newlyApplied":["c"]}\n'
        : `[migrate] kaputt\n{"ok":false,"exitCode":${exit},"error":"boom"}\n`
      : '';
    this.services.set(spec.name, {
      spec,
      task: isMigrate
        ? { state: exit === 0 ? 'complete' : 'failed', exitCode: exit, error: null }
        : { state: 'running', exitCode: null, error: null },
      logs,
    });
  }
  async serviceExists(name: string) {
    return this.services.has(name);
  }
  async removeService(name: string) {
    this.record('removeService', name);
    this.services.delete(name);
  }
  async latestTask(name: string) {
    return this.services.get(name)?.task ?? null;
  }
  async serviceLogs(name: string) {
    return this.services.get(name)?.logs ?? '';
  }
  async listServices(filter: { label?: string; namePrefix?: string }) {
    return [...this.services.keys()].filter(
      (n) => !filter.namePrefix || n.startsWith(filter.namePrefix),
    );
  }
  async stackDeploy(options: StackDeployOptions) {
    this.record('stackDeploy', options);
    const env = options.env;
    const names = ['app', 'updater', 'backup', 'proxy', 'mariadb'];
    const imageFor: Record<string, string> = {
      app: env.IPAM_IMAGE_APP!,
      updater: env.IPAM_IMAGE_UPDATER!,
      backup: env.IPAM_IMAGE_UPDATER!,
      proxy: env.IPAM_IMAGE_PROXY!,
      mariadb: env.IPAM_IMAGE_MARIADB!,
    };
    this.stack = names.map((n) => {
      const replicas = n === 'app' ? Number(env.APP_REPLICAS ?? 1) : 1;
      return {
        name: `${options.stackName}_${n}`,
        image: imageFor[n]!,
        desiredReplicas: replicas,
        runningTasks: replicas,
        updateState: 'completed',
        updateMessage: null,
      };
    });
    this.options.onDeploy?.(options, this);
  }
  async stackServices() {
    return this.stack.map((s) => ({ ...s }));
  }
  async scaleService(name: string, replicas: number) {
    this.record('scaleService', name, replicas);
  }
  async serviceHealth() {
    return 'healthy' as const;
  }
}

// --- Datenbank --------------------------------------------------------------------------

export class FakeDbState {
  maintenance: MaintenanceState | null = null;
  maintenanceHistory: boolean[] = [];
  schemaMeta: SchemaMeta | null = {
    schemaVersion: 2,
    tag: null,
    minAppVersion: '0.1.0',
    migratedAt: '2026-12-01T00:00:00.000Z',
  };
  pingFails = false;
  purged: number[] = [];
  /** Aktueller „Inhalt“ der Datenbank – Dump/Restore spielen damit. */
  content = 'CREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\n';
}

export function fakeDbFactory(state: FakeDbState) {
  return async (): Promise<Database> => ({
    async ping() {
      if (state.pingFails) throw new Error('connect ECONNREFUSED');
    },
    async getMaintenance() {
      return state.maintenance;
    },
    async setMaintenance(m) {
      state.maintenance = m;
      state.maintenanceHistory.push(m.enabled);
    },
    async getSchemaMeta() {
      return state.schemaMeta;
    },
    async purgeAudit(days) {
      state.purged.push(days);
      return 7;
    },
    async close() {},
  });
}

export class FakeDumpTool implements DumpTool {
  dumps = 0;
  restores: string[] = [];
  /** Dump ohne Abschlusszeile erzeugen (unvollständig). */
  truncate = false;
  failRestore = false;
  constructor(private readonly db: FakeDbState) {}

  dump() {
    this.dumps++;
    const text = `-- MariaDB dump\n${this.db.content}${this.truncate ? '' : `${DUMP_TRAILER} on 2026-12-19\n`}`;
    return { stream: Readable.from([Buffer.from(text)]), done: Promise.resolve() };
  }

  async restore(sql: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of sql) chunks.push(c as Buffer);
    if (this.failRestore) throw new Error('restore kaputt');
    const text = Buffer.concat(chunks).toString('utf8');
    this.restores.push(text);
    this.db.content = text.replace(/^-- MariaDB dump\n/, '').replace(/-- Dump completed.*\n$/, '');
  }
}

// --- Gesamtaufbau ---------------------------------------------------------------------

export interface TestEnv {
  home: string;
  deps: Deps;
  docker: FakeDocker;
  db: FakeDbState;
  dump: FakeDumpTool;
  key: SigningKey;
  health: { version: string | null; compatible: boolean };
  clock: { now: number };
  cleanup: () => Promise<void>;
}

export async function createTestEnv(
  options: {
    config?: Record<string, string>;
    docker?: FakeDockerOptions;
    attached?: string[];
  } = {},
): Promise<TestEnv> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-test-'));
  const config: Config = buildConfig(home, { IPAM_MIN_FREE_BYTES: '0', ...options.config }, {});
  const docker = new FakeDocker(options.docker);
  docker.networks.add(config.networks.db).add(config.networks.updater);
  const db = new FakeDbState();
  const dump = new FakeDumpTool(db);
  const key = signingKey();
  const health = { version: null as string | null, compatible: true };
  // Standard: Die App meldet nach jedem Deploy die ausgerollte Version als bereit.
  docker.options.onDeploy ??= (o) => {
    health.version = o.env.IPAM_VERSION ?? null;
  };
  const clock = { now: Date.parse('2026-12-19T10:15:00.000Z') };
  const deps: Deps = {
    config,
    paths: pathsFor(home),
    docker,
    db: fakeDbFactory(db),
    dumpTool: dump,
    encryptor: undefined,
    health: async (): Promise<HealthReady | null> =>
      health.version === null
        ? null
        : {
            status: 'ok',
            version: health.version,
            db: 'ok',
            schemaVersion: 3,
            expectedSchemaVersion: 3,
            schemaCompatible: health.compatible,
            maintenance: false,
          },
    trustedKeys: async () => [key.trusted],
    bundleStack: async () => 'services: {}\n',
    freeBytes: async () => 10 * 1024 ** 3,
    now: () => new Date(clock.now),
    sleep: async (ms) => {
      clock.now += ms;
    },
    updaterVersion: '1.3.0',
    attachedNetworks: options.attached ?? [config.networks.db, config.networks.updater],
    selfImage: null,
  };
  return {
    home,
    deps,
    docker,
    db,
    dump,
    key,
    health,
    clock,
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}

/** Simuliert eine bestehende Installation (current.json + releases/<version>/). */
export async function installRelease(
  env: TestEnv,
  manifest: ReleaseManifest,
): Promise<{ raw: string; signature: string }> {
  const signed = signedManifest(manifest, env.key);
  await storeRelease(env.deps.paths, manifest.version, {
    manifestRaw: signed.raw,
    signature: signed.signature,
    stackYaml: 'services: {}\n',
  });
  await writeCurrent(
    env.deps.paths,
    installedFromManifest(manifest, signed.raw, 'stable', new Date('2026-12-01T00:00:00Z')),
  );
  return signed;
}
