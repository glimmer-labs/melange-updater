import { describe, expect, it, vi } from 'vitest';
import { getGithubReleaseVersions, getLatestGithubRelease } from '../src/providers/githubReleases';

function client(versions: Array<Record<string, unknown>>) {
  const method = vi.fn();
  return {
    rest: { repos: { listTags: method, listReleases: method } },
    paginate: vi.fn().mockResolvedValue(versions),
  } as any;
}

describe('GitHub releases provider', () => {
  it('paginates tags and selects the newest stable matching version', async () => {
    const octo = client([
      { name: 'yaf-2.1.0' },
      { name: 'php-8.3.30RC1' },
      { name: 'php-8.3.35' },
      { name: 'php-8.3.36' },
    ]);

    await expect(
      getLatestGithubRelease('php', 'php-src', octo, {
        useTag: true,
        tag_filter_prefix: 'php-8.3',
      }),
    ).resolves.toBe('php-8.3.36');
    expect(octo.paginate).toHaveBeenCalledWith(octo.rest.repos.listTags, expect.objectContaining({ per_page: 100 }));
  });

  it('does not fall back to an unrelated release when filters match nothing', async () => {
    const octo = client([{ draft: false, prerelease: false, tag_name: 'yaf-2.1.0' }]);

    await expect(
      getLatestGithubRelease('php', 'php-src', octo, {
        tag_filter_prefix: 'php-8.3',
      }),
    ).resolves.toBe('');
  });

  it('excludes drafts and prereleases from release candidates', async () => {
    const octo = client([
      { draft: true, prerelease: false, tag_name: 'v9.0.0' },
      { draft: false, prerelease: true, tag_name: 'v8.0.0' },
      { draft: false, prerelease: false, tag_name: 'v7.0.0' },
    ]);

    await expect(getGithubReleaseVersions('owner', 'repo', octo)).resolves.toEqual(['v7.0.0']);
  });

  it('uses shared raw releases and applies filters locally', async () => {
    const getRawReleases = vi.fn().mockResolvedValue([
      { draft: true, prerelease: false, tag_name: 'v9.0.0' },
      { draft: false, prerelease: true, tag_name: 'v8.0.0' },
      { draft: false, prerelease: false, tag_name: 'php-8.3.36' },
      { draft: false, prerelease: false, tag_name: 'yaf-2.1.0' },
    ]);
    const services = {
      memoizer: {},
      github: { getRawReleases },
      getMetrics: vi.fn(),
    } as any;

    await expect(
      getGithubReleaseVersions('php', 'php-src', undefined, { tag_filter_prefix: 'php-8.3' }, services),
    ).resolves.toEqual(['php-8.3.36']);
    expect(getRawReleases).toHaveBeenCalledWith('php', 'php-src');
  });
});
