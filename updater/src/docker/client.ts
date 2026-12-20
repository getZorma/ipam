/**
 * Docker-Zugriff des Updaters. Alles läuft über die Schnittstelle `DockerClient`, damit die
 * Abläufe mit einer Attrappe testbar sind. Die echte Implementierung (`CliDockerClient`) ruft
 * die Docker-CLI ausschließlich mit Argument-Arrays auf; sämtliche Werte (Images, Namen, Pfade)
 * stammen aus dem verifizierten Manifest bzw. der Konfiguration und werden zusätzlich
 * gegen strenge Muster geprüft.
 */
import { runChecked, runCommand, type CommandRunner } from '../proc';

export interface SwarmInfo {
  /** `active`, `inactive`, `pending`, `error`, `locked`. */
  localNodeState: string;
  /** Dieser Knoten ist Manager. */
  controlAvailable: boolean;
}

export interface Mount {
  source: string;
  target: string;
  readonly?: boolean;
}

export interface JobServiceSpec {
  name: string;
  image: string;
  /** Argumente nach dem Image (Kommando des Containers). */
  args: string[];
  env: Record<string, string>;
  mounts: Mount[];
  secrets: { source: string; target: string }[];
  networks: string[];
  labels: Record<string, string>;
  /** Placement-Constraints, z. B. `node.role==manager`. */
  constraints: string[];
}

export interface TaskStatus {
  /** `new` … `running`, `complete`, `failed`, `shutdown`, `rejected`, `orphaned`, `remove`. */
  state: string;
  exitCode: number | null;
  error: string | null;
}

export interface ServiceStatus {
  name: string;
  /** Image aus der Service-Spezifikation (inkl. Digest). */
  image: string;
  /** Gewünschte Replikate (`null` bei global/job). */
  desiredReplicas: number | null;
  runningTasks: number;
  /** `UpdateStatus.State` oder `null`, wenn der Dienst nie aktualisiert wurde. */
  updateState: string | null;
  updateMessage: string | null;
}

export interface StackDeployOptions {
  stackName: string;
  stackFile: string;
  /** Variablen für die Interpolation in der Stack-Datei. */
  env: Record<string, string>;
  resolveImage: 'always' | 'changed' | 'never';
}

export interface DockerClient {
  serverVersion(): Promise<string>;
  swarmInfo(): Promise<SwarmInfo>;
  pullImage(ref: string): Promise<void>;
  removeImage(ref: string): Promise<boolean>;
  networkExists(name: string): Promise<boolean>;
  createJobService(spec: JobServiceSpec): Promise<void>;
  serviceExists(name: string): Promise<boolean>;
  removeService(name: string): Promise<void>;
  /** Neuester Task eines Dienstes (für Jobs: der einzige). */
  latestTask(name: string): Promise<TaskStatus | null>;
  serviceLogs(name: string): Promise<string>;
  listServices(filter: { label?: string; namePrefix?: string }): Promise<string[]>;
  stackDeploy(options: StackDeployOptions): Promise<void>;
  stackServices(stackName: string): Promise<ServiceStatus[]>;
  scaleService(name: string, replicas: number): Promise<void>;
  /** Container-Health eines laufenden Tasks (nur lokal auflösbar), `null` ohne Healthcheck. */
  serviceHealth(name: string): Promise<'healthy' | 'unhealthy' | 'starting' | null>;
}

// --- Validierung -----------------------------------------------------------------------

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const IMAGE_REF = /^[a-z0-9][a-z0-9./:-]*[a-z0-9](@sha256:[a-f0-9]{64})?$/;
const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/;
const LABEL_KEY = /^[a-z0-9][a-z0-9.-]*$/;
const SAFE_PATH = /^\/[A-Za-z0-9._/-]*$/;
const CONSTRAINT = /^[a-z.]+(==|!=)[A-Za-z0-9._-]+$/;

function assert(ok: boolean, message: string): void {
  if (!ok) throw new Error(`Ungültiger Docker-Parameter: ${message}`);
}

export function assertName(name: string): string {
  assert(NAME.test(name), `Name ${JSON.stringify(name)}`);
  return name;
}

export function assertImageRef(ref: string): string {
  assert(IMAGE_REF.test(ref), `Image ${JSON.stringify(ref)}`);
  return ref;
}

/** Argumente für `docker service create` – geprüft und ohne Shell. */
export function jobServiceArgs(spec: JobServiceSpec): string[] {
  const args = [
    'service',
    'create',
    '--detach',
    '--quiet',
    '--name',
    assertName(spec.name),
    '--mode',
    'replicated-job',
    '--restart-condition',
    'none',
  ];
  for (const [key, value] of Object.entries(spec.labels)) {
    assert(LABEL_KEY.test(key) && !/[\n=]/.test(value), `Label ${key}`);
    args.push('--label', `${key}=${value}`);
  }
  for (const c of spec.constraints) {
    assert(CONSTRAINT.test(c), `Constraint ${c}`);
    args.push('--constraint', c);
  }
  for (const m of spec.mounts) {
    assert(SAFE_PATH.test(m.source) && SAFE_PATH.test(m.target), `Mount ${m.source}:${m.target}`);
    args.push(
      '--mount',
      `type=bind,source=${m.source},target=${m.target}${m.readonly ? ',readonly' : ''}`,
    );
  }
  for (const s of spec.secrets) {
    assert(NAME.test(s.source) && NAME.test(s.target), `Secret ${s.source}`);
    args.push('--secret', `source=${s.source},target=${s.target}`);
  }
  for (const n of spec.networks) args.push('--network', assertName(n));
  for (const [key, value] of Object.entries(spec.env)) {
    assert(ENV_KEY.test(key) && !value.includes('\n'), `Env ${key}`);
    args.push('--env', `${key}=${value}`);
  }
  args.push(assertImageRef(spec.image));
  for (const a of spec.args) {
    assert(!a.includes('\n'), 'Argument');
    args.push(a);
  }
  return args;
}

export function stackDeployArgs(options: StackDeployOptions): string[] {
  assert(SAFE_PATH.test(options.stackFile), `Stack-Datei ${options.stackFile}`);
  return [
    'stack',
    'deploy',
    '--detach=true',
    '--with-registry-auth',
    '--prune',
    '--resolve-image',
    options.resolveImage,
    '--compose-file',
    options.stackFile,
    assertName(options.stackName),
  ];
}

// --- Implementierung über die Docker-CLI -----------------------------------------------

interface ServiceInspect {
  Spec?: {
    Name?: string;
    Mode?: { Replicated?: { Replicas?: number } };
    TaskTemplate?: { ContainerSpec?: { Image?: string } };
  };
  UpdateStatus?: { State?: string; Message?: string };
}

export class CliDockerClient implements DockerClient {
  private readonly runner: CommandRunner;
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(options: { runner?: CommandRunner; env?: NodeJS.ProcessEnv } = {}) {
    this.runner = options.runner ?? runCommand;
    const env = options.env ?? process.env;
    // Nur, was die CLI braucht – keine Konfigurations- oder Secret-Variablen durchreichen.
    this.baseEnv = Object.fromEntries(
      [
        'PATH',
        'HOME',
        'DOCKER_HOST',
        'DOCKER_CONFIG',
        'DOCKER_CONTEXT',
        'DOCKER_TLS_VERIFY',
        'DOCKER_CERT_PATH',
      ]
        .filter((k) => env[k] !== undefined)
        .map((k) => [k, env[k]!]),
    );
  }

  private run(args: string[], options: { env?: Record<string, string>; timeoutMs?: number } = {}) {
    return runChecked(this.runner, 'docker', args, {
      env: { ...this.baseEnv, ...options.env },
      timeoutMs: options.timeoutMs ?? 120_000,
    });
  }

  private async tryRun(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return this.runner('docker', args, { env: this.baseEnv, timeoutMs: 60_000 });
  }

  async serverVersion(): Promise<string> {
    return (await this.run(['version', '--format', '{{.Server.Version}}'])).stdout.trim();
  }

  async swarmInfo(): Promise<SwarmInfo> {
    const out = (await this.run(['info', '--format', '{{json .Swarm}}'])).stdout;
    const swarm = JSON.parse(out) as { LocalNodeState?: string; ControlAvailable?: boolean };
    return {
      localNodeState: swarm.LocalNodeState ?? 'inactive',
      controlAvailable: swarm.ControlAvailable === true,
    };
  }

  async pullImage(ref: string): Promise<void> {
    await this.run(['pull', '--quiet', assertImageRef(ref)], { timeoutMs: 30 * 60_000 });
  }

  async removeImage(ref: string): Promise<boolean> {
    return (await this.tryRun(['image', 'rm', assertImageRef(ref)])).code === 0;
  }

  async networkExists(name: string): Promise<boolean> {
    return (
      (await this.tryRun(['network', 'inspect', '--format', '{{.Name}}', assertName(name)]))
        .code === 0
    );
  }

  async createJobService(spec: JobServiceSpec): Promise<void> {
    await this.run(jobServiceArgs(spec));
  }

  async serviceExists(name: string): Promise<boolean> {
    return (
      (await this.tryRun(['service', 'inspect', '--format', '{{.ID}}', assertName(name)])).code ===
      0
    );
  }

  async removeService(name: string): Promise<void> {
    if (await this.serviceExists(name)) await this.run(['service', 'rm', assertName(name)]);
  }

  async latestTask(name: string): Promise<TaskStatus | null> {
    const ps = await this.tryRun([
      'service',
      'ps',
      '--no-trunc',
      '--format',
      '{{.ID}}',
      assertName(name),
    ]);
    if (ps.code !== 0) return null;
    const ids = ps.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (ids.length === 0) return null;
    const inspect = await this.run(['inspect', '--format', '{{json .Status}}', ...ids]);
    const statuses = inspect.stdout
      .split('\n')
      .filter((l) => l.trim())
      .map(
        (l) =>
          JSON.parse(l) as {
            Timestamp?: string;
            State?: string;
            Err?: string;
            ContainerStatus?: { ExitCode?: number };
          },
      )
      .sort((a, b) => (b.Timestamp ?? '').localeCompare(a.Timestamp ?? ''));
    const s = statuses[0]!;
    const terminal = ['complete', 'failed', 'shutdown', 'rejected', 'orphaned', 'remove'].includes(
      s.State ?? '',
    );
    return {
      state: s.State ?? 'unknown',
      exitCode: terminal ? (s.ContainerStatus?.ExitCode ?? null) : null,
      error: s.Err ?? null,
    };
  }

  async serviceLogs(name: string): Promise<string> {
    const result = await this.run(['service', 'logs', '--raw', '--no-task-ids', assertName(name)], {
      timeoutMs: 60_000,
    });
    return result.stdout;
  }

  async listServices(filter: { label?: string; namePrefix?: string }): Promise<string[]> {
    const args = ['service', 'ls', '--format', '{{.Name}}'];
    if (filter.label) args.push('--filter', `label=${filter.label}`);
    if (filter.namePrefix) args.push('--filter', `name=${assertName(filter.namePrefix)}`);
    const out = (await this.run(args)).stdout;
    return out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && (!filter.namePrefix || l.startsWith(filter.namePrefix)));
  }

  async stackDeploy(options: StackDeployOptions): Promise<void> {
    for (const key of Object.keys(options.env)) assert(ENV_KEY.test(key), `Env ${key}`);
    await this.run(stackDeployArgs(options), { env: options.env, timeoutMs: 10 * 60_000 });
  }

  async stackServices(stackName: string): Promise<ServiceStatus[]> {
    const ls = await this.tryRun([
      'service',
      'ls',
      '--filter',
      `label=com.docker.stack.namespace=${assertName(stackName)}`,
      '--format',
      '{{.Name}}',
    ]);
    if (ls.code !== 0) return [];
    const names = ls.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const result: ServiceStatus[] = [];
    for (const name of names) {
      const inspect = JSON.parse(
        (await this.run(['service', 'inspect', '--format', '{{json .}}', assertName(name)])).stdout,
      ) as ServiceInspect;
      const running = await this.tryRun([
        'service',
        'ps',
        '--filter',
        'desired-state=running',
        '--format',
        '{{.CurrentState}}',
        name,
      ]);
      const runningTasks = running.stdout.split('\n').filter((l) => l.startsWith('Running')).length;
      result.push({
        name,
        image: inspect.Spec?.TaskTemplate?.ContainerSpec?.Image ?? '',
        desiredReplicas: inspect.Spec?.Mode?.Replicated?.Replicas ?? null,
        runningTasks,
        updateState: inspect.UpdateStatus?.State ?? null,
        updateMessage: inspect.UpdateStatus?.Message ?? null,
      });
    }
    return result;
  }

  async scaleService(name: string, replicas: number): Promise<void> {
    assert(Number.isInteger(replicas) && replicas >= 0 && replicas <= 20, 'Replikate');
    await this.run(['service', 'scale', '--detach=false', `${assertName(name)}=${replicas}`], {
      timeoutMs: 10 * 60_000,
    });
  }

  async serviceHealth(name: string): Promise<'healthy' | 'unhealthy' | 'starting' | null> {
    const ps = await this.tryRun([
      'ps',
      '--filter',
      `label=com.docker.swarm.service.name=${assertName(name)}`,
      '--filter',
      'status=running',
      '--format',
      '{{.ID}}',
    ]);
    const id = ps.stdout
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean);
    if (!id) return 'starting';
    const out = await this.tryRun([
      'inspect',
      '--format',
      '{{if .State.Health}}{{.State.Health.Status}}{{end}}',
      id,
    ]);
    const status = out.stdout.trim();
    if (status === 'healthy' || status === 'unhealthy' || status === 'starting') return status;
    return null;
  }
}
