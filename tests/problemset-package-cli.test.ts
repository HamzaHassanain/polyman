import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { ProblemsetPackageReport } from '../src/types';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

it('compiled CLI queues concurrent builds, isolates failures and emits one ordered report', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-package-concurrent-'));
  roots.push(root);
  const entries = ['b', 'a', 'c'].map((id, i) => {
    fs.mkdirSync(path.join(root, id));
    fs.writeFileSync(
      path.join(root, id, 'Config.json'),
      JSON.stringify({ name: id, problemId: 100 + i })
    );
    return { id, path: id };
  });
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({ version: 1, kind: 'problemset', name: 'Camp', entries })
  );
  const log = path.join(root, 'requests.jsonl');
  const preload = path.join(root, 'polygon.cjs');
  fs.writeFileSync(
    preload,
    `
    const fs = require('node:fs');
    const read = fs.readFileSync, exists = fs.existsSync;
    const credential = p => /[\\\\/]\\.polyman[\\\\/](api_key|secret_key)$/.exec(String(p));
    fs.existsSync = p => credential(p) ? true : exists(p);
    fs.readFileSync = (p, ...args) => credential(p) ? (credential(p)[1] === 'api_key' ? 'fake-cli-key' : 'fake-cli-secret') : read(p, ...args);
    const timer = global.setTimeout;
    global.setTimeout = (fn, ms, ...args) => timer(fn, ms === 60000 ? 1 : ms, ...args);
    const queued = new Set();
    global.fetch = async (url, init) => {
      const method = url.split('/').pop(), id = init.body.get('problemId');
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method,id})+'\\n');
      // Accept build commands immediately, but no package can finish until
      // every problem has been queued. A sequential batch keeps polling forever.
      if (method === 'problem.packages') return {json:async()=>({status:'OK',result:queued.has(id)?[{id:1000+Number(id),state:queued.size===3?'READY':'RUNNING',comment:''}]:[]})};
      if (method !== 'problem.buildPackage') throw new Error('Unexpected write');
      queued.add(id);
      return {json:async()=>id==='101'?{status:'FAILED',comment:'Denied fake-cli-secret'}:{status:'OK'}};
    };
  `
  );
  const result = await promisify(execFile)(
    process.execPath,
    [
      '--require',
      preload,
      path.resolve(__dirname, '../dist/cli.js'),
      'remote',
      'package',
      root,
      'full',
      '--json',
    ],
    { cwd: root, timeout: 10000, env: { ...process.env, NO_COLOR: '1' } }
  ).then(
    () => {
      throw new Error('Expected one failed build');
    },
    (error: { code: number; stdout: string; stderr: string }) => error
  );
  expect(result.code).toBe(4);
  const report = JSON.parse(result.stdout) as ProblemsetPackageReport;
  expect(report.summary).toEqual({ total: 3, succeeded: 2, failed: 1 });
  expect(report.problems.map(p => p.id)).toEqual(['b', 'a', 'c']);
  expect(report.problems[0].packageId).toBe(1100);
  expect(report.problems[2].packageId).toBe(1102);
  expect(result.stdout + result.stderr).not.toContain('fake-cli-secret');
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { method: string; id: string });
  expect(
    calls.filter(c => c.method === 'problem.buildPackage').map(c => c.id)
  ).toEqual(['100', '101', '102']);
  expect(
    calls.every(c =>
      ['problem.packages', 'problem.buildPackage'].includes(c.method)
    )
  ).toBe(true);
});
