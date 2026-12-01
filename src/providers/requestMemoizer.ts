/**
 * Per-action-invocation request coalescing. Results and failures are retained
 * for this run only so repeated packages do not repeat the same upstream call.
 */
export class RequestMemoizer {
  private readonly values = new Map<string, Promise<unknown>>();
  private hits = 0;

  getOrCreate<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.values.get(key);
    if (existing) {
      this.hits += 1;
      return existing as Promise<T>;
    }

    let promise: Promise<T>;
    try {
      promise = Promise.resolve(factory());
    } catch (error) {
      // Retain the rejection for the remainder of this run to avoid a
      // rate-limited resource being retried once per package.
      promise = Promise.reject(error);
    }
    this.values.set(key, promise);
    return promise;
  }

  get memoizedHits(): number {
    return this.hits;
  }
}
