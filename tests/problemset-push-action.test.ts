import { afterEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { remotePushProblemAction } from '../src/actions';
import { report } from '../src/report';
vi.mock('../src/helpers/remote/local-verification', () => ({
  verifyLocalBeforePush: vi.fn().mockResolvedValue({ ok: true, checks: [] }),
}));
vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: () => ({ apiKey: 'test', secret: 'test' }),
}));
const roots: string[] = [];
afterEach(() => {
  report.reset();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

it('creates a coded problem with its compact English title instead of the bare code', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-code-title-'));
  roots.push(root);
  fs.writeFileSync(
    path.join(root, 'Config.json'),
    JSON.stringify({
      name: 'c0004',
      timeLimit: 1000,
      memoryLimit: 256,
      inputFile: 'stdin',
      outputFile: 'stdout',
      interactive: false,
      statements: { english: { name: 'C0004 - Broken Numpad' } },
      solutions: [],
    })
  );
  const created: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: { body: URLSearchParams }) => {
      const create = url.endsWith('/problem.create');
      if (create) created.push(init.body.get('name')!);
      const payload = {
        status: 'OK',
        result: create ? { id: 444, name: 'c0004-brokennumpad' } : [],
      };
      return Promise.resolve({
        json: () => Promise.resolve(payload),
        text: () => Promise.resolve(JSON.stringify(payload)),
      });
    })
  );
  await remotePushProblemAction(root, { info: true, yes: true });
  expect(created).toEqual(['c0004-brokennumpad']);
  expect(
    JSON.parse(fs.readFileSync(path.join(root, 'Config.json'), 'utf8'))
  ).toMatchObject({
    name: 'c0004-brokennumpad',
    problemId: 444,
    statements: { english: { name: 'C0004 - Broken Numpad' } },
  });
});
it('pushes the whole set through the real single-problem pipeline, continues after failure and reuses saved IDs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-action-'));
  roots.push(root);
  for (const [name, id] of [
    ['a', 100],
    ['b', undefined],
    ['c', 300],
  ] as const) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'main.cpp'), 'int main(){}');
    fs.writeFileSync(path.join(dir, '01.in'), '42\n');
    fs.writeFileSync(
      path.join(dir, 'Config.json'),
      JSON.stringify({
        name,
        problemId: id,
        timeLimit: 1000,
        memoryLimit: 256,
        inputFile: 'stdin',
        outputFile: 'stdout',
        interactive: false,
        solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
        statements: { english: { name: `Code ${name}` } },
        checker: { name: 'ncmp', source: 'ncmp.cpp', isStandard: true },
        testsets: [
          { name: 'tests', manualTests: [{ input: '01.in', index: 1 }] },
        ],
      })
    );
  }
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({
      version: 1,
      kind: 'problemset',
      name: 'Set',
      entries: ['a', 'b', 'c'].map(name => ({ id: name, name, path: name })),
    })
  );
  const requests: { method: string; params: Record<string, string> }[] = [];
  let fail = true;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: { body: URLSearchParams }) => {
      const method = url.split('/').pop()!,
        params = Object.fromEntries(init.body);
      requests.push({ method, params });
      const payload =
        method === 'problem.saveSolution' &&
        params['problemId'] === '222' &&
        fail
          ? { status: 'FAILED', comment: 'reference upload rejected' }
          : {
              status: 'OK',
              result: method === 'problem.create' ? { id: 222, name: 'b' } : [],
            };
      return Promise.resolve({
        json: () => Promise.resolve(payload),
        text: () => Promise.resolve(JSON.stringify(payload)),
      });
    })
  );
  await expect(
    remotePushProblemAction(root, { all: true, yes: true })
  ).rejects.toThrow(/1.*failed/);
  expect(
    requests
      .filter(r => r.method === 'problem.updateInfo')
      .map(r => r.params['problemId'])
  ).toEqual(['100', '222', '300']);
  expect(
    JSON.parse(fs.readFileSync(path.join(root, 'b/Config.json'), 'utf8'))
  ).toMatchObject({ problemId: 222 });
  expect(requests.filter(r => r.method === 'problem.create')).toHaveLength(1);
  fail = false;
  await remotePushProblemAction(path.join(root, 'Problemset.json'), {
    solutions: true,
    yes: true,
  });
  expect(requests.filter(r => r.method === 'problem.create')).toHaveLength(1);
  expect(
    requests
      .filter(r => r.method === 'problem.saveSolution')
      .slice(-3)
      .map(r => r.params['problemId'])
  ).toEqual(['100', '222', '300']);
});

it('publishes standard-problem attachments only through the explicit attachments option', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-public-opt-in-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'attachments'));
  fs.writeFileSync(path.join(root, 'attachments/sample.in'), '1 2\n');
  fs.writeFileSync(
    path.join(root, 'Config.json'),
    JSON.stringify({
      name: 'plain',
      problemId: 123,
      statements: {},
      solutions: [],
    })
  );
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      methods.push(url.split('/').pop()!);
      return Promise.resolve({
        json: () => Promise.resolve({ status: 'OK', result: [] }),
      });
    })
  );
  await remotePushProblemAction(root, { all: true, yes: true });
  expect(methods).not.toContain('problem.setMaterial');
  expect(methods).not.toContain('problem.saveFile');
  methods.length = 0;
  await remotePushProblemAction(root, { attachments: true });
  expect(methods.filter(method => method !== 'problems.list')).toEqual([
    'problem.saveFile',
    'problem.setMaterial',
  ]);
});
