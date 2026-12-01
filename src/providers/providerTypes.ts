export const GITHUB_API_VERSION = '2022-11-28';
export const GITHUB_ACCEPT = 'application/vnd.github+json';
export const PROVIDER_CACHE_SCHEMA = 1;
export const PROVIDER_CACHE_MAX_PAGES = 100;
export const PROVIDER_CACHE_MAX_BYTES = 25 * 1024 * 1024;

export type GithubResourceEndpoint = 'releases' | 'tags';

export interface ProviderResourceDescriptor {
  schemaVersion: typeof PROVIDER_CACHE_SCHEMA;
  baseUrl: string;
  endpoint: GithubResourceEndpoint;
  owner: string;
  repo: string;
  perPage: 100;
  apiVersion: string;
  accept: string;
}

export interface ProviderPage {
  url: string;
  nextUrl?: string;
  etag?: string;
  lastModified?: string;
  data: unknown[];
}

export interface ProviderSnapshot extends ProviderResourceDescriptor {
  resourceKey: string;
  visibility: 'public';
  fetchedAt: string;
  pages: ProviderPage[];
}

export interface ProviderCacheMetrics {
  memoizedHits: number;
  restoredSnapshots: number;
  conditionalRequests: number;
  notModifiedResponses: number;
  downloadedPages: number;
  changedSnapshots: number;
  savedSnapshots: number;
  cacheFailures: number;
  rateLimitedRequests: number;
}

export function createProviderCacheMetrics(): ProviderCacheMetrics {
  return {
    memoizedHits: 0,
    restoredSnapshots: 0,
    conditionalRequests: 0,
    notModifiedResponses: 0,
    downloadedPages: 0,
    changedSnapshots: 0,
    savedSnapshots: 0,
    cacheFailures: 0,
    rateLimitedRequests: 0,
  };
}
