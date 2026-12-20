import { describe, expect, it } from 'vitest';
import type { CommandRunner, RunResult } from '../proc';
import { CliDockerClient, jobServiceArgs, stackDeployArgs, type JobServiceSpec } from './client';

const IMAGE = `ghcr.io/getzorma/ipam-updater@sha256:${'a'.repeat(64)}`;

function spec(overrides: Partial<JobServiceSpec> = {}): JobServiceSpec {
  return {
    name: 'ipam-job-upd-20261219T101500Z-ab12cd',
    image: IMAGE,
    args: ['job-run', 'upd-20261219T101500Z-ab12cd'],
    env: { IPAM_HOME: '/opt/zorma-ipam' },
    mounts: [
      { source: '/opt/zorma-ipam/config', target: '/opt/zorma-ipam/config', readonly: true },
    ],
    secrets: [{ source: 'ipam_db_migrate_password_v1', target: 'db_migrate_password' }],
    networks: ['ipam_db_net'],
    labels: { 'ipam.job': 'upd-20261219T101500Z-ab12cd' },
    constraints: ['node.role==manager'],
    ...overrides,
  };
}

describe('jobServiceArgs', () => {
  it('baut ein Argument-Array für einen einmaligen Swarm-Job', () => {
    const args = jobServiceArgs(spec());
    expect(args.slice(0, 10)).toEqual([
      'service',
      'create',
      '--detach',
      '--quiet',
      '--name',
      'ipam-job-upd-20261219T101500Z-ab12cd',
      '--mode',
      'replicated-job',
      '--restart-condition',
      'none',
    ]);
    expect(args).toContain(
      'type=bind,source=/opt/zorma-ipam/config,target=/opt/zorma-ipam/config,readonly',
    );
    expect(args).toContain('source=ipam_db_migrate_password_v1,target=db_migrate_password');
    expect(args.slice(-3)).toEqual([IMAGE, 'job-run', 'upd-20261219T101500Z-ab12cd']);
  });

  it('weist Injektionsversuche zurück', () => {
    expect(() => jobServiceArgs(spec({ name: 'x --privileged' }))).toThrow();
    expect(() => jobServiceArgs(spec({ image: 'evil image' }))).toThrow();
    expect(() =>
      jobServiceArgs(spec({ mounts: [{ source: '/,type=bind,source=/etc', target: '/x' }] })),
    ).toThrow();
    expect(() => jobServiceArgs(spec({ env: { 'A=B': 'x' } }))).toThrow();
    expect(() => jobServiceArgs(spec({ env: { A: 'x\nB=y' } }))).toThrow();
    expect(() =>
      jobServiceArgs(spec({ constraints: ['node.role==manager --cap-add ALL'] })),
    ).toThrow();
    expect(() => jobServiceArgs(spec({ networks: ['--network=host'] }))).toThrow();
  });

  it('stack deploy mit Prune und Registry-Auth', () => {
    expect(
      stackDeployArgs({
        stackName: 'ipam',
        stackFile: '/opt/zorma-ipam/state/releases/1.3.0/stack.yml',
        env: {},
        resolveImage: 'always',
      }),
    ).toEqual([
      'stack',
      'deploy',
      '--detach=true',
      '--with-registry-auth',
      '--prune',
      '--resolve-image',
      'always',
      '--compose-file',
      '/opt/zorma-ipam/state/releases/1.3.0/stack.yml',
      'ipam',
    ]);
  });
});

describe('CliDockerClient', () => {
  function recorder(responses: Record<string, Partial<RunResult>> = {}) {
    const calls: { command: string; args: readonly string[]; env?: NodeJS.ProcessEnv }[] = [];
    const runner: CommandRunner = async (command, args, options) => {
      calls.push({ command, args, env: options?.env });
      const key = Object.keys(responses).find((k) => args.join(' ').startsWith(k));
      return { code: 0, stdout: '', stderr: '', ...(key ? responses[key] : {}) };
    };
    return { calls, runner };
  }

  it('ruft docker ohne Shell auf und reicht keine fremden Variablen durch', async () => {
    const { calls, runner } = recorder({ version: { stdout: '29.1.2\n' } });
    const client = new CliDockerClient({
      runner,
      env: { PATH: '/usr/bin', DB_PASSWORD: 'geheim', DOCKER_HOST: 'unix:///x' },
    });
    expect(await client.serverVersion()).toBe('29.1.2');
    expect(calls[0]!.command).toBe('docker');
    expect(calls[0]!.env).toEqual({ PATH: '/usr/bin', DOCKER_HOST: 'unix:///x' });
  });

  it('liest Task-Status und Exit-Code', async () => {
    const { runner } = recorder({
      'service ps': { stdout: 't1\nt2\n' },
      inspect: {
        stdout:
          '{"Timestamp":"2026-12-19T10:00:00Z","State":"failed","ContainerStatus":{"ExitCode":1}}\n{"Timestamp":"2026-12-19T10:05:00Z","State":"complete","ContainerStatus":{"ExitCode":0}}\n',
      },
    });
    const client = new CliDockerClient({ runner, env: {} });
    expect(await client.latestTask('ipam-job-x')).toEqual({
      state: 'complete',
      exitCode: 0,
      error: null,
    });
  });

  it('gibt Stack-Variablen nur an stack deploy weiter', async () => {
    const { calls, runner } = recorder();
    const client = new CliDockerClient({ runner, env: { PATH: '/usr/bin' } });
    await client.stackDeploy({
      stackName: 'ipam',
      stackFile: '/s/stack.yml',
      env: { IPAM_IMAGE_APP: IMAGE },
      resolveImage: 'never',
    });
    expect(calls[0]!.env).toEqual({ PATH: '/usr/bin', IPAM_IMAGE_APP: IMAGE });
    await expect(
      client.stackDeploy({
        stackName: 'ipam',
        stackFile: '/s/stack.yml',
        env: { 'bad-key': 'x' },
        resolveImage: 'never',
      }),
    ).rejects.toThrow();
  });
});
