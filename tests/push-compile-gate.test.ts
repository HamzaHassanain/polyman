import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { remotePushProblemAction } from '../src/actions';
import { verifyPolygonExport } from '../src/helpers/remote/task-export-preflight';
import { report } from '../src/report';
import { verifyLocalBeforePush } from '../src/helpers/remote/local-verification';

const credentials = vi.hoisted(() => vi.fn());
vi.mock('../src/helpers/remote/local-verification', () => ({
  verifyLocalBeforePush: vi.fn().mockResolvedValue({ ok: true, checks: [] }),
}));
vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: credentials,
}));
vi.mock('../src/helpers/remote/task-export-preflight', () => ({
  verifyPolygonExport: vi.fn(),
}));

const roots: string[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(verifyLocalBeforePush).mockResolvedValue({ ok: true, checks: [] });
  credentials.mockImplementation(() => {
    throw new Error('Remote initialization must not start');
  });
});
afterEach(() => {
  report.reset();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function problem(directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'main.cpp'), 'int main(){}');
  fs.writeFileSync(
    path.join(directory, 'Config.json'),
    JSON.stringify({
      name: 'compile-gate',
      problemId: 123,
      timeLimit: 1000,
      memoryLimit: 256,
      inputFile: 'stdin',
      outputFile: 'stdout',
      interactive: false,
      statements: {},
      solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
    })
  );
}
const failure = {
  ok: false,
  coverage: 'windows-target' as const,
  warnings: [],
  checks: [
    {
      role: 'solution' as const,
      name: 'main',
      source: 'main.cpp',
      compiler: 'i686-w64-mingw32-g++',
      machine: 'i686-w64-mingw32',
      target: 'windows' as const,
      ok: false,
      diagnostics: ['grader.cpp:73:29: undeclared identifier or type'],
    },
  ],
};

it('rejects an invalid exported grader before initializing a remote push', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-push-gate-'));
  roots.push(root);
  problem(root);
  vi.mocked(verifyPolygonExport).mockResolvedValue(failure);
  await expect(
    remotePushProblemAction(root, { all: true, yes: true })
  ).rejects.toThrow(/compile preflight.*grader.cpp:73:29/is);
  expect(credentials).not.toHaveBeenCalled();
});

it.each(['compile', 'local'])(
  'checks the whole problemset before pushing an earlier valid member (%s failure)',
  async mode => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-compile-gate-'));
    roots.push(root);
    problem(path.join(root, 'first'));
    problem(path.join(root, 'second'));
    const second = path.join(root, 'second/Config.json');
    const config = JSON.parse(fs.readFileSync(second, 'utf8')) as {
      problemId: number;
    };
    config.problemId = 456;
    fs.writeFileSync(second, JSON.stringify(config));
    fs.writeFileSync(
      path.join(root, 'Problemset.json'),
      JSON.stringify({
        version: 1,
        kind: 'problemset',
        name: 'Gate',
        entries: ['first', 'second'].map(id => ({ id, path: id })),
      })
    );
    vi.mocked(verifyPolygonExport)
      .mockResolvedValueOnce({ ...failure, ok: true, checks: [] })
      .mockResolvedValueOnce(failure);
    if (mode === 'local') {
      vi.mocked(verifyLocalBeforePush)
        .mockResolvedValueOnce({ ok: true, checks: [] })
        .mockResolvedValueOnce({
          ok: false,
          checks: [
            {
              command: 'verify',
              ok: false,
              diagnostics: ['judge-tests failed'],
            },
          ],
        });
    }
    await expect(
      remotePushProblemAction(root, { all: true, yes: true, batchSize: 2 })
    ).rejects.toThrow(
      mode === 'compile'
        ? /compile preflight.*second.*grader.cpp:73:29/is
        : /no problems were uploaded.*second.*judge-tests/is
    );
    expect(verifyPolygonExport).toHaveBeenCalledTimes(
      mode === 'compile' ? 2 : 1
    );
    expect(credentials).not.toHaveBeenCalled();
  }
);

it('blocks a failing local model or self-test before compilation and remote initialization', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-local-push-gate-'));
  roots.push(root);
  problem(root);
  vi.mocked(verifyLocalBeforePush).mockResolvedValueOnce({
    ok: false,
    checks: [
      {
        command: 'verify',
        ok: false,
        diagnostics: ['Local verify failed at judge-tests.'],
      },
    ],
  });
  await expect(
    remotePushProblemAction(root, { all: true, yes: true })
  ).rejects.toThrow(/Local pre-push tests failed.*judge-tests/is);
  expect(verifyPolygonExport).not.toHaveBeenCalled();
  expect(credentials).not.toHaveBeenCalled();
});
