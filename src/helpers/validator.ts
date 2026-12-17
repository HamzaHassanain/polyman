/**
 * @fileoverview Input validator compilation, testing, and execution utilities.
 * Provides functions to run validators on test inputs with testset support.
 */

import type {
  LocalValidator,
  LocalTestset,
  ValidatorTest,
  ValidatorVerdict,
} from '../types';
import { executor } from '../executor';
import path from 'path';
import fs from 'fs';
import {
  compileCPP,
  logError,
  readConfigFile,
  throwError,
  ensureDirectoryExists,
  removeDirectoryRecursively,
  getTestFiles,
  testFileIndex,
  getCompiledCommandToRun,
} from './utils';
import { DEFAULT_TIMEOUT, DEFAULT_MEMORY_LIMIT } from './utils';
import { fmt } from '../formatter';
import { LimitExceededError, PolymanError } from '../errors';
import { getResolvedTests, getTestIndicesForGroup } from './testset';
import { quoteShellArgument } from './shell';
import { report } from '../report';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

/**
 * Compiles the validator program.
 * Wrapper around compileCPP with consistent error handling.
 *
 * @param {LocalValidator} validator - Validator configuration
 * @returns {Promise<void>} Does not return anything on success
 *
 * @throws {Error} If compilation fails
 *
 * @example
 * await compileValidator({ name: 'val', source: 'validator/val.cpp' });
 */
export async function compileValidator(
  validator: LocalValidator
): Promise<void> {
  try {
    if (!validator.source) {
      throw new PolymanError(
        'Validator has no source file specified',
        2,
        'Set "source" for the validator in Config.json'
      );
    }
    await compileCPP(validator.source);
  } catch (error) {
    throw error instanceof Error
      ? error
      : new Error('Failed to compile validator');
  }
}

/**
 * Runs validator on a test file and checks the verdict.
 * Redirects test file to validator's stdin and validates exit code.
 *
 * @private
 * @param {string} execCommand - Path to compiled validator executable
 * @param {string} testFilePath - Path to test file
 * @param {ValidatorVerdict} expectedVerdict - Expected verdict (VALID or INVALID)
 * @param {Function} [observe] - Called with the verdict the validator gave and its stderr, before it is compared with `expectedVerdict`
 *
 * @throws {Error} If validator verdict doesn't match expected
 * @throws {Error} If validator exceeds time or memory limits (throws a LimitExceededError)
 *
 * @example
 * await runValidator('./validator', 'tests/tests/test1.txt', 'VALID');
 */
async function runValidator(
  execCommand: string,
  testFilePath: string,
  expectedVerdict: ValidatorVerdict,
  observe?: (actual: ValidatorVerdict, message: string) => void,
  context: { testset?: string; group?: string } = {}
) {
  const args = [
    ...(context.testset !== undefined ? ['--testset', context.testset] : []),
    ...(context.group !== undefined ? ['--group', context.group] : []),
  ];
  let didCatchInvalid = false;
  await executor.executeWithRedirect(
    [execCommand, ...args.map(quoteShellArgument)].join(' '),
    {
      timeout: DEFAULT_TIMEOUT,
      memoryLimitMB: DEFAULT_MEMORY_LIMIT,
      silent: true,
      onError: result => {
        didCatchInvalid = true;
        observe?.('INVALID', result.stderr.trim());
        if (expectedVerdict === 'VALID')
          throw new Error(result.stderr || 'Validator execution failed');
      },
      onTimeout: () => {
        fmt.error(
          `${fmt.cross()} ${fmt.bold('Validator Unexpectedly Exceeded Time Limit!')} (${DEFAULT_TIMEOUT}ms)`
        );
        void executor.cleanup();
        throw new LimitExceededError(
          `Validator exceeded the time limit (${DEFAULT_TIMEOUT}ms)`
        );
      },
      onMemoryExceeded: () => {
        fmt.error(
          `${fmt.cross()} ${fmt.bold('Validator Unexpectedly Exceeded Memory Limit!')} (${DEFAULT_MEMORY_LIMIT} MB)`
        );
        void executor.cleanup();
        throw new LimitExceededError(
          `Validator exceeded the memory limit (${DEFAULT_MEMORY_LIMIT} MB)`
        );
      },
    },
    testFilePath,
    undefined
  );

  if (!didCatchInvalid) observe?.('VALID', '');

  if (expectedVerdict === 'INVALID' && !didCatchInvalid) {
    throw new Error('Validator did not detect invalid test');
  }
}

/** Pass each test's actual group to testlib's validator.group(). The script
 * is expanded once per call, not once per test. */
function validationContexts(testsetName: string) {
  const config = readConfigFile();
  const testset = config?.testsets?.find(t => t.name === testsetName);
  const groups = new Map<number, string | undefined>(
    testset
      ? getResolvedTests(testset, config.generators ?? [], process.cwd()).map(
          test => [test.index, test.group]
        )
      : []
  );
  return (index: number) => {
    const group = groups.get(index);
    return {
      testset: testsetName,
      ...(group !== undefined ? { group } : {}),
    };
  };
}

/**
 * Validates a single test in a testset.
 *
 * @param {LocalValidator} validator - Validator configuration
 * @param {string} testsetName - Testset name
 * @param {number} testIndex - 1-based test index
 *
 * @throws {Error} If validator compilation fails
 * @throws {Error} If test is invalid
 *
 * @example
 * await validateSingleTest(validator, 'testsets', 5);
 */
export async function validateSingleTest(
  validator: LocalValidator,
  testsetName: string,
  testIndex: number
) {
  try {
    const compiledPath = getCompiledCommandToRun(validator);
    const testsDir = path.resolve(process.cwd(), 'testsets', testsetName);
    const testFilePath = path.join(testsDir, `test${testIndex}.txt`);

    if (!fs.existsSync(testFilePath)) {
      const message = `Test file not found: ${testFilePath}`;
      report.recordValidatedTest({
        testset: testsetName,
        index: testIndex,
        valid: false,
        message,
      });
      throw new Error(message);
    }

    try {
      await runValidator(
        compiledPath,
        testFilePath,
        'VALID',
        undefined,
        validationContexts(testsetName)(testIndex)
      );
      report.recordValidatedTest({
        testset: testsetName,
        index: testIndex,
        valid: true,
        message: '',
      });
    } catch (error) {
      if (error instanceof LimitExceededError) throw error;
      report.recordValidatedTest({
        testset: testsetName,
        index: testIndex,
        valid: false,
        message: errorText(error),
      });
      throw new Error(
        `Test ${testIndex} failed validation:\n\t${errorText(error)}`,
        { cause: error }
      );
    }
  } catch (error) {
    throwError(error, 'Failed to validate test');
  }
}

/**
 * Validates all tests in a testset.
 *
 * @param {LocalValidator} validator - Validator configuration
 * @param {string} testsetName - Testset name
 *
 * @throws {Error} If validator compilation fails
 * @throws {Error} If any test is invalid
 *
 * @example
 * await validateTestset(validator, 'testsets');
 */
export async function validateTestset(
  validator: LocalValidator,
  testsetName: string
) {
  let someFailed = false;
  try {
    const compiledPath = getCompiledCommandToRun(validator);
    const testsDir = path.resolve(process.cwd(), 'testsets', testsetName);

    if (!fs.existsSync(testsDir)) {
      throw new Error(`Testset directory not found: ${testsDir}`);
    }

    // Only `test<N>.txt` (N a positive integer) is a test. Stray files such
    // as `test2.txt.bak` or `test_notes.txt` are skipped, and a folder with
    // only such files is reported like an empty one, not as a pass.
    const tests = getTestFiles(testsDir).flatMap(testFile => {
      const index = testFileIndex(testFile);
      return index === null ? [] : [{ testFile, index }];
    });

    if (tests.length === 0) {
      throw new Error(`No test files found in testset: ${testsetName}`);
    }

    const contextOf = validationContexts(testsetName);
    for (const { testFile, index } of tests) {
      const testFilePath = path.join(testsDir, testFile);
      try {
        await runValidator(
          compiledPath,
          testFilePath,
          'VALID',
          undefined,
          contextOf(index)
        );
        report.recordValidatedTest({
          testset: testsetName,
          index,
          valid: true,
          message: '',
        });
      } catch (error) {
        if (error instanceof LimitExceededError) throw error;
        someFailed = true;
        report.recordValidatedTest({
          testset: testsetName,
          index,
          valid: false,
          message: errorText(error),
        });
        logError(
          new Error(
            `Test ${fmt.bold(`${testsetName}/${testFile}`)} failed validation:\n\t${errorText(error)}`
          )
        );
      }
    }
  } catch (error) {
    throwError(error, `Failed to validate testset ${testsetName}`);
  } finally {
    await executor.cleanup();
  }

  if (someFailed) throw new PolymanError('Some tests failed validation', 1);
}

/**
 * Validates tests in a specific group within a testset.
 *
 * @param {LocalValidator} validator - Validator configuration
 * @param {LocalTestset} testset - Testset configuration
 * @param {string} groupName - Group name
 *
 * @throws {Error} If validator compilation fails
 * @throws {Error} If any test in group is invalid
 *
 * @example
 * await validateGroup(validator, testset, 'samples');
 */
export async function validateGroup(
  validator: LocalValidator,
  testset: LocalTestset,
  groupName: string
) {
  let someFailed = false;
  try {
    const compiledPath = getCompiledCommandToRun(validator);
    const testsDir = path.resolve(process.cwd(), 'testsets', testset.name);

    if (!fs.existsSync(testsDir)) {
      throw new Error(`Testset directory not found: ${testsDir}`);
    }

    const groupIndices = getTestIndicesForGroup(testset, groupName);

    if (groupIndices.length === 0) {
      throw new Error(`No tests found in group "${groupName}"`);
    }

    const contextOf = validationContexts(testset.name);
    for (const testIndex of groupIndices) {
      const testFilePath = path.join(testsDir, `test${testIndex}.txt`);
      try {
        await runValidator(
          compiledPath,
          testFilePath,
          'VALID',
          undefined,
          groupName === 'all'
            ? contextOf(testIndex)
            : { testset: testset.name, group: groupName }
        );
        report.recordValidatedTest({
          testset: testset.name,
          group: groupName,
          index: testIndex,
          valid: true,
          message: '',
        });
      } catch (error) {
        if (error instanceof LimitExceededError) throw error;
        someFailed = true;
        report.recordValidatedTest({
          testset: testset.name,
          group: groupName,
          index: testIndex,
          valid: false,
          message: errorText(error),
        });
        logError(
          new Error(
            `Test ${testIndex} in group ${groupName} failed validation:\n\t${errorText(error)}`
          )
        );
      }
    }
  } catch (error) {
    throwError(error, `Failed to validate group ${groupName}`);
  } finally {
    await executor.cleanup();
  }

  if (someFailed)
    throw new PolymanError(
      `Some tests in group ${groupName} failed validation`,
      1
    );
}

/**
 * Validates all testsets.
 *
 * @param {LocalValidator} validator - Validator configuration
 * @param {LocalTestset[]} testsets - All testsets
 *
 * @throws {Error} If validator compilation fails
 * @throws {Error} If any test is invalid
 *
 * @example
 * await validateAllTestsets(validator, testsets);
 */
export async function validateAllTestsets(
  validator: LocalValidator,
  testsets: LocalTestset[]
) {
  let someFailed = false;
  for (const testset of testsets) {
    try {
      await validateTestset(validator, testset.name);
    } catch (error) {
      if (error instanceof LimitExceededError) throw error;
      logError(error);
      someFailed = true;
    }
  }

  if (someFailed) {
    throw new PolymanError('Some testsets failed validation', 1);
  }
}

/**
 * Ensures a validator is defined in the configuration.
 * Type assertion function that throws if validator is undefined.
 *
 * @param {LocalValidator | undefined} validator - Validator configuration to validate
 *
 * @throws {Error} If no validator is defined in configuration
 *
 * @example
 * const config = readConfigFile();
 * ensureValidatorExists(config.validator);
 * // Now TypeScript knows validator is defined
 */
export function ensureValidatorExists(
  validator: LocalValidator | undefined
): asserts validator is LocalValidator {
  if (!validator) {
    throw new PolymanError(
      'No validator defined in the configuration file.',
      2,
      'Add a "validator" entry to Config.json'
    );
  }
}

/**
 * Tests the validator against its own test suite.
 * Compiles the validator, creates test files, runs all tests, and cleans up.
 * This is a cancellation point - fails fast on first error.
 *
 * @throws {Error} If validator tests fail
 * @throws {Error} If validator compilation fails
 * @throws {Error} If test file parsing fails
 *
 * @example
 * // From actions.ts testWhat and fullVerification
 * await testValidatorItself();
 */
export async function testValidatorItself() {
  try {
    const config = readConfigFile();
    ensureValidatorExists(config.validator);

    if (!config.validator.testsFilePath) {
      fmt.warning(
        'No validator tests file path specified in configuration. Skipping validator self-tests.'
      );
      return;
    }

    await makeValidatorTests(config.validator.testsFilePath);
    await runValidatorTests(config.validator);
  } catch (error) {
    throwError(error, 'Failed to test validator');
  } finally {
    await executor.cleanup();
    removeDirectoryRecursively('validator_tests');
  }
}

/**
 * Creates test files for validator self-testing.
 * Reads validator_tests.json and creates input files.
 *
 * @private
 *
 * @param {string} testsFilePath - Directory to create test files in
 * @throws {Error} If test file parsing fails
 *
 * @example
 * // Creates files like:
 * // validator_tests/test1.txt
 * // validator_tests/test2.txt
 */
async function makeValidatorTests(testsFilePath: string) {
  const validatorTests = await parseValidatorTests(testsFilePath);

  ensureDirectoryExists('validator_tests');
  for (const [index, test] of validatorTests.entries()) {
    const testFilePath = path.resolve(
      process.cwd(),
      'validator_tests',
      `test${index + 1}.txt`
    );
    // Generated tests have CRLF on Windows, and testlib's strict EOLN wants that.
    fs.writeFileSync(
      testFilePath,
      process.platform === 'win32'
        ? test.input.replace(/\r?\n/g, '\r\n')
        : test.input
    );
  }
}

/**
 * Runs all validator self-tests and validates results.
 * Compiles the validator and runs it against all test cases.
 * Fails fast - throws on first test failure.
 *
 * @param {LocalValidator} validator - Validator configuration
 *
 * @throws {Error} If validator compilation fails
 * @throws {Error} If any test fails
 *
 * @example
 * const config = readConfigFile();
 * await runValidatorTests(config.validator);
 */
export async function runValidatorTests(validator: LocalValidator) {
  let someFailed = false;
  try {
    const validatorTests = await parseValidatorTests(validator.testsFilePath!);
    const testsDir = path.resolve(process.cwd(), 'validator_tests');

    for (const [index, test] of validatorTests.entries()) {
      const { expectedVerdict } = test;
      const testFileDir = path.join(testsDir, `test${index + 1}.txt`);
      let actual = 'ERROR';
      let detail = '';
      try {
        await runValidator(
          getCompiledCommandToRun(validator),
          testFileDir,
          expectedVerdict,
          (verdict, message) => {
            actual = verdict;
            detail = message;
          },
          {
            ...(test.testset !== undefined ? { testset: test.testset } : {}),
            ...(test.group !== undefined ? { group: test.group } : {}),
          }
        );
        report.recordSelfTestCase({
          index: index + 1,
          expected: expectedVerdict,
          actual,
          ok: true,
          message: detail,
        });
      } catch (error) {
        if (error instanceof LimitExceededError) throw error;
        someFailed = true;
        report.recordSelfTestCase({
          index: index + 1,
          expected: expectedVerdict,
          actual,
          ok: false,
          message: (error as Error).message,
        });
        fmt.error(
          `  ${fmt.cross()} Validator Test ${index + 1} failed:\n\t${(error as Error).message} expected to be ${expectedVerdict}`
        );
      }
    }
  } catch (error) {
    throwError(error, 'Failed to compile validator');
  } finally {
    await executor.cleanup();
  }

  if (someFailed) throw new PolymanError('Some validator tests failed', 1);
}

/**
 * Parses validator_tests.json file.
 * Reads the JSON file containing validator test cases.
 *
 * @private
 * @param {string} testsFilePath The path to the tests JSON file
 * @returns {Promise<ValidatorTest[]>} Array of validator test cases
 *
 * @throws {Error} If file doesn't exist or has invalid JSON
 *
 * @example
 * // Expects file structure:
 * // {
 * //   "tests": [
 * //     { "index": 1, "input": "1 2 3", "expectedVerdict": "VALID" }
 * //   ]
 * // }
 */
function parseValidatorTests(testsFilePath: string): Promise<ValidatorTest[]> {
  return new Promise((resolve, reject) => {
    const absouluteTestsFilePath = path.resolve(process.cwd(), testsFilePath);
    fs.readFile(absouluteTestsFilePath, 'utf-8', (err, data) => {
      if (err) {
        return reject(new Error('Failed to read validator tests file.'));
      }
      try {
        const tests = JSON.parse(data) as { tests: ValidatorTest[] };
        if (tests.tests) {
          return resolve(tests.tests);
        } else {
          return reject(new Error('Invalid validator tests JSON structure.'));
        }
      } catch {
        reject(new Error('Failed to parse validator tests JSON.'));
      }
    });
  });
}
