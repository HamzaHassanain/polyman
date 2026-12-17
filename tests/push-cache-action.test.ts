import { afterEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  remotePushProblemAction,
  remoteCommitProblemAction,
} from '../src/actions';
import { report } from '../src/report';
import { fmt } from '../src/formatter';
vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: () => ({
    apiKey: 'account-test',
    secret: 'secret-test',
  }),
}));
const roots: string[] = [];
afterEach(() => {
  report.reset();
  fmt.setOutput('stdout');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'push-cache-action-'));
  roots.push(root);
  const config = {
    name: 'cached',
    problemId: 123,
    timeLimit: 1000,
    memoryLimit: 256,
    inputFile: 'stdin',
    outputFile: 'stdout',
    statements: {},
    tags: ['math'],
  };
  fs.writeFileSync(path.join(root, 'Config.json'), JSON.stringify(config));
  const calls: string[] = [];
  let revision = 1;
  let modified = false;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const method = url.split('/').pop()!;
      calls.push(method);
      let result: unknown = {};
      if (method === 'problems.list')
        result = [{ id: 123, revision, modified, deleted: false }];
      else if (method === 'problem.commitChanges') {
        revision++;
        modified = false;
      } else modified = true;
      return Promise.resolve({
        json: () => Promise.resolve({ status: 'OK', result }),
      });
    })
  );
  return { root, config, calls };
}
it('skips repeated successful writes, uploads changed sections and supports --force after a local commit', async () => {
  const { root, config, calls } = fixture();
  const options = { info: true, metadata: true };
  await remotePushProblemAction(root, options);
  expect(calls.filter(c => c !== 'problems.list')).toEqual([
    'problem.updateInfo',
    'problem.saveTags',
  ]);
  calls.length = 0;
  await remotePushProblemAction(root, options);
  expect(calls.every(c => c === 'problems.list')).toBe(true);
  config.tags = ['dp'];
  fs.writeFileSync(path.join(root, 'Config.json'), JSON.stringify(config));
  calls.length = 0;
  await remotePushProblemAction(root, options);
  expect(calls.filter(c => c !== 'problems.list')).toEqual([
    'problem.saveTags',
  ]);
  await remoteCommitProblemAction(root, 'commit cached changes');
  calls.length = 0;
  await remotePushProblemAction(root, options);
  expect(calls.every(c => c === 'problems.list')).toBe(true);
  calls.length = 0;
  await remotePushProblemAction(root, { ...options, force: true });
  expect(calls.filter(c => c !== 'problems.list')).toEqual([
    'problem.updateInfo',
    'problem.saveTags',
  ]);
});
it('reports cached actions in JSON and sends tagged progress through stderr', async () => {
  const { root } = fixture();
  await remotePushProblemAction(root, { info: true });
  const write = vi.spyOn(fs, 'writeSync').mockReturnValue(1_000_000);
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  await remotePushProblemAction(root, { info: true, json: true });
  const jsonWrites = write.mock.calls.filter(
    call => call[0] === process.stdout.fd
  );
  expect(jsonWrites).toHaveLength(1);
  const output = JSON.parse(String(jsonWrites[0][1])) as {
    ok: boolean;
    actions: { action: string; component: string }[];
  };
  expect(output.ok).toBe(true);
  expect(output.actions).toContainEqual({
    component: 'info',
    name: 'info',
    action: 'cached',
    ok: true,
  });
  expect(
    stderr.mock.calls.some(call =>
      String(call[0]).includes('[PUSH][INFO][CACHED]')
    )
  ).toBe(true);
  expect(stdout).not.toHaveBeenCalled();
});

it('shows commit start, success and failure tags without skipping commits', async () => {
  const { root } = fixture();
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation(line => {
    lines.push(String(line));
  });
  await remoteCommitProblemAction(root, 'commit');
  expect(lines.some(line => line.includes('[COMMIT][#123][START]'))).toBe(true);
  expect(lines.some(line => line.includes('[COMMIT][#123][OK]'))).toBe(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({
        json: () => Promise.resolve({ status: 'FAILED', comment: 'denied' }),
      })
    )
  );
  await expect(
    remoteCommitProblemAction(root, 'retry explicitly')
  ).rejects.toThrow('denied');
  expect(lines.some(line => line.includes('[COMMIT][PROBLEM][FAILED]'))).toBe(
    true
  );
});

it('does not create or update a push cache during a dry run', async () => {
  const { root, calls } = fixture();
  fs.writeFileSync(
    path.join(root, 'Config.json'),
    JSON.stringify({ name: 'fresh', solutions: [], statements: {} })
  );
  await remotePushProblemAction(root, { info: true, dryRun: true });
  expect(calls).toEqual([]);
  expect(fs.existsSync(path.join(root, '.polyman/cache/push.json'))).toBe(
    false
  );
});
