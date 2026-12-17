import { describe, expect, it, vi } from 'vitest';
import {
  parseIndices,
  saveOptions,
  stressLine,
  waitForStresses,
} from '../../../src/helpers/remote/stress';
import type { PolygonSDK } from '../../../src/polygon';
import type { Stress } from '../../../src/types';

const stress = (index: number, run?: Stress['run']): Stress => ({
  index,
  scriptPattern: 'gen [1..9]',
  solutionNames: ['main.cpp', 'wa.cpp'],
  timeLimit: 2000,
  memoryLimit: 256,
  totalTimeLimit: 60000,
  ignoreValidators: false,
  description: '',
  ...(run && { run }),
});

describe('stress helpers', () => {
  it('creating needs a pattern and solutions; updating needs neither', () => {
    expect(() => saveOptions({})).toThrow(/--pattern and --solutions/);
    expect(() => saveOptions({ pattern: 'g' })).toThrow(/--solutions/);
    expect(saveOptions({ index: '2', description: 'x' })).toEqual({
      stressIndex: 2,
      description: 'x',
    });
    expect(
      saveOptions({
        pattern: 'g',
        solutions: 'a.cpp, b.cpp',
        totalTime: '30000',
        timeLimit: '500',
        ignoreValidators: true,
      })
    ).toEqual({
      scriptPattern: 'g',
      solutionNames: ['a.cpp', 'b.cpp'],
      totalTimeLimit: 30000,
      timeLimit: 500,
      ignoreValidators: true,
    });
  });

  it('rejects numbers Polygon would not accept', () => {
    expect(() =>
      saveOptions({ pattern: 'g', solutions: 'a', totalTime: '1234' })
    ).toThrow(/--total-time must be one of/);
    expect(() => saveOptions({ index: 'x' })).toThrow(/whole number/);
    expect(() => parseIndices('1,a')).toThrow(/whole number/);
    expect(parseIndices('1, 3')).toEqual([1, 3]);
  });

  it('reports a found countertest, not the verdict, as the outcome', () => {
    const found = stress(1, {
      status: 'FINISHED',
      verdict: 'OK',
      countertest: { scriptLine: 'gen 5', reports: [] },
    });
    expect(stressLine(found)).toMatch(/COUNTERTEST FOUND/);
    expect(
      stressLine(stress(2, { status: 'FINISHED', verdict: 'OK' }))
    ).toMatch(/does not prove correctness/);
    expect(
      stressLine(
        stress(3, { status: 'FINISHED', verdict: 'FAILED', comment: 'no gen' })
      )
    ).toMatch(/FAILED: no gen/);
    // A failed run may still carry the test it failed on: not a found bug.
    const broken = stressLine(
      stress(6, {
        status: 'FINISHED',
        verdict: 'FAILED',
        comment: 'validator rejected',
        countertest: { scriptLine: 'gen 0', reports: [] },
      })
    );
    expect(broken).toMatch(/FAILED: validator rejected \(test: gen 0\)/);
    expect(broken).not.toMatch(/COUNTERTEST FOUND/);
    expect(stressLine(stress(4, { status: 'RUNNING' }))).toMatch(/RUNNING/);
    expect(stressLine(stress(5))).toMatch(/not run/);
  });

  it('waits until the chosen stresses stop running and ignores the others', async () => {
    const getStresses = vi
      .fn()
      .mockResolvedValueOnce([
        stress(1, { status: 'RUNNING' }),
        stress(2, { status: 'RUNNING' }),
      ])
      .mockResolvedValue([
        stress(1, { status: 'FINISHED', verdict: 'OK' }),
        stress(2, { status: 'RUNNING' }),
      ]);
    const sdk = { getStresses } as unknown as PolygonSDK;
    const result = await waitForStresses(sdk, 1, [1], { intervalMs: 0 });
    expect(result.timedOut).toBe(false);
    expect(result.stresses.map(s => s.index)).toEqual([1]);
    expect(getStresses).toHaveBeenCalledTimes(2);
  });

  it('stops waiting at the time limit', async () => {
    const sdk = {
      getStresses: vi
        .fn()
        .mockResolvedValue([stress(1, { status: 'PENDING' })]),
    } as unknown as PolygonSDK;
    const result = await waitForStresses(sdk, 1, [1], {
      intervalMs: 0,
      timeoutMs: 0,
    });
    expect(result.timedOut).toBe(true);
  });
});
