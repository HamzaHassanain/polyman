import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import type { ProblemsetReport } from '../src/types';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function temporary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-batch-cli-'));
  roots.push(root);
  return root;
}
async function execute(root: string, args: string[], preload?: string) {
  const stdoutPath = path.join(root, 'stdout.json'),
    stderrPath = path.join(root, 'stderr.log');
  const fds = [fs.openSync(stdoutPath, 'w'), fs.openSync(stderrPath, 'w')];
  let code: number | null;
  try {
    const child = spawn(
      process.execPath,
      [
        ...(preload ? ['--require', preload] : []),
        path.resolve(__dirname, '../dist/cli.js'),
        ...args,
      ],
      {
        timeout: 10000,
        env: { ...process.env, NO_COLOR: '1' },
        stdio: ['ignore', fds[0], fds[1]],
      }
    );
    code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  return {
    code,
    stdout: fs.readFileSync(stdoutPath, 'utf8'),
    stderr: fs.readFileSync(stderrPath, 'utf8'),
  };
}

it.each(['push', 'pull'])(
  'compiled %s honors the maximum batch size and isolates failures/reports',
  async mode => {
    const root = temporary();
    const entries = Array.from({ length: 5 }, (_, i) => {
      const id = 'p' + i;
      fs.mkdirSync(path.join(root, id));
      fs.writeFileSync(
        path.join(root, id, 'Config.json'),
        JSON.stringify({
          name: id,
          problemId: 100 + i,
          timeLimit: 1000,
          memoryLimit: 256,
          statements: {},
          solutions: [],
          testsets: [{ name: 'tests' }],
        })
      );
      return { id, path: id };
    });
    fs.writeFileSync(
      path.join(root, 'Problemset.json'),
      JSON.stringify({ version: 1, kind: 'problemset', name: 'Set', entries })
    );
    const preload = path.join(root, 'polygon.cjs'),
      log = path.join(root, 'jobs.jsonl');
    fs.writeFileSync(
      preload,
      `
    const fs=require('node:fs');
    const read=fs.readFileSync,exists=fs.existsSync;
    const credential=p=>/[\\\\/]\\.polyman[\\\\/](api_key|secret_key)$/.exec(String(p));
    fs.existsSync=p=>credential(p)?true:exists(p);
    fs.readFileSync=(p,...args)=>credential(p)?'fake-batch-secret':read(p,...args);
    const {PolygonSDK}=require(${JSON.stringify(path.resolve(__dirname, '../dist/polygon.js'))});
    let active=0;
    async function job(id) {
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({event:'start',id,active:++active})+'\\n');
      await new Promise(resolve=>setTimeout(resolve,id===100?35:5));
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({event:'finish',id,active:--active})+'\\n');
      if(id===101)throw new Error('Denied fake-batch-secret');
    }
    const methods={
      listProblems:()=>Array.from({length:5},(_,i)=>({id:100+i,name:'p'+i,owner:'me',accessType:'OWNER',revision:1,modified:false})),
      getProblemInfo:()=>({inputFile:'stdin',outputFile:'stdout',interactive:false,timeLimit:1000,memoryLimit:256}),
      updateProblemInfo:async id=>{await job(id);},
      getSolutions:()=>[{name:'main.cpp',tag:'MA'}],
      viewSolution:async id=>{await job(id);return 'int main() {}';},
      getChecker:()=> 'std::wcmp.cpp',getValidator:()=> 'val.cpp',getValidatorTests:()=>[],
      viewFile:()=> '// validator',getFiles:()=>({resourceFiles:[],sourceFiles:[],auxFiles:[]}),
      getStatements:()=>({english:{name:'Problem'}}),viewGeneralDescription:()=>'',viewTags:()=>[],
      getScript:()=>'',getTests:()=>[{index:1,manual:true,input:'1 2\\n'}],
    };
    for(const [name,run] of Object.entries(methods))PolygonSDK.prototype[name]=async(...args)=>run(...args);
    global.fetch=()=>{throw new Error('Unexpected network request');};
  `
    );
    const args =
      mode === 'push'
        ? ['remote', 'push', root, '--info', '--force', '--yes']
        : ['remote', 'pull', root, root, '--all'];
    const result = await execute(
      root,
      [...args, '--batch-size=2', '--json'],
      preload
    );
    expect(result.code).not.toBe(0);
    expect(result.stdout + result.stderr).not.toContain('fake-batch-secret');
    const document = JSON.parse(result.stdout) as ProblemsetReport;
    expect(document.summary).toEqual({ total: 5, succeeded: 4, failed: 1 });
    expect(document.problems.map(p => p.id)).toEqual(entries.map(e => e.id));
    for (const [i, problem] of document.problems.entries())
      expect(problem.report).toMatchObject({ problemId: 100 + i });
    expect(JSON.stringify(document.problems[1].report)).toContain('[REDACTED]');
    const jobs = fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(
        line =>
          JSON.parse(line) as { event: string; id: number; active: number }
      );
    expect(Math.max(...jobs.map(job => job.active))).toBe(2);
    expect(
      jobs.filter(job => job.event === 'start').map(job => job.id)
    ).toEqual([100, 101, 102, 103, 104]);
    expect(
      jobs.filter(job => job.event === 'finish').map(job => job.id)
    ).not.toEqual([100, 101, 102, 103, 104]);
  }
);
it.each(['push', 'pull'])(
  'compiled %s rejects invalid batch sizes before looking up any problem',
  async mode => {
    const root = temporary();
    for (const value of ['0', '-1', '1.5', 'abc', '9007199254740992']) {
      const args =
        mode === 'push'
          ? ['remote', 'push', 'missing']
          : ['remote', 'pull', 'missing', path.join(root, 'download')];
      const result = await execute(root, [
        ...args,
        '--batch-size=' + value,
        '--json',
      ]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        '--batch-size must be a positive safe integer'
      );
      expect(fs.existsSync(path.join(root, 'download'))).toBe(false);
    }
  }
);

it('compiled clearlog previews and clears group/set logs with one JSON report', async () => {
  const root = temporary(),
    set = path.join(root, 'Set 1');
  fs.mkdirSync(set);
  fs.writeFileSync(
    path.join(root, 'Group.json'),
    JSON.stringify({ version: 1, kind: 'group', entries: [{ path: 'Set 1' }] })
  );
  fs.writeFileSync(
    path.join(set, 'Problemset.json'),
    JSON.stringify({ version: 1, kind: 'problemset', entries: [] })
  );
  for (const dir of [root, set]) {
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.writeFileSync(path.join(dir, 'logs/run.json'), 'log');
  }
  const preview = await execute(root, [
    'clearlog',
    root,
    '--dry-run',
    '--json',
  ]);
  expect(preview.code).toBe(0);
  expect(JSON.parse(preview.stdout) as unknown).toMatchObject({
    ok: true,
    matchedFiles: 2,
    removedFiles: 0,
  });
  const result = await execute(root, ['clearlog', root, '--json']);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout) as unknown).toMatchObject({
    command: 'clearlog',
    ok: true,
    removedFiles: 2,
  });
  expect(fs.readdirSync(path.join(root, 'logs'))).toEqual([]);
  expect(fs.readdirSync(path.join(set, 'logs'))).toEqual([]);
});
