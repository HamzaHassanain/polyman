import { expect, it } from 'vitest';
import { mapBatch, parseBatchSize } from '../../../src/helpers/remote/batch';

it.each([
  0,
  -1,
  1.5,
  NaN,
  Infinity,
  Number.MAX_SAFE_INTEGER + 1,
  '',
  'abc',
  '1.5',
  null,
])('rejects invalid batch size %s', value => {
  expect(() => parseBatchSize(value)).toThrow(/positive safe integer/);
});
it('defaults to one and accepts positive integers', () => {
  expect(parseBatchSize()).toBe(1);
  expect(parseBatchSize('3')).toBe(3);
  expect(parseBatchSize(3)).toBe(3);
});
it.each([1, 2, 20])(
  'bounds active work and preserves results with limit %s',
  async size => {
    let active = 0,
      peak = 0;
    const result = await mapBatch([0, 1, 2, 3, 4], size, async n => {
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setImmediate(resolve));
      --active;
      return n * 2;
    });
    expect(result).toEqual([0, 2, 4, 6, 8]);
    expect(peak).toBe(Math.min(size, 5));
  }
);
it('waits for running work and processes later items even after an unexpected failure', async () => {
  const completed: number[] = [];
  await expect(
    mapBatch([0, 1, 2], 2, async n => {
      await new Promise<void>(resolve => setImmediate(resolve));
      completed.push(n);
      if (n === 0) throw new Error('failure');
      return n;
    })
  ).rejects.toThrow('failure');
  expect(completed.sort()).toEqual([0, 1, 2]);
});
