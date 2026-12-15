import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import execa from 'execa';
import { CommandExecutor } from '../src/executor';
vi.mock('execa', () => ({ default: vi.fn() }));
function child() {
  let resolve!: (value: unknown) => void;
  const events = new EventEmitter();
  const process = Object.assign(
    new Promise<unknown>(r => {
      resolve = r;
    }),
    {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      pid: undefined,
      exitCode: null as number | null,
      signalCode: null,
      once: events.once.bind(events),
      kill: () => false,
    }
  );
  return {
    process,
    exit(code: number) {
      process.exitCode = code;
      events.emit('exit', code, null);
    },
    finish(stderr = '') {
      resolve({
        stdout: '',
        stderr,
        exitCode: process.exitCode,
        signal: undefined,
        failed: process.exitCode !== 0,
      });
    },
  };
}
it('uses native exit order when judge rejection is collected after the EOF-induced student exit', async () => {
  const student = child(),
    judge = child();
  vi.mocked(execa)
    .mockReturnValueOnce(student.process as never)
    .mockReturnValueOnce(judge.process as never);
  const result = new CommandExecutor().executeInteractive('student', 'judge', {
    timeout: 1000,
  });
  judge.exit(1);
  student.exit(1);
  student.finish();
  await Promise.resolve();
  judge.finish('wrong answer');
  expect((await result).stoppedBy).toBe('judge');
});
it('keeps a student crash authoritative when it precedes the judge EOF rejection', async () => {
  const student = child(),
    judge = child();
  vi.mocked(execa)
    .mockReturnValueOnce(student.process as never)
    .mockReturnValueOnce(judge.process as never);
  const result = new CommandExecutor().executeInteractive('student', 'judge', {
    timeout: 1000,
  });
  student.exit(42);
  judge.exit(1);
  judge.finish('EOF');
  await Promise.resolve();
  student.finish();
  expect((await result).stoppedBy).toBe('solution');
});
it('does not treat earlier positive judge points as a reason to hide a student crash', async () => {
  const student = child(),
    judge = child();
  vi.mocked(execa)
    .mockReturnValueOnce(student.process as never)
    .mockReturnValueOnce(judge.process as never);
  const result = new CommandExecutor().executeInteractive('student', 'judge', {
    timeout: 1000,
    judgeAccepted: r => r.exitCode === 7,
  });
  judge.exit(7);
  student.exit(42);
  student.finish();
  await Promise.resolve();
  judge.finish('points 0.5');
  expect((await result).stoppedBy).toBe('solution');
});

it('recognizes judge EOF before student failure even when native exit notifications are reversed', async () => {
  const student = child(),
    judge = child();
  vi.mocked(execa)
    .mockReturnValueOnce(student.process as never)
    .mockReturnValueOnce(judge.process as never);
  const result = new CommandExecutor().executeInteractive('student', 'judge', {
    timeout: 1000,
  });
  judge.process.stdout.end();
  await new Promise<void>(resolve => setImmediate(resolve));
  student.exit(1);
  judge.exit(1);
  student.finish();
  await Promise.resolve();
  judge.finish('wrong answer');
  expect((await result).stoppedBy).toBe('judge');
});
