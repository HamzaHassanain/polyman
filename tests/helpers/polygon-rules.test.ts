import { describe, expect, it } from 'vitest';
import {
  polygonRuleErrors,
  resourceSizeError,
} from '../../src/helpers/polygon-rules';
import type ConfigFile from '../../src/types';

const base = (extra: Partial<ConfigFile> = {}): ConfigFile =>
  ({
    name: 'p',
    timeLimit: 1000,
    solutions: [{ name: 'main', source: 'solutions/main.cpp', tag: 'MA' }],
    generators: [{ name: 'gen', source: 'generators/gen.cpp' }],
    testsets: [{ name: 'tests', generatorScript: { script: 'gen 1 2 > $' } }],
    ...extra,
  }) as unknown as ConfigFile;

const gen = (script: string) =>
  base({ testsets: [{ name: 'tests', generatorScript: { script } }] });

describe('polygonRuleErrors', () => {
  it('accepts a valid problem', () => {
    expect(polygonRuleErrors(base(), '.')).toEqual([]);
  });
  it('rejects a time limit that is not a multiple of 50', () => {
    expect(polygonRuleErrors(base({ timeLimit: 1025 }), '.')[0]).toMatch(
      /multiple of 50/
    );
  });
  it('rejects names equal ignoring case or extension', () => {
    const config = base({
      solutions: [
        { name: 'a', source: 'solutions/Gen.cpp', tag: 'MA' },
        { name: 'b', source: 'solutions/b.cpp', tag: 'OK' },
      ],
    });
    expect(polygonRuleErrors(config, '.').join()).toMatch(/Gen\.cpp, gen\.cpp/);
  });
  it('rejects too many, too long and badly spelled arguments', () => {
    const many = Array(33).fill('1').join(' ');
    expect(polygonRuleErrors(gen(`gen ${many} > $`), '.').join()).toMatch(
      /33 arguments/
    );
    expect(
      polygonRuleErrors(gen(`gen ${'x'.repeat(257)} > $`), '.').join()
    ).toMatch(/257 characters/);
    expect(polygonRuleErrors(gen('gen a#b > $'), '.').join()).toMatch(
      /characters outside/
    );
  });
});

describe('resourceSizeError', () => {
  it('flags totals above 16 MB only', () => {
    expect(resourceSizeError([8 * 2 ** 20, 8 * 2 ** 20])).toBeUndefined();
    expect(resourceSizeError([8 * 2 ** 20, 8 * 2 ** 20 + 1])).toMatch(/16 MB/);
  });
});

describe('markup rules', () => {
  const withManual = (
    inputForStatements?: string,
    outputForStatements?: string
  ) =>
    base({
      testsets: [
        {
          name: 'tests',
          manualTests: [
            {
              index: 1,
              input: 'a.in',
              ...(inputForStatements !== undefined && { inputForStatements }),
              ...(outputForStatements !== undefined && { outputForStatements }),
            },
          ],
        },
      ],
    });
  const input = '\\multitest\n2\n\\testcase\n3\n\\testcase\n2\n';

  it('accepts matching marked-up input and output', () => {
    expect(
      polygonRuleErrors(
        withManual(input, '\\multitest\n\\testcase\n6\n\\testcase\n9\n'),
        '.'
      )
    ).toEqual([]);
  });
  it('accepts plain text and a lone marked-up side', () => {
    expect(polygonRuleErrors(withManual('1 2\n', '3\n'), '.')).toEqual([]);
    expect(polygonRuleErrors(withManual(input), '.')).toEqual([]);
  });
  it('rejects look-alike markers, empty cases and a missing \\testcase', () => {
    const bad = (text: string) =>
      polygonRuleErrors(withManual(text), '.').join();
    expect(bad('\\multitest\n\\TestCase\n1\n')).toMatch(/looks like a marker/);
    expect(bad('\\multitest \n\\testcase\n1\n')).toMatch(/looks like a marker/);
    expect(bad('1\n\\testcase\n2\n')).toMatch(/looks like a marker/);
    expect(bad('\\multitest\n\\testcase\n\\testcase\n1\n')).toMatch(/empty/);
    expect(bad('\\multitest\n\\testcase\n')).toMatch(/empty/);
    expect(bad('\\multitest\n1\n')).toMatch(/no \\testcase/);
  });
  it('rejects different numbers of test cases', () => {
    expect(
      polygonRuleErrors(
        withManual(input, '\\multitest\n\\testcase\n6\n'),
        '.'
      ).join()
    ).toMatch(/2 test cases but outputForStatements has 1/);
  });
});
