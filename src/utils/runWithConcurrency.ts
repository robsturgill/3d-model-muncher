export interface ConcurrencyResult<T> {
  succeeded: number;
  failed: { item: T; error: unknown }[];
  /** Items never handed to the worker because `shouldStop` said so. */
  notStarted: T[];
}

/**
 * Runs `worker` over `items`, at most `limit` at a time. A rejected item is
 * recorded and the rest carry on. Stopping lets the running ones finish.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  options: { shouldStop?: () => boolean; onProgress?: (succeeded: number, failed: number) => void } = {},
): Promise<ConcurrencyResult<T>> {
  let next = 0;
  let succeeded = 0;
  const failed: ConcurrencyResult<T>['failed'] = [];

  const lane = async () => {
    while (next < items.length && !options.shouldStop?.()) {
      const item = items[next++];
      try {
        await worker(item);
        succeeded++;
      } catch (error) {
        failed.push({ item, error });
      }
      options.onProgress?.(succeeded, failed.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return { succeeded, failed, notStarted: items.slice(next) };
}
