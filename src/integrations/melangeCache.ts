import fs from 'fs';
import path from 'path';
import * as actionsCache from '@actions/cache';
import { Logger } from '../core/logger';

export interface CacheService {
  isAvailable(): boolean;
  restore(paths: string[], key: string): Promise<string | undefined>;
  save(paths: string[], key: string): Promise<number>;
}

const defaultCacheService: CacheService = {
  isAvailable: () => actionsCache.isFeatureAvailable(),
  restore: (paths, key) => actionsCache.restoreCache(paths, key),
  save: (paths, key) => actionsCache.saveCache(paths, key),
};

export function defaultMelangeCacheRoot(env: NodeJS.ProcessEnv): string {
  if (env.RUNNER_TEMP && actionsCache.isFeatureAvailable()) {
    return path.join(env.RUNNER_TEMP, 'melange-updater-cache');
  }
  const base = env.XDG_CACHE_HOME || path.join(env.HOME || process.cwd(), '.cache');
  return path.join(base, 'melange-updater');
}

export class MelangeCache {
  private readonly enabled: boolean;
  private readonly root: string;
  private readonly service: CacheService;
  private readonly logger: Logger;

  constructor(options: { enabled: boolean; root: string; logger: Logger; service?: CacheService }) {
    this.enabled = options.enabled;
    this.root = options.root;
    this.service = options.service || defaultCacheService;
    this.logger = options.logger;
  }

  installDir(key: string): string {
    const safeKey = key.replace(/[^A-Za-z0-9._-]/g, '-');
    return path.join(this.root, safeKey);
  }

  async restore(key: string): Promise<string | null> {
    if (!this.enabled) return null;
    const dir = this.installDir(key);

    try {
      if (this.service.isAvailable()) {
        const restoredKey = await this.service.restore([dir], key);
        if (restoredKey !== key) {
          if (restoredKey) fs.rmSync(dir, { recursive: true, force: true });
          return null;
        }
      }
      return fs.existsSync(dir) ? dir : null;
    } catch (error) {
      this.logger.warn(`Melange cache restore failed; continuing without cache: ${errorMessage(error)}`);
      return null;
    }
  }

  async save(key: string, dir: string): Promise<void> {
    if (!this.enabled || !this.service.isAvailable() || !fs.existsSync(dir)) return;
    try {
      await this.service.save([dir], key);
      this.logger.info(`Saved Melange ${key} to the Actions cache.`);
    } catch (error) {
      // Concurrent jobs can attempt to save the same immutable key. Treat cache
      // failures as best-effort because the verified installation is still usable.
      this.logger.warn(`Melange cache save failed; continuing without caching: ${errorMessage(error)}`);
    }
  }

  discard(dir: string): void {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      // Best effort.
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
