import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { installLocalHeaders } from '../../src/helpers/testlib-download';

const roots: string[] = [];
function workspace(): { source: string; target: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-headers-'));
  roots.push(root);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  return { source, target };
}
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

it('installs the local header pair and can repeat without overwriting it', () => {
  const { source, target } = workspace();
  fs.writeFileSync(path.join(source, 'testlib.h'), '// local testlib\n');
  fs.writeFileSync(path.join(source, 'genlib.h'), '#include "testlib.h"\n');
  installLocalHeaders(source, target);
  installLocalHeaders(source, target);
  expect(fs.readFileSync(path.join(target, 'testlib.h'), 'utf8')).toBe(
    '// local testlib\n'
  );
  expect(fs.readFileSync(path.join(target, 'genlib.h'), 'utf8')).toBe(
    '#include "testlib.h"\n'
  );
});

it('checks both headers for conflicts before installing either', () => {
  const { source, target } = workspace();
  fs.writeFileSync(path.join(source, 'testlib.h'), '// local\n');
  fs.writeFileSync(path.join(source, 'genlib.h'), '// local\n');
  fs.writeFileSync(path.join(target, 'genlib.h'), '// customized\n');
  expect(() => installLocalHeaders(source, target)).toThrow(/genlib.h/);
  expect(fs.existsSync(path.join(target, 'testlib.h'))).toBe(false);
  expect(fs.readFileSync(path.join(target, 'genlib.h'), 'utf8')).toBe(
    '// customized\n'
  );
});

it('requires testlib but allows a testlib-only source directory', () => {
  const { source, target } = workspace();
  expect(() => installLocalHeaders(source, target)).toThrow(/testlib.h/);
  expect(fs.readdirSync(target)).toEqual([]);
  fs.writeFileSync(path.join(source, 'testlib.h'), '// local\n');
  installLocalHeaders(source, target);
  expect(fs.readdirSync(target)).toEqual(['testlib.h']);
});
