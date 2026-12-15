import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execute = promisify(execFile);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-cli-'));
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
it('pushes a set dry-run as one JSON report without network or changing child configs', async () => {
  fs.mkdirSync(path.join(root, '.polyman'));
  fs.writeFileSync(path.join(root, '.polyman/api_key'), 'local-test-key');
  fs.writeFileSync(path.join(root, '.polyman/secret_key'), 'local-test-secret');
  const entries = ['b', 'a'].map(name => {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(
      path.join(root, name, 'Config.json'),
      JSON.stringify({ name })
    );
    return { id: name, name, path: name };
  });
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({ version: 1, kind: 'problemset', name: 'Batch', entries })
  );
  const result = await execute(
    process.execPath,
    [
      path.resolve(__dirname, '../dist/cli.js'),
      'remote',
      'push',
      root,
      '--dry-run',
      '--json',
    ],
    {
      cwd: os.tmpdir(),
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        NO_COLOR: '1',
        POLYMAN_THEME: 'dark',
      },
      timeout: 15000,
    }
  );
  const doc = JSON.parse(result.stdout) as {
    ok: boolean;
    scope: string;
    problems: { id: string; ok: boolean; problemId: number | null }[];
    summary: unknown;
  };
  expect(doc).toMatchObject({
    ok: true,
    scope: 'problemset',
    summary: { total: 2, succeeded: 2, failed: 0 },
  });
  expect(doc.problems.map(p => p.id)).toEqual(['b', 'a']);
  expect(doc.problems.every(p => p.ok && p.problemId === null)).toBe(true);
  for (const name of ['a', 'b'])
    expect(
      JSON.parse(fs.readFileSync(path.join(root, name, 'Config.json'), 'utf8'))
    ).toEqual({ name });

  // Credential failures are per-member results, still emitted as one document.
  fs.unlinkSync(path.join(root, '.polyman/secret_key'));
  const args = [
    path.resolve(__dirname, '../dist/cli.js'),
    'remote',
    'push',
    root,
    '--dry-run',
    '--json',
  ];
  const options = {
    cwd: os.tmpdir(),
    env: {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      NO_COLOR: '1',
      POLYMAN_THEME: 'dark',
    },
    timeout: 15000,
  };
  const failed = await execute(process.execPath, args, options).then(
    () => {
      throw new Error('Expected credential failure');
    },
    (error: { code: number; stdout: string }) => error
  );
  expect(failed.code).toBe(3);
  expect(JSON.parse(failed.stdout)).toMatchObject({
    ok: false,
    scope: 'problemset',
    summary: { total: 2, succeeded: 0, failed: 2 },
  });

  // Broken manifests/configs fail the whole preflight with the same JSON shape.
  fs.writeFileSync(path.join(root, 'a/Config.json'), '{');
  const malformed = await execute(process.execPath, args, options).then(
    () => {
      throw new Error('Expected configuration failure');
    },
    (error: { code: number; stdout: string }) => error
  );
  expect(malformed.code).toBe(2);
  expect(JSON.parse(malformed.stdout)).toMatchObject({
    ok: false,
    scope: 'problemset',
    problems: [],
  });
});
