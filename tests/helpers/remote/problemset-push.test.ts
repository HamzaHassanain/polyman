import { vi } from 'vitest';
import { fmt } from '../../../src/formatter';
import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadProblemsetRemote,
  runProblemsetPush,
} from '../../../src/helpers/remote/problemset';
import { PolymanError } from '../../../src/errors';
import { report } from '../../../src/report';

const roots: string[] = [];
afterEach(() => {
  report.reset();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-push-'));
  roots.push(root);
  for (const name of ['a', 'b', 'c']) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(
      path.join(root, name, 'Config.json'),
      JSON.stringify({ name, statements: {}, solutions: [] })
    );
  }
  const manifest = {
    version: 1,
    kind: 'problemset',
    name: 'Camp set',
    entries: ['b', 'a', 'c'].map(name => ({
      id: name,
      name: `Title ${name}`,
      path: name,
    })),
  };
  const file = path.join(root, 'Problemset.json');
  fs.writeFileSync(file, JSON.stringify(manifest));
  return { root, file, manifest };
}

it('loads an explicit manifest in its declared order independent of cwd', () => {
  const { root, file } = fixture();
  const plan = loadProblemsetRemote(file);
  expect(plan.name).toBe('Camp set');
  expect(plan.problems.map(p => p.path)).toEqual(
    ['b', 'a', 'c'].map(p => path.join(root, p))
  );
});

it('continues after a failed push and preserves an ID saved before the failure for retries', async () => {
  const { root, file } = fixture();
  const seen: string[] = [];
  const result = await runProblemsetPush(
    loadProblemsetRemote(file),
    { all: true, yes: true },
    async (directory, options) => {
      expect(options).toMatchObject({ all: true, yes: true, json: true });
      const name = path.basename(directory);
      seen.push(name);
      report.startRemote('remote push');
      report.setSecrets(['private-token']);
      if (name === 'a') {
        fs.writeFileSync(
          path.join(directory, 'Config.json'),
          JSON.stringify({ name, problemId: 123 })
        );
        report.fail('failure private-token');
        report.finish(false, 4);
        throw new PolymanError('failure private-token', 4);
      }
      report.finish(true);
      await Promise.resolve();
    }
  );
  expect(seen).toEqual(['b', 'a', 'c']);
  expect(result.ok).toBe(false);
  expect(result.summary).toEqual({ total: 3, succeeded: 2, failed: 1 });
  expect(result.problems.find(p => p.id === 'a')).toMatchObject({
    ok: false,
    problemId: 123,
    error: 'failure [REDACTED]',
  });
  expect(JSON.stringify(result)).not.toContain('private-token');
  expect(
    loadProblemsetRemote(file).problems.find(p => p.id === 'a')?.problemId
  ).toBe(123);
  expect(fs.existsSync(path.join(root, 'Config.json'))).toBe(false);
});

it('rejects malformed or duplicate members before starting any push', () => {
  for (const mode of [
    'duplicate-id',
    'duplicate-path',
    'escape',
    'duplicate-remote-id',
    'broken-config',
    'invalid-task-mode',
    'ambiguous',
    'empty',
  ]) {
    const { root, file, manifest } = fixture();
    if (mode === 'duplicate-id') manifest.entries[1].id = 'B';
    if (mode === 'duplicate-path') manifest.entries[1].path = './b';
    if (mode === 'escape') manifest.entries[1].path = '../outside';
    if (mode === 'empty') manifest.entries = [];
    if (mode === 'duplicate-remote-id')
      for (const p of ['a', 'b'])
        fs.writeFileSync(
          path.join(root, p, 'Config.json'),
          JSON.stringify({ name: p, problemId: 55 })
        );
    if (mode === 'broken-config')
      fs.writeFileSync(path.join(root, 'c/Config.json'), '{');
    if (mode === 'invalid-task-mode')
      fs.writeFileSync(
        path.join(root, 'c/Config.json'),
        JSON.stringify({ name: 'c', taskType: 'nonexistent' })
      );
    if (mode === 'ambiguous')
      fs.writeFileSync(path.join(root, 'Config.json'), '{}');
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(() => loadProblemsetRemote(file), mode).toThrow();
  }
});

it.skipIf(process.platform === 'win32')(
  'rejects symlinked member directories and Config files',
  () => {
    for (const mode of ['directory', 'config']) {
      const { root, file } = fixture();
      const source = path.join(root, 'a');
      if (mode === 'directory') {
        fs.rmSync(source, { recursive: true });
        fs.symlinkSync('b', source);
      } else {
        fs.unlinkSync(path.join(source, 'Config.json'));
        fs.symlinkSync('../b/Config.json', path.join(source, 'Config.json'));
      }
      expect(() => loadProblemsetRemote(file)).toThrow(/symlink/i);
    }
  }
);

it('shows tagged problem progress with final status for every member', async () => {
  const { file } = fixture();
  const lines: string[] = [];
  const spy = vi.spyOn(fmt, 'info').mockImplementation(line => {
    lines.push(line);
  });
  try {
    await runProblemsetPush(loadProblemsetRemote(file), {}, async directory => {
      await Promise.resolve();
      if (path.basename(directory) === 'a') throw new Error('upload failed');
    });
    expect(lines.some(line => line.includes('[PUSH][1/3][b][START]'))).toBe(
      true
    );
    expect(lines.some(line => line.includes('[PUSH][2/3][a][FAILED]'))).toBe(
      true
    );
    expect(lines.some(line => line.includes('[PUSH][3/3][c][OK]'))).toBe(true);
  } finally {
    spy.mockRestore();
  }
});
