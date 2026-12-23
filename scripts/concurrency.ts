/**
 * Shared bounded-concurrency utilities for sync and audit pipelines.
 */

export const DEFAULT_HTTP_CONCURRENCY = 6;
/** Tier1/Tier2 중첩 시 Gemini API 호출 집중을 완화하는 전역 동시 호출 상한 */
export const DEFAULT_GEMINI_CONCURRENCY = 3;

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

  const release = (): void => {
    active--;
    const next = queue.shift();
    if (next) next();
  };

  const execute = <T>(fn: () => Promise<T>): Promise<T> => {
    let result: Promise<T>;
    try {
      result = fn();
    } catch (err) {
      release();
      return Promise.reject(err);
    }
    return Promise.resolve(result).then(
      (value) => {
        release();
        return value;
      },
      (err) => {
        release();
        throw err;
      }
    );
  };

  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      // 슬롯이 비어 있으면 마이크로태스크 지연 없이 즉시 시작해 호출 시점 기준
      // 레이트리밋 예약(타임스탬프)과 실제 호출 시각이 어긋나지 않게 한다.
      if (active < cap) {
        active++;
        return execute(fn);
      }
      return new Promise<void>((resolve) => {
        queue.push(() => {
          active++;
          resolve();
        });
      }).then(() => execute(fn));
    },
  };
}
