import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import semver from 'semver';
import { downloadToFile, extractTarArchive } from '../core/download';
import { Logger } from '../core/logger';
import { MelangeCache, defaultMelangeCacheRoot } from './melangeCache';

const RELEASE_OWNER = 'chainguard-dev';
const RELEASE_REPO = 'melange';
const CACHE_SCHEMA = 'v1';
const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 1024 * 1024;

export interface MelangeAsset {
  name: string;
  browser_download_url: string;
}

export interface MelangeRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: MelangeAsset[];
}

export interface MelangeReleaseClient {
  rest: {
    repos: {
      getLatestRelease(params: { owner: string; repo: string }): Promise<{ data: MelangeRelease }>;
      getReleaseByTag(params: { owner: string; repo: string; tag: string }): Promise<{ data: MelangeRelease }>;
    };
  };
}

interface InstallMetadata {
  schema: number;
  cacheKey: string;
  version: string;
  platform: string;
  arch: string;
  assetName: string;
  archiveSha256: string;
  binarySha256: string;
}

export interface MelangeInstallerOptions {
  client: MelangeReleaseClient;
  logger: Logger;
  requestedVersion?: string;
  cacheEnabled?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  cache?: MelangeCache;
  download?: (url: string, destination: string, maxBytes: number) => Promise<string>;
  extract?: (archive: string, destination: string) => Promise<string>;
}

export function normalizeMelangeVersion(value: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed) throw new Error('melange_version cannot be empty.');
  if (trimmed.toLowerCase() === 'latest') return 'latest';

  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(trimmed);
  if (!match || !semver.valid(match[1])) {
    throw new Error(`Invalid melange_version "${value}". Expected latest or a release tag such as v0.66.0.`);
  }
  return `v${match[1]}`;
}

export function melangePlatform(platform: NodeJS.Platform, arch: string): { os: string; arch: string } {
  if (platform !== 'linux') {
    throw new Error(`Melange is not supported on ${platform}. This action currently supports Linux.`);
  }
  if (arch === 'x64') return { os: 'linux', arch: 'amd64' };
  if (arch === 'arm64') return { os: 'linux', arch: 'arm64' };
  throw new Error(`Melange is not supported on Linux/${arch}. Supported architectures: x64, arm64.`);
}

export function melangeCacheKey(version: string, platform: NodeJS.Platform, arch: string): string {
  const target = melangePlatform(platform, arch);
  return `melange-updater-${CACHE_SCHEMA}-melange-${version}-${target.os}-${target.arch}`;
}

export function assetNameFor(version: string, platform: NodeJS.Platform, arch: string): string {
  const target = melangePlatform(platform, arch);
  return `melange_${version.replace(/^v/, '')}_${target.os}_${target.arch}.tar.gz`;
}

export function parseChecksumFile(content: string, assetName: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    if (path.basename(match[2].trim()) === assetName) return match[1].toLowerCase();
  }
  throw new Error(`No SHA-256 checksum found for ${assetName}.`);
}

export function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function findFile(root: string, name: string): string | null {
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isFile() && entry.name === name) return full;
      if (entry.isDirectory()) pending.push(full);
    }
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class MelangeInstaller {
  private readonly client: MelangeReleaseClient;
  private readonly logger: Logger;
  private readonly requestedVersion: string;
  private readonly cacheEnabled: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly cache: MelangeCache;
  private readonly download: (url: string, destination: string, maxBytes: number) => Promise<string>;
  private readonly extract: (archive: string, destination: string) => Promise<string>;
  private binaryPromise: Promise<string> | null = null;

  constructor(options: MelangeInstallerOptions) {
    this.client = options.client;
    this.logger = options.logger;
    this.requestedVersion = normalizeMelangeVersion(options.requestedVersion || 'latest');
    this.cacheEnabled = options.cacheEnabled !== false;
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    if (options.cache) {
      this.cache = options.cache;
    } else {
      const root = this.cacheEnabled
        ? options.env
          ? defaultMelangeCacheRoot(options.env)
          : path.join(os.tmpdir(), 'melange-updater-cache')
        : fs.mkdtempSync(path.join(os.tmpdir(), 'melange-updater-install-'));
      this.cache = new MelangeCache({
        enabled: this.cacheEnabled,
        root,
        logger: this.logger,
      });
    }
    this.download = options.download || downloadToFile;
    this.extract = options.extract || extractTarArchive;
  }

  getBinary(): Promise<string> {
    if (!this.binaryPromise) {
      this.binaryPromise = this.install().catch((error) => {
        this.binaryPromise = null;
        throw error;
      });
    }
    return this.binaryPromise;
  }

  private async install(): Promise<string> {
    // Validate the platform before making any network request.
    melangePlatform(this.platform, this.arch);

    if (this.requestedVersion !== 'latest') {
      const key = melangeCacheKey(this.requestedVersion, this.platform, this.arch);
      const cached = await this.restoreVerified(key, this.requestedVersion);
      if (cached) return cached;
    }

    const release = await this.resolveRelease();
    const version = normalizeMelangeVersion(release.tag_name);
    if (version === 'latest') throw new Error('GitHub returned an invalid Melange release tag.');
    if (this.requestedVersion !== 'latest' && version !== this.requestedVersion) {
      throw new Error(`Requested Melange ${this.requestedVersion}, but GitHub returned ${release.tag_name}.`);
    }

    const key = melangeCacheKey(version, this.platform, this.arch);
    const cached = await this.restoreVerified(key, version);
    if (cached) return cached;

    this.logger.info(`Downloading Melange ${version} for ${this.platform}/${this.arch}.`);
    return this.downloadAndInstall(release, version, key);
  }

  private async resolveRelease(): Promise<MelangeRelease> {
    if (this.requestedVersion === 'latest') {
      const { data } = await this.client.rest.repos.getLatestRelease({
        owner: RELEASE_OWNER,
        repo: RELEASE_REPO,
      });
      return data;
    }

    const { data } = await this.client.rest.repos.getReleaseByTag({
      owner: RELEASE_OWNER,
      repo: RELEASE_REPO,
      tag: this.requestedVersion,
    });
    return data;
  }

  private async restoreVerified(cacheKey: string, version: string): Promise<string | null> {
    const dir = await this.cache.restore(cacheKey);
    if (!dir) return null;

    const binary = path.join(dir, 'melange');
    const metadataPath = path.join(dir, 'metadata.json');
    try {
      if (!fs.existsSync(binary) || !fs.existsSync(metadataPath)) {
        throw new Error('cached binary or metadata is missing');
      }
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as InstallMetadata;
      if (
        metadata.schema !== 1 ||
        metadata.cacheKey !== cacheKey ||
        metadata.version !== version ||
        metadata.platform !== this.platform ||
        metadata.arch !== this.arch
      ) {
        throw new Error('cached metadata does not match the requested version');
      }
      if (sha256File(binary) !== metadata.binarySha256) {
        throw new Error('cached binary checksum does not match');
      }
      fs.accessSync(binary, fs.constants.X_OK);
      this.logger.info(`Using cached Melange ${version}.`);
      return binary;
    } catch (error) {
      this.logger.warn(`Discarding invalid Melange cache entry ${cacheKey}: ${errorMessage(error)}`);
      this.cache.discard(dir);
      return null;
    }
  }

  private async downloadAndInstall(release: MelangeRelease, version: string, cacheKey: string): Promise<string> {
    const assetName = assetNameFor(version, this.platform, this.arch);
    const asset = release.assets.find((candidate) => candidate.name === assetName);
    if (!asset) {
      throw new Error(`Melange release ${version} does not contain ${assetName}.`);
    }
    const checksumsAsset = release.assets.find((candidate) => candidate.name === 'checksums.txt');
    if (!checksumsAsset) {
      throw new Error(`Melange release ${version} does not contain checksums.txt.`);
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-updater-download-'));
    const installDir = this.cache.installDir(cacheKey);

    try {
      const archivePath = path.join(tempDir, assetName);
      const checksumsPath = path.join(tempDir, 'checksums.txt');
      await this.download(asset.browser_download_url, archivePath, MAX_ARCHIVE_BYTES);
      await this.download(checksumsAsset.browser_download_url, checksumsPath, MAX_CHECKSUM_BYTES);

      const archiveSize = fs.statSync(archivePath).size;
      const checksumsSize = fs.statSync(checksumsPath).size;
      if (archiveSize > MAX_ARCHIVE_BYTES || checksumsSize > MAX_CHECKSUM_BYTES) {
        throw new Error('Downloaded Melange release asset exceeds the allowed size.');
      }

      const expected = parseChecksumFile(fs.readFileSync(checksumsPath, 'utf8'), assetName);
      const actual = sha256File(archivePath);
      if (actual !== expected) {
        throw new Error(`Checksum mismatch for ${assetName}: expected ${expected}, got ${actual}.`);
      }

      const extractedDir = await this.extract(archivePath, path.join(tempDir, 'extracted'));
      const extractedBinary = findFile(extractedDir, 'melange');
      if (!extractedBinary) {
        throw new Error(`The ${assetName} archive does not contain a melange executable.`);
      }

      fs.rmSync(installDir, { recursive: true, force: true });
      fs.mkdirSync(installDir, { recursive: true });
      const binaryPath = path.join(installDir, 'melange');
      fs.copyFileSync(extractedBinary, binaryPath);
      fs.chmodSync(binaryPath, 0o755);

      const metadata: InstallMetadata = {
        schema: 1,
        cacheKey,
        version,
        platform: this.platform,
        arch: this.arch,
        assetName,
        archiveSha256: actual,
        binarySha256: sha256File(binaryPath),
      };
      const metadataPath = path.join(installDir, 'metadata.json');
      fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');

      await this.cache.save(cacheKey, installDir);
      this.logger.info(`Installed and verified Melange ${version}.`);
      return binaryPath;
    } catch (error) {
      this.cache.discard(installDir);
      throw error;
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}
