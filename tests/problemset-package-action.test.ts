import { afterEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { remotePackageProblemAction } from '../src/actions';
import { report } from '../src/report';
import { fmt } from '../src/formatter';
import * as steps from '../src/steps';
import type { ProblemsetPackageReport } from '../src/types';

vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: vi.fn(() => ({ apiKey: 'key', secret: 'secret' })),
  stepInitializeSDK: vi.fn(() => ({})),
  stepBuildPackage: vi.fn(() =>
    Promise.resolve({
      id: 900,
      state: 'READY',
      comment: '',
    })
  ),
}));
const roots: string[] = [];
afterEach(() => {
  report.reset();
  fmt.setOutput('stdout');
  vi.restoreAllMocks();
  vi.mocked(steps.stepBuildPackage)
    .mockReset()
    .mockResolvedValue({ id: 900, state: 'READY', comment: '' });
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-package-'));
  roots.push(root);
  for (const [i, name] of ['b', 'a', 'c'].entries()) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(
      path.join(root, name, 'Config.json'),
      JSON.stringify({ name, problemId: 100 + i })
    );
  }
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({
      version: 1,
      kind: 'problemset',
      name: 'Camp',
      entries: ['b', 'a', 'c'].map(id => ({ id, path: id })),
    })
  );
  return root;
}
it.each(['folder', 'manifest'])(
  'packages every member from a %s, emits one JSON document',
  async mode => {
    const root = fixture();
    const writes = vi.spyOn(fs, 'writeSync').mockReturnValue(1000000);
    await remotePackageProblemAction(
      mode === 'folder' ? root : path.join(root, 'Problemset.json'),
      'full',
      { json: true }
    );
    expect(
      vi.mocked(steps.stepBuildPackage).mock.calls.map(args => args[2])
    ).toEqual([100, 101, 102]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(writes.mock.calls[0][1]))).toMatchObject({
      command: 'remote package',
      scope: 'problemset',
      packageType: 'full',
      summary: { total: 3, succeeded: 3, failed: 0 },
    });
  }
);
it('continues after a build failure without retrying it', async () => {
  const root = fixture();
  vi.mocked(steps.stepBuildPackage).mockRejectedValueOnce(
    new Error('Verification failed')
  );
  const writes = vi.spyOn(fs, 'writeSync').mockReturnValue(1000000);
  await expect(
    remotePackageProblemAction(root, 'full', { json: true })
  ).rejects.toThrow(/failed to package/);
  expect(steps.stepBuildPackage).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(writes.mock.calls[0][1]))).toMatchObject({
    ok: false,
    summary: { total: 3, succeeded: 2, failed: 1 },
  });
});
it('rejects missing IDs before starting any package', async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, 'c/Config.json'), '{"name":"c"}');
  vi.spyOn(fs, 'writeSync').mockReturnValue(1000000);
  await expect(
    remotePackageProblemAction(root, 'full', { json: true })
  ).rejects.toThrow(/Missing Polygon problemId/);
  expect(steps.stepBuildPackage).not.toHaveBeenCalled();
});
it('preserves single-problem package behavior', async () => {
  await remotePackageProblemAction('123', 'full');
  expect(vi.mocked(steps.stepBuildPackage).mock.calls[0][2]).toBe(123);
});

it('does not report a failed returned package state as successful', async () => {
  vi.mocked(steps.stepBuildPackage).mockResolvedValueOnce({
    id: 901,
    state: 'FAILED',
    comment: 'Bad model',
  });
  await expect(remotePackageProblemAction('123', 'full')).rejects.toThrow(
    /Bad model/
  );
});

it('starts all builds before waiting, and preserves manifest order when they finish out of order', async () => {
  const root = fixture();
  const writes = vi.spyOn(fs, 'writeSync').mockReturnValue(1000000);
  let released = false;
  const pending: {
    id: number;
    resolve: (value: { id: number; state: string; comment: string }) => void;
  }[] = [];
  vi.mocked(steps.stepBuildPackage).mockImplementation(
    async (_step, _sdk, id) => {
      if (released) return { id: id + 800, state: 'READY', comment: '' };
      return new Promise(resolve => {
        pending.push({ id, resolve });
      });
    }
  );
  const running = remotePackageProblemAction(root, 'full', { json: true });
  try {
    await vi.waitFor(() => expect(pending).toHaveLength(3), { timeout: 250 });
    expect(
      new Set(vi.mocked(steps.stepBuildPackage).mock.calls.map(args => args[1]))
        .size
    ).toBe(3);
  } finally {
    released = true;
    for (const job of [...pending].reverse())
      job.resolve({ id: job.id + 800, state: 'READY', comment: '' });
    await running;
  }
  const result = JSON.parse(
    String(writes.mock.calls[0][1])
  ) as ProblemsetPackageReport;
  expect(result.problems.map(p => p.problemId)).toEqual([100, 101, 102]);
  expect(result.problems.map(p => p.packageId)).toEqual([900, 901, 902]);
  expect(writes).toHaveBeenCalledTimes(1);
});

it('redacts credentials in concurrent failures without losing successful results', async () => {
  const root = fixture();
  const writes = vi.spyOn(fs, 'writeSync').mockReturnValue(1000000);
  vi.mocked(steps.stepBuildPackage).mockImplementation((_step, _sdk, id) => {
    if (id === 101) return Promise.reject(new Error('Rejected secret'));
    return Promise.resolve({ id: id + 800, state: 'READY', comment: '' });
  });
  await expect(
    remotePackageProblemAction(root, 'full', { json: true })
  ).rejects.toThrow(/failed to package/);
  const result = JSON.parse(
    String(writes.mock.calls[0][1])
  ) as ProblemsetPackageReport;
  expect(result.summary).toEqual({ total: 3, succeeded: 2, failed: 1 });
  expect(result.problems[1].error).toBe('Rejected [REDACTED]');
  expect(JSON.stringify(result)).not.toContain('secret');
});
