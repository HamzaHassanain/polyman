import { invalid } from '../../authoring/files';

export function parseBatchSize(value: unknown = 1): number {
  const size =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1)
    return invalid('--batch-size must be a positive safe integer');
  return size;
}

/** Fill free slots immediately while preserving the input order of results. */
export async function mapBatch<T, R>(
  items: readonly T[],
  size: number | undefined,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = parseBatchSize(size);
  const results: R[] = new Array<R>(items.length);
  const failures: Error[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await work(items[index], index);
      } catch (error) {
        failures.push(
          error instanceof Error
            ? error
            : new Error('Batch worker failed', { cause: error })
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  if (failures.length) throw failures[0];
  return results;
}
