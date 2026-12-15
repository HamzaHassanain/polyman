import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execute = promisify(execFile);
const root = path.resolve(
  __dirname,
  '../../test/Jotes_Camp_2_POSN___2026/Set 1 - Inductory Problems'
);
const cli = path.resolve(__dirname, '../dist/cli.js');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});
interface Result {
  ok: boolean;
  solutions: {
    name: string;
    matchesTag: boolean;
    score?: number;
    maxScore?: number;
    tests: { verdict: string }[];
  }[];
}
describe.skipIf(!fs.existsSync(root))(
  'C0001–C0005 compiled CLI regression fixtures',
  () => {
    for (const [id, expected] of [
      ['C0001', undefined],
      ['C0002', 100],
      ['C0003', 100],
      ['C0004', 100],
      ['C0005', 100],
    ] as const) {
      it(`${id} verifies reference and adversarial submissions`, async () => {
        const source = fs.readdirSync(root).find(name => name.startsWith(id))!;
        expect(fs.existsSync(path.join(root, source, 'Config.json'))).toBe(
          true
        );
        const work = fs.mkdtempSync(path.join(os.tmpdir(), `polyman-${id}-`));
        dirs.push(work);
        fs.cpSync(path.join(root, source), work, {
          recursive: true,
          filter: file =>
            !['.polyman', 'testsets', 'solutions-outputs'].includes(
              path.basename(file)
            ),
        });
        if (id === 'C0002') {
          fs.writeFileSync(
            path.join(work, 'grader/api-contract.cpp'),
            '#include "axb.h"\n#include <type_traits>\nstatic_assert(sizeof(long long)>=8);\nstatic_assert(std::is_same_v<decltype(&AxB), int (*)(long long,long long)>);\n'
          );
          await execute(
            'g++',
            [
              '-std=c++17',
              '-I',
              'grader',
              '-fsyntax-only',
              'grader/api-contract.cpp',
            ],
            { cwd: work }
          );
          const inputs = fs
            .readdirSync(path.join(work, 'manual/tests'))
            .filter(file => file.endsWith('.in'));
          const values = inputs.flatMap(file =>
            fs
              .readFileSync(path.join(work, 'manual/tests', file), 'utf8')
              .trim()
              .split(/\s+/)
              .slice(1)
              .map(value => BigInt(value))
          );
          expect(
            values.every(value => value >= 1n && value <= 1000000000000000000n)
          ).toBe(true);
          expect(values).toContain(1000000000000000000n);
        }
        if (id === 'C0005') {
          await execute(
            'g++',
            [
              '-O2',
              '-std=c++17',
              'solutions/mainsol.cpp',
              '-o',
              'solutions/mainsol',
            ],
            { cwd: work }
          );
          for (let index = 1; index <= 5; index++) {
            const stem = String(index).padStart(2, '0');
            const child = execFile(path.join(work, 'solutions/mainsol'), [], {
              cwd: work,
            });
            const solved = new Promise<string>((resolve, reject) => {
              let output = '';
              child.stdout!.on('data', data => {
                output += String(data);
              });
              child.on('error', reject);
              child.on('close', code =>
                code === 0
                  ? resolve(output)
                  : reject(new Error('Sudoku model failed'))
              );
            });
            child.stdin!.end(
              fs.readFileSync(path.join(work, `manual/tests/${stem}.in`))
            );
            fs.writeFileSync(
              path.join(work, `solutions/answers/${stem}.out`),
              await solved
            );
          }
        }
        if (
          ['C0002', 'C0003', 'C0004'].includes(id) &&
          process.platform !== 'win32'
        ) {
          const att = path.join(work, 'attachments');
          await execute('/bin/sh', ['compile.sh', '../solutions/main.cpp'], {
            cwd: att,
          });
          const child = execFile(
            path.join(att, 'run'),
            id === 'C0004' ? ['alice'] : [],
            { cwd: att }
          );
          const answer = new Promise<string>((resolve, reject) => {
            let output = '';
            child.stdout!.on('data', data => {
              output += String(data);
            });
            child.on('error', reject);
            child.on('close', code =>
              code === 0
                ? resolve(output)
                : reject(new Error('Attachment grader failed'))
            );
          });
          child.stdin!.end(fs.readFileSync(path.join(att, 'sample.in')));
          const output = await answer;
          if (id === 'C0002') expect(output).toBe('4489\n0\n');
          if (id === 'C0003') expect(output).toBe('5\n');
          if (id === 'C0004') expect(output.trim()).toMatch(/^[a-z]{1,4}$/);
          if (id === 'C0004') {
            expect(
              (await execute('/bin/sh', ['run.sh'], { cwd: att })).stdout
            ).toMatch(/\n67\n$/);
            for (const bad of ['whitespace', 'empty']) {
              await execute(
                '/bin/sh',
                ['compile.sh', `../solutions/${bad}.cpp`],
                { cwd: att }
              );
              expect(
                (await execute('/bin/sh', ['run.sh'], { cwd: att })).stdout
              ).toBe('INVALID\n0\n');
            }
          }
        }
        const { stdout } = await execute(
          process.execPath,
          [cli, 'verify', '--json'],
          {
            cwd: work,
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, POLYMAN_COMPILE_TIMEOUT_MS: '60000' },
          }
        ).catch((error: Error & { stdout?: string; stderr?: string }) => {
          throw new Error(
            `${error.message}\n${error.stdout}\n${error.stderr}`,
            { cause: error }
          );
        });
        const result = JSON.parse(stdout) as Result;
        expect(result.ok).toBe(true);
        expect(result.solutions.length).toBeGreaterThan(1);
        expect(result.solutions.every(s => s.matchesTag)).toBe(true);
        const main = result.solutions.find(s => s.name === 'main')!;
        expect(main.tests.every(t => t.verdict === 'OK')).toBe(true);
        if (expected !== undefined) expect(main.score).toBe(expected);
        if (id === 'C0002') {
          for (const [index, limit] of [
            [5, 1000n],
            [6, 1000000000n],
            [7, 1000000000000000000n],
          ] as const) {
            const input = fs
              .readFileSync(
                path.join(work, `testsets/tests/test${index}.txt`),
                'utf8'
              )
              .trim()
              .split(/\s+/)
              .map(value => BigInt(value));
            expect(input[0]).toBe(100n);
            expect(input).toHaveLength(201);
            expect(input.slice(1).every(v => v >= 1n && v <= limit)).toBe(true);
            expect(input.slice(1)).toContain(limit);
            const output = fs
              .readFileSync(
                path.join(
                  work,
                  `solutions-outputs/main/tests/output_test${index}.txt`
                ),
                'utf8'
              )
              .trim()
              .split(/\s+/)
              .slice(2)
              .map(value => BigInt(value));
            const products = Array.from(
              { length: 100 },
              (_, i) => (input[2 * i + 1] * input[2 * i + 2]) % 1000000007n
            );
            expect(output).toEqual(products);
          }
        }
        if (id === 'C0005') {
          const run = await execute(
            process.execPath,
            [
              cli,
              'run',
              'main',
              '--testset',
              'tests',
              '--index',
              '1',
              '--json',
            ],
            { cwd: work, timeout: 30000 }
          );
          const data = JSON.parse(run.stdout) as {
            scores: { score: number; maxScore: number }[];
          };
          expect(data.scores).toEqual([
            { solution: 'main', score: 20, maxScore: 20 },
          ]);
        }

        if (id === 'C0003') {
          const byGroup = await execute(
            process.execPath,
            [
              cli,
              'run',
              'main',
              '--testset',
              'tests',
              '--group',
              '3',
              '--json',
            ],
            { cwd: work }
          );
          const byIndex = await execute(
            process.execPath,
            [
              cli,
              'run',
              'main',
              '--testset',
              'tests',
              '--index',
              '3',
              '--json',
            ],
            { cwd: work }
          );
          expect(
            (JSON.parse(byGroup.stdout) as { summary: { total: number } })
              .summary.total
          ).toBe(7);
          expect(
            (JSON.parse(byIndex.stdout) as { summary: { total: number } })
              .summary.total
          ).toBe(1);
          fs.rmSync(path.join(work, 'testsets'), {
            recursive: true,
            force: true,
          });
          await execute(
            process.execPath,
            [cli, 'generate', '--testset', 'tests', '--group', '3'],
            { cwd: work }
          );
          expect(
            fs.readdirSync(path.join(work, 'testsets/tests')).sort()
          ).toEqual([
            'test10.txt',
            'test11.txt',
            'test12.txt',
            'test6.txt',
            'test7.txt',
            'test8.txt',
            'test9.txt',
          ]);
        }
        if (id === 'C0003')
          expect(
            result.solutions.find(s => s.name === 'linear')?.score
          ).toBeCloseTo(55);
        if (id === 'C0004')
          expect(
            result.solutions.find(s => s.name === 'unary')?.score
          ).toBeCloseTo(50);
      }, 120000);
    }
  }
);
