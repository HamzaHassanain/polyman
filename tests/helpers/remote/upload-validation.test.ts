import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { PolygonExport } from '../../../src/helpers/remote/task-export';
import { inspectPolygonUpload } from '../../../src/helpers/remote/upload-validation';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pm-upload-validation-')
  );
  roots.push(directory);
  fs.writeFileSync(path.join(directory, '1.in'), '1 1\n');
  fs.writeFileSync(path.join(directory, '2.in'), '1 1\r\n');
  return {
    directory,
    resources: [],
    config: {
      testsets: [
        {
          name: 'tests',
          manualTests: [
            { input: '1.in', index: 1 },
            { input: '2.in', index: 2 },
          ],
        },
      ],
    },
  } as PolygonExport;
}
it('rejects duplicate manual inputs with source-free test indices, including equivalent line endings', () => {
  expect(() => inspectPolygonUpload(fixture())).toThrow(
    /tests.*1.*2.*skipDuplicatedTestsValidation/
  );
});
it('preserves explicitly permitted repeated trials and reports them', () => {
  const plan = fixture();
  plan.config.skipDuplicatedTestsValidation = true;
  expect(inspectPolygonUpload(plan).join(' ')).toMatch(
    /intentional duplicate.*1.*2/i
  );
});
it('checks cached generator inputs against manuals and reports unavailable generator inputs', () => {
  const plan = fixture();
  plan.config.testsets![0].manualTests!.pop();
  fs.writeFileSync(path.join(plan.directory, 'gen.cpp'), 'int main(){}');
  plan.config.generators = [{ name: 'gen', source: 'gen.cpp' }];
  plan.config.testsets![0].generatorScript = { script: 'gen > 2' };
  expect(inspectPolygonUpload(plan).join(' ')).toMatch(
    /generated.*not checked/i
  );
  fs.mkdirSync(path.join(plan.directory, 'testsets/tests'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(plan.directory, 'testsets/tests/test2.txt'),
    '1 1\n'
  );
  expect(() => inspectPolygonUpload(plan)).toThrow(/duplicate/i);
});
it('warns that exact empty checker cases remain local instead of failing during upload', () => {
  const plan = fixture();
  plan.config.testsets = [];
  fs.writeFileSync(
    path.join(plan.directory, 'checker-tests.json'),
    JSON.stringify({
      tests: [
        {
          index: 5,
          input: '1 1\n',
          output: '',
          answer: '2\n',
          expectedVerdict: 'WRONG_ANSWER',
        },
      ],
    })
  );
  plan.config.checker = {
    name: 'checker',
    source: 'checker.cpp',
    testsFilePath: 'checker-tests.json',
  };
  expect(inspectPolygonUpload(plan).join(' ')).toMatch(
    /checker test #5.*local.only.*output/i
  );
});
