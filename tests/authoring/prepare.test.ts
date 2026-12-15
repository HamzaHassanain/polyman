import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { prepareProblems } from '../../src/authoring/prepare';
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-prepare-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
function problem(name = 'A') {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'manual'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'statement.tex'),
    String.raw`\begin{problem}{ชื่อไทย}{stdin}{stdout}{1 second}{256 megabytes}{C001 - Entire English Name}\InputFile Body.\Examples\exmp{1}{2}\end{problem}`
  );
  fs.writeFileSync(path.join(dir, 'manual/01.in'), '1\n');
  fs.writeFileSync(path.join(dir, 'manual/01.ans'), '2\n');
  fs.writeFileSync(
    path.join(dir, 'Config.json'),
    JSON.stringify({
      name: 'a',
      statements: { english: { encoding: 'UTF-8', name: 'old' } },
      testsets: [
        {
          name: 'tests',
          manualTests: [
            { input: 'manual/01.in', output: 'manual/01.ans', index: 1 },
          ],
        },
      ],
    })
  );
  return dir;
}
it('prepares an entire set automatically with exact coded English names and in/out pairs', () => {
  const a = problem('A'),
    b = problem('B');
  expect(prepareProblems(root).problems).toHaveLength(2);
  for (const dir of [a, b]) {
    const c = JSON.parse(
      fs.readFileSync(path.join(dir, 'Config.json'), 'utf8')
    ) as {
      name: string;
      statements: unknown;
      testsets: { manualTests: { output: string }[] }[];
    };
    expect(c.name).toBe('c001-entireenglishname');
    expect(c.statements).toEqual({
      thai: { encoding: 'UTF-8', name: 'C001 - Entire English Name' },
    });
    expect(c.testsets[0].manualTests[0].output).toBe('manual/01.out');
    expect(fs.readFileSync(path.join(dir, 'manual/01.out'), 'utf8')).toBe(
      '2\n'
    );
    expect(fs.existsSync(path.join(dir, 'manual/01.ans'))).toBe(false);
  }
  expect(prepareProblems(root).changed).toBe(0);
});
it('dry run and conflicting destinations do not modify any problem', () => {
  const a = problem('A'),
    b = problem('B');
  const original = fs.readFileSync(path.join(a, 'Config.json'), 'utf8');
  expect(prepareProblems(root, { dryRun: true }).changed).toBe(2);
  expect(fs.readFileSync(path.join(a, 'Config.json'), 'utf8')).toBe(original);
  fs.writeFileSync(path.join(b, 'manual/01.out'), 'unrelated');
  expect(() => prepareProblems(root)).toThrow(/exist|conflict/i);
  expect(fs.readFileSync(path.join(a, 'Config.json'), 'utf8')).toBe(original);
  expect(fs.existsSync(path.join(a, 'manual/01.ans'))).toBe(true);
});
it('preserves explicitly existing statement content and refuses escaping file references', () => {
  const a = problem();
  const p = path.join(a, 'Config.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8')) as {
    statements: { english: { legend?: string } };
    testsets: { manualTests: { output: string }[] }[];
  };
  c.statements.english.legend = 'custom.tex';
  fs.writeFileSync(p, JSON.stringify(c));
  prepareProblems(a);
  expect(
    (
      JSON.parse(fs.readFileSync(p, 'utf8')) as unknown as {
        statements: { thai: { legend: string } };
      }
    ).statements.thai.legend
  ).toBe('custom.tex');
  c.testsets[0].manualTests[0].output = '../outside.ans';
  fs.writeFileSync(p, JSON.stringify(c));
  expect(() => prepareProblems(a)).toThrow(/escape/i);
});

it('rejects a shared input/output file before changing it', () => {
  const a = problem();
  const p = path.join(a, 'Config.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8')) as {
    testsets: { manualTests: { output: string }[] }[];
  };
  c.testsets[0].manualTests[0].output = 'manual/01.in';
  fs.writeFileSync(p, JSON.stringify(c));
  expect(() => prepareProblems(a)).toThrow(/conflict|input.*output/i);
  expect(fs.existsSync(path.join(a, 'manual/01.in'))).toBe(true);
});
it('does not rewrite a symlinked Config.json outside the problem', () => {
  const a = problem();
  const outside = path.join(root, 'outside.json');
  const p = path.join(a, 'Config.json');
  fs.copyFileSync(p, outside);
  const original = fs.readFileSync(outside, 'utf8');
  fs.unlinkSync(p);
  fs.symlinkSync(outside, p);
  expect(() => prepareProblems(a)).toThrow(/symlink/i);
  expect(fs.readFileSync(outside, 'utf8')).toBe(original);
});
it('extracts just the English name without interpreting unrelated limit/example macros', () => {
  const a = problem();
  fs.writeFileSync(
    path.join(a, 'statement.tex'),
    String.raw`\begin{problem}{ไทย}{stdin}{stdout}{\TimeLimit}{\MemoryLimit}{C001 - Exact Name}\Examples\exmp\InputMacro\OutputMacro\end{problem}`
  );
  expect(prepareProblems(a).problems[0].name).toBe('C001 - Exact Name');
});

it('leaves all inputs and configs intact when a config cannot be written', () => {
  const a = problem('A'),
    b = problem('B');
  const aConfig = path.join(a, 'Config.json'),
    bConfig = path.join(b, 'Config.json');
  const originalConfig = fs.readFileSync(aConfig, 'utf8');
  const write = fs.writeFileSync;
  const spy = vi
    .spyOn(fs, 'writeFileSync')
    .mockImplementation((file, data, options) => {
      if (String(file).startsWith(bConfig))
        throw new Error('blocked config write');
      return write(file, data, options);
    });
  try {
    expect(() => prepareProblems(root)).toThrow(/blocked config write/);
    expect(fs.readFileSync(aConfig, 'utf8')).toBe(originalConfig);
    for (const dir of [a, b]) {
      expect(fs.existsSync(path.join(dir, 'manual/01.ans'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'manual/01.out'))).toBe(false);
    }
  } finally {
    spy.mockRestore();
  }
});

it('keeps existing Thai fields, removes English, and marks remote English removal', () => {
  const directory = problem();
  const file = path.join(directory, 'Config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    statements: Record<string, unknown>;
  };
  config.statements['thai'] = {
    encoding: 'UTF-8',
    name: 'old Thai',
    legend: 'thai.tex',
  };
  config.statements['english'] = {
    name: 'old English',
    legend: 'english.tex',
    notes: 'notes.tex',
  };
  fs.writeFileSync(file, JSON.stringify(config));
  prepareProblems(directory);
  const prepared: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(prepared).toMatchObject({
    removeEnglishStatement: true,
    statements: {
      thai: {
        name: 'C001 - Entire English Name',
        legend: 'thai.tex',
        notes: 'notes.tex',
        encoding: 'UTF-8',
      },
    },
  });
  expect((prepared as { statements: unknown }).statements).not.toHaveProperty(
    'english'
  );
  expect(prepareProblems(directory).changed).toBe(0);
});

it('ships a Thai-only name-only template with explicit English removal', () => {
  const config: unknown = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, '../../template/Config.json'),
      'utf8'
    )
  );
  expect(config).toMatchObject({
    removeEnglishStatement: true,
    statements: { thai: { name: 'My Problem Template', encoding: 'UTF-8' } },
  });
  expect((config as { statements: unknown }).statements).not.toHaveProperty(
    'english'
  );
});
