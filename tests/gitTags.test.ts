import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getCommandOutput } = vi.hoisted(() => ({ getCommandOutput: vi.fn() }));
vi.mock('../src/core/process', () => ({ getCommandOutput }));

import { getGitTags, getLatestGitTag } from '../src/providers/gitTags';

describe('git tags provider', () => {
  beforeEach(() => getCommandOutput.mockReset());

  it('parses and deduplicates annotated tag refs', () => {
    getCommandOutput.mockReturnValue(
      ['a\trefs/tags/v1.0.0', 'b\trefs/tags/v1.0.0^{}', 'c\trefs/tags/v1.2.0'].join('\n'),
    );
    expect(getGitTags('owner/repo')).toEqual(['v1.0.0', 'v1.2.0']);
    expect(getCommandOutput).toHaveBeenCalledWith(
      'git',
      ['ls-remote', '--tags', '--', 'https://github.com/owner/repo.git'],
      expect.any(Object),
    );
  });

  it('applies prefix and contains filters', () => {
    getCommandOutput.mockReturnValue(
      ['refs/tags/release-1.0.0', 'refs/tags/release-2.0.0-rc1', 'refs/tags/v3.0.0']
        .map((ref, index) => `${index}\t${ref}`)
        .join('\n'),
    );
    expect(
      getGitTags('https://example.test/repo.git', {
        tag_filter_prefix: 'release-',
        tag_filter_contains: '1.0.0',
      }),
    ).toEqual(['release-1.0.0']);
  });

  it('selects the highest natural version', () => {
    getCommandOutput.mockReturnValue(
      ['refs/tags/1.9.0', 'refs/tags/1.10.0', 'refs/tags/1.2.0'].map((ref, index) => `${index}\t${ref}`).join('\n'),
    );
    expect(getLatestGitTag('https://example.test/repo.git')).toBe('1.10.0');
  });
});
