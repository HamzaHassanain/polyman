import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../../src/types';
import { compileTaskSolution } from '../../src/helpers/task-compile';
import { executor } from '../../src/executor';
import { getCompiledCommandToRun } from '../../src/helpers/utils';

let dir: string;
const cwd = process.cwd();
const solution = { name: 'main', source: 'model.cpp', tag: 'MA' as const };
let config: ConfigFile;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-link-'));
  process.chdir(dir);
  config = {
    taskType: 'function',
    interactive: false,
    grader: { sources: ['grader.cpp'], includeDirectories: ['include'] },
  } as ConfigFile;
  fs.writeFileSync('Config.json', JSON.stringify(config));
  fs.mkdirSync('include');
  fs.writeFileSync('include/task.h', '#define SCALE 2\nint answer();\n');
  fs.writeFileSync(
    'grader.cpp',
    '#include "task.h"\n#include <iostream>\nint main(){std::cout<<answer()*SCALE;}'
  );
  fs.writeFileSync('model.cpp', '#include "task.h"\nint answer(){return 7;}');
});
afterEach(async () => {
  await executor.cleanup();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
it('links graders, resolves headers and rebuilds after grader/header changes', async () => {
  await compileTaskSolution(config, solution);
  expect(
    (
      await executor.execute(getCompiledCommandToRun(solution), {
        timeout: 2000,
        silent: true,
      })
    ).stdout
  ).toBe('14');
  fs.writeFileSync('include/task.h', '#define SCALE 3\nint answer();\n');
  await compileTaskSolution(config, solution);
  expect(
    (
      await executor.execute(getCompiledCommandToRun(solution), {
        timeout: 2000,
        silent: true,
      })
    ).stdout
  ).toBe('21');
  fs.writeFileSync(
    'grader.cpp',
    '#include "task.h"\n#include <iostream>\nint main(){std::cout<<answer()*SCALE+1;}'
  );
  await compileTaskSolution(config, solution);
  expect(
    (
      await executor.execute(getCompiledCommandToRun(solution), {
        timeout: 2000,
        silent: true,
      })
    ).stdout
  ).toBe('22');
}, 20000);
it('skips output-only source compilation and rejects non-C++ linked submissions', async () => {
  await expect(
    compileTaskSolution(
      { ...config, taskType: 'output-only' },
      { ...solution, source: 'answers' }
    )
  ).resolves.toBeUndefined();
  await expect(
    compileTaskSolution(config, { ...solution, source: 'model.py' })
  ).rejects.toThrow(/C\+\+/);
});
