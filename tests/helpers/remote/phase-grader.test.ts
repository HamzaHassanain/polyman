import { it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { phaseGrader } from '../../../src/helpers/remote/task-export-adapters';

it.skipIf(process.platform === 'win32')(
  'leaves phase payload available to graders that duplicate the input descriptor',
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-phase-input-'));
    try {
      const source = phaseGrader(
        String.raw`#include <cstdio>
#include <unistd.h>
int main(int argc, char** argv) {
    FILE* trusted = fdopen(dup(0), "r");
    int value;
    if (argc != 2 || fscanf(trusted, "%d", &value) != 1) return 3;
    printf("%s %d\n", argv[1], value);
    return 0;
}`,
        [{ args: ['alice'] }, { args: ['bob'] }]
      );
      const file = path.join(directory, 'grader.cpp');
      const binary = path.join(directory, 'grader');
      fs.writeFileSync(file, source);
      await promisify(execFile)('g++', ['-std=c++17', file, '-o', binary]);
      for (const [input, expected] of [
        ['0\n67\n', 'alice 67\n'],
        ['1\n42\n', 'bob 42\n'],
      ]) {
        const run = promisify(execFile)(binary);
        run.child.stdin!.end(input);
        expect((await run).stdout).toBe(expected);
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  60000
);
