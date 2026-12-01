import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn() }));
vi.mock('../src/core/process', () => ({ runCommand }));

import { bumpWithMelangeTool, safePackageRelativePath } from '../src/integrations/melange';

describe('melange bump helper', () => {
  beforeEach(() => {
    runCommand.mockReset();
  });

  it('executes the binary with argument arrays and expected-commit', async () => {
    await bumpWithMelangeTool({
      repoPath: '/repo',
      packageFile: '/repo/pkg.yaml',
      version: '2.0.1',
      expectedCommit: 'a'.repeat(40),
      getBinary: async () => '/cache/melange',
    });

    expect(runCommand).toHaveBeenCalledWith(
      '/cache/melange',
      ['bump', '--expected-commit', 'a'.repeat(40), '--', 'pkg.yaml', '2.0.1'],
      expect.objectContaining({ cwd: '/repo', stdio: 'inherit' }),
    );
  });

  it('rejects package files outside the repository', () => {
    expect(() => safePackageRelativePath('/repo', '/other/pkg.yaml')).toThrow('outside the repository');
  });

  it('rejects invalid expected commits', async () => {
    await expect(
      bumpWithMelangeTool({
        repoPath: '/repo',
        packageFile: '/repo/pkg.yaml',
        version: '2.0.1',
        expectedCommit: 'deadbeef',
        getBinary: async () => '/cache/melange',
      }),
    ).rejects.toThrow('Invalid expected commit');
  });
});
