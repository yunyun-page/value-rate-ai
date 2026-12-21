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
