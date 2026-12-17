import fs from 'fs';
import path from 'path';
import os from 'os';
import { afterEach, expect, it } from 'vitest';
import { clearLogs } from '../../src/helpers/clearlog';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-clearlog-'));
  roots.push(root);
  const set = path.join(root, 'Set 1'),
    problem = path.join(set, 'Problem 1');
  fs.mkdirSync(problem, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'Group.json'),
    JSON.stringify({ version: 1, kind: 'group', entries: [{ path: 'Set 1' }] })
  );
  fs.writeFileSync(
    path.join(set, 'Problemset.json'),
    JSON.stringify({
      version: 1,
      kind: 'problemset',
      entries: [{ path: 'Problem 1' }],
    })
  );
  fs.writeFileSync(path.join(problem, 'Config.json'), '{}');
  for (const dir of [root, set, problem]) {
    fs.mkdirSync(path.join(dir, 'logs/nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'logs/nested/run.json'), 'log');
  }
  fs.mkdirSync(path.join(problem, 'output/pdfs'), { recursive: true });
  fs.writeFileSync(path.join(problem, 'output/pdfs/source.pdf'), 'preserve');
  return { root, set, problem };
}
it('previews and clears registered group/set/problem logs without touching outputs or configs', () => {
  const { root, problem } = fixture();
  expect(clearLogs(root, { dryRun: true })).toMatchObject({
    matchedFiles: 3,
    removedFiles: 0,
  });
  expect(fs.existsSync(path.join(root, 'logs/nested/run.json'))).toBe(true);
  expect(clearLogs(root)).toMatchObject({ removedFiles: 3 });
  expect(fs.readdirSync(path.join(root, 'logs'))).toEqual([]);
  expect(
    fs.readFileSync(path.join(problem, 'output/pdfs/source.pdf'), 'utf8')
  ).toBe('preserve');
  expect(clearLogs(root).removedFiles).toBe(0);
});
it('preserves pull recovery data unless explicitly selected', () => {
  const { root } = fixture();
  for (const name of ['backups', 'downloads']) {
    const dir = path.join(root, 'logs/polygon-pull-example', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'source.cpp'), 'preserve');
  }
  fs.writeFileSync(
    path.join(root, 'logs/polygon-pull-example/summary.json'),
    'log'
  );
  const result = clearLogs(root);
  expect(result.preserved).toHaveLength(2);
  expect(result.removedFiles).toBe(4);
  expect(clearLogs(root, { includeBackups: true }).removedFiles).toBe(2);
  expect(fs.readdirSync(path.join(root, 'logs'))).toEqual([]);
});
it('keeps the two most recent recovery runs per logs directory', () => {
  const { root, set } = fixture();
  const makeRun = (
    target: string,
    name: string,
    time: number,
    kind: string
  ) => {
    const run = path.join(target, 'logs', 'polygon-pull-' + name);
    const recovery = path.join(run, kind);
    fs.mkdirSync(recovery, { recursive: true });
    fs.writeFileSync(path.join(recovery, 'source.cpp'), name);
    fs.utimesSync(recovery, time, time);
    fs.writeFileSync(path.join(run, 'summary.json'), 'diagnostic');
    return { run, recovery };
  };
  const oldest = makeRun(root, 'z-oldest', 100, 'backups');
  const previous = makeRun(root, 'b-previous', 200, 'downloads');
  const newest = makeRun(root, 'a-newest', 300, 'backups');
  const setRun = makeRun(set, 'older-set', 50, 'backups');
  const failedRun = path.join(root, 'logs', 'polygon-pull-failed');
  fs.mkdirSync(failedRun);
  fs.writeFileSync(path.join(failedRun, 'summary.json'), 'failure');

  const kept = [previous, newest, setRun].map(entry => entry.recovery).sort();
  const preview = clearLogs(root, { dryRun: true });
  expect(preview.preserved.sort()).toEqual(kept);
  expect(fs.existsSync(oldest.recovery)).toBe(true);
  expect(clearLogs(root).preserved.sort()).toEqual(kept);
  expect(fs.existsSync(oldest.run)).toBe(false);
  expect(fs.existsSync(failedRun)).toBe(false);
  for (const entry of [previous, newest, setRun]) {
    expect(fs.existsSync(path.join(entry.recovery, 'source.cpp'))).toBe(true);
    expect(fs.existsSync(path.join(entry.run, 'summary.json'))).toBe(false);
  }
  expect(clearLogs(root).preserved.sort()).toEqual(kept);
});
it('rejects symlinks and escaping members before deleting any logs', () => {
  for (const kind of ['symlink', 'escape']) {
    const { root, set } = fixture();
    if (kind === 'symlink')
      fs.symlinkSync(
        path.join(root, 'Group.json'),
        path.join(set, 'logs/link')
      );
    else
      fs.writeFileSync(
        path.join(set, 'Problemset.json'),
        JSON.stringify({
          version: 1,
          kind: 'problemset',
          entries: [{ path: '../../outside' }],
        })
      );
    expect(() => clearLogs(root)).toThrow();
    expect(fs.existsSync(path.join(root, 'logs/nested/run.json'))).toBe(true);
  }
});
it('accepts an explicit logs directory and leaves unrelated logs untouched', () => {
  const { root, set } = fixture();
  expect(clearLogs(path.join(set, 'logs')).removedFiles).toBe(1);
  expect(fs.existsSync(path.join(root, 'logs/nested/run.json'))).toBe(true);
});

it('refuses cleanup when a registered source directory is inside another collection logs', () => {
  const { root, set } = fixture();
  const nested = path.join(root, 'logs/Set 1');
  fs.renameSync(set, nested);
  fs.writeFileSync(
    path.join(root, 'Group.json'),
    JSON.stringify({
      version: 1,
      kind: 'group',
      entries: [{ path: 'logs/Set 1' }],
    })
  );
  expect(() => clearLogs(root)).toThrow(/Registered sources are inside logs/);
  expect(fs.existsSync(path.join(nested, 'Problemset.json'))).toBe(true);
  expect(fs.existsSync(path.join(root, 'logs/nested/run.json'))).toBe(true);
});
it('refuses a bare folder named logs that belongs to no problem', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-clearlog-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'logs'));
  fs.writeFileSync(path.join(root, 'logs/keep.txt'), 'x');
  expect(() => clearLogs(path.join(root, 'logs'))).toThrow(/logs folder/);
  expect(fs.existsSync(path.join(root, 'logs/keep.txt'))).toBe(true);
});
it('accepts a target below a symlinked ancestor', () => {
  const { root } = fixture();
  const link = path.join(os.tmpdir(), `pm-link-${process.pid}`);
  try {
    fs.symlinkSync(root, link, 'junction');
  } catch {
    return;
  }
  roots.push(link);
  expect(clearLogs(link, { dryRun: true }).matchedFiles).toBe(3);
});
