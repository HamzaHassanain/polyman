import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execute = promisify(execFile);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-prepare-cli-'));
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
it('prepares and verifies the whole collection with one command and one JSON document', async () => {
  for (const name of ['A', 'B']) {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, 'manual'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'answers'));
    fs.writeFileSync(
      path.join(dir, 'task.tex'),
      String.raw`\begin{problem}{ไทย}{stdin}{stdout}{1 second}{256 megabytes}{C001 - Entire English Name}\end{problem}`
    );
    fs.writeFileSync(path.join(dir, 'manual/01.in'), '41');
    fs.writeFileSync(path.join(dir, 'manual/01.ans'), '42');
    fs.writeFileSync(path.join(dir, 'answers/01.out'), '42');
    fs.writeFileSync(
      path.join(dir, 'checker.cpp'),
      '#include <fstream>\nint main(int,char**v){int a=0,b=0;std::ifstream(v[2])>>a;std::ifstream(v[3])>>b;return a==b?0:1;}'
    );
    fs.writeFileSync(
      path.join(dir, 'Config.json'),
      JSON.stringify({
        name: 'a',
        taskType: 'output-only',
        interactive: false,
        timeLimit: 1000,
        memoryLimit: 256,
        inputFile: 'stdin',
        outputFile: 'stdout',
        statements: {},
        solutions: [{ name: 'main', source: 'answers', tag: 'MA' }],
        checker: { name: 'checker', source: 'checker.cpp' },
        testsets: [
          {
            name: 'tests',
            manualTests: [
              { index: 1, input: 'manual/01.in', output: 'manual/01.ans' },
            ],
          },
        ],
      })
    );
  }
  const result = await execute(
    process.execPath,
    [
      path.resolve(__dirname, '../../dist/cli.js'),
      'prepare',
      root,
      '--verify',
      '--json',
    ],
    {
      cwd: root,
      timeout: 30000,
      env: { ...process.env, POLYMAN_THEME: 'dark', NO_COLOR: '1' },
    }
  );
  expect(result.stdout, result.stderr).not.toBe('');
  const json = JSON.parse(result.stdout) as {
    ok: boolean;
    changed: number;
    verification: { ok: boolean }[];
  };
  expect(json.ok).toBe(true);
  expect(json.changed).toBe(2);
  expect(json.verification).toEqual([
    { path: path.join(root, 'A'), ok: true },
    { path: path.join(root, 'B'), ok: true },
  ]);
  expect(fs.existsSync(path.join(root, 'A/manual/01.ans'))).toBe(false);
}, 30000);
