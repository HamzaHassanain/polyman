import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../../src/types';
import type { TestResult } from '../../src/types';
import {
  judgeTaskTest,
  scoreTaskResults,
  matchesTaskTag,
} from '../../src/helpers/task-runner';
import { executor } from '../../src/executor';
import { getCompiledCommandToRun } from '../../src/helpers/utils';

// This sandbox reports EPERM for synchronous interpreter probes even when Python
// runs successfully. Bypass only discovery; all judge/contestant processes are real.
vi.mock('../../src/helpers/utils', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../src/helpers/utils')>();
  return {
    ...actual,
    getCompiledCommandToRun: (object: { source: string }) =>
      object.source.endsWith('.py')
        ? `python3 ${JSON.stringify(path.resolve(object.source))}`
        : actual.getCompiledCommandToRun(object as never),
  };
});

const cwd = process.cwd();
let dir: string;
let config: ConfigFile;
const candidate = { name: 'candidate', source: 'answers', tag: 'OK' as const };
function write(file: string, contents: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-task-'));
  process.chdir(dir);
  write('testsets/tests/test1.txt', '41\n');
  write('manual/01.in', '41\n');
  write('manual/01.out', '42\n');
  write('answers/01.out', '42\n');
  write(
    'checker.py',
    `import sys
_,i,o,a=sys.argv
if open(o).read().strip()!=open(a).read().strip():
 print('wrong',file=sys.stderr)
 sys.exit(1)
`
  );
  config = {
    name: 'task',
    taskType: 'output-only',
    interactive: false,
    timeLimit: 5000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    statements: {},
    solutions: [candidate],
    checker: { name: 'checker', source: 'checker.py' },
    validator: { name: 'v', source: '' },
    testsets: [
      {
        name: 'tests',
        manualTests: [
          {
            index: 1,
            input: 'manual/01.in',
            output: 'manual/01.out',
            points: 20,
          },
        ],
      },
    ],
  };
  write('Config.json', JSON.stringify(config));
});
afterEach(async () => {
  await executor.cleanup();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
describe('task judging', () => {
  it('judges original-basename answer files without executing them', async () => {
    expect(
      await judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).toMatchObject({ verdict: 'OK', score: 1 });
    write('answers/01.out', '0');
    expect(
      await judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).toMatchObject({ verdict: 'WA', score: 0 });
    fs.unlinkSync('answers/01.out');
    expect(
      await judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).toMatchObject({
      verdict: 'WA',
      message: expect.stringMatching(/missing/i) as unknown,
    });
    expect(
      fs.existsSync('solutions-outputs/candidate/tests/output_test1.txt')
    ).toBe(false);
  });
  it('never substitutes a different filename for a missing declared manual answer', async () => {
    fs.unlinkSync('answers/01.out');
    write('answers/1.out', '42');
    expect(
      await judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).toMatchObject({ verdict: 'WA' });
  });
  it('preserves testlib fractional points and rejects malformed scores or judge failures', async () => {
    write(
      'checker.py',
      `import sys
print('points 0.25 partial',file=sys.stderr)
sys.exit(7)
`
    );
    expect(
      await judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).toMatchObject({ verdict: 'PARTIAL', score: 0.25 });
    for (const result of ['points NaN', 'points 2']) {
      write(
        'checker.py',
        `import sys
print(${JSON.stringify(result)},file=sys.stderr)
sys.exit(7)
`
      );
      await expect(
        judgeTaskTest(config, candidate, config.testsets![0], 1)
      ).rejects.toThrow(/score|points/);
    }
    write(
      'checker.py',
      `import sys
print('broken checker',file=sys.stderr)
sys.exit(3)
`
    );
    await expect(
      judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).rejects.toThrow(/judge|checker/i);
  });
  it('requires jury answers instead of accepting missing test data as contestant WA', async () => {
    fs.unlinkSync('manual/01.out');
    await expect(
      judgeTaskTest(config, candidate, config.testsets![0], 1)
    ).rejects.toThrow(/answer|output/i);
  });
  it('runs communication phases in separate processes and working directories', async () => {
    write(
      'phase.py',
      `import sys,os
b=sys.stdin.read()
if sys.argv[1]=='send':
 secret=42
 open('secret','w').write('42')
 print(int(b)+1)
else:
 if 'secret' in globals() or os.path.exists('secret'): sys.exit(2)
 print(b)
`
    );
    const communication = {
      ...config,
      taskType: 'communication' as const,
      grader: { sources: ['g.cpp'] },
      communication: { phases: [{ args: ['send'] }, { args: ['receive'] }] },
    };
    expect(
      await judgeTaskTest(
        communication,
        { ...candidate, source: 'phase.py' },
        config.testsets![0],
        1
      )
    ).toMatchObject({ verdict: 'OK' });
    expect(fs.existsSync('secret')).toBe(false);
  });
});
describe('live interaction', () => {
  function commands(student: string, judge: string) {
    write('student.py', student);
    write('judge.py', judge);
    return [
      getCompiledCommandToRun({ ...candidate, source: 'student.py' }),
      getCompiledCommandToRun({ ...candidate, source: 'judge.py' }),
    ] as const;
  }
  it('connects both directions and preserves the interactor verdict', async () => {
    const [student, judge] = commands(
      `print(int(input())+1,flush=True)
`,
      `import sys
print(41,flush=True)
sys.exit(0 if int(input())==42 else 1)
`
    );
    const result = await executor.executeInteractive(student, judge, {
      timeout: 1000,
      silent: true,
    });
    expect(result.judge.exitCode).toBe(0);
    expect(result.solution.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
  });
  it('kills a waiting solution when the judge rejects without misreporting timeout', async () => {
    const [student, judge] = commands(
      `import time
time.sleep(60)
`,
      `import sys
print('wrong',file=sys.stderr)
sys.exit(1)
`
    );
    const result = await executor.executeInteractive(student, judge, {
      timeout: 1000,
      silent: true,
    });
    expect(result.judge.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
    expect(result.stoppedBy).toBe('judge');
  });
  it('does not hide a contestant crash behind interactor success', async () => {
    const [student, judge] = commands(
      `import sys
sys.exit(11)
`,
      `import sys
sys.stdin.read()
`
    );
    const result = await executor.executeInteractive(student, judge, {
      timeout: 1000,
      silent: true,
    });
    expect(result.solution.exitCode).toBe(11);
    expect(result.stoppedBy).toBe('solution');
  });
  it('bounds a deadlocked interaction and releases both processes', async () => {
    const [student, judge] = commands(
      `import time
time.sleep(60)
`,
      `import time
time.sleep(60)
`
    );
    const result = await executor.executeInteractive(student, judge, {
      timeout: 100,
      silent: true,
    });
    expect(result.timedOut).toBe(true);
    expect(result.solution.success).toBe(false);
    expect(result.judge.success).toBe(false);
  });
});
it('aggregates minimum/all-or-nothing groups separately from verdict tags', () => {
  const c = {
    ...config,
    testsets: [
      {
        name: 'tests',
        groups: [
          { name: 'a', points: 20, scoring: 'all-or-nothing' as const },
          { name: 'b', points: 80, scoring: 'minimum' as const },
        ],
      },
    ],
  };
  const tests: TestResult[] = [
    {
      testset: 'tests',
      group: 'a',
      index: 1,
      verdict: 'OK',
      timeMs: 0,
      message: '',
      score: 1,
    },
    {
      testset: 'tests',
      group: 'b',
      index: 2,
      verdict: 'PARTIAL',
      timeMs: 0,
      message: '',
      score: 0.5,
    },
    {
      testset: 'tests',
      group: 'b',
      index: 3,
      verdict: 'PARTIAL',
      timeMs: 0,
      message: '',
      score: 0.75,
    },
  ];
  expect(scoreTaskResults(c, tests)).toEqual({ score: 60, maxScore: 100 });
  expect(matchesTaskTag('MA', tests)).toBe(false);
  expect(matchesTaskTag('OK', tests)).toBe(false);
  expect(matchesTaskTag('WA', tests)).toBe(false);
  expect(matchesTaskTag('RJ', [{ ...tests[0], verdict: 'WA' }])).toBe(true);
  expect(matchesTaskTag('TO', [{ ...tests[0], verdict: 'WA' }])).toBe(false);
});

it('requires explicit output-only jury data even when previous MA artifacts exist', async () => {
  const main = { ...candidate, tag: 'MA' as const };
  config.solutions = [main];
  await judgeTaskTest(config, main, config.testsets![0], 1);
  delete config.testsets![0].manualTests![0].output;
  await expect(
    judgeTaskTest(config, main, config.testsets![0], 1)
  ).rejects.toThrow(/jury|answer/i);
});
it('does not award positive interactor points before a contestant later crashes', async () => {
  write(
    'late.py',
    `import time,sys\nprint('done',flush=True)\ntime.sleep(0.1)\nsys.exit(42)\n`
  );
  for (const score of [1, 0.5]) {
    write(
      'judge.py',
      `import sys\ninput()\nprint('points ${score} correct',file=sys.stderr)\nsys.exit(7)\n`
    );
    const live = {
      ...config,
      taskType: 'interactive' as const,
      interactive: true,
      interactor: { name: 'judge', source: 'judge.py' },
    };
    expect(
      await judgeTaskTest(
        live,
        { ...candidate, source: 'late.py' },
        config.testsets![0],
        1
      )
    ).toMatchObject({ verdict: 'RTE' });
  }
});

it('aborts for an independent interactor crash even if the contestant also failed', async () => {
  const crashed = {
    exitCode: 42,
    success: false,
    stdout: '',
    stderr: 'student crash',
  };
  const spy = vi.spyOn(executor, 'executeInteractive').mockResolvedValue({
    solution: crashed,
    judge: { ...crashed, exitCode: 139, stderr: 'judge crash' },
    stoppedBy: 'solution',
    timedOut: false,
  });
  try {
    const live = {
      ...config,
      taskType: 'interactive' as const,
      interactive: true,
      interactor: { name: 'judge', source: 'judge.py' },
    };
    write('student.py', '');
    write('judge.py', '');
    await expect(
      judgeTaskTest(
        live,
        { ...candidate, source: 'student.py' },
        config.testsets![0],
        1
      )
    ).rejects.toThrow(/judge/i);
  } finally {
    spy.mockRestore();
  }
});
