import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import type { ProblemsetPullReport } from '../src/types';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
it('compiled CLI pulls a group, keeps failed problems intact, and emits one JSON report', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pull-cli-'));
  roots.push(root);
  const set = path.join(root, 'Set 1 - Original Name');
  fs.mkdirSync(set);
  const entries = ['b', 'a'].map((id, i) => {
    fs.mkdirSync(path.join(set, id));
    fs.writeFileSync(
      path.join(set, id, 'Config.json'),
      JSON.stringify({
        name: id,
        problemId: 100 + i,
        testsets: [{ name: 'tests' }, { name: 'extra' }],
      })
    );
    return { id, path: id };
  });
  fs.writeFileSync(
    path.join(set, 'Problemset.json'),
    JSON.stringify({ version: 1, kind: 'problemset', name: 'Camp', entries })
  );
  fs.writeFileSync(
    path.join(root, 'Group.json'),
    JSON.stringify({
      version: 1,
      kind: 'group',
      name: 'Group',
      entries: [{ id: 'set-1', path: 'Set 1 - Original Name' }],
    })
  );
  const preload = path.join(root, 'polygon.cjs');
  const log = path.join(root, 'calls.jsonl');
  fs.writeFileSync(
    preload,
    `
    const fs = require('node:fs');
    const read = fs.readFileSync, exists = fs.existsSync;
    const credential = p => /[\\\\/]\\.polyman[\\\\/](api_key|secret_key)$/.exec(String(p));
    fs.existsSync = p => credential(p) ? true : exists(p);
    fs.readFileSync = (p,...args) => credential(p) ? 'fake-secret' : read(p,...args);
    const {PolygonSDK} = require(${JSON.stringify(path.resolve(__dirname, '../dist/polygon.js'))});
    const methods = {
      listProblems: () => [100,101].map(id=>({id,name:'remote-'+id,owner:'me',accessType:'OWNER'})),
      getProblemInfo: id => ({name:'remote-'+id,owner:'me',inputFile:'stdin',outputFile:'stdout',interactive:false,timeLimit:1000,memoryLimit:256}),
      getSolutions: () => [{name:'main.cpp',tag:'MA'}],
      viewSolution: () => 'int main() {}',
      getChecker: () => 'std::wcmp.cpp',
      getValidator: () => 'val.cpp',
      getValidatorTests: () => [],
      viewFile: () => '// validator',
      getFiles: () => ({resourceFiles:[],sourceFiles:[],auxFiles:[]}),
      getStatements: () => ({english:{name:'Problem'}}),
      viewGeneralDescription: () => '', viewTags: () => [],
      getScript: () => '',
      getTests: (id,testset) => {
        if(id===100 && testset==='extra') throw new Error('Denied fake-secret');
        return [{index:1,manual:true,input:'1 2\\n',group:'1',points:100}];
      },
    };
    for(const [name,run] of Object.entries(methods)) PolygonSDK.prototype[name] = async (...args) => {
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({name,args})+'\\n');
      return run(...args);
    };
    global.fetch = () => {throw new Error('Unexpected network request');};
  `
  );
  const stdoutPath = path.join(root, 'stdout.json');
  const stderrPath = path.join(root, 'stderr.log');
  const stdoutFd = fs.openSync(stdoutPath, 'w');
  const stderrFd = fs.openSync(stderrPath, 'w');
  let code: number | null;
  try {
    const child = spawn(
      process.execPath,
      [
        '--require',
        preload,
        path.resolve(__dirname, '../dist/cli.js'),
        'remote',
        'pull',
        root,
        root,
        '--all',
        '--json',
      ],
      {
        timeout: 10000,
        env: { ...process.env, NO_COLOR: '1' },
        stdio: ['ignore', stdoutFd, stderrFd],
      }
    );
    code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
  } finally {
    fs.closeSync(stdoutFd);
    fs.closeSync(stderrFd);
  }
  const result = {
    code,
    stdout: fs.readFileSync(stdoutPath, 'utf8'),
    stderr: fs.readFileSync(stderrPath, 'utf8'),
  };
  expect(result.code).not.toBe(0);
  const report = JSON.parse(result.stdout) as ProblemsetPullReport;
  expect(report.scope).toBe('group');
  expect(report.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
  expect(result.stdout + result.stderr).not.toContain('fake-secret');
  expect(result.stderr).toContain('[PULL][2/2]');
  expect(report.problems[0].error).toContain('[REDACTED]');
  expect(
    JSON.parse(
      fs.readFileSync(path.join(set, 'b/Config.json'), 'utf8')
    ) as unknown
  ).toMatchObject({ name: 'b', problemId: 100 });
  expect(
    fs.readFileSync(path.join(set, 'a/manual/extra/m-01.in'), 'utf8')
  ).toBe('1 2\n');
  expect(report.problems[1].backupPath).toBeDefined();
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { name: string; args: unknown[] });
  expect(
    calls.filter(call => call.name === 'getTests').map(call => call.args)
  ).toEqual([
    [100, 'tests', false],
    [100, 'extra', false],
    [101, 'tests', false],
    [101, 'extra', false],
  ]);
});
