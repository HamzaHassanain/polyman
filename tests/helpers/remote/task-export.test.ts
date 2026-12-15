import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type ConfigFile from '../../../src/types';
import { preparePolygonExport } from '../../../src/helpers/remote/task-export';

const execute = promisify(execFile);
const camp = path.resolve(
  __dirname,
  '../../../../test/Jotes_Camp_2_POSN___2026/Set 1 - Inductory Problems'
);
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});
function fixture(id: string, attachments = false) {
  const name = fs.readdirSync(camp).find(n => n.startsWith(id))!;
  const directory = path.join(camp, name);
  const config = JSON.parse(
    fs.readFileSync(path.join(directory, 'Config.json'), 'utf8')
  ) as ConfigFile;
  const before = JSON.stringify(config);
  const plan = preparePolygonExport(directory, config, { attachments });
  cleanup.push(plan.dispose);
  expect(JSON.stringify(config)).toBe(before);
  return plan;
}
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
  const child = execFile(binary, [], { timeout: 5000 });
  const result = new Promise<string>((resolve, reject) => {
    let output = '';
    child.stdout!.on('data', b => {
      output += String(b);
    });
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolve(output) : reject(new Error(`exit ${code}`))
    );
  });
  child.stdin!.end(input);
  return result;
}

async function interact(
  manager: string,
  solution: string,
  input: string,
  transcript: string
) {
  const jury = execFile(manager, [input, transcript], { timeout: 10000 });
  const student = execFile(solution, [], { timeout: 10000 });
  const statuses = [jury, student].map(
    child =>
      new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
        child.stdin!.on('error', () => {});
      })
  );
  student.stdout!.pipe(jury.stdin!);
  jury.stdout!.pipe(student.stdin!);
  const result = await Promise.all(statuses);
  expect(result).toEqual([0, 0]);
}

describe.skipIf(!fs.existsSync(camp))('Polygon task export', () => {
  it.each(['C0002', 'C0003', 'C0004', 'C0005'])(
    'keeps testlib as an include instead of embedding it in %s uploads',
    id => {
      const plan = fixture(id);
      const files = [
        ...plan.config.solutions.map(s => s.source),
        ...(plan.config.generators ?? []).map(g => g.source),
        ...(plan.config.interactor ? [plan.config.interactor.source] : []),
        ...(plan.config.checker && !plan.config.checker.isStandard
          ? [plan.config.checker.source]
          : []),
        ...(plan.config.validator ? [plan.config.validator.source] : []),
      ];
      const contents = files.map(file =>
        fs.readFileSync(path.join(plan.directory, file), 'utf8')
      );
      contents.push(
        ...plan.resources
          .filter(r => r.filename !== 'testlib.h')
          .map(r => r.content)
      );
      const libraries = plan.resources.filter(r => r.filename === 'testlib.h');
      expect(libraries).toHaveLength(0);
      for (const content of contents)
        expect(content).not.toContain('#define _TESTLIB_H_');
      expect(
        contents.some(content => content.includes('#include "testlib.h"'))
      ).toBe(true);
    }
  );

  it('relies on the platform-provided header for wfval without uploading testlib', async () => {
    const plan = fixture('C0002');
    const toolDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfval-'));
    cleanup.push(() =>
      fs.rmSync(toolDirectory, { recursive: true, force: true })
    );
    fs.writeFileSync(
      path.join(toolDirectory, 'wfval.cpp'),
      '#include "testlib.h"\nint main(int argc, char** argv) { registerValidation(argc, argv); int x = inf.readInt(); inf.readEoln(); inf.readEof(); return x == 1 ? 0 : 1; }'
    );
    await expect(compile(toolDirectory, 'wfval.cpp')).rejects.toThrow(
      /testlib.h/
    );
    expect(plan.resources.some(r => r.filename === 'testlib.h')).toBe(false);
    // Polygon supplies this header; emulate its tool environment locally.
    fs.copyFileSync(
      path.join(plan.directory, 'testlib.h'),
      path.join(toolDirectory, 'testlib.h')
    );
    const binary = await compile(toolDirectory, 'wfval.cpp');
    expect(await run(binary, '1\n')).toBe('');
  }, 60000);

  it('keeps public attachments and output-only inputs off Polygon unless opted in', () => {
    const plan = fixture('C0005');
    expect(plan.materials).toHaveLength(0);
    expect(plan.resources.filter(r => r.type === 'aux')).toHaveLength(0);
  });

  it('exports C2 as unwrapped solution plus flat native compile-time grader resources', async () => {
    const plan = fixture('C0002');
    expect(plan.directory).not.toBe(path.join(camp, 'C0002 - AxB'));
    expect(plan.resources.map(r => r.filename)).toContain('axb.h');
    const binary = await compile(
      plan.directory,
      plan.config.solutions[0].source,
      plan.resources
    );
    const output = await run(
      binary,
      '2\n1000000000000000000 1000000000000000000\n1000000007 1000000009\n'
    );
    expect(/^[a-f0-9]{64} RESULT$/.test(output.split('\n')[0])).toBe(true);
    expect(output.split('\n').slice(1).join('\n')).toBe('2401\n0\n');
    const dir = plan.directory;
    plan.dispose();
    expect(fs.existsSync(dir)).toBe(false);
  }, 60000);

  it('exports C3 manager, transcript checker and private jury envelope', async () => {
    const plan = fixture('C0003');
    expect(plan.info).toMatchObject({ interactive: true, runTwice: false });
    expect(plan.config.interactor?.source).toBeTruthy();
    const manager = await compile(
      plan.directory,
      plan.config.interactor!.source
    );
    const input = fs.readFileSync(
      path.join(plan.directory, plan.config.testsets![0].manualTests![0].input),
      'utf8'
    );
    expect(input).toMatch(/^POLYMAN_EXPORT_V1 /);
    expect(plan.config.checker?.source).toBeTruthy();
    const checker = await compile(plan.directory, plan.config.checker!.source);
    const main = await compile(
      plan.directory,
      plan.config.solutions[0].source,
      plan.resources
    );
    const manual = plan.config.testsets![0].manualTests!.at(-1)!;
    const file = path.join(plan.directory, manual.input);
    const transcript = path.join(plan.directory, 'transcript.out');
    await interact(manager, main, file, transcript);
    await execute(checker, [file, transcript, transcript]);
    const linear = await compile(
      plan.directory,
      plan.config.solutions.find(s => s.name === 'linear')!.source,
      plan.resources
    );
    await interact(manager, linear, file, transcript);
    const partial = await execute(checker, [
      file,
      transcript,
      transcript,
    ]).catch((error: { code: number; stderr: string }) => error);
    expect(partial).toMatchObject({ code: 7 });
  }, 60000);

  it('exports C4 native run-twice manager and phase-aware grader', async () => {
    const plan = fixture('C0004');
    expect(plan.info).toMatchObject({
      interactive: true,
      runTwice: true,
      interactiveSecondRun: false,
    });
    const binary = await compile(
      plan.directory,
      plan.config.solutions[0].source,
      plan.resources
    );
    const message = await run(binary, '0\n67\n');
    expect(/^[a-f0-9]{64} ALICE [a-z]+\n$/.test(message)).toBe(true);
    expect(await run(binary, `1\n${message}`)).toMatch(/\n67\n$/);
    const leaker =
      plan.config.solutions.find(s => s.name === 'leak') ??
      plan.config.solutions.find(s => s.name.includes('state'));
    expect(leaker).toBeDefined();
    const leakBinary = await compile(
      plan.directory,
      leaker!.source,
      plan.resources
    );
    const leaked = await run(leakBinary, '0\n67\n');
    expect(await run(leakBinary, `1\n${leaked}`)).not.toMatch(/\n67\n$/);
    const manager = await compile(
      plan.directory,
      plan.config.interactor!.source
    );
    const manual = plan.config.testsets![0].manualTests!.at(-1)!;
    const file = path.join(plan.directory, manual.input);
    const transcript = path.join(plan.directory, 'relay.out');
    await interact(manager, binary, file, transcript);
    const output = await run(binary, fs.readFileSync(transcript, 'utf8'));
    const answer = path.join(plan.directory, 'answer.out');
    fs.writeFileSync(answer, output);
    const checker = await compile(plan.directory, plan.config.checker!.source);
    await execute(checker, [file, answer, answer]);
  }, 60000);

  it('exports C5 directory and ZIP submissions as executable replay models and publishes only inputs', async () => {
    const plan = fixture('C0005', true);
    const main = plan.config.solutions.find(s => s.tag === 'MA')!;
    const binary = await compile(plan.directory, main.source);
    const manual = plan.config.testsets![0].manualTests![0];
    const input = fs.readFileSync(
      path.join(plan.directory, manual.input),
      'utf8'
    );
    const output = await run(binary, input);
    expect(output.replace(/\s/g, '')).toMatch(/^[1-9]{81}$/);
    const answer = path.join(plan.directory, 'replay.out');
    fs.writeFileSync(answer, output);
    const checker = await compile(plan.directory, plan.config.checker!.source);
    await execute(checker, [
      path.join(plan.directory, manual.input),
      answer,
      answer,
    ]);
    const zip = plan.config.solutions.find(s => s.name === 'zip')!;
    const zipBinary = await compile(plan.directory, zip.source);
    expect(await run(zipBinary, input)).toBe(output);
    expect(
      plan.materials
        .flatMap(m => m.items)
        .every(
          item => item.type !== 'TEST_ANSWERS' && item.type !== 'SOLUTIONS'
        )
    ).toBe(true);
    expect(plan.warnings.join(' ')).toMatch(/ZIP|output-only/);
  }, 60000);
});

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

it.skipIf(!fs.existsSync(camp))(
  'preflights missing model outputs, source escapes and flat grader collisions',
  () => {
    const source = path.join(camp, 'C0002 - AxB');
    const config = JSON.parse(
      fs.readFileSync(path.join(source, 'Config.json'), 'utf8')
    ) as ConfigFile;
    const escaped = structuredClone(config);
    escaped.solutions[0].source = '../outside.cpp';
    expect(() => preparePolygonExport(source, escaped)).toThrow(
      /outside|escape|problem/i
    );
    const collision = structuredClone(config);
    collision.solutions[0].source = 'grader/grader.cpp';
    expect(() => preparePolygonExport(source, collision)).toThrow(
      /duplicate Polygon filename/
    );
    const sudoku = path.join(camp, 'C0005 - Sudoku');
    const missing = JSON.parse(
      fs.readFileSync(path.join(sudoku, 'Config.json'), 'utf8')
    ) as ConfigFile;
    missing.solutions[0].source = 'solutions/absent';
    expect(() => preparePolygonExport(sudoku, missing)).toThrow(
      /main output missing/
    );
  }
);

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
