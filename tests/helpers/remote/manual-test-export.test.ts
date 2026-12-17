import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../../../src/types';
import { preparePolygonExport } from '../../../src/helpers/remote/task-export';

const roots: string[] = [];
const exports: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of exports.splice(0)) item.dispose();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-manual-export-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'testsets/tests'), { recursive: true });
  for (const [name, content] of Object.entries({
    'main.cpp': 'int main(){}',
    'gen.cpp': 'int main(){}',
    'sample.in': '1 1\n',
    'sample.out': '2\n',
    'testsets/tests/test3.txt': '6 7\n',
    'testsets/tests/test7.txt': '10 20\n',
  }))
    fs.writeFileSync(path.join(root, name), content);
  const config = {
    name: 'manual-export',
    taskType: 'standard',
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    interactive: false,
    statements: {},
    solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
    generators: [{ name: 'gen', source: 'gen.cpp' }],
    testsets: [
      {
        name: 'tests',
        groupsEnabled: true,
        pointsEnabled: true,
        generatorScript: {
          script: '<#-- @group 1 -->\ngen 1 > 3\n<#-- @group 2 -->\ngen 2 > 7',
        },
        manualTests: [
          {
            index: 1,
            input: 'sample.in',
            output: 'sample.out',
            group: 'samples',
            points: 0,
            useInStatements: false,
          },
        ],
        groups: [
          { name: 'samples', points: 0 },
          { name: '1', points: 20 },
          { name: '2', points: 80, dependencies: ['1'] },
        ],
      },
    ],
  } as ConfigFile;
  return { root, config };
}
it('exports resolved generated inputs as manual .in files by default without changing the source recipe', () => {
  const { root, config } = fixture();
  const before = JSON.stringify(config);
  const files = fs.readdirSync(root);
  const plan = preparePolygonExport(root, config);
  exports.push(plan);
  expect(plan.config.generators).toEqual([]);
  const tests = plan.config.testsets![0];
  expect(tests.generatorScript).toBeUndefined();
  expect(tests.manualTests!.map(t => [t.index, t.group])).toEqual([
    [1, 'samples'],
    [3, '1'],
    [7, '2'],
  ]);
  expect(tests.groups).toEqual(config.testsets![0].groups);
  for (const test of tests.manualTests!) expect(test.input).toMatch(/\.in$/);
  expect(
    fs.readFileSync(
      path.resolve(plan.directory, tests.manualTests![1].input),
      'utf8'
    )
  ).toBe('6 7\n');
  expect(
    fs.readFileSync(
      path.resolve(plan.directory, tests.manualTests![2].input),
      'utf8'
    )
  ).toBe('10 20\n');
  expect(JSON.stringify(config)).toBe(before);
  expect(fs.readdirSync(root)).toEqual(files);
});
it('keeps generator uploads and scripts only when explicitly requested', () => {
  const { root, config } = fixture();
  const plan = preparePolygonExport(root, config, { generators: true });
  exports.push(plan);
  expect(plan.config.generators).toEqual(config.generators);
  expect(plan.config.testsets![0].generatorScript).toEqual(
    config.testsets![0].generatorScript
  );
  expect(plan.config.testsets![0].manualTests).toHaveLength(1);
});
it('fails before upload if generated inputs are unavailable instead of dropping tests', () => {
  const { root, config } = fixture();
  fs.rmSync(path.join(root, 'testsets/tests/test7.txt'));
  expect(() => preparePolygonExport(root, config)).toThrow(
    /generated input.*7.*generate/i
  );
});
it('read-only previews skip missing generated inputs with a warning', () => {
  const { root, config } = fixture();
  fs.rmSync(path.join(root, 'testsets/tests/test7.txt'));
  const plan = preparePolygonExport(root, config, { skipMissingInputs: true });
  exports.push(plan);
  expect(plan.warnings.join()).toMatch(/generated input tests\/7 is missing/);
});
it('does not export unused generator programs for a manual-only testset', () => {
  const { root, config } = fixture();
  delete config.testsets![0].generatorScript;
  const plan = preparePolygonExport(root, config);
  exports.push(plan);
  expect(plan.config.generators).toEqual([]);
  expect(plan.config.testsets![0].manualTests).toEqual(
    config.testsets![0].manualTests
  );
});

it('publishes opted-in Windows helpers while excluding all answer outputs', () => {
  const { root, config } = fixture();
  fs.mkdirSync(path.join(root, 'attachments'));
  for (const [name, content] of Object.entries({
    'compile.bat':
      '@echo off\r\ng++ grader.cpp solution.cpp -o solution.exe\r\n',
    'run.bat': '@echo off\r\nsolution.exe < sample.in\r\n',
    'sample.out': 'jury output',
    'ANSWER.OUT': 'jury output',
  }))
    fs.writeFileSync(path.join(root, 'attachments', name), content);
  const plan = preparePolygonExport(root, config, { attachments: true });
  exports.push(plan);
  expect(plan.resources.map(resource => resource.filename).sort()).toEqual([
    'compile.bat',
    'run.bat',
  ]);
  const privatePlan = preparePolygonExport(root, config);
  exports.push(privatePlan);
  expect(privatePlan.resources).toEqual([]);
});
