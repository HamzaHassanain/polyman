import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execute = promisify(execFile);
const source = path.resolve(__dirname, '../../test');
const cli = path.resolve(__dirname, '../dist/cli.js');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-local-gen-'));
afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

it.skipIf(!fs.existsSync(path.join(source, 'genlib.h')))(
  'installs supplied headers offline and generates reproducible tests through the CLI',
  async () => {
    const installed = await execute(
      process.execPath,
      [cli, 'download-testlib', '--from', source, '--json'],
      { cwd: work, timeout: 10000 }
    );
    expect(JSON.parse(installed.stdout)).toMatchObject({
      ok: true,
      path: path.join(work, 'testlib.h'),
    });
    for (const name of ['testlib.h', 'genlib.h'])
      expect(fs.readFileSync(path.join(work, name))).toEqual(
        fs.readFileSync(path.join(source, name))
      );
    fs.mkdirSync(path.join(work, 'generators'));
    fs.writeFileSync(
      path.join(work, 'generators/gen.cpp'),
      '#include "genlib.h"\nint main(int argc,char**argv){registerGen(argc,argv,1);std::cout << genlib::random_string(32,\'a\',\'z\') << "\\n";}'
    );
    fs.writeFileSync(
      path.join(work, 'Config.json'),
      JSON.stringify({
        name: 'local-generator',
        timeLimit: 1000,
        memoryLimit: 256,
        inputFile: 'stdin',
        outputFile: 'stdout',
        interactive: false,
        generators: [{ name: 'gen', source: 'generators/gen.cpp' }],
        testsets: [
          {
            name: 'tests',
            generatorScript: {
              script: 'gen fixed-seed > 1\ngen fixed-seed > 2',
            },
          },
        ],
      })
    );
    const generated = await execute(
      process.execPath,
      [cli, 'generate', '--all', '--json'],
      {
        cwd: work,
        timeout: 90000,
        // Full-suite C++ builds share CPU. This checks generation correctness,
        // not how fast testlib optimizes under concurrent compiler load.
        env: { ...process.env, POLYMAN_COMPILE_TIMEOUT_MS: '60000' },
      }
    ).catch((error: Error & { stdout?: string; stderr?: string }) => {
      throw new Error(`${error.message}\n${error.stdout}\n${error.stderr}`, {
        cause: error,
      });
    });
    expect(JSON.parse(generated.stdout)).toMatchObject({ ok: true });
    const first = fs.readFileSync(
      path.join(work, 'testsets/tests/test1.txt'),
      'utf8'
    );
    expect(first).toMatch(/^[a-z]{32}\n$/);
    expect(
      fs.readFileSync(path.join(work, 'testsets/tests/test2.txt'), 'utf8')
    ).toBe(first);
  },
  100000
);
