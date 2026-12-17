import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { CheckerTest } from '../../polygon';
import { PolymanError } from '../../errors';
import { insideProblem } from '../utils';
import { getResolvedTests } from '../testset';
import { assertPolygonRules, resourceSizeError } from '../polygon-rules';
import type { PolygonExport } from './task-export';

export function emptyCheckerFields(test: Partial<CheckerTest>): string[] {
  return (['input', 'output', 'answer'] as const).filter(
    field => test[field] === ''
  );
}
export function localOnlyCheckerWarning(
  index: number,
  fields: string[]
): string {
  return `Checker test #${index} is local-only: Polygon rejects exact-empty ${fields.join(', ')} fields; run it locally with polyman test checker. Its bytes were not changed.`;
}

/** Read-only API-contract checks shared by real uploads and dry-run previews.
 * Reports indices/field names only: private testcase contents must not leak. */
export function inspectPolygonUpload(
  plan: PolygonExport,
  generatedDirectory = plan.directory
): string[] {
  const { config, directory } = plan;
  const warnings: string[] = [];
  assertPolygonRules(config, directory);
  const tooBig = resourceSizeError(
    plan.resources
      .filter(r => r.type === 'resource')
      .map(r => Buffer.byteLength(r.content))
  );
  if (tooBig) throw new PolymanError(tooBig, 2);
  if (
    config.skipDuplicatedTestsValidation !== undefined &&
    typeof config.skipDuplicatedTestsValidation !== 'boolean'
  )
    throw new PolymanError(
      'skipDuplicatedTestsValidation must be a boolean',
      2
    );
  const checker = config.checker;
  if (checker && !checker.isStandard && checker.testsFilePath) {
    const filename = insideProblem(directory, checker.testsFilePath);
    const data = JSON.parse(fs.readFileSync(filename, 'utf8')) as {
      tests?: Partial<CheckerTest>[];
    };
    for (const [position, test] of (data.tests ?? []).entries()) {
      const empty = emptyCheckerFields(test);
      if (empty.length)
        warnings.push(
          localOnlyCheckerWarning(test.index ?? position + 1, empty)
        );
    }
  }
  for (const testset of config.testsets ?? []) {
    const seen = new Map<string, number>();
    const missing: number[] = [];
    for (const test of getResolvedTests(
      testset,
      config.generators ?? [],
      directory
    )) {
      const filename =
        test.source.kind === 'manual'
          ? insideProblem(directory, test.source.inputFile)
          : insideProblem(
              generatedDirectory,
              path.join('testsets', testset.name, `test${test.index}.txt`)
            );
      if (test.source.kind === 'generator' && !fs.existsSync(filename)) {
        missing.push(test.index);
        continue;
      }
      const input = fs.readFileSync(filename, 'utf8').replace(/\r\n|\r/g, '\n');
      if (!input.length)
        throw new PolymanError(
          `Testset ${testset.name}, test ${test.index}: Polygon cannot add an exact-empty input`,
          2
        );
      const hash = crypto.createHash('sha256').update(input).digest('hex');
      const previous = seen.get(hash);
      if (previous !== undefined) {
        const label = `testset ${testset.name}, indices ${previous} and ${test.index}`;
        if (!config.skipDuplicatedTestsValidation)
          throw new PolymanError(
            `Duplicate inputs in ${label}. Fix accidental repetitions, or explicitly set skipDuplicatedTestsValidation: true for intentional repeated trials.`,
            2
          );
        warnings.push(
          `Intentional duplicate inputs in ${label}; skipDuplicatedTestsValidation will be enabled on Polygon.`
        );
      } else seen.set(hash, test.index);
    }
    if (missing.length)
      warnings.push(
        `Testset ${testset.name}: generated inputs ${missing.join(', ')} were not checked for duplicates because no local generated files exist. Run polyman generate --all for complete local input coverage.`
      );
  }
  return warnings;
}
