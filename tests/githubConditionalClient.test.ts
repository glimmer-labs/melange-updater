import http from 'http';
import { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Octokit } from '@octokit/rest';
import {
  GithubResourceProvider,
  ProviderServices,
  createProviderServices,
  githubResourceDescriptor,
  parseNextLink,
} from '../src/providers/githubConditionalClient';
import { getGithubReleaseVersions } from '../src/providers/githubReleases';
import { ProviderSnapshot, ProviderResourceDescriptor } from '../src/providers/providerTypes';
import { RequestMemoizer } from '../src/providers/requestMemoizer';
import { SnapshotStoreLike, providerResourceKey } from '../src/providers/providerSnapshotStore';
import { createLogger } from '../src/core/logger';

const logger = createLogger('test');
const servers: http.Server[] = [];

interface PageState {
  data: unknown[];
  etag: string;
  next?: number;
}

interface TestState {
  privateRepo: boolean;
  pages: Map<number, PageState>;
  requests: Array<{ url: string; ifNoneMatch?: string; authorization?: string }>;
  rateLimitOnce: boolean;
  fail: boolean;
}

function state(): TestState {
  return {
    privateRepo: false,
    pages: new Map([
      [1, { data: [{ name: 'v1.0.0' }, { name: 'v2.0.0' }], etag: '"page-1"', next: 2 }],
      [2, { data: [{ name: 'v3.0.0' }], etag: '"page-2"' }],
    ]),
    requests: [],
    rateLimitOnce: false,
    fail: false,
  };
}

async function serve(testState: TestState): Promise<{ octo: Octokit; baseUrl: string }> {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    testState.requests.push({
      url: url.pathname + url.search,
      ifNoneMatch: request.headers['if-none-match'] as string | undefined,
      authorization: request.headers.authorization,
    });

    if (url.pathname === '/repos/owner/repo') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          private: testState.privateRepo,
          visibility: testState.privateRepo ? 'private' : 'public',
        }),
      );
      return;
    }

    if (url.pathname === '/repos/owner/repo/tags') {
      if (testState.rateLimitOnce) {
        testState.rateLimitOnce = false;
        response.writeHead(429, { 'retry-after': '0' });
        response.end();
        return;
      }
      if (testState.fail) {
        response.writeHead(500);
        response.end('failure');
        return;
      }

      const pageNumber = Number(url.searchParams.get('page') || '1');
      if (pageNumber === 99) {
        response.writeHead(404);
        response.end('stale page');
        return;
      }
      const page = testState.pages.get(pageNumber);
      if (!page) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('[]');
        return;
      }
      if (request.headers['if-none-match'] === page.etag) {
        response.writeHead(304, { etag: page.etag });
        response.end();
        return;
      }

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        etag: page.etag,
      };
      if (page.next) {
        const next = new URL(request.url || '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
        next.searchParams.set('page', String(page.next));
        headers.link = `<${next}>; rel="next"`;
      }
      response.writeHead(200, headers);
      response.end(JSON.stringify(page.data));
      return;
    }

    response.writeHead(404);
    response.end('not found');
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { octo: new Octokit({ baseUrl, auth: 'token' }), baseUrl };
}

class MemoryStore implements SnapshotStoreLike {
  readonly enabled = true;
  snapshot: ProviderSnapshot | null = null;
  saves = 0;
  restores = 0;

  async restore(): Promise<ProviderSnapshot | null> {
    this.restores += 1;
    return this.snapshot;
  }

  async save(_descriptor: ProviderResourceDescriptor, snapshot: ProviderSnapshot): Promise<boolean> {
    this.saves += 1;
    this.snapshot = snapshot;
    return true;
  }
}

function provider(
  octo: Octokit,
  baseUrl: string,
  store: MemoryStore,
  overrides: Record<string, unknown> = {},
): GithubResourceProvider {
  return new GithubResourceProvider({
    client: octo,
    logger,
    store,
    cacheEnabled: true,
    baseUrl,
    maxAttempts: 2,
    jitterRatio: 0,
    sleepImpl: async () => undefined,
    ...overrides,
  });
}

function servicesFor(providerValue: GithubResourceProvider): ProviderServices {
  return {
    memoizer: new RequestMemoizer(),
    github: providerValue,
    getMetrics: () => providerValue.getMetrics(),
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('GitHub conditional provider', () => {
  it('parses the next pagination link without following other relations', () => {
    expect(
      parseNextLink(
        '<https://api.github.com/repos/o/r/tags?page=2>; rel="next", <https://api.github.com/repos/o/r/tags?page=9>; rel="last"',
      ),
    ).toBe('https://api.github.com/repos/o/r/tags?page=2');
    expect(parseNextLink('<https://api.github.com/repos/o/r/tags?page=9>; rel="last"')).toBeUndefined();
  });

  it('downloads pages once, then revalidates both pages with ETags', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();

    const first = provider(octo, baseUrl, store);
    await expect(first.getRawTags('owner', 'repo')).resolves.toEqual([
      { name: 'v1.0.0' },
      { name: 'v2.0.0' },
      { name: 'v3.0.0' },
    ]);
    expect(first.getMetrics()).toMatchObject({ downloadedPages: 2, savedSnapshots: 1 });

    const second = provider(octo, baseUrl, store);
    await expect(second.getRawTags('owner', 'repo')).resolves.toHaveLength(3);
    expect(second.getMetrics()).toMatchObject({
      restoredSnapshots: 1,
      conditionalRequests: 2,
      notModifiedResponses: 2,
      downloadedPages: 0,
      savedSnapshots: 0,
    });
    expect(store.saves).toBe(1);
    expect(testState.requests.every((request) => request.authorization)).toBe(true);
  });

  it('detects a change on page 2 while page 1 remains unchanged', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();

    await provider(octo, baseUrl, store).getRawTags('owner', 'repo');
    testState.pages.set(2, {
      data: [{ name: 'v3.1.0' }],
      etag: '"page-2-changed"',
    });

    const second = provider(octo, baseUrl, store);
    await expect(second.getRawTags('owner', 'repo')).resolves.toEqual([
      { name: 'v1.0.0' },
      { name: 'v2.0.0' },
      { name: 'v3.1.0' },
    ]);
    expect(second.getMetrics()).toMatchObject({
      notModifiedResponses: 1,
      downloadedPages: 1,
      savedSnapshots: 1,
    });
    expect(store.snapshot?.pages[1].data).toEqual([{ name: 'v3.1.0' }]);
  });

  it('discovers a newly appended page', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();

    await provider(octo, baseUrl, store).getRawTags('owner', 'repo');
    testState.pages.set(2, {
      data: [{ name: 'v3.0.0' }],
      etag: '"page-2-appended"',
      next: 3,
    });
    testState.pages.set(3, { data: [{ name: 'v4.0.0' }], etag: '"page-3"' });

    const second = provider(octo, baseUrl, store);
    await expect(second.getRawTags('owner', 'repo')).resolves.toHaveLength(4);
    expect(store.snapshot?.pages.map((page) => page.url)).toHaveLength(3);
    expect(second.getMetrics()).toMatchObject({ downloadedPages: 2, savedSnapshots: 1 });
  });

  it('discards cached trailing pages when pagination shrinks', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();
    await provider(octo, baseUrl, store).getRawTags('owner', 'repo');

    testState.requests = [];
    testState.pages.set(1, {
      data: [{ name: 'v1.0.0' }],
      etag: '"page-1-shrunk"',
    });

    const second = provider(octo, baseUrl, store);
    await expect(second.getRawTags('owner', 'repo')).resolves.toEqual([{ name: 'v1.0.0' }]);
    expect(store.snapshot?.pages).toHaveLength(1);
    expect(testState.requests.filter((request) => request.url.includes('page=2'))).toHaveLength(0);
  });

  it('restarts pagination once when a cached later-page URL is stale', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const descriptor = githubResourceDescriptor('owner', 'repo', 'tags', baseUrl);
    const firstUrl = `${baseUrl}/repos/owner/repo/tags?per_page=100`;
    const store = new MemoryStore();
    store.snapshot = {
      ...descriptor,
      resourceKey: providerResourceKey(descriptor),
      visibility: 'public',
      fetchedAt: '2026-12-01T00:00:00.000Z',
      pages: [
        {
          url: firstUrl,
          nextUrl: `${baseUrl}/repos/owner/repo/tags?per_page=100&page=99`,
          etag: '"page-1"',
          data: [{ name: 'v1.0.0' }, { name: 'v2.0.0' }],
        },
      ],
    };

    const github = provider(octo, baseUrl, store);
    await expect(github.getRawTags('owner', 'repo')).resolves.toHaveLength(3);
    expect(testState.requests.some((request) => request.url.includes('page=99'))).toBe(true);
    const pageOneRequests = testState.requests.filter((request) => request.url.endsWith('/tags?per_page=100'));
    expect(pageOneRequests).toHaveLength(2);
    expect(pageOneRequests[1].ifNoneMatch).toBeUndefined();
    expect(store.snapshot?.pages).toHaveLength(2);
  });

  it('shares one raw resource across different package filters', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();
    const github = provider(octo, baseUrl, store);
    const services = servicesFor(github);

    await expect(
      getGithubReleaseVersions('owner', 'repo', octo, { useTag: true, tag_filter_prefix: 'v1' }, services),
    ).resolves.toEqual(['v1.0.0']);
    await expect(
      getGithubReleaseVersions('owner', 'repo', octo, { useTag: true, tag_filter_prefix: 'v3' }, services),
    ).resolves.toEqual(['v3.0.0']);

    expect(github.getMetrics().memoizedHits).toBe(1);
    expect(testState.requests.filter((request) => request.url.includes('/tags'))).toHaveLength(2);
  });

  it('skips visibility checks and persistence when provider caching is disabled', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();
    const github = new GithubResourceProvider({
      client: octo,
      logger,
      store,
      cacheEnabled: false,
      baseUrl,
    });

    await expect(github.getRawTags('owner', 'repo')).resolves.toHaveLength(3);
    expect(store.restores).toBe(0);
    expect(store.saves).toBe(0);
    expect(testState.requests.some((request) => request.url === '/repos/owner/repo')).toBe(false);
  });

  it('does not restore or save persistent data for a private repository', async () => {
    const testState = state();
    testState.privateRepo = true;
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();

    await expect(provider(octo, baseUrl, store).getRawTags('owner', 'repo')).resolves.toHaveLength(3);
    expect(store.restores).toBe(0);
    expect(store.saves).toBe(0);
  });

  it('fails instead of returning stale data when revalidation fails', async () => {
    const testState = state();
    const { octo, baseUrl } = await serve(testState);
    const store = new MemoryStore();
    await provider(octo, baseUrl, store).getRawTags('owner', 'repo');

    testState.fail = true;
    const second = provider(octo, baseUrl, store, { maxAttempts: 1 });
    await expect(second.getRawTags('owner', 'repo')).rejects.toThrow();
    expect(store.saves).toBe(1);
  });

  it('retries a rate-limited request and reports the event', async () => {
    const testState = state();
    testState.rateLimitOnce = true;
    const { octo, baseUrl } = await serve(testState);
    const sleepImpl = vi.fn(async () => undefined);
    const github = provider(octo, baseUrl, new MemoryStore(), { sleepImpl });

    await expect(github.getRawTags('owner', 'repo')).resolves.toHaveLength(3);
    expect(github.getMetrics().rateLimitedRequests).toBe(1);
    expect(sleepImpl).toHaveBeenCalledOnce();
  });

  it('deduplicates commit lookups within a run', async () => {
    const getCommit = vi.fn().mockResolvedValue({ data: { sha: 'abc123' } });
    const octo = { rest: { repos: { getCommit } } } as any;
    const services = createProviderServices({
      client: octo,
      logger,
      cacheEnabled: false,
    });

    await expect(services.github.getCommit('owner', 'repo', 'v1')).resolves.toBe('abc123');
    await expect(services.github.getCommit('owner', 'repo', 'v1')).resolves.toBe('abc123');
    expect(getCommit).toHaveBeenCalledOnce();
  });
});
