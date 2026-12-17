import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execute = promisify(execFile);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

it('commits a complete set through the compiled CLI with one JSON document and a failing-member exit code', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-commit-cli-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, '.polyman'));
  fs.writeFileSync(path.join(root, '.polyman/api_key'), 'fake-cli-key');
  fs.writeFileSync(path.join(root, '.polyman/secret_key'), 'fake-cli-secret');
  const log = path.join(root, 'requests.jsonl');
  const preload = path.join(root, 'fake-polygon.cjs');
  fs.writeFileSync(
    preload,
    `
    const fs = require('node:fs');
    global.fetch = async (url, init) => {
      const method = url.split('/').pop();
      if (method !== 'problem.commitChanges') throw new Error('Unexpected method');
      const id = init.body.get('problemId');
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ id, message: init.body.get('message') }) + '\\n');
      return { json: async () => id === '101'
        ? { status: 'FAILED', comment: 'Blocked fake-cli-secret' }
        : { status: 'OK', result: { committed: true, conflictOccurred: false, message: 'Committed' } }
      };
    };
  `
  );
  const entries = ['b', 'a', 'c'].map((name, index) => {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(
      path.join(root, name, 'Config.json'),
      JSON.stringify({ name, problemId: 100 + index })
    );
    return { id: name, path: name };
  });
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({ version: 1, kind: 'problemset', name: 'CLI set', entries })
  );
  const run = () =>
    execute(
      process.execPath,
      [
        '--require',
        preload,
        path.resolve(__dirname, '../dist/cli.js'),
        'remote',
        'commit',
        root,
        'Finalize all',
        '--json',
      ],
      {
        cwd: os.tmpdir(),
        timeout: 15000,
        env: {
          ...process.env,
          HOME: root,
          USERPROFILE: root,
          NO_COLOR: '1',
          POLYMAN_THEME: 'dark',
        },
      }
    ).then(
      () => {
        throw new Error('Expected a failed member');
      },
      (error: { code: number; stdout: string; stderr: string }) => error
    );
  const failed = await run();
  expect(failed.code).toBe(4);
  const doc: unknown = JSON.parse(failed.stdout);
  expect(doc).toMatchObject({
    command: 'remote commit',
    scope: 'problemset',
    ok: false,
    summary: { total: 3, succeeded: 2, failed: 1 },
  });
  expect(failed.stdout).not.toContain('fake-cli-secret');
  expect(
    fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as unknown)
  ).toEqual([
    { id: '100', message: 'Finalize all' },
    { id: '101', message: 'Finalize all' },
    { id: '102', message: 'Finalize all' },
  ]);

  // A bad last member aborts preflight before any API call.
  fs.unlinkSync(log);
  fs.writeFileSync(path.join(root, 'c/Config.json'), '{"name":"c"}');
  const invalid = await run();
  expect(invalid.code).toBe(2);
  expect(JSON.parse(invalid.stdout)).toMatchObject({
    command: 'remote commit',
    scope: 'problemset',
    ok: false,
    problems: [],
  });
  expect(fs.existsSync(log)).toBe(false);
});
