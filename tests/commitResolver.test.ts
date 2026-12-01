import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getCommandOutput } = vi.hoisted(() => ({ getCommandOutput: vi.fn() }));
vi.mock('../src/core/process', () => ({ getCommandOutput }));
vi.mock('@actions/core', () => ({ warning: vi.fn() }));

import { resolveExpectedCommit } from '../src/providers/commitResolver';

function githubApi(overrides: Record<string, unknown> = {}) {
  return {
    rest: {
      repos: {
        getCommit: vi.fn(),
        getReleaseByTag: vi.fn(),
        ...overrides,
      },
    },
  } as any;
}

describe('commitResolver', () => {
  beforeEach(() => {
    getCommandOutput.mockReset();
    getCommandOutput.mockReturnValue('');
  });

  it('uses the shared provider service for GitHub commit lookups', async () => {
    const getCommit = vi.fn().mockResolvedValue('shared-sha');
    const services = {
      github: { getCommit },
      memoizer: {},
      getMetrics: vi.fn(),
    } as any;

    const sha = await resolveExpectedCommit({
      source: 'github',
      tag: 'v1',
      owner: 'owner',
      repo: 'repo',
      packageName: 'pkg',
      octo: githubApi(),
      services,
    });

    expect(sha).toBe('shared-sha');
    expect(getCommit).toHaveBeenCalledWith('owner', 'repo', 'v1');
  });

  it('resolves a GitHub tag through repos.getCommit', async () => {
    const getCommit = vi.fn().mockResolvedValue({ data: { sha: 'tagsha' } });
    const octo = githubApi({ getCommit });

    const sha = await resolveExpectedCommit({
      source: 'github',
      tag: 'v1',
      owner: 'owner',
      repo: 'repo',
      packageName: 'pkg',
      octo,
    });

    expect(sha).toBe('tagsha');
    expect(getCommit).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      ref: 'v1',
    });
  });

  it('prefers the peeled commit for an annotated lightweight-looking ref', async () => {
    getCommandOutput.mockReturnValue(
      '1111111111111111111111111111111111111111\trefs/tags/v1\n' +
        '2222222222222222222222222222222222222222\trefs/tags/v1^{}\n',
    );

    const sha = await resolveExpectedCommit({
      source: 'git',
      tag: 'v1',
      repoUrl: 'owner/repo',
      packageName: 'pkg',
      octo: githubApi(),
    });

    expect(sha).toBe('2222222222222222222222222222222222222222');
    expect(getCommandOutput).toHaveBeenCalledWith(
      'git',
      expect.arrayContaining(['refs/tags/v1', 'refs/tags/v1^{}']),
      expect.any(Object),
    );
  });

  it('supports lightweight tags that have no peeled ref', async () => {
    getCommandOutput.mockReturnValue('3333333333333333333333333333333333333333\trefs/tags/v2\n');
    const sha = await resolveExpectedCommit({
      source: 'git',
      tag: 'v2',
      repoUrl: 'https://example.com/repo.git',
      packageName: 'pkg',
      octo: githubApi(),
    });
    expect(sha).toBe('3333333333333333333333333333333333333333');
  });

  it('resolves a branch head for release-monitor source', async () => {
    getCommandOutput.mockReturnValue('cafebabe\trefs/heads/main\n');
    const sha = await resolveExpectedCommit({
      source: 'release-monitor',
      branch: 'main',
      repoUrl: 'https://example.com/repo.git',
      packageName: 'pkg',
      octo: githubApi(),
    });
    expect(sha).toBe('cafebabe');
  });

  it('tries the raw discovered tag first and transformed fallback second', async () => {
    const getCommit = vi.fn(({ ref }: { ref: string }) => {
      if (ref === 'release/v1') return Promise.resolve({ data: { sha: 'raw-sha' } });
      return Promise.resolve({ data: { sha: 'transformed-sha' } });
    });

    const sha = await resolveExpectedCommit({
      source: 'github',
      tag: 'v1',
      tagCandidates: ['release/v1', 'v1'],
      owner: 'owner',
      repo: 'repo',
      packageName: 'pkg',
      octo: githubApi({ getCommit }),
    });

    expect(sha).toBe('raw-sha');
    expect(getCommit).toHaveBeenNthCalledWith(1, {
      owner: 'owner',
      repo: 'repo',
      ref: 'release/v1',
    });
  });

  it('returns a SHA-valued target_commitish before resolving a branch', async () => {
    const commit = 'a'.repeat(40);
    const getCommit = vi.fn().mockRejectedValue(new Error('tag missing'));
    const getReleaseByTag = vi.fn().mockResolvedValue({
      data: { target_commitish: commit },
    });

    const sha = await resolveExpectedCommit({
      source: 'github',
      tag: 'v1',
      owner: 'owner',
      repo: 'repo',
      packageName: 'pkg',
      octo: githubApi({ getCommit, getReleaseByTag }),
    });

    expect(sha).toBe(commit);
    expect(getReleaseByTag).toHaveBeenCalled();
  });

  it('resolves branch-like target_commitish through repos.getCommit', async () => {
    const getCommit = vi
      .fn()
      .mockRejectedValueOnce(new Error('tag missing'))
      .mockResolvedValueOnce({ data: { sha: 'from-main' } });
    const getReleaseByTag = vi.fn().mockResolvedValue({
      data: { target_commitish: 'main' },
    });

    const sha = await resolveExpectedCommit({
      source: 'github',
      tag: 'v1',
      owner: 'owner',
      repo: 'repo',
      packageName: 'pkg',
      octo: githubApi({ getCommit, getReleaseByTag }),
    });

    expect(sha).toBe('from-main');
    expect(getCommit).toHaveBeenLastCalledWith({
      owner: 'owner',
      repo: 'repo',
      ref: 'main',
    });
  });
});
