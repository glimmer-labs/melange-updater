import { pickHighestVersion } from '../discovery/version';

const BASE = 'https://release-monitoring.org/api/v2/versions/';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function filterStableList(
  list: unknown[],
  cfg: { version_filter_prefix?: string; version_filter_contains?: string } | undefined,
): string[] {
  const prefix = cfg?.version_filter_prefix;
  const contains = cfg?.version_filter_contains;
  return (list || [])
    .map((version) => String(version))
    .filter((version) => {
      if (prefix && !version.startsWith(prefix)) return false;
      if (contains && !version.includes(contains)) return false;
      return true;
    });
}

export interface ReleaseMonitorOptions {
  token?: string;
  version_filter_prefix?: string;
  version_filter_contains?: string;
  maxRetries?: number;
  backoffFactor?: number;
  initialBackoff?: number;
  jitterRatio?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

interface ReleaseMonitorResponse {
  stable_versions?: unknown;
}

function retryAfterMilliseconds(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export async function getReleaseVersions(
  identifier: string | number,
  opts: ReleaseMonitorOptions = {},
): Promise<string[]> {
  const url = `${BASE}?project_id=${encodeURIComponent(String(identifier))}`;
  const maxRetries = Math.max(1, opts.maxRetries ?? 3);
  const backoffFactor = opts.backoffFactor ?? 2;
  const initialBackoff = opts.initialBackoff ?? 1000;
  const jitterRatio = opts.jitterRatio ?? 0.2;
  const fetchImpl = opts.fetchImpl || fetch;
  const sleepImpl = opts.sleepImpl || sleep;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    let retryDelay: number | null = null;
    try {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Token ${opts.token}`;
      const response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 200) {
        const data = (await response.json()) as ReleaseMonitorResponse;
        const stable = Array.isArray(data.stable_versions) ? data.stable_versions : [];
        return filterStableList(stable, opts);
      }

      lastError = new Error(`Release Monitor returned HTTP ${response.status}`);
      if (!isRetryableStatus(response.status)) break;
      retryDelay = retryAfterMilliseconds(response.headers.get('retry-after'));
    } catch (error) {
      lastError = error;
    }

    if (attempt < maxRetries - 1) {
      const base = Math.pow(backoffFactor, attempt) * initialBackoff;
      const jitter = base * jitterRatio * Math.random();
      await sleepImpl(retryDelay ?? base + jitter);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Release Monitor request failed.');
}

export async function getLatestReleaseVersion(
  identifier: string | number,
  opts: ReleaseMonitorOptions = {},
): Promise<string> {
  return pickHighestVersion(await getReleaseVersions(identifier, opts)) || '';
}
