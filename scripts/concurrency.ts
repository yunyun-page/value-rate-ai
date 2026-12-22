/**
 * Shared bounded-concurrency utilities for sync and audit pipelines.
 */

export const DEFAULT_HTTP_CONCURRENCY = 6;

/**
 * Maps over `items` with at most `limit` concurrent invocations of `fn`,
 * preserving the exact input order in the returned array.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError(`Concurrency limit must be a positive number, received: ${limit}`);
  }
  const cap = Math.floor(limit);
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  const workerCount = Math.min(cap, items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) break;
      results[current] = await fn(items[current], current);
    }
  });

  await Promise.all(workers);
  return results;
}

export interface ConcurrencyLimiter {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Creates a FIFO bounded-concurrency limiter (semaphore) allowing at most `limit`
 * concurrent async operations across callers sharing the limiter instance.
 */
export function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError(`Concurrency limit must be a positive number, received: ${limit}`);
  }
  const cap = Math.floor(limit);
  let active = 0;
  const queue: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < cap) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      queue.push(() => {
        active++;
        resolve();
      });
    });
  };

  const release = (): void => {
    active--;
    const next = queue.shift();
    if (next) next();
  };

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
