import { describe, expect, it, vi } from 'vitest';
import { RequestMemoizer } from '../src/providers/requestMemoizer';

describe('RequestMemoizer', () => {
  it('coalesces concurrent and later calls in the same run', async () => {
    const memoizer = new RequestMemoizer();
    let resolveFactory: (value: string) => void = () => undefined;
    const factory = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFactory = resolve;
        }),
    );

    const first = memoizer.getOrCreate('resource', factory);
    const second = memoizer.getOrCreate('resource', factory);
    resolveFactory('value');

    await expect(Promise.all([first, second])).resolves.toEqual(['value', 'value']);
    await expect(memoizer.getOrCreate('resource', factory)).resolves.toBe('value');
    expect(factory).toHaveBeenCalledTimes(1);
    expect(memoizer.memoizedHits).toBe(2);
  });

  it('retains a bounded failure for the current run', async () => {
    const memoizer = new RequestMemoizer();
    const factory = vi.fn(async () => {
      throw new Error('rate limited');
    });

    await expect(memoizer.getOrCreate('resource', factory)).rejects.toThrow('rate limited');
    await expect(memoizer.getOrCreate('resource', factory)).rejects.toThrow('rate limited');
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('does not share data between runs', async () => {
    const first = new RequestMemoizer();
    const second = new RequestMemoizer();
    const factory = vi.fn(async () => 'value');

    await first.getOrCreate('resource', factory);
    await second.getOrCreate('resource', factory);
    expect(factory).toHaveBeenCalledTimes(2);
  });
});
