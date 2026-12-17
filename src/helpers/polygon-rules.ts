import path from 'path';
import type ConfigFile from '../types';
import { PolymanError } from '../errors';
import { parseGeneratorScript, readScriptText } from './script-parser';

export const MAX_GENERATOR_ARGS = 32;
export const MAX_GENERATOR_ARG_LENGTH = 256;
export const MAX_GENERATOR_ARGS_TOTAL = 1024;
export const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const ARG_CHARS = /^[A-Za-z0-9 ._/@+=:,-]*$/;

/** Generator-call limits Polygon enforces when the script is saved. */
function generatorArgErrors(config: ConfigFile, directory: string): string[] {
  const errors: string[] = [];
  for (const testset of config.testsets ?? []) {
    let lines;
    try {
      lines = parseGeneratorScript(readScriptText(testset, directory));
    } catch {
      continue; // malformed scripts are reported with a better message elsewhere
    }
    for (const { generator, args, lineNumber } of lines) {
      const where = `testset ${testset.name}, script line ${lineNumber} (${generator})`;
      if (args.length > MAX_GENERATOR_ARGS)
        errors.push(
          `${where}: ${args.length} arguments, Polygon allows ${MAX_GENERATOR_ARGS}`
        );
      const total = args.reduce((n, a) => n + a.length, 0);
      if (total > MAX_GENERATOR_ARGS_TOTAL)
        errors.push(
          `${where}: arguments total ${total} characters, Polygon allows ${MAX_GENERATOR_ARGS_TOTAL}`
        );
      for (const arg of args) {
        if (arg.length > MAX_GENERATOR_ARG_LENGTH)
          errors.push(
            `${where}: an argument is ${arg.length} characters, Polygon allows ${MAX_GENERATOR_ARG_LENGTH}`
          );
        if (!ARG_CHARS.test(arg))
          errors.push(
            `${where}: argument ${JSON.stringify(arg.slice(0, 40))} has characters outside letters, digits, space and ._/@+=:,-`
          );
      }
    }
  }
  return errors;
}

/** Source file names that clash on Polygon: equal ignoring case and extension. */
function nameClashErrors(config: ConfigFile): string[] {
  const sources = [
    ...(config.solutions ?? []).map(s => s.source),
    ...(config.generators ?? []).map(g => g.source),
    ...(config.checker && !config.checker.isStandard
      ? [config.checker.source]
      : []),
    ...(config.validator ? [config.validator.source] : []),
    ...(config.interactor ? [config.interactor.source] : []),
  ].filter((s): s is string => typeof s === 'string' && s !== '');
  const byKey = new Map<string, Set<string>>();
  for (const source of sources) {
    const file = path.basename(source);
    const key = path.basename(file, path.extname(file)).toLowerCase();
    byKey.set(key, (byKey.get(key) ?? new Set()).add(file));
  }
  return [...byKey.values()]
    .filter(files => files.size > 1)
    .map(
      files =>
        `Polygon treats these source files as one name (case and extension are ignored): ${[...files].join(', ')}`
    );
}

const isMarker = (line: string) =>
  ['\\multitest', '\\testcase'].includes(line.trim().toLowerCase());

/**
 * Polygon's rules for `\multitest` / `\testcase` markup in example text.
 * Returns the number of test cases (undefined when not marked up) and the
 * problems found.
 */
export function markupProblems(text: string): {
  cases: number | undefined;
  problems: string[];
} {
  const lines = text.split(/\r?\n/);
  const marked = lines[0] === '\\multitest';
  const problems: string[] = [];
  lines.forEach((line, i) => {
    if (!isMarker(line)) return;
    const ok =
      (i === 0 && line === '\\multitest') ||
      (marked && i > 0 && line === '\\testcase');
    if (!ok)
      problems.push(
        `line ${i + 1} ${JSON.stringify(line)} looks like a marker but is not exactly \\multitest on the first line or \\testcase after it`
      );
  });
  if (!marked) return { cases: undefined, problems };
  let cases = 0;
  let hasText = true;
  for (const line of lines.slice(1)) {
    if (line === '\\testcase') {
      if (!hasText) problems.push('has an empty test case');
      cases++;
      hasText = false;
    } else if (line.trim() !== '') hasText = true;
  }
  if (cases === 0)
    problems.push('starts with \\multitest but has no \\testcase');
  else if (!hasText && !problems.includes('has an empty test case'))
    problems.push('has an empty test case');
  return { cases, problems };
}

/** Example-text markup of manual tests, checked the way Polygon rejects it. */
function markupErrors(config: ConfigFile): string[] {
  const errors: string[] = [];
  for (const testset of config.testsets ?? [])
    for (const m of testset.manualTests ?? []) {
      const where = `testset ${testset.name}, manual test ${m.index}`;
      const input = markupProblems(m.inputForStatements ?? '');
      const output = markupProblems(m.outputForStatements ?? '');
      for (const [field, r] of [
        ['inputForStatements', input],
        ['outputForStatements', output],
      ] as const)
        for (const problem of r.problems)
          errors.push(`${where}: ${field} ${problem}`);
      if (
        input.cases !== undefined &&
        output.cases !== undefined &&
        input.cases !== output.cases
      )
        errors.push(
          `${where}: inputForStatements has ${input.cases} test cases but outputForStatements has ${output.cases}`
        );
    }
  return errors;
}

/**
 * Local copies of Polygon's save-time rules, so `verify` and `remote push`
 * fail before the network round trip. Resource size is checked by the push
 * preflight, which knows the files that will be uploaded.
 */
export function polygonRuleErrors(
  config: ConfigFile,
  directory: string
): string[] {
  const errors: string[] = [];
  if (typeof config.timeLimit === 'number' && config.timeLimit % 50 !== 0)
    errors.push(`timeLimit ${config.timeLimit} ms must be a multiple of 50 ms`);
  return [
    ...errors,
    ...nameClashErrors(config),
    ...generatorArgErrors(config, directory),
    ...markupErrors(config),
  ];
}

export function assertPolygonRules(
  config: ConfigFile,
  directory: string
): void {
  const errors = polygonRuleErrors(config, directory);
  if (errors.length)
    throw new PolymanError(
      `Polygon would reject this problem:\n  - ${errors.join('\n  - ')}`,
      2
    );
}

export function resourceSizeError(sizes: number[]): string | undefined {
  const total = sizes.reduce((a, b) => a + b, 0);
  return total > MAX_RESOURCE_BYTES
    ? `Resource files total ${(total / 1048576).toFixed(1)} MB, Polygon allows 16 MB`
    : undefined;
}
