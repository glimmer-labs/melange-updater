import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MelangeInstaller,
  assetNameFor,
  melangeCacheKey,
  normalizeMelangeVersion,
  parseChecksumFile,
} from '../src/integrations/melangeInstaller';
import { MelangeCache } from '../src/integrations/melangeCache';
import { createLogger } from '../src/core/logger';

const logger = createLogger('test');
const release = {
  tag_name: 'v0.66.0',
  assets: [
    {
      name: 'melange_0.66.0_linux_amd64.tar.gz',
      browser_download_url: 'https://example.test/melange.tar.gz',
    },
    {
      name: 'checksums.txt',
      browser_download_url: 'https://example.test/checksums.txt',
    },
  ],
};

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'melange-installer-test-'));
}

function downloads() {
  return vi.fn(async (url: string, destination: string) => {
    if (url.endsWith('checksums.txt')) {
      const archive = fs.readFileSync(path.join(path.dirname(destination), 'archive'), 'utf8');
      const sha = crypto.createHash('sha256').update(archive).digest('hex');
      fs.writeFileSync(destination, `${sha}  melange_0.66.0_linux_amd64.tar.gz\n`);
    } else {
      fs.writeFileSync(path.join(path.dirname(destination), 'archive'), 'archive-body');
      fs.writeFileSync(destination, 'archive-body');
    }
    return destination;
  });
}

function extract() {
  return vi.fn(async (_archive: string, destination: string) => {
    fs.mkdirSync(destination, { recursive: true });
    const binary = path.join(destination, 'melange');
    fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    return destination;
  });
}

function client(version = 'v0.66.0') {
  const getLatestRelease = vi.fn().mockResolvedValue({ data: release });
  const getReleaseByTag = vi.fn().mockResolvedValue({ data: { ...release, tag_name: version } });
  return {
    client: { rest: { repos: { getLatestRelease, getReleaseByTag } } },
    getLatestRelease,
    getReleaseByTag,
  };
}

function cache(root: string, enabled = true): MelangeCache {
  return new MelangeCache({ enabled, root, logger });
}

describe('Melange installer', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it('normalizes versions and validates platform support', () => {
    expect(normalizeMelangeVersion('0.66.0')).toBe('v0.66.0');
    expect(normalizeMelangeVersion('latest')).toBe('latest');
    expect(() => normalizeMelangeVersion('../bad')).toThrow('Invalid melange_version');
    expect(assetNameFor('v0.66.0', 'linux', 'x64')).toBe('melange_0.66.0_linux_amd64.tar.gz');
    expect(() => melangeCacheKey('v0.66.0', 'darwin', 'arm64')).toThrow('not supported');
  });

  it('verifies and extracts the downloaded archive, then reuses exact-version cache', async () => {
    const root = tempRoot();
    roots.push(root);
    const firstClient = client();
    const download = downloads();
    const first = new MelangeInstaller({
      client: firstClient.client as any,
      logger,
      requestedVersion: 'latest',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download,
      extract: extract(),
    });

    const firstBinary = await first.getBinary();
    expect(fs.existsSync(firstBinary)).toBe(true);
    expect(download).toHaveBeenCalledTimes(2);

    const secondClient = client();
    const secondDownload = downloads();
    const second = new MelangeInstaller({
      client: secondClient.client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download: secondDownload,
      extract: extract(),
    });

    await expect(second.getBinary()).resolves.toBe(firstBinary);
    expect(secondClient.getReleaseByTag).not.toHaveBeenCalled();
    expect(secondDownload).not.toHaveBeenCalled();
  });

  it('resolves latest metadata but downloads nothing when the version is unchanged', async () => {
    const root = tempRoot();
    roots.push(root);
    const first = new MelangeInstaller({
      client: client().client as any,
      logger,
      requestedVersion: 'latest',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download: downloads(),
      extract: extract(),
    });
    await first.getBinary();

    const latestClient = client();
    const download = downloads();
    const second = new MelangeInstaller({
      client: latestClient.client as any,
      logger,
      requestedVersion: 'latest',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download,
      extract: extract(),
    });
    await second.getBinary();

    expect(latestClient.getLatestRelease).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
  });

  it('discards a corrupt cached binary and reinstalls the same version', async () => {
    const root = tempRoot();
    roots.push(root);
    const first = new MelangeInstaller({
      client: client().client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download: downloads(),
      extract: extract(),
    });
    const binary = await first.getBinary();
    fs.writeFileSync(binary, 'corrupted');

    const secondClient = client();
    const secondDownload = downloads();
    const second = new MelangeInstaller({
      client: secondClient.client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download: secondDownload,
      extract: extract(),
    });

    await second.getBinary();
    expect(secondDownload).toHaveBeenCalledTimes(2);
    expect(secondClient.getReleaseByTag).toHaveBeenCalledOnce();
  });

  it('does not reuse a cache entry when caching is disabled', async () => {
    const root = tempRoot();
    roots.push(root);
    const first = new MelangeInstaller({
      client: client().client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root, false),
      download: downloads(),
      extract: extract(),
    });
    await first.getBinary();

    const secondDownload = downloads();
    const second = new MelangeInstaller({
      client: client().client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root, false),
      download: secondDownload,
      extract: extract(),
    });
    await second.getBinary();
    expect(secondDownload).toHaveBeenCalledTimes(2);
  });

  it('rejects checksum mismatches without caching a binary', async () => {
    const root = tempRoot();
    roots.push(root);
    const badDownload = vi.fn(async (url: string, destination: string) => {
      fs.writeFileSync(
        destination,
        url.endsWith('checksums.txt') ? `${'0'.repeat(64)}  melange_0.66.0_linux_amd64.tar.gz\n` : 'archive',
      );
      return destination;
    });

    const installer = new MelangeInstaller({
      client: client().client as any,
      logger,
      requestedVersion: 'v0.66.0',
      platform: 'linux',
      arch: 'x64',
      cache: cache(root),
      download: badDownload,
      extract: extract(),
    });

    await expect(installer.getBinary()).rejects.toThrow('Checksum mismatch');
    expect(fs.existsSync(cache(root).installDir(melangeCacheKey('v0.66.0', 'linux', 'x64')))).toBe(false);
  });

  it('parses checksum files', () => {
    expect(
      parseChecksumFile(
        `${'a'.repeat(64)}  ./melange_0.66.0_linux_amd64.tar.gz\n`,
        'melange_0.66.0_linux_amd64.tar.gz',
      ),
    ).toBe('a'.repeat(64));
  });
});
