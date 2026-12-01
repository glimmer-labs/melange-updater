import { describe, expect, it, vi } from 'vitest';
import { getLatestReleaseVersion, getReleaseVersions } from '../src/providers/releaseMonitor';

function response(status: number, body: unknown = {}, retryAfter: string | null = null) {
  return {
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'retry-after' ? retryAfter : null),
    },
    json: async () => body,
  } as any;
}

const noSleep = async () => undefined;

describe('Release Monitor provider', () => {
  it('returns filtered stable versions and never falls back to unfiltered latest_version', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      response(200, {
        stable_versions: ['php-8.2.1', 'php-8.3.2'],
        latest_version: 'php-9.0.0',
      }),
    );
    const versions = await getReleaseVersions('123', {
      fetchImpl,
      version_filter_prefix: 'php-8.3',
    });
    expect(versions).toEqual(['php-8.3.2']);
  });

  it('returns no candidate when all stable versions are filtered out', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      response(200, {
        stable_versions: ['php-8.2.1'],
        latest_version: 'php-9.0.0',
      }),
    );
    await expect(
      getReleaseVersions('123', {
        fetchImpl,
        version_filter_prefix: 'php-8.3',
      }),
    ).resolves.toEqual([]);
  });

  it('selects the highest eligible version rather than trusting API order', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(200, { stable_versions: ['2.0.0', '1.10.0', '1.9.0'] }));
    await expect(getLatestReleaseVersion('123', { fetchImpl })).resolves.toBe('2.0.0');
  });

  it('retries transient responses and sleeps only between attempts', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(503))
      .mockResolvedValueOnce(response(200, { stable_versions: ['1.2.3'] }));
    const sleepImpl = vi.fn(noSleep);

    await expect(
      getReleaseVersions('123', {
        fetchImpl,
        sleepImpl,
        maxRetries: 3,
        initialBackoff: 10,
        jitterRatio: 0,
      }),
    ).resolves.toEqual(['1.2.3']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
  });

  it('honors Retry-After for 429 responses', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(429, {}, '2'))
      .mockResolvedValueOnce(response(200, { stable_versions: ['1.2.3'] }));
    const sleepImpl = vi.fn(noSleep);

    await getReleaseVersions('123', {
      fetchImpl,
      sleepImpl,
      maxRetries: 2,
      initialBackoff: 1000,
    });
    expect(sleepImpl).toHaveBeenCalledWith(2000);
  });

  it('does not retry non-transient statuses', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(404));
    await expect(
      getReleaseVersions('123', {
        fetchImpl,
        maxRetries: 3,
        sleepImpl: noSleep,
      }),
    ).rejects.toThrow('HTTP 404');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not sleep after the final failed attempt', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(503));
    const sleepImpl = vi.fn(noSleep);
    await expect(
      getReleaseVersions('123', {
        fetchImpl,
        sleepImpl,
        maxRetries: 3,
        initialBackoff: 0,
        jitterRatio: 0,
      }),
    ).rejects.toThrow('HTTP 503');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleepImpl).toHaveBeenCalledTimes(2);
  });
});
