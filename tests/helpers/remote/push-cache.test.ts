import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  PushCache,
  pushFingerprint,
} from '../../../src/helpers/remote/push-cache';
import type { PolygonExport } from '../../../src/helpers/remote/task-export';
import type ConfigFile from '../../../src/types';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
const checkpoint = () => Promise.resolve({ revision: 12, modified: true });
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'push-cache-'));
  roots.push(root);
  return root;
}
it('persists successful sections and skips them on a repeat push', async () => {
  const root = fixture();
  let uploads = 0;
  let cache = await PushCache.open(root, 'account', 123, checkpoint);
  await cache.run('solutions', 'hash-a', async () => {
    uploads++;
    await Promise.resolve();
  });
  await cache.finish();
  cache = await PushCache.open(root, 'account', 123, checkpoint);
  expect(
    await cache.run('solutions', 'hash-a', async () => {
      uploads++;
      await Promise.resolve();
      await Promise.resolve();
    })
  ).toBe(true);
  await cache.run('tests', 'hash-tests', async () => {
    uploads++;
    await Promise.resolve();
  });
  expect(uploads).toBe(2);
  await cache.finish();
  expect(
    fs.readFileSync(path.join(root, '.polyman/cache/push.json'), 'utf8')
  ).not.toContain('account');
});
it('retries failed sections and retains completed independent sections', async () => {
  const root = fixture();
  let calls = 0;
  const first = await PushCache.open(root, 'a', 1, checkpoint);
  await first.run('solutions', 's', async () => {});
  await expect(
    first.run('tests', 't', () => Promise.reject(new Error('failed')))
  ).rejects.toThrow('failed');
  await first.finish();
  const retry = await PushCache.open(root, 'a', 1, checkpoint);
  expect(await retry.run('solutions', 's', async () => {})).toBe(true);
  expect(
    await retry.run('tests', 't', async () => {
      calls++;
      await Promise.resolve();
    })
  ).toBe(false);
  expect(calls).toBe(1);
});
it('does not cache a section that records an upload failure without throwing', async () => {
  const root = fixture();
  const cache = await PushCache.open(root, 'a', 1, checkpoint);
  await cache.run(
    'tests',
    't',
    async () => {},
    () => false
  );
  await cache.finish();
  const retry = await PushCache.open(root, 'a', 1, checkpoint);
  expect(await retry.run('tests', 't', async () => {})).toBe(false);
});
it('invalidates changed content, identity, remote checkpoints and forced pushes', async () => {
  for (const mode of [
    'content',
    'account',
    'id',
    'revision',
    'modified',
    'force',
    'unavailable',
  ]) {
    const root = fixture();
    const first = await PushCache.open(root, 'a', 1, checkpoint);
    await first.run('solutions', 's', async () => {});
    await first.finish();
    const read =
      mode === 'unavailable'
        ? () => Promise.reject(new Error('offline'))
        : () =>
            Promise.resolve({
              revision: mode === 'revision' ? 13 : 12,
              modified: mode !== 'modified',
            });
    const next = await PushCache.open(
      root,
      mode === 'account' ? 'b' : 'a',
      mode === 'id' ? 2 : 1,
      read,
      mode === 'force'
    );
    expect(
      await next.run(
        'solutions',
        mode === 'content' ? 'new' : 's',
        async () => {}
      ),
      mode
    ).toBe(false);
  }
});
it('force followed by a failure invalidates an old success', async () => {
  const root = fixture();
  const first = await PushCache.open(root, 'a', 1, checkpoint);
  await first.run('tests', 't', async () => {});
  await first.finish();
  const forced = await PushCache.open(root, 'a', 1, checkpoint, true);
  await expect(
    forced.run('tests', 't', () =>
      Promise.reject(new Error('partial replacement'))
    )
  ).rejects.toThrow();
  await forced.finish();
  const retry = await PushCache.open(root, 'a', 1, checkpoint);
  expect(await retry.run('tests', 't', async () => {})).toBe(false);
});
it('fails open for corrupt caches and refuses following cache symlinks', async () => {
  const root = fixture();
  fs.mkdirSync(path.join(root, '.polyman/cache'), { recursive: true });
  const file = path.join(root, '.polyman/cache/push.json');
  fs.writeFileSync(file, 'broken');
  let cache = await PushCache.open(root, 'a', 1, checkpoint);
  expect(await cache.run('x', 'h', async () => {})).toBe(false);
  fs.unlinkSync(file);
  const outside = path.join(root, 'keep.json');
  fs.writeFileSync(outside, 'keep');
  fs.symlinkSync(outside, file);
  cache = await PushCache.open(root, 'a', 1, checkpoint);
  await cache.run('x', 'h', async () => {});
  await cache.finish();
  expect(fs.readFileSync(outside, 'utf8')).toBe('keep');
});
it('hashes actual staged bytes and options separately for each component', () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, 'main.cpp'), 'first');
  fs.writeFileSync(path.join(root, 'test.in'), '1');
  const config = {
    solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
    testsets: [
      { name: 'tests', manualTests: [{ input: 'test.in', index: 1 }] },
    ],
  } as ConfigFile;
  const plan: PolygonExport = {
    directory: root,
    config,
    info: {},
    resources: [],
    materials: [],
    warnings: [],
    testPoints: [],
    dispose: () => {},
  };
  const solution = pushFingerprint('solutions', plan);
  const tests = pushFingerprint('tests', plan);
  fs.writeFileSync(path.join(root, 'main.cpp'), 'second');
  expect(pushFingerprint('solutions', plan)).not.toBe(solution);
  expect(pushFingerprint('tests', plan)).toBe(tests);
  fs.writeFileSync(path.join(root, 'test.in'), '2');
  expect(pushFingerprint('tests', plan)).not.toBe(tests);
  expect(JSON.stringify([solution, tests])).not.toContain('first');
});

it('invalidates dependent source fingerprints when a local API header changes', () => {
  const root = fixture();
  fs.writeFileSync(
    path.join(root, 'main.cpp'),
    '#include "api.h"\nint value(){return LIMIT;}'
  );
  fs.writeFileSync(path.join(root, 'api.h'), '#define LIMIT 1');
  const config = {
    solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
  } as ConfigFile;
  const plan: PolygonExport = {
    directory: root,
    config,
    info: {},
    resources: [],
    materials: [],
    warnings: [],
    testPoints: [],
    dispose: () => {},
  };
  const before = pushFingerprint('solutions', plan);
  fs.writeFileSync(path.join(root, 'api.h'), '#define LIMIT 2');
  expect(pushFingerprint('solutions', plan)).not.toBe(before);
});
