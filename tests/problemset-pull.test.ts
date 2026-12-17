import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  loadCollectionPull,
  runCollectionPull,
} from '../src/helpers/remote/collection-pull';
import { report } from '../src/report';
import type { RemoteReport } from '../src/types';
const roots: string[] = [];
afterEach(() => {
  report.reset();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture(group = false) {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pull-set-'));
  roots.push(source);
  const set = group ? path.join(source, 'Set 1 - Original Name') : source;
  fs.mkdirSync(set, { recursive: true });
  for (const [i, id] of ['b', 'a'].entries()) {
    const folder = path.join(set, 'problems', id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, 'Config.json'),
      JSON.stringify({
        name: id,
        problemId: 100 + i,
        testsets: [{ name: 'tests' }],
      })
    );
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'keep local notes');
    fs.mkdirSync(path.join(folder, 'solutions'));
    fs.writeFileSync(path.join(folder, 'solutions/main.cpp'), 'old source');
  }
  fs.writeFileSync(
    path.join(set, 'Problemset.json'),
    JSON.stringify({
      version: 1,
      kind: 'problemset',
      name: 'Original set',
      entries: ['b', 'a'].map(id => ({ id, path: 'problems/' + id })),
    })
  );
  if (group)
    fs.writeFileSync(
      path.join(source, 'Group.json'),
      JSON.stringify({
        version: 1,
        kind: 'group',
        name: 'Camp',
        entries: [{ id: 'set-1', path: 'Set 1 - Original Name' }],
      })
    );
  return { source, set };
}
function pull(id: string, directory: string): Promise<void> {
  report.startRemote('remote pull');
  report.setProblemId(Number(id));
  fs.mkdirSync(path.join(directory, 'solutions'), { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'Config.json'),
    JSON.stringify({ name: id, problemId: Number(id) })
  );
  fs.writeFileSync(path.join(directory, 'solutions/main.cpp'), 'remote ' + id);
  report.finish(true);
  return Promise.resolve();
}
it.each([false, true])(
  'pulls a complete collection preserving manifest paths (group=%s)',
  async group => {
    const { source } = fixture(group),
      destination = source + '-download';
    roots.push(destination);
    const plan = loadCollectionPull(source, destination);
    const result = await runCollectionPull(plan, { all: true }, pull);
    expect(result.ok).toBe(true);
    expect(result.summary).toEqual({ total: 2, succeeded: 2, failed: 0 });
    const base = group
      ? path.join(destination, 'Set 1 - Original Name')
      : destination;
    expect(
      fs.readFileSync(path.join(base, 'problems/b/solutions/main.cpp'), 'utf8')
    ).toBe('remote 100');
    expect(fs.existsSync(path.join(base, 'Problemset.json'))).toBe(true);
    expect(
      fs.readFileSync(
        path.join(
          group ? path.join(source, 'Set 1 - Original Name') : source,
          'problems/b/solutions/main.cpp'
        ),
        'utf8'
      )
    ).toBe('old source');
    if (group)
      expect(fs.existsSync(path.join(destination, 'Group.json'))).toBe(true);
  }
);
it('updates in place with backups and preserves local-only files', async () => {
  const { source } = fixture();
  const result = await runCollectionPull(
    loadCollectionPull(source, source),
    { all: true },
    pull
  );
  expect(result.ok).toBe(true);
  const backup = result.problems[0].backupPath!;
  expect(fs.readFileSync(path.join(backup, 'solutions/main.cpp'), 'utf8')).toBe(
    'old source'
  );
  expect(
    fs.readFileSync(path.join(source, 'problems/b/notes.txt'), 'utf8')
  ).toBe('keep local notes');
});
it('never applies a partial failed download and continues other problems', async () => {
  const { source } = fixture();
  const result = await runCollectionPull(
    loadCollectionPull(source, source),
    { all: true },
    async (id, directory) => {
      if (id === '100') {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'Config.json'), 'partial');
        throw new Error('download failed');
      }
      await pull(id, directory);
    }
  );
  expect(result.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
  expect(
    fs.readFileSync(path.join(source, 'problems/b/solutions/main.cpp'), 'utf8')
  ).toBe('old source');
  expect(
    JSON.parse(
      fs.readFileSync(path.join(source, 'problems/b/Config.json'), 'utf8')
    ) as unknown
  ).toMatchObject({ problemId: 100 });
});
it('validates every problem ID before any download or destination write', () => {
  const { source } = fixture();
  fs.writeFileSync(path.join(source, 'problems/a/Config.json'), '{"name":"a"}');
  const destination = source + '-download';
  roots.push(destination);
  expect(() => loadCollectionPull(source, destination)).toThrow(
    /Missing Polygon problemId/
  );
  expect(fs.existsSync(destination)).toBe(false);
});
it('refuses a symlink destination without changing its target', async () => {
  const { source } = fixture(),
    outside = source + '-outside';
  roots.push(outside);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(source, 'problems/b/solutions/link'));
  const result = await runCollectionPull(
    loadCollectionPull(source, source),
    { all: true },
    async (id, directory) => {
      await pull(id, directory);
      if (id === '100')
        fs.writeFileSync(path.join(directory, 'solutions/link'), 'malicious');
    }
  );
  expect(result.problems[0].ok).toBe(false);
  expect(fs.readdirSync(outside)).toEqual([]);
});
it('captures independent child reports in a single collection result', async () => {
  const { source } = fixture();
  const result = await runCollectionPull(
    loadCollectionPull(source, source),
    { all: true },
    pull
  );
  expect((result.problems[0].report as RemoteReport).problemId).toBe(100);
  expect((result.problems[1].report as RemoteReport).problemId).toBe(101);
});
