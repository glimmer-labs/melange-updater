import { beforeEach, describe, expect, it, vi } from 'vitest';

const getReleaseVersions = vi.fn();
const getGithubReleaseVersions = vi.fn();
const getGitTags = vi.fn();
const resolveExpectedCommit = vi.fn();

vi.mock('../src/providers/releaseMonitor', () => ({ getReleaseVersions }));
vi.mock('../src/providers/githubReleases', () => ({
  getGithubReleaseVersions,
}));
vi.mock('../src/providers/gitTags', () => ({ getGitTags }));
vi.mock('../src/providers/commitResolver', () => ({ resolveExpectedCommit }));

const SHA = 'a'.repeat(40);

function packageDoc(overrides: Record<string, unknown> = {}) {
  return {
    file: '/tmp/pkg.yaml',
    doc: {
      package: { version: '1.0.0' },
      update: {
        git: { repository: 'https://example.com/repo.git' },
      },
      ...overrides,
    },
  };
}

describe('versionDiscovery', () => {
  beforeEach(() => {
    getReleaseVersions.mockReset();
    getGithubReleaseVersions.mockReset();
    getGitTags.mockReset();
    resolveExpectedCommit.mockReset();
  });

  it('returns null when package update is disabled', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    const pkg = packageDoc({ update: { enabled: false } });

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: pkg as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).resolves.toBeNull();
  });

  it('discovers a manual update without resolving a commit', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['1.2.0']);
    const pkg = packageDoc({
      update: {
        manual: true,
        git: { repository: 'https://example.com/repo.git' },
      },
    });

    const update = await discoverPackageUpdate({
      name: 'pkg',
      pkg: pkg as any,
      octo: {} as any,
      releaseMonitorToken: '',
    });

    expect(update).toMatchObject({
      from: '1.0.0',
      to: '1.2.0',
      manual: true,
      commit: '',
    });
    expect(resolveExpectedCommit).not.toHaveBeenCalled();
  });

  it('resolves the expected commit for a non-manual update', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['2.0.0']);
    resolveExpectedCommit.mockResolvedValue(SHA);
    const services = { marker: 'shared' } as any;

    const update = await discoverPackageUpdate({
      name: 'pkg',
      pkg: packageDoc() as any,
      octo: {} as any,
      releaseMonitorToken: '',
      services,
    });

    expect(update?.commit).toBe(SHA);
    expect(resolveExpectedCommit).toHaveBeenCalledWith(expect.objectContaining({ services }));
  });

  it('skips an ignored newest candidate and selects the next eligible version', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['2.0.0-rc1', '1.5.0']);
    resolveExpectedCommit.mockResolvedValue(SHA);

    const update = await discoverPackageUpdate({
      name: 'pkg',
      pkg: packageDoc() as any,
      octo: {} as any,
      releaseMonitorToken: '',
    });

    expect(update?.to).toBe('1.5.0');
    expect(resolveExpectedCommit).toHaveBeenCalledWith(
      expect.objectContaining({ tag: '1.5.0', tagCandidates: ['1.5.0'] }),
    );
  });

  it('does not treat a lower non-semver version as an update', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['1.9.0']);
    const pkg = packageDoc({ package: { version: '1.10.0' } });

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: pkg as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).resolves.toBeNull();
  });

  it('selects the highest transformed date-style version', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['2024.01', '2025.03', '2024.12']);
    resolveExpectedCommit.mockResolvedValue(SHA);
    const pkg = packageDoc({ package: { version: '2023.12' } });

    const update = await discoverPackageUpdate({
      name: 'pkg',
      pkg: pkg as any,
      octo: {} as any,
      releaseMonitorToken: '',
    });

    expect(update?.to).toBe('2025.03');
  });

  it('fails when a required expected commit cannot be resolved', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['2.0.0']);
    resolveExpectedCommit.mockResolvedValue('');
    const pkg = packageDoc({
      pipeline: [
        {
          uses: 'git-checkout',
          with: { repository: 'example/repo', 'expected-commit': SHA },
        },
      ],
    });

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: pkg as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).rejects.toThrow('Could not resolve the expected commit');
  });

  it('falls back to GitHub when Release Monitor has no eligible version', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getReleaseVersions.mockResolvedValue([]);
    getGithubReleaseVersions.mockResolvedValue(['2.0.0']);
    resolveExpectedCommit.mockResolvedValue(SHA);
    const pkg = packageDoc({
      update: {
        release_monitor: { identifier: '123' },
        github: { identifier: 'owner/repo' },
      },
    });

    const update = await discoverPackageUpdate({
      name: 'pkg',
      pkg: pkg as any,
      octo: {} as any,
      releaseMonitorToken: '',
    });

    expect(update?.to).toBe('2.0.0');
    expect(resolveExpectedCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'github',
        owner: 'owner',
        repo: 'repo',
      }),
    );
  });

  it('does not update to an empty transformed version', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockReturnValue(['2.0.0']);
    const pkg = packageDoc({
      update: {
        git: { repository: 'https://example.com/repo.git' },
        version_transform: [{ match: '^.*$', replace: '' }],
      },
    });

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: pkg as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).resolves.toBeNull();
  });

  it('rejects malformed configured source identifiers', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: packageDoc({
          update: { github: { identifier: 'owner/repo/extra' } },
        }) as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).rejects.toThrow('Invalid update.github.identifier');

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: packageDoc({ update: { git: {} } }) as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).rejects.toThrow('update.git has no repository');
  });

  it('propagates provider operational errors instead of reporting no update', async () => {
    const { discoverPackageUpdate } = await import('../src/discovery/versionDiscovery');
    getGitTags.mockImplementation(() => {
      throw new Error('git ls-remote failed');
    });

    await expect(
      discoverPackageUpdate({
        name: 'pkg',
        pkg: packageDoc() as any,
        octo: {} as any,
        releaseMonitorToken: '',
      }),
    ).rejects.toThrow('git ls-remote failed');
  });
});
