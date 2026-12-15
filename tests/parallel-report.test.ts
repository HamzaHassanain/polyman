import { afterEach, expect, it, vi } from 'vitest';
import { report } from '../src/report';
import { fmt } from '../src/formatter';
import type { RemoteReport } from '../src/types';

afterEach(() => {
  report.reset();
  vi.restoreAllMocks();
});
it('isolates overlapping reports, error sinks, credentials and output routing', async () => {
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  fmt.setOutput('stderr');
  const run = (id: number) =>
    report.capture(async () => {
      report.startRemote('remote pull');
      report.setProblemId(id);
      report.setSecrets(['secret-' + id]);
      fmt.setErrorSink(message => report.addError(message));
      await new Promise<void>(resolve => setImmediate(resolve));
      fmt.error(`failure ${id}: secret-${id}`);
      report.finish(false, 4);
    });
  const results = await Promise.all([run(1), run(2), run(3)]);
  for (const [i, result] of results.entries()) {
    const document = result.document as RemoteReport;
    expect(document.problemId).toBe(i + 1);
    expect(document.errors).toEqual([`failure ${i + 1}: [REDACTED]`]);
  }
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr.mock.calls.map(call => call.join(' '))).toEqual([
    'failure 1: [REDACTED]',
    'failure 2: [REDACTED]',
    'failure 3: [REDACTED]',
  ]);
  expect(report.isActive()).toBe(false);
  expect(fmt.getOutput()).toBe('stderr');
});
