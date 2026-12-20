/**
 * Prozessstart ausschließlich mit Argument-Arrays (`execFile`/`spawn` ohne Shell) –
 * keine Shell-Interpolation, keine Secrets in Argumenten.
 */
import { spawn, type SpawnOptions } from 'node:child_process';
import { redact } from './redact';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  cwd?: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

export class CommandError extends Error {
  readonly result: RunResult;
  constructor(command: string, args: readonly string[], result: RunResult) {
    const tail = (result.stderr || result.stdout).trim().split('\n').slice(-5).join(' | ');
    super(
      redact(
        `${command} ${args.slice(0, 3).join(' ')} … fehlgeschlagen (Exit ${result.code}): ${tail}`,
      ),
    );
    this.name = 'CommandError';
    this.result = result;
  }
}

const MAX_OUTPUT = 8 * 1024 * 1024;

export const runCommand: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const spawnOptions: SpawnOptions = {
      env: options.env ?? process.env,
      cwd: options.cwd,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    };
    const child = spawn(command, [...args], spawnOptions);
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;
    if (options.timeoutMs) {
      timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs);
    }
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk;
    });
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk;
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? (signal ? 128 : 1), stdout, stderr });
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(options.input ?? '');
  });

/** Wie `runCommand`, wirft aber bei Exit-Code ≠ 0. */
export async function runChecked(
  runner: CommandRunner,
  command: string,
  args: readonly string[],
  options?: RunOptions,
): Promise<RunResult> {
  const result = await runner(command, args, options);
  if (result.code !== 0) throw new CommandError(command, args, result);
  return result;
}
