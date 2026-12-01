import { beforeEach, describe, expect, it, vi } from 'vitest';

const { spawnSync } = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock('child_process', () => ({ spawnSync }));

import { CommandError, formatCommand, getCommandOutput, runCommand } from '../src/core/process';
import { clearRegisteredSecrets, registerSecret } from '../src/core/redaction';

describe('process execution', () => {
  beforeEach(() => {
    spawnSync.mockReset();
    clearRegisteredSecrets();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('executes with argument arrays and shell disabled', () => {
    spawnSync.mockReturnValue({
      status: 0,
      stdout: 'ok\n',
      stderr: '',
      error: undefined,
    });
    expect(getCommandOutput('git', ['status', '--porcelain'], { cwd: '/repo' })).toBe('ok\n');
    expect(spawnSync).toHaveBeenCalledWith(
      'git',
      ['status', '--porcelain'],
      expect.objectContaining({ cwd: '/repo', shell: false, encoding: 'utf8' }),
    );
  });

  it('throws for nonzero status and keeps stderr', () => {
    spawnSync.mockReturnValue({
      status: 2,
      stdout: '',
      stderr: 'bad ref',
      error: undefined,
    });
    expect(() => runCommand('git', ['show', 'missing'])).toThrow(CommandError);
    try {
      runCommand('git', ['show', 'missing']);
    } catch (error) {
      expect((error as CommandError).status).toBe(2);
      expect((error as CommandError).stderr).toBe('bad ref');
    }
  });

  it('can explicitly allow a nonzero exit', () => {
    spawnSync.mockReturnValue({
      status: 2,
      stdout: '',
      stderr: 'not found',
      error: undefined,
    });
    expect(runCommand('git', ['ls-remote'], { allowFailure: true }).status).toBe(2);
  });

  it('redacts registered secrets from command errors', () => {
    registerSecret('super-secret-token');
    spawnSync.mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'failed with super-secret-token',
      error: undefined,
    });
    expect(() => runCommand('curl', ['https://example.test'])).toThrow(/\[REDACTED\]/);
    expect(() => runCommand('curl', ['https://example.test'])).not.toThrow(/super-secret-token/);
  });

  it('renders unsafe arguments as quoted display values', () => {
    expect(formatCommand('git', ['commit', '-m', 'hello; rm -rf /'])).toContain('"hello; rm -rf /"');
  });
});
