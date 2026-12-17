import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readSubmittedOutput } from '../../src/helpers/task-output';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-zip-'));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
// A real deflated ZIP containing root-level 01.out = "42\n".
const zip = Buffer.from(
  'UEsDBBQAAAAIADNhfF0xKYbRBQAAAAMAAAAGAAAAMDEub3V0MzHiAgBQSwECFAMUAAAACAAzYXxdMSmG0QUAAAADAAAABgAAAAAAAAAAAAAAgAEAAAAAMDEub3V0UEsFBgAAAAABAAEANAAAACkAAAAAAA==',
  'base64'
);
it('reads a deflated root-level answer without extracting archive paths', () => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'answers.zip');
  fs.writeFileSync(file, zip);
  expect(readSubmittedOutput(file, '01.out')?.toString()).toBe('42\n');
  expect(readSubmittedOutput(file, '02.out')).toBeUndefined();
});
it('rejects corrupt archives and traversal names', () => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'bad.zip');
  fs.writeFileSync(file, 'bad');
  expect(() => readSubmittedOutput(file, '01.out')).toThrow(/zip|archive/i);
  const corrupt = Buffer.from(zip);
  corrupt[37] = corrupt[37] ^ 255;
  fs.writeFileSync(file, corrupt);
  expect(() => readSubmittedOutput(file, '01.out')).toThrow(
    /zip|archive|crc|data/i
  );
  const traversal = Buffer.from(zip);
  for (let offset = 0; offset < traversal.length - 6; offset++)
    if (traversal.toString('ascii', offset, offset + 6) === '01.out')
      traversal.write('../out', offset, 'ascii');
  fs.writeFileSync(file, traversal);
  expect(() => readSubmittedOutput(file, '../out')).toThrow(
    /root|path|archive/i
  );
});
