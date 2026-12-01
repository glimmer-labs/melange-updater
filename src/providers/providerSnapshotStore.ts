import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import * as actionsCache from '@actions/cache';
import { Logger } from '../core/logger';
import {
  PROVIDER_CACHE_MAX_BYTES,
  PROVIDER_CACHE_MAX_PAGES,
  PROVIDER_CACHE_SCHEMA,
  ProviderResourceDescriptor,
  ProviderSnapshot,
} from './providerTypes';

const SNAPSHOT_FILE = 'snapshot.json';

export interface SnapshotCacheService {
  isAvailable(): boolean;
  restore(paths: string[], key: string, restoreKeys?: string[]): Promise<string | undefined>;
  save(paths: string[], key: string): Promise<number>;
}

const defaultCacheService: SnapshotCacheService = {
  isAvailable: () => actionsCache.isFeatureAvailable(),
  restore: (paths, key, restoreKeys) => actionsCache.restoreCache(paths, key, restoreKeys),
  save: (paths, key) => actionsCache.saveCache(paths, key),
};

export interface SnapshotStoreLike {
  readonly enabled: boolean;
  restore(descriptor: ProviderResourceDescriptor): Promise<ProviderSnapshot | null>;
  save(descriptor: ProviderResourceDescriptor, snapshot: ProviderSnapshot): Promise<boolean>;
}

export interface ProviderSnapshotStoreOptions {
  enabled: boolean;
  root?: string;
  env?: NodeJS.ProcessEnv;
  logger: Logger;
  service?: SnapshotCacheService;
  onFailure?: () => void;
  snapshotId?: () => string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function canonicalDescriptor(descriptor: ProviderResourceDescriptor): string {
  return JSON.stringify({
    schemaVersion: descriptor.schemaVersion,
    baseUrl: descriptor.baseUrl,
    endpoint: descriptor.endpoint,
    owner: descriptor.owner,
    repo: descriptor.repo,
    perPage: descriptor.perPage,
    apiVersion: descriptor.apiVersion,
    accept: descriptor.accept,
  });
}

export function providerResourceKey(descriptor: ProviderResourceDescriptor): string {
  return sha256(canonicalDescriptor(descriptor));
}

export function providerResourcePrefix(descriptor: ProviderResourceDescriptor): string {
  return `provider-cache-v${PROVIDER_CACHE_SCHEMA}-${providerResourceKey(descriptor)}-`;
}

export function defaultProviderCacheRoot(env: NodeJS.ProcessEnv, cacheAvailable: boolean): string {
  if (env.RUNNER_TEMP && cacheAvailable) {
    return path.join(env.RUNNER_TEMP, 'provider-cache');
  }
  const base = env.XDG_CACHE_HOME || path.join(env.HOME || process.cwd(), '.cache');
  return path.join(base, 'melange-updater', 'providers');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameUrlOrigin(url: string, baseUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch (_) {
    return false;
  }
}

export function validateProviderSnapshot(value: unknown, descriptor: ProviderResourceDescriptor): ProviderSnapshot {
  if (!value || typeof value !== 'object') throw new Error('snapshot is not an object');
  const snapshot = value as Partial<ProviderSnapshot>;
  if (snapshot.schemaVersion !== PROVIDER_CACHE_SCHEMA) throw new Error('snapshot schema mismatch');
  if (snapshot.resourceKey !== providerResourceKey(descriptor)) {
    throw new Error('snapshot resource key mismatch');
  }
  if (snapshot.visibility !== 'public') throw new Error('snapshot is not marked public');
  if (snapshot.baseUrl !== descriptor.baseUrl) throw new Error('snapshot base URL mismatch');
  if (snapshot.endpoint !== descriptor.endpoint) throw new Error('snapshot endpoint mismatch');
  if (snapshot.owner !== descriptor.owner || snapshot.repo !== descriptor.repo) {
    throw new Error('snapshot repository mismatch');
  }
  if (snapshot.perPage !== descriptor.perPage) throw new Error('snapshot page size mismatch');
  if (snapshot.apiVersion !== descriptor.apiVersion) throw new Error('snapshot API version mismatch');
  if (snapshot.accept !== descriptor.accept) throw new Error('snapshot Accept header mismatch');
  if (typeof snapshot.fetchedAt !== 'string' || Number.isNaN(Date.parse(snapshot.fetchedAt))) {
    throw new Error('snapshot timestamp is invalid');
  }
  if (!Array.isArray(snapshot.pages) || snapshot.pages.length === 0) {
    throw new Error('snapshot has no pages');
  }
  if (snapshot.pages.length > PROVIDER_CACHE_MAX_PAGES) {
    throw new Error('snapshot has too many pages');
  }

  for (const page of snapshot.pages) {
    if (!page || typeof page !== 'object') throw new Error('snapshot page is invalid');
    if (typeof page.url !== 'string' || !sameUrlOrigin(page.url, descriptor.baseUrl)) {
      throw new Error('snapshot page URL is invalid');
    }
    if (page.nextUrl !== undefined) {
      if (typeof page.nextUrl !== 'string' || !sameUrlOrigin(page.nextUrl, descriptor.baseUrl)) {
        throw new Error('snapshot next-page URL is invalid');
      }
    }
    if (page.etag !== undefined && typeof page.etag !== 'string') {
      throw new Error('snapshot ETag is invalid');
    }
    if (page.lastModified !== undefined && typeof page.lastModified !== 'string') {
      throw new Error('snapshot Last-Modified value is invalid');
    }
    if (!Array.isArray(page.data)) throw new Error('snapshot page data is invalid');
  }

  return snapshot as ProviderSnapshot;
}

export class ProviderSnapshotStore implements SnapshotStoreLike {
  readonly enabled: boolean;
  private readonly root: string;
  private readonly service: SnapshotCacheService;
  private readonly logger: Logger;
  private readonly onFailure: () => void;
  private readonly snapshotId: () => string;

  constructor(options: ProviderSnapshotStoreOptions) {
    this.enabled = options.enabled;
    this.service = options.service || defaultCacheService;
    this.logger = options.logger;
    this.onFailure = options.onFailure || (() => undefined);
    const cacheAvailable = this.safeAvailable();
    this.root = options.root || defaultProviderCacheRoot(options.env || process.env, cacheAvailable);
    const runId = (options.env || process.env).GITHUB_RUN_ID || String(Date.now());
    this.snapshotId = options.snapshotId || (() => `${runId}-${crypto.randomUUID()}`);
  }

  async restore(descriptor: ProviderResourceDescriptor): Promise<ProviderSnapshot | null> {
    if (!this.enabled) return null;
    const dir = this.resourceDir(descriptor);
    const prefix = providerResourcePrefix(descriptor);

    try {
      if (this.service.isAvailable()) {
        fs.rmSync(dir, { recursive: true, force: true });
        const key = await this.service.restore([dir], prefix, [prefix]);
        if (!key || !key.startsWith(prefix)) {
          return null;
        }
      }

      const file = path.join(dir, SNAPSHOT_FILE);
      if (!fs.existsSync(file)) return null;
      if (fs.statSync(file).size > PROVIDER_CACHE_MAX_BYTES) {
        throw new Error('snapshot exceeds the size limit');
      }
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return validateProviderSnapshot(parsed, descriptor);
    } catch (error) {
      this.failure(`Provider cache restore failed: ${errorMessage(error)}`);
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
  }

  async save(descriptor: ProviderResourceDescriptor, snapshot: ProviderSnapshot): Promise<boolean> {
    if (!this.enabled) return false;
    const dir = this.resourceDir(descriptor);
    const serialized = `${JSON.stringify(snapshot)}\n`;

    try {
      if (Buffer.byteLength(serialized, 'utf8') > PROVIDER_CACHE_MAX_BYTES) {
        throw new Error('snapshot exceeds the size limit');
      }
      validateProviderSnapshot(snapshot, descriptor);

      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, SNAPSHOT_FILE);
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, file);

      if (this.service.isAvailable()) {
        const key = `${providerResourcePrefix(descriptor)}${this.snapshotId()}`;
        await this.service.save([dir], key);
      }
      return true;
    } catch (error) {
      this.failure(`Provider cache save failed: ${errorMessage(error)}`);
      return false;
    }
  }

  private resourceDir(descriptor: ProviderResourceDescriptor): string {
    return path.join(this.root, providerResourceKey(descriptor));
  }

  private safeAvailable(): boolean {
    try {
      return this.service.isAvailable();
    } catch (_) {
      return false;
    }
  }

  private failure(message: string): void {
    this.onFailure();
    this.logger.warn(`${message}; continuing without the restored snapshot.`);
  }
}
