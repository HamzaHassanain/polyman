import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { executor } from '../../src/executor';
import { quoteShellArgument as q } from '../../src/helpers/shell';
import {
  runValidatorTests,
  validateSingleTest,
  validateTestset,
  validateGroup,
} from '../../src/helpers/validator';

vi.mock('../../src/executor', () => ({
  executor: {
    executeWithRedirect: vi.fn().mockResolvedValue({
      stdout: '',
      stderr: '',
      success: true,
      exitCode: 0,
    }),
    cleanup: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../src/helpers/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/helpers/utils')>()),
  getCompiledCommandToRun: () => "'./validator'",
}));

const previous = process.cwd();
let root = '';
beforeEach(() => {
  vi.clearAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-validator-context-'));
  process.chdir(root);
  fs.mkdirSync('testsets/tests', { recursive: true });
  fs.writeFileSync('testsets/tests/test1.txt', '1\n');
  fs.writeFileSync('manual.in', '1\n');
  fs.writeFileSync(
    'Config.json',
    JSON.stringify({
      name: 'context',
      solutions: [],
      generators: [],
      testsets: [
        {
          name: 'tests',
          manualTests: [{ input: 'manual.in', index: 1, group: 'small OI' }],
          groups: [{ name: 'small OI' }],
        },
      ],
    })
  );
});
afterEach(() => {
  process.chdir(previous);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('validator testset and group arguments', () => {
  it('keeps each real group when validating the all-groups selection', async () => {
    const testset = {
      name: 'tests',
      manualTests: [
        { input: 'manual.in', index: 1, group: '1' },
        { input: 'manual2.in', index: 2, group: '2' },
      ],
    };
    fs.writeFileSync('manual2.in', '2\n');
    fs.writeFileSync('testsets/tests/test2.txt', '2\n');
    fs.writeFileSync(
      'Config.json',
      JSON.stringify({ testsets: [testset], generators: [] })
    );
    await validateGroup(
      { name: 'validator', source: 'validator.cpp' },
      testset,
      'all'
    );
    expect(
      vi.mocked(executor)['executeWithRedirect'].mock.calls.map(call => call[0])
    ).toEqual([
      `'./validator' ${q('--testset')} ${q('tests')} ${q('--group')} ${q('1')}`,
      `'./validator' ${q('--testset')} ${q('tests')} ${q('--group')} ${q('2')}`,
    ]);
  });

  it('passes self-test context as safely quoted command arguments', async () => {
    fs.writeFileSync(
      'cases.json',
      JSON.stringify({
        tests: [
          {
            index: 1,
            input: '1',
            expectedVerdict: 'VALID',
            testset: 'test set',
            group: 'small OI',
          },
        ],
      })
    );
    await runValidatorTests({
      name: 'validator',
      source: 'validator.cpp',
      testsFilePath: 'cases.json',
    });
    expect(vi.mocked(executor)['executeWithRedirect'].mock.calls[0][0]).toBe(
      `'./validator' ${q('--testset')} ${q('test set')} ${q('--group')} ${q('small OI')}`
    );
  });

  it.each(['single', 'testset', 'group'] as const)(
    'passes configured group membership during %s validation',
    async mode => {
      const validator = { name: 'validator', source: 'validator.cpp' };
      if (mode === 'single') await validateSingleTest(validator, 'tests', 1);
      else if (mode === 'testset') await validateTestset(validator, 'tests');
      else
        await validateGroup(
          validator,
          {
            name: 'tests',
            manualTests: [{ input: 'manual.in', index: 1, group: 'small OI' }],
          },
          'small OI'
        );
      expect(vi.mocked(executor)['executeWithRedirect'].mock.calls[0][0]).toBe(
        `'./validator' ${q('--testset')} ${q('tests')} ${q('--group')} ${q('small OI')}`
      );
    }
  );
});
