import { it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { uploadTestsets } from '../../../src/helpers/remote/pushing';
import type { PolygonSDK } from '../../../src/polygon';
import type ConfigFile from '../../../src/types';

it.each([{ failures: [] }, { failures: ['earlier component failed'] }])(
  'uploads standard-task scoring despite unrelated prior failures: $failures',
  async ({ failures: priorFailure }) => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'pm-standard-score-')
    );
    try {
      for (let i = 1; i <= 3; i++)
        fs.writeFileSync(path.join(directory, `${i}.in`), '1 1\n');
      const sdk = {
        getTests: vi.fn().mockResolvedValue([]),
        deleteTests: vi.fn().mockResolvedValue(undefined),
        clearScript: vi.fn().mockResolvedValue(undefined),
        enableGroups: vi.fn().mockResolvedValue(undefined),
        saveTest: vi.fn().mockResolvedValue(undefined),
        enablePoints: vi.fn().mockResolvedValue(undefined),
        saveTestGroup: vi.fn().mockResolvedValue(undefined),
      };
      const config = {
        taskType: 'standard',
        testsets: [
          {
            name: 'tests',
            groupsEnabled: true,
            pointsEnabled: true,
            manualTests: [
              { input: '1.in', index: 1, group: '1' },
              { input: '2.in', index: 2, group: '1' },
              { input: '3.in', index: 3, group: '2' },
            ],
            groups: [
              { name: '1', points: 20, pointsPolicy: 'COMPLETE_GROUP' },
              {
                name: '2',
                points: 80,
                pointsPolicy: 'COMPLETE_GROUP',
                dependencies: ['1'],
              },
            ],
          },
        ],
      } as ConfigFile;
      const failures: string[] = [...priorFailure];
      await uploadTestsets(
        sdk as unknown as PolygonSDK,
        123,
        directory,
        config,
        failures
      );
      expect(failures).toEqual(priorFailure);
      expect(sdk.enablePoints).toHaveBeenCalledWith(123, true);
      expect(sdk.saveTest.mock.calls.filter(call => call[3] === '')).toEqual([
        [123, 'tests', 1, '', { testPoints: 0 }],
        [123, 'tests', 2, '', { testPoints: 20 }],
        [123, 'tests', 3, '', { testPoints: 80 }],
      ]);
      expect(sdk.saveTestGroup.mock.calls).toEqual([
        [
          123,
          'tests',
          '1',
          {
            pointsPolicy: 'COMPLETE_GROUP',
            feedbackPolicy: 'COMPLETE',
            dependencies: '',
          },
        ],
        [
          123,
          'tests',
          '2',
          {
            pointsPolicy: 'COMPLETE_GROUP',
            feedbackPolicy: 'COMPLETE',
            dependencies: '1',
          },
        ],
      ]);
      expect(sdk.saveTestGroup.mock.invocationCallOrder[0]).toBeGreaterThan(
        sdk.saveTest.mock.invocationCallOrder[2]
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);

it('leaves groups without points on Polygon defaults', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-group-default-'));
  try {
    for (let i = 1; i <= 2; i++)
      fs.writeFileSync(path.join(directory, `${i}.in`), '1 1\n');
    const sdk = {
      getTests: vi.fn().mockResolvedValue([]),
      deleteTests: vi.fn().mockResolvedValue(undefined),
      clearScript: vi.fn().mockResolvedValue(undefined),
      enableGroups: vi.fn().mockResolvedValue(undefined),
      saveTest: vi.fn().mockResolvedValue(undefined),
      enablePoints: vi.fn().mockResolvedValue(undefined),
      saveTestGroup: vi.fn().mockResolvedValue(undefined),
    };
    const config = {
      taskType: 'standard',
      testsets: [
        {
          name: 'tests',
          groupsEnabled: true,
          manualTests: [
            { input: '1.in', index: 1, group: 'samples' },
            { input: '2.in', index: 2, group: 'main' },
          ],
          groups: [{ name: 'samples' }, { name: 'main', points: 100 }],
        },
      ],
    } as ConfigFile;
    await uploadTestsets(
      sdk as unknown as PolygonSDK,
      1,
      directory,
      config,
      []
    );
    expect(sdk.saveTestGroup.mock.calls.map(call => call[2] as string)).toEqual(
      ['main']
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
