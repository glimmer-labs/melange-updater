import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderSnapshotStore,
  SnapshotCacheService,
  providerResourceKey,
  providerResourcePrefix,
} from '../src/providers/providerSnapshotStore';
import {
  GITHUB_ACCEPT,
  GITHUB_API_VERSION,
  PROVIDER_CACHE_SCHEMA,
  ProviderResourceDescriptor,
  ProviderSnapshot,
} from '../src/providers/providerTypes';
import { createLogger } from '../src/core/logger';

const logger = createLogger('test');
const roots: string[] = [];

function root(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-snapshot-test-'));
  roots.push(dir);
  return dir;
}

function descriptor(): ProviderResourceDescriptor {
  return {
    schemaVersion: PROVIDER_CACHE_SCHEMA,
    baseUrl: 'https://api.github.com',
    endpoint: 'tags',
    owner: 'owner',
    repo: 'repo',
    perPage: 100,
    apiVersion: GITHUB_API_VERSION,
    accept: GITHUB_ACCEPT,
  };
}

function snapshot(): ProviderSnapshot {
  const resource = descriptor();
  return {
    ...resource,
    resourceKey: providerResourceKey(resource),
    visibility: 'public',
    fetchedAt: '2026-12-01T00:00:00.000Z',
    pages: [
      {
        url: 'https://api.github.com/repos/owner/repo/tags?per_page=100',
        etag: '"one"',
        data: [{ name: 'v1' }],
      },
    ],
  };
}

function memoryService(): SnapshotCacheService & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    isAvailable: () => true,
    restore: async (paths, _key, restoreKeys) => {
      const prefix = restoreKeys?.[0] || _key;
      const matches = [...entries.keys()].filter((key) => key.startsWith(prefix));
      const selected = matches[matches.length - 1];
      if (!selected) return undefined;
      fs.mkdirSync(paths[0], { recursive: true });
      fs.writeFileSync(path.join(paths[0], 'snapshot.json'), entries.get(selected) as string);
      return selected;
    },
    save: async (paths, key) => {
      entries.set(key, fs.readFileSync(path.join(paths[0], 'snapshot.json'), 'utf8'));
      return entries.size;
    },
  };
}

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ProviderSnapshotStore', () => {
  it('saves and restores a validated snapshot', async () => {
    const service = memoryService();
    const store = new ProviderSnapshotStore({
      enabled: true,
      root: root(),
      logger,
      service,
      snapshotId: () => 'one',
    });
    const value = snapshot();

    await expect(store.save(descriptor(), value)).resolves.toBe(true);
    await expect(store.restore(descriptor())).resolves.toMatchObject({
      visibility: 'public',
      pages: [{ data: [{ name: 'v1' }] }],
    });
  });

  it('creates a new immutable key for each changed snapshot', async () => {
    const service = memoryService();
    const ids = ['one', 'two'];
    const store = new ProviderSnapshotStore({
      enabled: true,
      root: root(),
      logger,
      service,
      snapshotId: () => ids.shift() as string,
    });
    const value = snapshot();

    await store.save(descriptor(), value);
    value.fetchedAt = '2026-12-01T01:00:00.000Z';
    await store.save(descriptor(), value);

    expect([...service.entries.keys()]).toHaveLength(2);
    expect([...service.entries.keys()][0]).toMatch(new RegExp(`^${providerResourcePrefix(descriptor())}`));
  });

  it('rejects corrupt, wrong-resource, or private snapshots', async () => {
    const service = memoryService();
    const prefix = providerResourcePrefix(descriptor());
    service.entries.set(`${prefix}bad`, '{"schemaVersion":1}');
    const onFailure = vi.fn();
    const store = new ProviderSnapshotStore({
      enabled: true,
      root: root(),
      logger,
      service,
      onFailure,
    });

    await expect(store.restore(descriptor())).resolves.toBeNull();
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('rejects snapshots marked as non-public', async () => {
    const service = memoryService();
    const prefix = providerResourcePrefix(descriptor());
    const value = { ...snapshot(), visibility: 'private' };
    service.entries.set(`${prefix}private`, JSON.stringify(value));
    const onFailure = vi.fn();
    const store = new ProviderSnapshotStore({
      enabled: true,
      root: root(),
      logger,
      service,
      onFailure,
    });

    await expect(store.restore(descriptor())).resolves.toBeNull();
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('treats cache service failures as nonfatal', async () => {
    const store = new ProviderSnapshotStore({
      enabled: true,
      root: root(),
      logger,
      service: {
        isAvailable: () => true,
        restore: async () => {
          throw new Error('service down');
        },
        save: async () => {
          throw new Error('service down');
        },
      },
    });
    const value = snapshot();

    await expect(store.restore(descriptor())).resolves.toBeNull();
    await expect(store.save(descriptor(), value)).resolves.toBe(false);
  });

  it('does nothing when disabled', async () => {
    const service = memoryService();
    const store = new ProviderSnapshotStore({
      enabled: false,
      root: root(),
      logger,
      service,
    });
    const value = snapshot();

    await expect(store.restore(descriptor())).resolves.toBeNull();
    await expect(store.save(descriptor(), value)).resolves.toBe(false);
    expect(service.entries.size).toBe(0);
  });
});
