import { afterEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { remotePushProblemAction } from '../src/actions';
import { report } from '../src/report';
import { fmt } from '../src/formatter';
// Local verification has its own tests; this one is about the upload cache.
vi.mock('../src/helpers/remote/local-verification', () => ({
  verifyLocalBeforePush: vi.fn().mockResolvedValue({ ok: true, checks: [] }),
}));
vi.mock('../src/helpers/remote/task-export-preflight', () => ({
  verifyPolygonExport: vi.fn().mockResolvedValue({
    ok: true,
    coverage: 'native-only',
    warnings: [],
    checks: [],
  }),
}));
vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: () => ({ apiKey: 'account-test', secret: 'secret' }),
}));
let root = '';
afterEach(() => {
  report.reset();
  fmt.setOutput('stdout');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

it('runs --prune even when the same solutions were already pushed without it', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'push-prune-'));
  fs.writeFileSync(path.join(root, 'main.cpp'), 'int main(){}\n');
  fs.writeFileSync(
    path.join(root, 'Config.json'),
    JSON.stringify({
      name: 'p',
      problemId: 123,
      timeLimit: 1000,
      memoryLimit: 256,
      inputFile: 'stdin',
      outputFile: 'stdout',
      statements: {},
      solutions: [{ name: 'main', source: './main.cpp', tag: 'MA' }],
    })
  );
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const method = url.split('/').pop()!;
      calls.push(method);
      const result =
        method === 'problems.list'
          ? [{ id: 123, revision: 1, modified: false, deleted: false }]
          : method === 'problem.solutions'
            ? [{ name: 'main.cpp' }, { name: 'old.cpp' }]
            : {};
      return Promise.resolve({
        json: () => Promise.resolve({ status: 'OK', result }),
      });
    })
  );
  const writes = () =>
    calls.filter(c => c !== 'problems.list' && c !== 'problem.solutions');

  await remotePushProblemAction(root, { solutions: true });
  expect(calls).not.toContain('problem.deleteSolution');
  expect(writes()).toContain('problem.saveSolution');

  calls.length = 0;
  await remotePushProblemAction(root, { solutions: true });
  expect(writes()).toEqual([]); // cached, as before

  calls.length = 0;
  await remotePushProblemAction(root, { solutions: true, prune: true });
  expect(calls).toContain('problem.deleteSolution');

  calls.length = 0;
  await remotePushProblemAction(root, { solutions: true, prune: true });
  expect(calls).not.toContain('problem.deleteSolution'); // cached once pruned
});
