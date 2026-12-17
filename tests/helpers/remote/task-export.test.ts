import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type ConfigFile from '../../../src/types';
import { preparePolygonExport } from '../../../src/helpers/remote/task-export';

const execute = promisify(execFile);
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});
async function compile(
  directory: string,
  source: string,
  resources: { filename: string; content: string }[] = []
) {
  const binary = path.join(directory, path.parse(source).name + '-export-run');
  await execute(
    'g++',
    [
      '-O0',
      '-std=c++17',
      '-I',
      directory,
      source,
      ...resources
        .filter(
          r => r.filename.endsWith('.cpp') && (!('solution' in r) || r.solution)
        )
        .map(r => path.join(directory, r.filename)),
      '-o',
      binary,
    ],
    { cwd: directory, timeout: 60000 }
  );
  return binary;
}
async function run(binary: string, input: string) {
  const { stdout } = await execute(binary, [], {
    timeout: 5000,
    input,
  } as object);
  return stdout;
}

it('rejects unsupported phase counts and source escapes before writing an export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-export-invalid-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = {
    name: 'bad',
    taskType: 'communication',
    interactive: false,
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    statements: {},
    solutions: [],
    grader: { sources: ['../escape.cpp'] },
    communication: { phases: [{ args: [] }, { args: [] }, { args: [] }] },
  } as ConfigFile;
  expect(() => preparePolygonExport(dir, config)).toThrow(/two|2|phase/);
});

it.skipIf(process.platform === 'win32')(
  'snapshots internal source symlinks without editing their original targets and rejects external links',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-export-links-'));
    cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const task = path.join(root, 'task');
    fs.mkdirSync(task);
    fs.writeFileSync(path.join(task, 'testlib.h'), '// shared header\n');
    const original = '#pragma once\nint answer(){return 42;}\n';
    fs.writeFileSync(path.join(task, 'model.cpp'), original);
    fs.writeFileSync(
      path.join(task, 'grader.cpp'),
      'int answer();int main(){return answer()!=42;}'
    );
    fs.symlinkSync('model.cpp', path.join(task, 'solution.cpp'));
    const config = {
      name: 'links',
      taskType: 'function',
      interactive: false,
      timeLimit: 1000,
      memoryLimit: 256,
      inputFile: 'stdin',
      outputFile: 'stdout',
      statements: {},
      solutions: [{ name: 'main', source: 'solution.cpp', tag: 'MA' }],
      grader: { sources: ['grader.cpp'] },
      checker: { name: 'ncmp', source: 'ncmp.cpp', isStandard: true },
    } as ConfigFile;
    const plan = preparePolygonExport(task, config);
    cleanup.push(plan.dispose);
    expect(fs.readFileSync(path.join(task, 'model.cpp'), 'utf8')).toBe(
      original
    );
    expect(
      fs.lstatSync(path.join(plan.directory, 'solution.cpp')).isSymbolicLink()
    ).toBe(false);
    fs.writeFileSync(path.join(root, 'private.txt'), 'private jury material');
    fs.mkdirSync(path.join(task, 'attachments'));
    fs.symlinkSync(
      '../../private.txt',
      path.join(task, 'attachments/leak.txt')
    );
    expect(() => {
      const leaked = preparePolygonExport(task, config);
      cleanup.push(leaked.dispose);
    }).toThrow(/outside|escape|symlink/i);
  }
);

it('bundles guarded circular headers and compiles them with native grader resources', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-export-cycle-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'testlib.h'), '// shared header\n');
  fs.writeFileSync(
    path.join(root, 'a.h'),
    '#pragma once\n#include "b.h"\nint answer();\n'
  );
  fs.writeFileSync(path.join(root, 'b.h'), '#pragma once\n#include "a.h"\n');
  fs.writeFileSync(
    path.join(root, 'grader.cpp'),
    '#include "b.h"\nint main(){return answer()!=42;}'
  );
  fs.writeFileSync(
    path.join(root, 'solution.cpp'),
    '#include "a.h"\nint answer(){return 42;}'
  );
  const config = {
    name: 'cycle',
    taskType: 'function',
    interactive: false,
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    statements: {},
    solutions: [{ name: 'main', source: 'solution.cpp', tag: 'MA' }],
    grader: { sources: ['grader.cpp'] },
    checker: { name: 'ncmp', source: 'ncmp.cpp', isStandard: true },
  } as ConfigFile;
  const plan = preparePolygonExport(root, config);
  cleanup.push(plan.dispose);
  const binary = await compile(
    plan.directory,
    plan.config.solutions[0].source,
    plan.resources
  );
  expect(await run(binary, '')).toBe('');
});

it('exports testlib includes without requiring or uploading a local library copy', () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pm-export-native-testlib-')
  );
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'main.cpp'), 'int main() { return 0; }');
  fs.writeFileSync(
    path.join(root, 'manager.cpp'),
    '#include "testlib.h"\nint main(int argc, char** argv) { registerInteraction(argc, argv); quitf(_ok, "ok"); }'
  );
  const config = {
    name: 'native-testlib',
    taskType: 'interactive',
    interactive: true,
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    statements: {},
    solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
    interactor: { name: 'manager', source: 'manager.cpp' },
  } as ConfigFile;
  const plan = preparePolygonExport(root, config);
  cleanup.push(() => plan.dispose());
  expect(plan.resources.some(r => r.filename === 'testlib.h')).toBe(false);
  expect(
    fs.readFileSync(path.join(plan.directory, 'manager.cpp'), 'utf8')
  ).toContain('#include "testlib.h"');
  fs.writeFileSync(
    path.join(root, 'testlib.h'),
    '#define _TESTLIB_H_\n// local library implementation\n'
  );
  const withLocalHeader = preparePolygonExport(root, config);
  cleanup.push(() => withLocalHeader.dispose());
  expect(withLocalHeader.resources.some(r => r.filename === 'testlib.h')).toBe(
    false
  );
  expect(
    fs.readFileSync(path.join(withLocalHeader.directory, 'manager.cpp'), 'utf8')
  ).not.toContain('#define _TESTLIB_H_');
});
