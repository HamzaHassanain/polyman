import { afterEach, expect, it, vi } from 'vitest';
import { execFile } from 'child_process';
import { verifyLocalBeforePush } from '../../../src/helpers/remote/local-verification';
import type ConfigFile from '../../../src/types';
vi.mock('child_process', () => ({ execFile: vi.fn() }));
afterEach(() => vi.clearAllMocks());
const config = {
  checker: { source: 'checker.cpp', testsFilePath: 'checker/tests.json' },
  validator: { testsFilePath: 'validator/tests.json' },
} as ConfigFile;
function outcome(ok: boolean, extras = {}) {
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    _args: string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    callback(
      ok ? null : new Error('failed'),
      JSON.stringify({ ok, ...extras }),
      'private source excerpts must not be returned'
    );
    return { stdin: { end: vi.fn() } };
  }) as unknown as typeof execFile);
}
it('automatically regenerates and verifies tests, then runs configured checker and validator self-tests', async () => {
  outcome(true);
  const result = await verifyLocalBeforePush('/problem', config);
  expect(result.ok).toBe(true);
  expect(vi.mocked(execFile).mock.calls.map(call => call[1])).toEqual([
    [expect.stringMatching(/cli\.js$/), 'verify', '--json'],
    [expect.stringMatching(/cli\.js$/), 'test', 'checker', '--json'],
    [expect.stringMatching(/cli\.js$/), 'test', 'validator', '--json'],
  ]);
});
it('stops immediately when a model fails and never exposes raw private diagnostics', async () => {
  outcome(false, {
    failedStep: 'judge-tests',
    errors: ['private key in source'],
  });
  const result = await verifyLocalBeforePush('/problem', config);
  expect(result.ok).toBe(false);
  expect(result.checks).toHaveLength(1);
  expect(result.checks[0].diagnostics.join(' ')).toMatch(/judge-tests/);
  expect(JSON.stringify(result)).not.toContain('private key in source');
  expect(JSON.stringify(result)).not.toContain(
    'private source excerpts must not be returned'
  );
  expect(execFile).toHaveBeenCalledTimes(1);
});
it('does not claim success from an unreadable child report', async () => {
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    _args: string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    callback(null, 'not JSON', '');
    return { stdin: { end: vi.fn() } };
  }) as unknown as typeof execFile);
  expect((await verifyLocalBeforePush('/problem', config)).ok).toBe(false);
});
