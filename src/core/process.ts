import { spawnSync, SpawnSyncOptions } from 'child_process';
import { redactSecrets } from './redaction';

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBuffer?: number;
  stdio?: 'pipe' | 'inherit';
  allowFailure?: boolean;
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export class CommandError extends Error {
  readonly command: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;

  constructor(command: string, status: number, stdout: string, stderr: string) {
    const detail = stderr.trim() || stdout.trim() || `exited with status ${status}`;
    super(`${command} failed: ${redactSecrets(detail)}`);
    this.name = 'CommandError';
    this.command = command;
    this.status = status;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

function displayArgument(value: string): string {
  if (/^[A-Za-z0-9_./:=@+-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

export function formatCommand(command: string, args: string[]): string {
  return redactSecrets([command, ...args].map(displayArgument).join(' '));
}

function asText(value: string | Buffer | null | undefined): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : value.toString('utf8');
}

/**
 * Execute without a shell. Arguments are always passed as an array so values
 * from repository YAML, tags, or workflow inputs cannot be interpreted as shell.
 */
export function runCommand(command: string, args: string[], options: CommandOptions = {}): CommandResult {
  const { cwd, env, timeoutMs = 120_000, maxBuffer = 64 * 1024 * 1024, stdio = 'pipe', allowFailure = false } = options;

  const display = formatCommand(command, args);
  console.log(`> ${display}`);

  const spawnOptions: SpawnSyncOptions = {
    cwd,
    env,
    timeout: timeoutMs,
    maxBuffer,
    stdio,
    shell: false,
  };
  const result = spawnSync(command, args, {
    ...spawnOptions,
    encoding: 'utf8',
  } as SpawnSyncOptions);

  const stdout = asText(result.stdout);
  const stderr = asText(result.stderr);
  const status = typeof result.status === 'number' ? result.status : 1;

  if (result.error) {
    const token = String(env?.MELANGE_UPDATER_GITHUB_TOKEN || '');
    const message = token ? result.error.message.split(token).join('[REDACTED]') : result.error.message;
    throw new CommandError(display, status, stdout, `${stderr}${stderr ? '\n' : ''}${message}`);
  }

  if (status !== 0 && !allowFailure) {
    throw new CommandError(display, status, stdout, stderr);
  }

  return { status, stdout, stderr };
}

/** Return stdout from a successful command; throw for every command failure. */
export function getCommandOutput(command: string, args: string[], options: CommandOptions = {}): string {
  return runCommand(command, args, options).stdout;
}
