import { beforeEach, afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../src/types';
import {
  fullVerificationAction,
  testWhatAction,
  runSolutionAction,
} from '../src/actions';
import { executor } from '../src/executor';

const cwd = process.cwd();
let dir: string;
let config: ConfigFile;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-action-'));
  process.chdir(dir);
  fs.mkdirSync('manual');
  fs.mkdirSync('correct');
  fs.mkdirSync('wrong');
  fs.writeFileSync('manual/01.in', '41');
  fs.writeFileSync('manual/01.out', '42');
  fs.writeFileSync('correct/01.out', '42');
  fs.writeFileSync('wrong/01.out', '0');
  fs.writeFileSync(
    'checker.cpp',
    '#include <fstream>\nint main(int,char**v){long long a,b;std::ifstream(v[2])>>a;std::ifstream(v[3])>>b;return a==b?0:1;}'
  );
  config = {
    name: 'output',
    taskType: 'output-only',
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    interactive: false,
    statements: {},
    solutions: [
      { name: 'correct', source: 'correct', tag: 'OK' },
      { name: 'wrong', source: 'wrong', tag: 'WA' },
    ],
    checker: { name: 'checker', source: 'checker.cpp' },
    testsets: [
      {
        name: 'tests',
        manualTests: [
          {
            index: 1,
            input: 'manual/01.in',
            output: 'manual/01.out',
            points: 100,
          },
        ],
      },
    ],
  };
  fs.writeFileSync('Config.json', JSON.stringify(config));
});
afterEach(async () => {
  await executor.cleanup();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
it('verifies output-only submissions without a reference program or validator', async () => {
  await expect(fullVerificationAction()).resolves.toBeUndefined();
  expect(
    fs.readFileSync('solutions-outputs/correct/tests/output_test1.txt', 'utf8')
  ).toBe('42');
}, 15000);
it('run and test select output-only directories with the existing CLI selection contract', async () => {
  await fullVerificationAction();
  await expect(
    runSolutionAction('correct', 'tests', '1')
  ).resolves.toBeUndefined();
  await expect(testWhatAction('wrong')).resolves.toBeUndefined();
  await expect(runSolutionAction('wrong', 'all')).rejects.toThrow(/reject/i);
}, 15000);
it('judge crashes abort verification even when a submission expects rejection', async () => {
  config.solutions = [config.solutions[1]];
  fs.writeFileSync('Config.json', JSON.stringify(config));
  fs.writeFileSync('checker.cpp', 'int main(){return 3;}');
  await expect(fullVerificationAction()).rejects.toThrow(/judge/i);
}, 15000);

it('prepares reference outputs only for the selected generated test', async () => {
  fs.writeFileSync(
    'grader.cpp',
    '#include <iostream>\nint answer(int);\nint main(){int n;std::cin>>n;std::cout<<answer(n);}'
  );
  fs.writeFileSync('model.cpp', 'int answer(int n){return n+1;}');
  config.taskType = 'function';
  config.grader = { sources: ['grader.cpp'] };
  config.solutions = [{ name: 'main', source: 'model.cpp', tag: 'MA' }];
  config.testsets![0].manualTests = [
    { index: 1, input: 'manual/01.in' },
    { index: 2, input: 'manual/02.in' },
  ];
  fs.writeFileSync('manual/02.in', '99');
  fs.mkdirSync('testsets/tests', { recursive: true });
  fs.writeFileSync('testsets/tests/test1.txt', '41');
  fs.writeFileSync('Config.json', JSON.stringify(config));
  await expect(
    runSolutionAction('main', 'tests', '1')
  ).resolves.toBeUndefined();
}, 15000);

it('rejects test all instead of emitting an empty single-solution JSON report', async () => {
  await expect(testWhatAction('all')).rejects.toThrow(
    /single|one solution|not found/i
  );
});
