import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MelangeCache } from '../src/integrations/melangeCache';
import { createLogger } from '../src/core/logger';

const logger = createLogger('test');
const roots: string[] = [];

function root(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-cache-test-'));
  roots.push(dir);
  return dir;
}

function service(overrides: Record<string, unknown> = {}) {
  return {
    isAvailable: vi.fn().mockReturnValue(true),
    restore: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(1),
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('MelangeCache', () => {
  it('restores an exact cache hit', async () => {
    const cacheRoot = root();
    const cacheService = service({
      restore: vi.fn(async (_paths: string[], key: string) => {
        const dir = path.join(cacheRoot, key);
        fs.mkdirSync(dir, { recursive: true });
        return key;
      }),
    });
    const cache = new MelangeCache({
      enabled: true,
      root: cacheRoot,
      logger,
      service: cacheService as any,
    });

    await expect(cache.restore('key')).resolves.toBe(path.join(cacheRoot, 'key'));
    expect(cacheService.restore).toHaveBeenCalledWith([path.join(cacheRoot, 'key')], 'key');
  });

  it('rejects prefix-only cache hits to avoid running a different version', async () => {
    const cacheRoot = root();
    const dir = path.join(cacheRoot, 'key');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'binary'), 'wrong');

    const cache = new MelangeCache({
      enabled: true,
      root: cacheRoot,
      logger,
      service: service({
        restore: vi.fn(async () => 'key-with-extra-suffix'),
      }) as any,
    });

    await expect(cache.restore('key')).resolves.toBeNull();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('treats cache service failures as nonfatal', async () => {
    const cache = new MelangeCache({
      enabled: true,
      root: root(),
      logger,
      service: service({
        restore: async () => {
          throw new Error('service down');
        },
        save: async () => {
          throw new Error('service down');
        },
      }) as any,
    });

    await expect(cache.restore('key')).resolves.toBeNull();
    await expect(cache.save('key', root())).resolves.toBeUndefined();
  });

  it('does not call the cache service when disabled', async () => {
    const cacheService = service();
    const cache = new MelangeCache({
      enabled: false,
      root: root(),
      logger,
      service: cacheService as any,
    });

    await expect(cache.restore('key')).resolves.toBeNull();
    await cache.save('key', root());
    expect(cacheService.restore).not.toHaveBeenCalled();
    expect(cacheService.save).not.toHaveBeenCalled();
  });
});
