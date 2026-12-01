import { Octokit } from '@octokit/rest';
import { Logger } from '../core/logger';
import {
  GITHUB_ACCEPT,
  GITHUB_API_VERSION,
  PROVIDER_CACHE_MAX_PAGES,
  PROVIDER_CACHE_SCHEMA,
  ProviderCacheMetrics,
  ProviderPage,
  ProviderResourceDescriptor,
  ProviderSnapshot,
  createProviderCacheMetrics,
} from './providerTypes';
import { ProviderSnapshotStore, SnapshotStoreLike, providerResourceKey } from './providerSnapshotStore';
import { RequestMemoizer } from './requestMemoizer';

interface GithubResponse {
  status: number;
  url?: string;
  headers: Record<string, string | number | undefined>;
  data: unknown;
}

interface RequestErrorLike {
  status?: number;
  message?: string;
  response?: {
    status?: number;
    url?: string;
    headers?: Record<string, string | number | undefined>;
    data?: unknown;
  };
}

interface PageResult {
  notModified: boolean;
  url: string;
  headers: Record<string, string | number | undefined>;
  data?: unknown[];
}

export interface GithubResourceProviderOptions {
  client: Octokit;
  logger: Logger;
  memoizer?: RequestMemoizer;
  store?: SnapshotStoreLike;
  cacheEnabled?: boolean;
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
  metrics?: ProviderCacheMetrics;
  maxPages?: number;
  maxAttempts?: number;
  maxRateLimitWaitMs?: number;
  jitterRatio?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ProviderServices {
  memoizer: RequestMemoizer;
  github: GithubResourceProvider;
  getMetrics(): ProviderCacheMetrics;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function header(headers: Record<string, string | number | undefined> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const value = headers[name.toLowerCase()] ?? headers[name];
  if (value === undefined) return undefined;
  return String(value);
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as RequestErrorLike;
  return candidate.status ?? candidate.response?.status;
}

function headersOf(error: unknown): Record<string, string | number | undefined> {
  if (!error || typeof error !== 'object') return {};
  return (error as RequestErrorLike).response?.headers || {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseNextLink(value: string | undefined): string | undefined {
  if (!value) return undefined;
  for (const part of value.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part.trim());
    if (match) return match[1];
  }
  return undefined;
}

export function githubResourceDescriptor(
  owner: string,
  repo: string,
  endpoint: 'releases' | 'tags',
  baseUrl: string,
): ProviderResourceDescriptor {
  return {
    schemaVersion: PROVIDER_CACHE_SCHEMA,
    baseUrl: normalizeBaseUrl(baseUrl),
    endpoint,
    owner,
    repo,
    perPage: 100,
    apiVersion: GITHUB_API_VERSION,
    accept: GITHUB_ACCEPT,
  };
}

function firstPageUrl(descriptor: ProviderResourceDescriptor): string {
  return `${descriptor.baseUrl}/repos/${encodeURIComponent(descriptor.owner)}/${encodeURIComponent(
    descriptor.repo,
  )}/${descriptor.endpoint}?per_page=${descriptor.perPage}`;
}

function validatePageData(endpoint: 'releases' | 'tags', data: unknown): unknown[] {
  if (!Array.isArray(data)) {
    throw new Error(`GitHub ${endpoint} response is not an array.`);
  }
  for (const item of data) {
    if (!item || typeof item !== 'object') {
      throw new Error(`GitHub ${endpoint} response contains an invalid item.`);
    }
  }
  return data;
}

export class GithubResourceProvider {
  private readonly client: Octokit;
  private readonly logger: Logger;
  private readonly memoizer: RequestMemoizer;
  private readonly store: SnapshotStoreLike;
  private readonly cacheEnabled: boolean;
  private readonly baseUrl: string;
  private readonly metrics: ProviderCacheMetrics;
  private readonly maxPages: number;
  private readonly maxAttempts: number;
  private readonly maxRateLimitWaitMs: number;
  private readonly jitterRatio: number;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: GithubResourceProviderOptions) {
    this.client = options.client;
    this.logger = options.logger;
    this.memoizer = options.memoizer || new RequestMemoizer();
    this.metrics = options.metrics || createProviderCacheMetrics();
    this.cacheEnabled = options.cacheEnabled !== false;
    this.baseUrl = normalizeBaseUrl(options.baseUrl || 'https://api.github.com');
    this.maxPages = options.maxPages || PROVIDER_CACHE_MAX_PAGES;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? 60_000;
    this.jitterRatio = options.jitterRatio ?? 0.2;
    this.sleepImpl = options.sleepImpl || sleep;
    this.now = options.now || Date.now;
    this.store =
      options.store ||
      new ProviderSnapshotStore({
        enabled: this.cacheEnabled,
        env: options.env,
        logger: this.logger,
        onFailure: () => {
          this.metrics.cacheFailures += 1;
        },
      });
  }

  getMetrics(): ProviderCacheMetrics {
    return { ...this.metrics, memoizedHits: this.memoizer.memoizedHits };
  }

  getRawReleases(owner: string, repo: string): Promise<unknown[]> {
    return this.getResource(owner, repo, 'releases');
  }

  getRawTags(owner: string, repo: string): Promise<unknown[]> {
    return this.getResource(owner, repo, 'tags');
  }

  getCommit(owner: string, repo: string, ref: string): Promise<string> {
    const key = `github-commit|${this.baseUrl}|${owner}/${repo}|${ref}`;
    return this.memoizer.getOrCreate(key, async () => {
      const { data } = await this.client.rest.repos.getCommit({ owner, repo, ref });
      return data.sha || '';
    });
  }

  getReleaseTarget(owner: string, repo: string, tag: string): Promise<string> {
    const key = `github-release-target|${this.baseUrl}|${owner}/${repo}|${tag}`;
    return this.memoizer.getOrCreate(key, async () => {
      const { data } = await this.client.rest.repos.getReleaseByTag({ owner, repo, tag });
      return data.target_commitish || '';
    });
  }

  private getResource(owner: string, repo: string, endpoint: 'releases' | 'tags'): Promise<unknown[]> {
    const descriptor = githubResourceDescriptor(owner, repo, endpoint, this.baseUrl);
    return this.memoizer.getOrCreate(`github-resource|${providerResourceKey(descriptor)}`, () =>
      this.fetchResource(descriptor),
    );
  }

  private async fetchResource(descriptor: ProviderResourceDescriptor): Promise<unknown[]> {
    const cacheAvailable = this.cacheEnabled && this.store.enabled;
    const isPublic = cacheAvailable ? await this.repositoryIsPublic(descriptor.owner, descriptor.repo) : false;
    const persistent = cacheAvailable && isPublic;
    let snapshot: ProviderSnapshot | null = null;

    if (persistent) {
      snapshot = await this.store.restore(descriptor);
      if (snapshot) {
        this.metrics.restoredSnapshots += 1;
      }
    }

    const cachedByUrl = new Map<string, ProviderPage>((snapshot?.pages || []).map((page) => [page.url, page]));
    const initialUrl = firstPageUrl(descriptor);
    let nextUrl: string | undefined = snapshot?.pages[0]?.url || initialUrl;
    let pages: ProviderPage[] = [];
    let changed = !snapshot;
    let restarted = false;
    let conditionalPages = 0;
    let notModifiedPages = 0;
    let downloadedPages = 0;
    let snapshotSaved = false;

    while (nextUrl) {
      if (pages.length >= this.maxPages) {
        throw new Error(`GitHub ${descriptor.endpoint} response exceeded ${this.maxPages} pages.`);
      }

      const cached = cachedByUrl.get(nextUrl);
      if (cached?.etag || cached?.lastModified) conditionalPages += 1;
      let result: PageResult;
      try {
        result = await this.requestPage(descriptor, nextUrl, cached);
      } catch (error) {
        if (statusOf(error) === 404 && snapshot && !restarted && (nextUrl !== initialUrl || pages.length > 0)) {
          this.logger.warn(
            `Cached ${descriptor.endpoint} pagination for ${descriptor.owner}/${descriptor.repo} is stale; restarting once.`,
          );
          restarted = true;
          changed = true;
          pages = [];
          cachedByUrl.clear();
          nextUrl = initialUrl;
          continue;
        }
        throw error;
      }

      if (result.notModified) {
        if (!cached) {
          throw new Error('GitHub returned 304 without a cached representation.');
        }
        notModifiedPages += 1;
        const data = validatePageData(descriptor.endpoint, cached.data);
        const responseNext = parseNextLink(header(result.headers, 'link'));
        const pageNext = responseNext || cached.nextUrl;
        if (responseNext && responseNext !== cached.nextUrl) changed = true;
        pages.push({ ...cached, nextUrl: pageNext, data });
      } else {
        downloadedPages += 1;
        const data = validatePageData(descriptor.endpoint, result.data);
        const pageNext = parseNextLink(header(result.headers, 'link'));
        pages.push({
          url: result.url || nextUrl,
          nextUrl: pageNext,
          etag: header(result.headers, 'etag'),
          lastModified: header(result.headers, 'last-modified'),
          data,
        });
        changed = true;
      }

      nextUrl = pages[pages.length - 1].nextUrl;
    }

    if (snapshot) {
      const oldUrls = snapshot.pages.map((page) => page.url).join('\n');
      const newUrls = pages.map((page) => page.url).join('\n');
      if (oldUrls !== newUrls) changed = true;
    }

    if (persistent && changed) {
      this.metrics.changedSnapshots += 1;
      const savedSnapshot: ProviderSnapshot = {
        ...descriptor,
        resourceKey: providerResourceKey(descriptor),
        visibility: 'public',
        fetchedAt: new Date(this.now()).toISOString(),
        pages,
      };
      if (await this.store.save(descriptor, savedSnapshot)) {
        this.metrics.savedSnapshots += 1;
        snapshotSaved = true;
      }
    }

    this.logger.info(
      `github ${descriptor.endpoint} ${descriptor.owner}/${descriptor.repo}: pages=${pages.length} conditional=${conditionalPages} notModified=${notModifiedPages} downloaded=${downloadedPages} snapshotSaved=${snapshotSaved}`,
    );
    return pages.flatMap((page) => page.data);
  }

  private repositoryIsPublic(owner: string, repo: string): Promise<boolean> {
    const key = `github-visibility|${this.baseUrl}|${owner}/${repo}`;
    return this.memoizer.getOrCreate(key, async () => {
      const { data } = await this.client.rest.repos.get({ owner, repo });
      const isPublic = data.visibility ? data.visibility === 'public' : data.private === false;
      if (!isPublic) {
        this.logger.info(
          `${owner}/${repo} is not public; persistent provider caching is disabled for this repository.`,
        );
      }
      return isPublic;
    });
  }

  private async requestPage(
    descriptor: ProviderResourceDescriptor,
    url: string,
    cached: ProviderPage | undefined,
  ): Promise<PageResult> {
    const headers: Record<string, string> = {
      accept: descriptor.accept,
      'x-github-api-version': descriptor.apiVersion,
    };
    if (cached?.etag) {
      headers['if-none-match'] = cached.etag;
      this.metrics.conditionalRequests += 1;
    } else if (cached?.lastModified) {
      headers['if-modified-since'] = cached.lastModified;
      this.metrics.conditionalRequests += 1;
    }

    try {
      const response = await this.requestWithRetry(url, headers);
      this.metrics.downloadedPages += 1;
      return {
        notModified: false,
        url: response.url || url,
        headers: response.headers,
        data: response.data as unknown[],
      };
    } catch (error) {
      if (statusOf(error) === 304) {
        this.metrics.notModifiedResponses += 1;
        return {
          notModified: true,
          url,
          headers: headersOf(error),
        };
      }
      throw error;
    }
  }

  private async requestWithRetry(url: string, headers: Record<string, string>): Promise<GithubResponse> {
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      try {
        return (await this.client.request({
          method: 'GET',
          url,
          headers,
        } as never)) as unknown as GithubResponse;
      } catch (error) {
        const status = statusOf(error);
        if (status === 304) throw error;
        if (!this.isRetryable(error, status)) throw error;

        const responseHeaders = headersOf(error);
        if (status === 403 || status === 429 || header(responseHeaders, 'x-ratelimit-remaining') === '0') {
          this.metrics.rateLimitedRequests += 1;
        }
        if (attempt >= this.maxAttempts - 1) throw error;

        const delay = this.retryDelay(attempt, responseHeaders);
        if (delay > this.maxRateLimitWaitMs) {
          throw new Error(
            `GitHub rate limit requires waiting ${Math.ceil(delay / 1000)}s, exceeding the configured limit.`,
          );
        }
        await this.sleepImpl(delay);
      }
    }

    throw new Error('GitHub request retry loop exhausted.');
  }

  private isRetryable(error: unknown, status: number | undefined): boolean {
    if (!status) return true;
    if (status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
      return true;
    }
    if (status === 403) {
      const responseHeaders = headersOf(error);
      return (
        Boolean(header(responseHeaders, 'retry-after')) ||
        header(responseHeaders, 'x-ratelimit-remaining') === '0' ||
        /secondary rate limit/i.test(errorMessage(error))
      );
    }
    return false;
  }

  private retryDelay(attempt: number, responseHeaders: Record<string, string | number | undefined>): number {
    const retryAfter = header(responseHeaders, 'retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
      const date = Date.parse(retryAfter);
      if (!Number.isNaN(date)) return Math.max(0, date - this.now());
    }

    if (header(responseHeaders, 'x-ratelimit-remaining') === '0') {
      const reset = Number(header(responseHeaders, 'x-ratelimit-reset') || 0);
      if (Number.isFinite(reset) && reset > 0) {
        return Math.max(0, reset * 1000 - this.now());
      }
    }

    const base = 1000 * Math.pow(2, attempt);
    return Math.round(base + base * this.jitterRatio * Math.random());
  }
}

export function createProviderServices(options: {
  client: Octokit;
  logger: Logger;
  cacheEnabled: boolean;
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
}): ProviderServices {
  const memoizer = new RequestMemoizer();
  const metrics = createProviderCacheMetrics();
  const github = new GithubResourceProvider({
    client: options.client,
    logger: options.logger,
    memoizer,
    metrics,
    cacheEnabled: options.cacheEnabled,
    baseUrl: options.baseUrl,
    env: options.env,
  });

  return {
    memoizer,
    github,
    getMetrics: () => github.getMetrics(),
  };
}
