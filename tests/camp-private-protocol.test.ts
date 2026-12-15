import { afterAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execute = promisify(execFile);
const root = path.resolve(
  __dirname,
  '../../test/Jotes_Camp_2_POSN___2026/Set 1 - Inductory Problems'
);
function fixture(id: string) {
  return path.join(
    root,
    fs.readdirSync(root).find(file => file.startsWith(id))!
  );
}
const scratch = fs.mkdtempSync(
  path.join(os.tmpdir(), 'camp-private-protocol-')
);
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function compile(id: string, name: string, source: string) {
  const problem = fixture(id);
  const file = path.join(scratch, `${id}-${name}.cpp`);
  const binary = file.slice(0, -4);
  fs.writeFileSync(file, source);
  await execute('g++', [
    '-std=c++17',
    '-O2',
    '-I',
    path.join(problem, 'grader'),
    path.join(problem, 'grader/grader.cpp'),
    file,
    '-o',
    binary,
  ]);
  return binary;
}

async function run(binary: string, input: string, args: string[] = []) {
  return new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = execFile(
        binary,
        args,
        { timeout: 5000 },
        (error, stdout) => {
          if (error && (error.killed || typeof error.code !== 'number'))
            reject(new Error('Subprocess did not finish normally'));
          else
            resolve({ code: error ? Number(error.code) : 0, output: stdout });
        }
      );
      // Rejected/bypass subprocesses may exit before the input pipe drains.
      child.stdin!.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED')
          reject(error);
      });
      child.stdin!.end(input);
    }
  );
}

async function tool(id: string, source: string) {
  const problem = fixture(id);
  const binary = path.join(scratch, `${id}-${path.parse(source).name}-tool`);
  await execute('g++', [
    '-std=c++17',
    '-O2',
    '-I',
    problem,
    path.join(problem, source),
    '-o',
    binary,
  ]);
  return binary;
}
async function model(id: string) {
  return compile(
    id,
    'model',
    fs.readFileSync(path.join(fixture(id), 'solutions/main.cpp'), 'utf8')
  );
}
function file(name: string, contents: string) {
  const target = path.join(scratch, name);
  fs.writeFileSync(target, contents);
  return target;
}
async function check(
  binary: string,
  input: string,
  output: string,
  jury: string
) {
  return (
    await run(binary, '', [
      file('input.txt', input),
      file('output.txt', output),
      file('jury.txt', jury),
    ])
  ).code;
}
async function interact(
  manager: string,
  student: string,
  input: string,
  jury: string
) {
  const judge = execFile(
    manager,
    [
      file('interaction.in', input),
      path.join(scratch, 'transcript.txt'),
      file('interaction.out', jury),
    ],
    { timeout: 5000 }
  );
  const participant = execFile(student, [], { timeout: 5000 });
  const statuses = [judge, participant].map(
    child =>
      new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
        child.stdin!.on('error', () => {});
      })
  );
  judge.stdout!.pipe(participant.stdin!);
  participant.stdout!.pipe(judge.stdin!);
  return Promise.all(statuses);
}

describe.skipIf(!fs.existsSync(root))('private camp grader protocols', () => {
  it.each([
    [
      'C0002',
      '#include "axb.h"\n#include <iostream>\nint AxB(long long,long long){std::cout<<"4489\\n";return 4489;}',
      '1\n67 67\n',
      [],
    ],
    [
      'C0003',
      '#include "guessing.h"\n#include <iostream>\nint solve(){std::cout<<"! 67\\n";return 67;}',
      '',
      [],
    ],
    [
      'C0004',
      '#include "numpad.h"\n#include <iostream>\nstd::string Alice(int){std::cout<<"a\\n";return "a";}int Bob(std::string){return 0;}',
      '0\n',
      ['alice'],
    ],
  ] as const)(
    '%s rejects direct cout even if the function returns normally',
    async (id, source, input, args) => {
      const binary = await compile(id, 'cout', source);
      expect((await run(binary, input, [...args])).code).not.toBe(0);
    }
  );
  it.each([
    [
      'C0002',
      '#include "axb.h"\n#include <iostream>\nint AxB(long long,long long){int x;std::cin>>x;return 4489;}',
      '1\n67 67\n',
      [],
    ],
    [
      'C0003',
      '#include "guessing.h"\n#include <iostream>\nint solve(){int x;std::cin>>x;return 67;}',
      '',
      [],
    ],
    [
      'C0004',
      '#include "numpad.h"\n#include <iostream>\nstd::string Alice(int){int x;std::cin>>x;return "a";}int Bob(std::string){return 0;}',
      '0\n',
      ['alice'],
    ],
  ] as const)(
    '%s rejects direct cin instead of exposing the trusted input',
    async (id, source, input, args) => {
      expect(
        (await run(await compile(id, 'cin', source), input, [...args])).code
      ).toBe(1);
    }
  );

  it('C0002 authenticates manual and generated results and rejects forged or extra output', async () => {
    const binary = await model('C0002');
    const checker = await tool('C0002', 'checker/checker.cpp');
    const input = '1\n67 67\n';
    const solved = await run(binary, input);
    expect(solved.code).toBe(0);
    expect(solved.output.split('\n').slice(1)).toEqual(['4489', '']);
    expect(await check(checker, input, solved.output, '4489\n')).toBe(0);
    expect(await check(checker, input, solved.output, solved.output)).toBe(0);
    for (const output of [
      '4489\n',
      'wrong RESULT\n4489\n',
      solved.output + 'extra\n',
      solved.output.replace('RESULT', 'WRONG'),
    ])
      expect(await check(checker, input, output, '4489\n')).not.toBe(0);
    const raw = await compile(
      'C0002',
      'printf',
      '#include "axb.h"\n#include <cstdio>\nint AxB(long long,long long){std::printf("4489\\n");return 4489;}'
    );
    const injected = await run(raw, input);
    expect(await check(checker, input, injected.output, '4489\n')).not.toBe(0);
    const gen = await tool('C0002', 'generators/gen.cpp');
    for (const group of ['1', '2', '3']) {
      const generated = await run(gen, '', [
        group,
        'private-protocol-regression',
      ]);
      const answer = await run(binary, generated.output);
      expect(answer.code).toBe(0);
      expect(
        await check(checker, generated.output, answer.output, answer.output)
      ).toBe(0);
    }
  }, 30000);

  it('C0003 accepts the correct API model and rejects raw or malformed manager messages', async () => {
    const manager = await tool('C0003', 'interactor/manager.cpp');
    const binary = await model('C0003');
    expect(await interact(manager, binary, '67\n', '3\n')).toEqual([0, 0]);
    const sample = await run(binary, '');
    const key = sample.output.split(' ')[0];
    expect(/^[a-f0-9]{64}$/.test(key)).toBe(true);
    for (const frame of [
      '! 67\n',
      'wrong ! 67\n',
      `${key} ! 67 extra\n`,
      `${key} ! 67\nextra\n`,
      `${key} ? 0\n`,
      `${key} unknown 67\n`,
    ]) {
      const result = await run(manager, frame, [
        file('manager.in', '67\n'),
        path.join(scratch, 'manager-transcript.txt'),
        file('manager.out', '3\n'),
      ]);
      expect(result.code).toBe(1);
    }
    const forgedReply = await run(binary, 'wrong 0\n');
    expect(forgedReply.code).toBe(1);
    const raw = await compile(
      'C0003',
      'printf',
      '#include "guessing.h"\n#include <cstdio>\nint solve(){std::printf("! 67\\n");std::fflush(stdout);return 67;}'
    );
    expect((await interact(manager, raw, '67\n', '3\n'))[0]).not.toBe(0);
  }, 30000);

  it('C0004 authenticates both phases and final results without changing message scoring', async () => {
    const binary = await model('C0004');
    const checker = await tool('C0004', 'checker/checker.cpp');
    const alice = await run(binary, '67\n', ['alice']);
    expect(alice.code).toBe(0);
    expect(/^[a-f0-9]{64} ALICE [a-z]{1,4}\n$/.test(alice.output)).toBe(true);
    const bob = await run(binary, alice.output, ['bob']);
    expect(bob.code).toBe(0);
    expect(bob.output.endsWith('\n67\n')).toBe(true);
    expect(await check(checker, '67\n', bob.output, '2\n')).toBe(0);
    for (const packet of [
      'abc\n',
      'wrong ALICE abc\n',
      alice.output + 'extra\n',
      alice.output.replace('ALICE', 'RESULT'),
    ])
      expect((await run(binary, packet, ['bob'])).code).toBe(1);
    for (const output of [
      'abc\n67\n',
      'wrong RESULT\nabc\n67\n',
      bob.output + 'extra\n',
    ])
      expect(await check(checker, '67\n', output, '2\n')).not.toBe(0);
    const raw = await compile(
      'C0004',
      'printf',
      '#include "numpad.h"\n#include <cstdio>\nstd::string Alice(int){std::printf("abc\\n");return "abc";}int Bob(std::string){return 67;}'
    );
    const injected = await run(raw, '67\n', ['alice']);
    expect((await run(raw, injected.output, ['bob'])).code).toBe(1);
  }, 30000);

  it.each(['cin', 'cout'] as const)(
    'C0004 also blocks direct %s in Bob',
    async operation => {
      const authentic = await run(await model('C0004'), '67\n', ['alice']);
      const source =
        '#include "numpad.h"\n#include <iostream>\nstd::string Alice(int){return "a";}int Bob(std::string){' +
        (operation === 'cin' ? 'int x;std::cin>>x;' : 'std::cout<<67;') +
        'return 67;}';
      const binary = await compile('C0004', `bob-${operation}`, source);
      expect((await run(binary, authentic.output, ['bob'])).code).toBe(1);
    }
  );

  it('keeps private keys out of every public attachment and participant header', () => {
    for (const id of ['C0002', 'C0003', 'C0004']) {
      const problem = fixture(id);
      const grader = fs.readFileSync(
        path.join(problem, 'grader/grader.cpp'),
        'utf8'
      );
      const key = /protocolKey = "([a-f0-9]{64})"/.exec(grader)![1];
      for (const directory of ['attachments', 'grader'])
        for (const entry of fs.readdirSync(path.join(problem, directory)))
          if (directory === 'attachments' || entry.endsWith('.h'))
            expect(
              fs
                .readFileSync(path.join(problem, directory, entry))
                .includes(Buffer.from(key))
            ).toBe(false);
    }
  });
});
