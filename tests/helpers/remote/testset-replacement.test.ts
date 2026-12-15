import { afterEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  uploadTestsets,
  updateProblemInfo,
} from '../../../src/helpers/remote/pushing';
import type ConfigFile from '../../../src/types';
import type { PolygonSDK } from '../../../src/polygon';
import {
  parseGeneratorScript,
  resolveTests,
} from '../../../src/helpers/script-parser';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

/** Models the relevant Polygon invariants, keeping state across two pushes. */
function polygon() {
  const tests = new Map<
    number,
    { index: number; input: string; manual: boolean }
  >([
    [4, { index: 4, input: '0 0\r\n', manual: true }],
    [9, { index: 9, input: 'old generated\r\n', manual: false }],
  ]);
  let points = false;
  const api = {
    clearScript: vi.fn(() => {
      for (const [index, test] of tests) if (!test.manual) tests.delete(index);
    }),
    getTests: vi.fn(() => [...tests.values()]),
    deleteTests: vi.fn((_id: number, _set: string, indices: number[]) => {
      for (const index of indices) tests.delete(index);
    }),
    enableGroups: vi.fn(),
    enablePoints: vi.fn((_id: number, enabled: boolean) => {
      points = enabled;
    }),
    saveTest: vi.fn(
      (
        _id: number,
        _set: string,
        index: number,
        input: string,
        options: { testPoints?: number }
      ) => {
        if (options.testPoints !== undefined && !points)
          throw new Error('testPoints: Test points are disabled');
        if (input) {
          if (
            [...tests.values()].some(
              t => t.index !== index && t.input === input
            )
          )
            throw new Error('testInput: Test coincides with another test');
          tests.set(index, { index, input, manual: true });
        } else if (!tests.has(index)) throw new Error('Test not found');
      }
    ),
    saveScript: vi.fn((_id: number, _set: string, source: string) => {
      for (const test of resolveTests(parseGeneratorScript(source), [])) {
        if (tests.get(test.index)?.manual)
          throw new Error(
            `source: Test index ${test.index} is already used in non-script tests`
          );
        tests.set(test.index, {
          index: test.index,
          input: `generated ${test.index}`,
          manual: false,
        });
      }
    }),
    setTestGroup: vi.fn(),
    saveTestGroup: vi.fn(),
  };
  return { api, tests, sdk: api as unknown as PolygonSDK };
}

it('replaces stale manual tests and enables points before upload, including on a second push', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-replace-'));
  roots.push(root);
  for (const [name, input] of Object.entries({
    '1.in': '1 1\n',
    '2.in': '6 7\n',
    '3.in': '0 0\n',
  }))
    fs.writeFileSync(path.join(root, name), input);
  const config = {
    taskType: 'standard',
    generators: [{ name: 'gen', source: 'gen.cpp' }],
    testsets: [
      {
        name: 'tests',
        groupsEnabled: true,
        pointsEnabled: true,
        generatorScript: { script: '<#-- @group 1 -->\ngen 1 > 4' },
        manualTests: [1, 2, 3].map(index => ({
          input: `${index}.in`,
          index,
          points: 0,
          group: 'samples',
        })),
        groups: [
          { name: 'samples', points: 0 },
          { name: '1', points: 100 },
        ],
      },
    ],
  } as ConfigFile;
  fs.writeFileSync(path.join(root, 'gen.cpp'), 'int main(){}');
  const { api, tests, sdk } = polygon();
  for (let attempt = 0; attempt < 2; attempt++) {
    const failures: string[] = [];
    expect(await uploadTestsets(sdk, 123, root, config, failures)).toEqual({
      testsCount: 4,
      manualsCount: 3,
    });
    expect(failures).toEqual([]);
    expect([...tests.keys()].sort()).toEqual([1, 2, 3, 4]);
    expect(tests.get(4)?.manual).toBe(false);
  }
  expect(api.deleteTests).toHaveBeenNthCalledWith(1, 123, 'tests', [4]);
  expect(api.deleteTests).toHaveBeenNthCalledWith(2, 123, 'tests', [1, 2, 3]);
  expect(api.enablePoints.mock.invocationCallOrder[0]).toBeLessThan(
    api.saveTest.mock.invocationCallOrder[0]
  );
});

it('stops replacement if remote cleanup fails instead of uploading into stale state', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-replace-fail-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, '1.in'), '1 1\n');
  const { api, sdk } = polygon();
  api.getTests.mockImplementation(() => {
    throw new Error('Cannot inspect existing tests');
  });
  const failures: string[] = [];
  await uploadTestsets(
    sdk,
    123,
    root,
    {
      testsets: [{ name: 'tests', manualTests: [{ index: 1, input: '1.in' }] }],
    } as ConfigFile,
    failures
  );
  expect(failures.join(' ')).toContain('Cannot inspect existing tests');
  expect(api.saveTest).not.toHaveBeenCalled();
  expect(api.saveScript).not.toHaveBeenCalled();
});

it('maps explicit duplicate-input permission into Polygon problem information', async () => {
  const update = vi.fn().mockResolvedValue(undefined);
  await updateProblemInfo(
    { updateProblemInfo: update } as unknown as PolygonSDK,
    123,
    { skipDuplicatedTestsValidation: true } as unknown as ConfigFile
  );
  expect(update).toHaveBeenCalledWith(123, {
    skipDuplicatedTestsValidation: true,
  });
});
