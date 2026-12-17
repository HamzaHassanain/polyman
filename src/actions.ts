import { parseBatchSize } from './helpers/remote/batch';
import { planAccessChange } from './helpers/remote/access';
import {
  checkText,
  issueDetail,
  issueLine,
  parseIssueId,
  parseIssueStatus,
  parseIssueType,
} from './helpers/remote/issues';
import type { PolygonSDK } from './polygon';
import {
  collectionManifest,
  loadCollectionPull,
  runCollectionPull,
} from './helpers/remote/collection-pull';
/**
 * @fileoverview Action functions for CLI commands.
 * Implements high-level workflows for problem template creation, test generation,
 * validation, solution execution, and full problem verification.
 * Each action corresponds to a CLI command and orchestrates multiple helper functions.
 */

import {
  taskType,
  validateTaskConfig,
  assertRemoteTaskSupported,
} from './helpers/task-config';
import { runTaskSolutions } from './helpers/task-runner';
import { prepareTaskJudging } from './helpers/task-workflow';
import { installLocalHeaders } from './helpers/testlib-download';
import {
  loadProblemsetRemote,
  problemsetManifest,
  runProblemsetPush,
  runProblemsetCommit,
  runProblemsetPackage,
} from './helpers/remote/problemset';
import { readPolymanVersion, writeAllSync } from './report';
import type {
  RemotePushOptions,
  RemotePullOptions,
  ProblemsetPullReport,
  ProblemsetPushReport,
  ProblemsetCommitReport,
  ProblemsetPackageReport,
} from './types';
import {
  invocationLine,
  invocationSummary,
} from './helpers/remote/invocations';
import {
  parseIndices,
  saveOptions as saveStressOptions,
  stressLine,
  waitForStresses,
} from './helpers/remote/stress';
import type { StressFlags } from './helpers/remote/stress';
import { preparePolygonExport } from './helpers/remote/task-export';
import type { PolygonExport } from './helpers/remote/task-export';
import { verifyPolygonExport } from './helpers/remote/task-export-preflight';
import { inspectPolygonUpload } from './helpers/remote/upload-validation';
import { assertPolygonRules } from './helpers/polygon-rules';
import { verifyLocalBeforePush } from './helpers/remote/local-verification';
import { readJson } from './helpers/safe-files';
import type ConfigFile from './types';
import {
  uploadPolygonTaskSupport,
  uploadPolygonTaskScoring,
  uploadPolygonTaskMaterials,
} from './helpers/remote/task-pushing';

import {
  stepCreateDirectoryStructure,
  stepCopyTemplateFiles,
  stepDownloadTestlib,
  stepSaveTestlibToDirectory,
  stepValidateConfigForValidator,
  stepCompileValidator,
  stepValidateAllTestsets,
  stepValidateSingleTest,
  stepValidateGroup,
  stepValidateTestset,
  stepValidateConfigForGeneration,
  stepCompileGeneratorsForTestsets,
  stepGenerateAllTestsets,
  stepCompileGeneratorsForSingleTest,
  stepGenerateSingleTest,
  stepCompileGeneratorsForGroup,
  stepGenerateTestsForGroup,
  stepCompileGeneratorsForTestset,
  stepGenerateTestsForTestset,
  stepValidateConfigForSolutions,
  stepCompileSolutions,
  stepRunSolutionsOnAllTestsets,
  stepRunSolutionsOnTestset,
  stepRunSolutionsOnTest,
  stepRunSolutionsOnGroup,
  stepValidateConfigForChecker,
  stepCompileChecker,
  stepTestChecker,
  stepValidateConfigForSolutionTest,
  stepTestSolutionBehavior,
  stepGenerateTestsForVerification,
  stepTestValidator,
  stepValidateGeneratedTests,
  stepCompileSolutionsForVerification,
  stepRunSolutionsForVerification,
  stepVerifySolutionsAgainstMainCorrect,
  stepReadCredentials,
  stepInitializeSDK,
  stepListProblems,
  stepDisplayProblems,
  stepGetProblemId,
  stepFetchProblemInfo,
  stepFetchStatements,
  stepFetchSolutions,
  stepFetchFiles,
  stepFetchPackages,
  stepFetchChecker,
  stepFetchValidator,
  stepFetchGenerators,
  stepFetchSampleTests,
  stepDisplayProblemView,
  stepCommitChanges,
  stepValidatePackageType,
  stepBuildPackage,
  stepCreatePulledProblemDirectory,
  stepDownloadProblemFilesAndSetUpConfig,
  stepDownloadTests,
  stepReadConfig,
  stepUpdateProblemInfo,
  stepUploadSolutions,
  stepUploadChecker,
  stepUploadValidator,
  stepUploadGenerators,
  stepUploadStatements,
  stepUploadMetadata,
  stepUploadTestsets,
  stepPromptCreateProblem,
  stepConfirmChange,
  stepGetValidProblemName,
  stepCreateProblemOnPolygon,
  stepUpdateConfigWithProblemId,
  stepDiffProblem,
} from './steps';

import { logTemplateCreationSuccess } from './helpers/create-template';
import { describeTestsets, findTestset, listTestsets } from './helpers/testset';
import {
  findMatchingSolutions,
  validateTimeLimitMultipliers,
} from './helpers/solution';
import {
  readConfigFile,
  isNumeric,
  isCppSource,
  ensureConfigSourcesExist,
} from './helpers/utils';
import { PolymanError, exitCodeFor } from './errors';
import {
  clearCache,
  formatBytes,
  formatDuration,
  getCompiledCacheDir,
  listCacheEntries,
  logCacheSummary,
} from './helpers/compile-cache';
import { listPrebuiltTestlibs } from './helpers/prebuilt-testlib';
import { validatorSelfTestWarning } from './helpers/validator-selftests';
import type { PullFailure } from './helpers/remote/pulling';
import type { ProblemDiff } from './helpers/remote/diffing';
import type { DiffComponent, DiffStatus } from './types';

import {
  PushCache,
  pushFingerprint,
  readPushCheckpoint,
  refreshPushCacheCheckpoint,
} from './helpers/remote/push-cache';
import { remoteProgress } from './helpers/remote/progress';
import { fmt } from './formatter';
import { report } from './report';

import path from 'path';
import fs from 'fs';

/**
 * Creates a new problem template directory with all necessary files.
 * Copies template files including Config.json, Solution.cpp, Checker.cpp,
 * Generator.cpp, Validator.cpp, and directory structure.
 *
 * @param {string} directory - Name of directory to create
 * @param {{ json?: boolean }} [options] - With `json`, print a JSON report
 *   (with the absolute `path` created) to stdout and human output to stderr.
 *   The command never prompts.
 *
 * @throws {Error} If directory creation fails
 * @throws {Error} If template copying fails
 *
 * @example
 * // From CLI: polyman new my-problem
 * createTemplateAction('my-problem');
 * // Creates: my-problem/ with full template structure
 */
export const createTemplateAction = (
  directory: string,
  options: { json?: boolean } = {}
) => {
  if (options.json) {
    report.startPath('new');
  }
  fmt.section('📁 CREATE NEW PROBLEM TEMPLATE');

  try {
    let stepNum = 1;

    // step 1: Create directory structure
    stepCreateDirectoryStructure(stepNum++, directory);

    // step 2: Copy template files
    stepCopyTemplateFiles(stepNum++, directory);

    // Final success message
    fmt.successBox('TEMPLATE CREATED SUCCESSFULLY!');
    logTemplateCreationSuccess(directory);
    report.setPath(path.resolve(process.cwd(), directory));
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('TEMPLATE CREATION FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Lists all available standard checker programs from assets/checkers directory.
 * Displays checker names and descriptions extracted from file comments.
 * Helps users choose appropriate checkers for their Config.json.
 *
 * @param {{ json?: boolean }} [options] - With `json`, print the checkers as
 *   `{ name, description }` items in a JSON report on stdout.
 *
 * @throws {Error} If checkers directory doesn't exist
 * @throws {Error} If reading checker files fails
 *
 * @example
 * // From CLI: polyman list checkers
 * listAvailableCheckersAction();
 * // Displays:
 * //   1. acmp.cpp       → Almost-correct mode checker
 * //   2. fcmp.cpp       → Floating-point comparison
 * //   3. ncmp.cpp       → Number comparison
 * //   ... etc
 */
export const listAvailableCheckersAction = (
  options: { json?: boolean } = {}
) => {
  if (options.json) {
    report.startList('list checkers');
  }
  fmt.section('📋 AVAILABLE CHECKERS');

  try {
    const checkersDir = path.resolve(__dirname, '../assets/checkers');

    if (!fs.existsSync(checkersDir)) {
      throw new Error('Checkers directory not found');
    }

    const files = fs.readdirSync(checkersDir);
    const checkerFiles = files.filter(
      file => isCppSource(file) && file !== 'testlib.h'
    );

    if (checkerFiles.length === 0) {
      fmt.warning(`${fmt.warningIcon()} No checker files found`);
      report.finish(true);
      return;
    }

    fmt.info(
      `  ${fmt.infoIcon()} Found ${fmt.highlight(checkerFiles.length.toString())} checker(s) in ${fmt.dim('assets/checkers')}`
    );
    fmt.newLine();

    const items: { name: string; description: string }[] = [];
    for (const [index, file] of checkerFiles.entries()) {
      const filePath = path.join(checkersDir, file);
      const content = fs.readFileSync(filePath, 'utf-8');

      const lines = content.split('\n');
      let description = 'No description available';

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('// Description:')) {
          description = trimmed.replace('// Description:', '').trim();
          break;
        }
        if (trimmed && !trimmed.startsWith('//')) {
          break;
        }
      }

      const checkerName = file;
      items.push({ name: checkerName, description });
      fmt.log(
        `  ${fmt.primary((index + 1).toString().padStart(2, ' ') + '.')} ${fmt.highlight(checkerName.padEnd(15))} ${fmt.dim('→')} ${description}`
      );
    }

    fmt.newLine();
    fmt.info(
      `  ${fmt.infoIcon()} ${fmt.dim(`Use these checkers in your Config.json file under the "checker" section, with ${fmt.highlight('isStandard: false')}.`)}`
    );
    fmt.newLine();

    report.setItems(items);
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO LIST CHECKERS!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Downloads testlib.h from the official GitHub repository.
 * Saves the file to the current working directory and provides
 * platform-specific installation instructions for system-wide usage.
 *
 * @param options - With `json`, print a JSON path report. With `from`, install
 *   a local testlib.h and optional genlib.h instead of downloading.
 *
 * @returns {Promise<void>} Resolves when download and save complete
 *
 * @throws {Error} If download from GitHub fails
 * @throws {Error} If file write fails
 *
 * @example
 * // From CLI: polyman download-testlib
 * await downloadTestlibAction();
 * // Downloads testlib.h to current directory
 * // Shows installation instructions for /usr/include or /usr/local/include
 */
export const downloadTestlibAction = async (
  options: { json?: boolean; from?: string } = {}
) => {
  if (options.json) {
    report.startPath('download-testlib');
  }
  fmt.section(
    options.from === undefined
      ? '📥 DOWNLOAD TESTLIB.H'
      : '📥 INSTALL LOCAL HEADERS'
  );

  try {
    if (options.from !== undefined) {
      installLocalHeaders(options.from);
      report.setPath(path.join(process.cwd(), 'testlib.h'));
      fmt.successBox('LOCAL HEADERS INSTALLED SUCCESSFULLY!');
      report.finish(true);
      return;
    }
    let stepNum = 1;

    // step 1: Download testlib.h
    const testlibContent = await stepDownloadTestlib(stepNum++);

    // step 2: Save to current directory
    stepSaveTestlibToDirectory(stepNum++, testlibContent);
    report.setPath(path.join(process.cwd(), 'testlib.h'));

    // Final success message
    fmt.successBox('TESTLIB.H DOWNLOADED SUCCESSFULLY!');
    fmt.newLine();
    fmt.info(
      `  ${fmt.infoIcon()} ${fmt.dim('File saved to:')} ${fmt.highlight(path.join(process.cwd(), 'testlib.h'))}`
    );
    fmt.newLine();

    // Provide installation instructions
    fmt.section('📝 INSTALLATION INSTRUCTIONS');
    fmt.newLine();
    fmt.info(
      `  ${fmt.infoIcon()} To use testlib.h system-wide, copy it to your C++ include directory:`
    );
    fmt.newLine();

    if (process.platform === 'win32') {
      fmt.log(`  ${fmt.dim('Windows (MinGW):')}
      ${fmt.primary('1.')} Find your MinGW installation directory
      ${fmt.primary('2.')} Copy testlib.h to: ${fmt.highlight('C:\\MinGW\\include\\')}
      `);
    } else {
      fmt.log(`  ${fmt.dim('Linux/Mac:')}
      ${fmt.primary('1.')} Copy to system include directory:
         ${fmt.highlight('sudo cp testlib.h /usr/include/')}
      ${fmt.primary('2.')} Or copy to local include:
         ${fmt.highlight('sudo cp testlib.h /usr/local/include/')}
      `);
    }

    fmt.newLine();
    fmt.info(
      `  ${fmt.infoIcon()} ${fmt.dim('After installation, you can use')} #include <testlib.h> ${fmt.dim('in your C++ files')}`
    );
    fmt.newLine();
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('TESTLIB DOWNLOAD FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Generates tests based on testset/group/test specification.
 * Supports: all testsets, single testset, single group, or single test.
 *
 * @param {string} target - Target specification (testset name, group, or test index)
 * @param {string} [modifier] - Optional modifier (group name or test index)
 * @param {{ json?: boolean }} [options] - With `json`, print a JSON report
 *   (every test with its source and result) to stdout and human output to
 *   stderr.
 *
 * @throws {Error} If Config.json is invalid
 * @throws {Error} If testset/group/test not found
 * @throws {Error} If test generation fails
 *
 * @example
 * // From CLI: polyman generate --all
 * await generateTestsAction('all');
 * // Generates all testsets
 *
 * @example
 * // From CLI: polyman generate --testset tests
 * await generateTestsAction('testsets');
 * // Generates testset named 'testsets'
 *
 * @example
 * // From CLI: polyman generate --testset tests --group samples
 * await generateTestsAction('testsets', 'samples');
 * // Generates group 'samples' in testset 'testsets'
 *
 * @example
 * // From CLI: polyman generate --testset tests --index 5
 * await generateTestsAction('testsets', '5');
 * // Generates test 5 in testset 'testsets'
 */
export const generateTestsAction = async (
  target: string,
  modifier?: string,
  options: { json?: boolean; modifierKind?: 'group' } = {}
) => {
  if (options.json) {
    report.startGenerate();
  }
  try {
    const config = readConfigFile();
    let stepNum = 1;

    if (target === 'all') {
      // Generate all testsets
      fmt.section('⚙️  GENERATING ALL TESTSETS');

      // step 1: Validate configuration
      stepValidateConfigForGeneration(stepNum++, config);

      // step 2: Compile generators
      await stepCompileGeneratorsForTestsets(stepNum++, config);

      // step 3: Generate tests for all testsets
      await stepGenerateAllTestsets(stepNum++, config);

      // Final success message
      fmt.successBox('ALL TESTSETS GENERATED!');
    } else {
      // Find the testset
      const testset = findTestset(config.testsets!, target);

      if (modifier && isNumeric(modifier) && options.modifierKind !== 'group') {
        // Generate single test
        const testIndex = parseInt(modifier, 10);
        fmt.section(
          `⚙️  GENERATING TEST ${testIndex} IN TESTSET: ${target.toUpperCase()}`
        );

        // step 1: Validate configuration
        stepValidateConfigForGeneration(stepNum++, config);

        // step 2: Compile generators
        await stepCompileGeneratorsForSingleTest(
          stepNum++,
          config,
          testset,
          testIndex
        );

        // step 3: Generate test
        await stepGenerateSingleTest(stepNum++, config, testset, testIndex);

        // Final success message
        fmt.successBox(
          `TEST ${testIndex} GENERATED IN ${target.toUpperCase()}!`
        );
      } else if (modifier) {
        // Generate group
        fmt.section(
          `⚙️  GENERATING GROUP '${modifier}' IN TESTSET: ${target.toUpperCase()}`
        );

        // step 1: Validate configuration
        stepValidateConfigForGeneration(stepNum++, config);

        // step 2: Compile generators
        await stepCompileGeneratorsForGroup(
          stepNum++,
          config,
          testset,
          modifier
        );

        // step 3: Generate group
        await stepGenerateTestsForGroup(stepNum++, config, testset, modifier);

        // Final success message
        fmt.successBox(
          `GROUP '${modifier}' GENERATED IN ${target.toUpperCase()}!`
        );
      } else {
        // Generate entire testset
        fmt.section(`⚙️  GENERATING TESTSET: ${target.toUpperCase()}`);

        // step 1: Validate configuration
        stepValidateConfigForGeneration(stepNum++, config);

        // step 2: Compile generators
        await stepCompileGeneratorsForTestset(stepNum++, config, testset);

        // step 3: Generate tests
        await stepGenerateTestsForTestset(stepNum++, config, testset);

        // Final success message
        fmt.successBox(`TESTSET ${target.toUpperCase()} GENERATED!`);
      }
    }
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('TEST GENERATION FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Validates test input files using the validator program.
 * Supports validation by testset, group, or single test.
 *
 * @param {string} target - Target specification (testset name or 'all')
 * @param {string} [modifier] - Optional modifier (group name or test index)
 * @param {{ json?: boolean }} [options] - With `json`, print a JSON report
 *   (every test with valid or invalid and the validator message) to stdout
 *   and human output to stderr.
 *
 * @throws {Error} If Config.json is invalid or missing validator
 * @throws {Error} If validator compilation fails
 * @throws {Error} If validator rejects any test
 *
 * @example
 * // From CLI: polyman validate --all
 * await validateTestsAction('all');
 * // Validates all testsets
 *
 * @example
 * // From CLI: polyman validate --testset tests
 * await validateTestsAction('testsets');
 * // Validates testset named 'testsets'
 *
 * @example
 * // From CLI: polyman validate --testset tests --group samples
 * await validateTestsAction('testsets', 'samples');
 * // Validates group 'samples' in testset 'testsets'
 *
 * @example
 * // From CLI: polyman validate --testset tests --index 5
 * await validateTestsAction('testsets', '5');
 * // Validates test 5 in testset 'testsets'
 */
export const validateTestsAction = async (
  target: string,
  modifier?: string,
  options: { json?: boolean; modifierKind?: 'group' } = {}
) => {
  if (options.json) {
    report.startValidate();
  }
  try {
    const config = readConfigFile();
    let stepNum = 1;

    if (target === 'all') {
      // Validate all testsets
      fmt.section('✅ VALIDATING ALL TESTSETS');

      // step 1: Validate configuration
      stepValidateConfigForValidator(stepNum++, config);

      // step 2: Compile validator
      await stepCompileValidator(stepNum++, config);

      // step 3: Validate all testsets
      await stepValidateAllTestsets(stepNum++, config);

      // Final success message
      fmt.successBox('ALL TESTSETS PASSED VALIDATION!');
    } else {
      // Find the testset
      const testset = findTestset(config.testsets!, target);

      if (modifier && isNumeric(modifier) && options.modifierKind !== 'group') {
        // Validate single test
        const testIndex = parseInt(modifier, 10);
        fmt.section(
          `✅ VALIDATING TEST ${testIndex} IN TESTSET: ${target.toUpperCase()}`
        );

        // step 1: Validate configuration
        stepValidateConfigForValidator(stepNum++, config);

        // step 2: compile validator
        await stepCompileValidator(stepNum++, config);

        // step 3: Validate single test
        await stepValidateSingleTest(
          stepNum++,
          config,
          testset.name,
          testIndex
        );

        fmt.successBox(
          `TEST ${testIndex} IN ${target.toUpperCase()} PASSED VALIDATION!`
        );
      } else if (modifier) {
        // Validate group
        fmt.section(
          `✅ VALIDATING GROUP '${modifier}' IN TESTSET: ${target.toUpperCase()}`
        );
        // step 1: Validate configuration
        stepValidateConfigForValidator(stepNum++, config);

        // step 2: compile validator
        await stepCompileValidator(stepNum++, config);

        // step 3: Validate group
        await stepValidateGroup(stepNum++, config, testset, modifier);

        fmt.successBox(
          `GROUP '${modifier}' IN ${target.toUpperCase()} PASSED VALIDATION!`
        );
      } else {
        // Validate entire testset
        fmt.section(`✅ VALIDATING TESTSET: ${target.toUpperCase()}`);

        // step 1: Validate configuration
        stepValidateConfigForValidator(stepNum++, config);

        // step 2: compile validator
        await stepCompileValidator(stepNum++, config);

        // step 3: Validate testset
        await stepValidateTestset(stepNum++, config, testset.name);

        fmt.successBox(`TESTSET ${target.toUpperCase()} PASSED VALIDATION!`);
      }
    }
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('VALIDATION FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Runs solution programs on test inputs based on testset/group/test specification.
 * Executes solution with time and memory limits from Config.json.
 * Saves outputs to solutions-outputs/<solution-name>/<testset>/ directory.
 *
 * @param {string} solutionName - Name of solution to run, or 'all' for all solutions
 * @param {string} target - Target specification (testset name or 'all')
 * @param {string} [modifier] - Optional modifier (group name or test index)
 *
 * @throws {Error} If Config.json is invalid or missing solutions
 * @throws {Error} If no solution matches the name
 * @throws {Error} If solution compilation fails
 * @throws {Error} If solution execution fails
 *
 * @example
 * // From CLI: polyman run-solution main all
 * await runSolutionAction('main', 'all');
 * // Runs main solution on all testsets
 *
 * @example
 * // From CLI: polyman run-solution main tests
 * await runSolutionAction('main', 'testsets');
 * // Runs main solution on testset 'testsets'
 *
 * @example
 * // From CLI: polyman run-solution main tests samples
 * await runSolutionAction('main', 'testsets', 'samples');
 * // Runs main solution on group 'samples' in testset 'testsets'
 *
 * @example
 * // From CLI: polyman run-solution main tests 5
 * await runSolutionAction('main', 'testsets', '5');
 * // Runs main solution on test 5 in testset 'testsets'
 */
export const runSolutionAction = async (
  solutionName: string,
  target: string,
  modifier?: string,
  options: { json?: boolean; modifierKind?: 'group' } = {}
) => {
  if (options.json) {
    report.startRun(solutionName);
  }
  try {
    const config = readConfigFile();
    const matchingSolutions = findMatchingSolutions(
      config.solutions,
      solutionName
    );
    report.setRunSolutions(matchingSolutions);
    validateTaskConfig(config);
    if (taskType(config) !== 'standard') {
      await prepareTaskJudging(config);
      await runTaskSolutions(config, matchingSolutions, {
        ...(options.modifierKind ? { modifierKind: options.modifierKind } : {}),
        target,
        ...(modifier !== undefined ? { modifier } : {}),
      });
      report.finish(true);
      return;
    }

    let stepNum = 1;

    if (target === 'all') {
      // Run on all testsets
      fmt.section(`🚀 RUNNING ${solutionName.toUpperCase()} ON ALL TESTSETS`);

      // step 1: Validate configuration
      report.beginStep('validate-config');
      stepValidateConfigForSolutions(stepNum++, config, matchingSolutions);

      // step 2: Compile solutions
      report.beginStep('compile-solutions');
      await stepCompileSolutions(stepNum++, matchingSolutions);

      // step 3: Run solutions on all testsets
      report.beginStep('run-solutions');
      await stepRunSolutionsOnAllTestsets(stepNum++, config, matchingSolutions);

      // Final success message
      fmt.successBox(`${solutionName.toUpperCase()} RAN ON ALL TESTSETS!`);
    } else {
      // Find the testset
      const testset = findTestset(config.testsets!, target);

      if (!modifier) {
        // Run on entire testset
        fmt.section(
          `🚀 RUNNING ${solutionName.toUpperCase()} ON TESTSET: ${testset.name.toUpperCase()}`
        );

        // step 1: Validate configuration
        report.beginStep('validate-config');
        stepValidateConfigForSolutions(stepNum++, config, matchingSolutions);

        // step 2: Compile solutions
        report.beginStep('compile-solutions');
        await stepCompileSolutions(stepNum++, matchingSolutions);

        // step 3: Run solutions on testset
        report.beginStep('run-solutions');
        await stepRunSolutionsOnTestset(
          stepNum++,
          config,
          matchingSolutions,
          testset.name
        );

        // Final success message
        fmt.successBox(
          `${solutionName.toUpperCase()} RAN ON TESTSET ${testset.name.toUpperCase()}!`
        );
      } else if (isNumeric(modifier) && options.modifierKind !== 'group') {
        // Run on specific test
        const testIndex = parseInt(modifier, 10);
        fmt.section(
          `🚀 RUNNING ${solutionName.toUpperCase()} ON TEST ${testIndex} IN ${testset.name.toUpperCase()}`
        );

        // step 1: Validate configuration
        report.beginStep('validate-config');
        stepValidateConfigForSolutions(stepNum++, config, matchingSolutions);

        // step 2: Compile solutions
        report.beginStep('compile-solutions');
        await stepCompileSolutions(stepNum++, matchingSolutions);

        // step 3: Run solutions on test
        report.beginStep('run-solutions');
        await stepRunSolutionsOnTest(
          stepNum++,
          config,
          matchingSolutions,
          testset.name,
          testIndex
        );

        // Final success message
        fmt.successBox(
          `${solutionName.toUpperCase()} RAN ON TEST ${testIndex}!`
        );
      } else {
        // Run on specific group
        const groupName = modifier;
        fmt.section(
          `🚀 RUNNING ${solutionName.toUpperCase()} ON GROUP: ${groupName.toUpperCase()} IN ${testset.name.toUpperCase()}`
        );

        // step 1: Validate configuration
        report.beginStep('validate-config');
        stepValidateConfigForSolutions(stepNum++, config, matchingSolutions);

        // step 2: Compile solutions
        report.beginStep('compile-solutions');
        await stepCompileSolutions(stepNum++, matchingSolutions);

        // step 3: Run solutions on group
        report.beginStep('run-solutions');
        await stepRunSolutionsOnGroup(
          stepNum++,
          config,
          matchingSolutions,
          testset,
          groupName
        );

        // Final success message
        fmt.successBox(
          `${solutionName.toUpperCase()} RAN ON GROUP ${groupName.toUpperCase()}!`
        );
      }
    }
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('SOLUTION EXECUTION FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Tests validator, checker, or solution programs.
 * For validator/checker: Runs self-tests from their test configuration.
 * For solutions: Tests against main-correct solution using checker.
 *
 * @param {string} what - 'validator', 'checker', or solution name to test
 * @param {{ json?: boolean }} [options] - With `json`, print a JSON report
 *   to stdout (a self-test report for validator/checker, a solution test
 *   report otherwise) and move human output to stderr
 * @returns {Promise<void>} Resolves when testing completes
 *
 * @throws {Error} If Config.json is invalid
 * @throws {Error} If validator/checker tests fail
 * @throws {Error} If solution doesn't exist
 * @throws {Error} If main-correct solution doesn't exist
 * @throws {Error} If solution behavior doesn't match expected type
 *
 * @example
 * // From CLI: polyman test validator
 * await testWhatAction('validator');
 * // Runs validator self-tests from validator_tests.json
 *
 * @example
 * // From CLI: polyman test checker
 * await testWhatAction('checker');
 * // Runs checker self-tests from checker_tests.json
 *
 * @example
 * // From CLI: polyman test wa-solution
 * await testWhatAction('wa-solution');
 * // Runs wa-solution and main solution, compares with checker
 * // Validates that wa-solution gets WA or PE on at least one test
 */
export const testWhatAction = async (
  what: string,
  options: { json?: boolean } = {}
) => {
  if (options.json) {
    if (what === 'validator' || what === 'checker') {
      report.startSelfTest(what);
    } else {
      report.startSolutionTest(what);
    }
  }
  fmt.section(`🔍 TESTING: ${what.toUpperCase()}`);

  try {
    let stepNum = 1;

    switch (what) {
      case 'validator':
        {
          const config = readConfigFile();

          // step 1: Validate configuration
          stepValidateConfigForValidator(stepNum++, config);

          // step 2: Compile validator
          await stepCompileValidator(stepNum++, config);

          // step 3: Run validator self-tests
          await stepTestValidator(stepNum++);
        }

        fmt.successBox('VALIDATOR TESTS PASSED!');
        break;

      case 'checker':
        {
          const config = readConfigFile();

          // step 1: Validate configuration
          stepValidateConfigForChecker(stepNum++, config);

          // step 2: Compile checker
          await stepCompileChecker(stepNum++, config);

          // step 3: Run checker self-tests
          await stepTestChecker(stepNum++);
        }

        fmt.successBox('CHECKER TESTS PASSED!');
        break;
      default: {
        const taskConfig = readConfigFile();
        validateTaskConfig(taskConfig);
        if (taskType(taskConfig) !== 'standard') {
          if (what === 'all')
            throw new PolymanError(
              'test expects one solution name; use verify to check all submissions',
              2
            );
          const solutions = findMatchingSolutions(taskConfig.solutions, what);
          report.setRunSolutions(solutions);
          await prepareTaskJudging(taskConfig);
          await runTaskSolutions(taskConfig, solutions, {}, true);
          break;
        }
        // Testing a solution against main-correct

        // step 1: Validate configuration
        const { mainSolution, targetSolution } =
          stepValidateConfigForSolutionTest(stepNum++, what);
        report.setSolutionTest(mainSolution, targetSolution);

        // step 2: Compile solutions
        await stepCompileSolutions(stepNum++, [mainSolution, targetSolution]);

        // step 3: Compile checker
        {
          const config = readConfigFile();
          await stepCompileChecker(stepNum++, config);
        }

        // step 4: Test solution behavior
        try {
          await stepTestSolutionBehavior(stepNum++, what);
        } catch (error) {
          report.setSolutionOutcome(targetSolution, false, error);
          throw error;
        }
        report.setSolutionOutcome(targetSolution, true, 'Behaves as expected');

        // Final success message
        fmt.successBox(`${what.toUpperCase()} BEHAVES AS EXPECTED!`);
        break;
      }
    }
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('TESTING FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Performs complete problem verification workflow.
 * Executes all steps: test generation, validator testing, test validation,
 * checker testing, solution execution, and solution verification.
 * This is the main command for validating a complete Polygon problem package.
 *
 * Verification steps:
 * 1. Generate all tests using generators
 * 2. Run validator self-tests
 * 3. Validate all generated tests
 * 4. Run checker self-tests
 * 5. Execute all solutions on all tests
 * 6. Verify each solution behaves according to its type (TLE, WA, etc.)
 *
 * @returns {Promise<void>} Resolves when full verification completes
 *
 * @throws {Error} If Config.json is invalid
 * @throws {Error} If any verification step fails
 * @throws {Error} If generators, validator, checker, or solutions are missing
 * @throws {Error} If main-correct solution doesn't exist
 * @throws {Error} If any solution behaves unexpectedly
 *
 * @example
 * // From CLI: polyman verify
 * await fullVerificationAction();
 * // Runs complete verification workflow:
 * // - Generates tests
 * // - Validates tests
 * // - Tests checker
 * // - Runs all solutions
 * // - Verifies all solutions against main-correct
 */
export const fullVerificationAction = async (
  options: { json?: boolean } = {}
) => {
  if (options.json) {
    report.startVerify();
  }
  fmt.section('🏆 POLYGON PROBLEM VERIFICATION');

  const warnings: string[] = [];
  const logWarningsSummary = () => {
    if (warnings.length === 0) return;
    fmt.newLine();
    fmt.warning(`  ${fmt.warningIcon()} Warnings (${warnings.length}):`);
    for (const warning of warnings) {
      fmt.warning(`    - ${warning}`);
    }
  };

  try {
    report.beginStep('read-config');
    const config = readConfigFile();
    validateTimeLimitMultipliers(config);
    validateTaskConfig(config);
    assertPolygonRules(config, process.cwd());
    if (taskType(config) !== 'standard') {
      if (!config.solutions?.length)
        throw new Error('No submissions configured');
      await prepareTaskJudging(config, true);
      await runTaskSolutions(config, config.solutions, {}, true);
      fmt.successBox('FULL VERIFICATION COMPLETE!');
      report.finish(true);
      return;
    }
    ensureConfigSourcesExist(config);
    let stepNum = 1;

    // step 1: Compile generators
    report.beginStep('compile-generators');
    await stepCompileGeneratorsForTestsets(stepNum++, config);

    // step 2: Generate tests
    report.beginStep('generate-tests');
    await stepGenerateTestsForVerification(stepNum++, config);

    // step 3: Compile validator
    report.beginStep('compile-validator');
    await stepCompileValidator(stepNum++, config);

    // step 4: Test validator
    report.beginStep('test-validator');
    await stepTestValidator(stepNum++);
    const selfTestWarning = validatorSelfTestWarning(config.validator);
    if (selfTestWarning) {
      warnings.push(selfTestWarning);
      fmt.warning(`  ${fmt.warningIcon()} ${selfTestWarning}`);
      report.addWarning(selfTestWarning);
    }

    // step 5: Validate generated tests
    report.beginStep('validate-tests');
    await stepValidateGeneratedTests(stepNum++, config);

    // step 6: Compile checker
    report.beginStep('compile-checker');
    await stepCompileChecker(stepNum++, config);

    // step 7: Test checker
    report.beginStep('test-checker');
    await stepTestChecker(stepNum++);

    // step 8: Compile solutions
    report.beginStep('compile-solutions');
    await stepCompileSolutionsForVerification(stepNum++, config);

    // step 9: Run solutions
    report.beginStep('run-solutions');
    await stepRunSolutionsForVerification(stepNum++, config);

    // step 10: Verify solutions against main correct
    report.beginStep('verify-solutions');
    await stepVerifySolutionsAgainstMainCorrect(stepNum++, config);

    // Final success message
    logCacheSummary();
    fmt.successBox('🎉 FULL VERIFICATION COMPLETE!');
    fmt.newLine();
    fmt.success(
      `  ${fmt.checkmark()} All components tested and verified successfully`
    );
    logWarningsSummary();
    fmt.newLine();
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logCacheSummary();
    fmt.errorBox('VERIFICATION FAILED!');
    logWarningsSummary();
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Lists all available testsets in the configuration.
 * Shows testset names, number of tests, and groups.
 *
 * @returns {Promise<void>} Resolves when listing completes
 *
 * @throws {Error} If Config.json is invalid or missing testsets
 *
 * @example
 * // From CLI: polyman list testsets
 * await listTestsetsAction();
 * // Displays:
 * //   1. tests: 15 tests, groups: samples, main
 * //   2. stress: 100 tests, groups: none
 */
export const listTestsetsAction = (options: { json?: boolean } = {}) => {
  if (options.json) {
    report.startList('list testsets');
  }
  fmt.section('📋 AVAILABLE TESTSETS');

  try {
    const config = readConfigFile();
    const testsets = config.testsets!;
    const descriptions = listTestsets(testsets);

    fmt.info(
      `  ${fmt.infoIcon()} Found ${fmt.highlight(testsets.length.toString())} testset(s)`
    );
    fmt.newLine();

    for (const [index, description] of descriptions.entries()) {
      fmt.log(
        `  ${fmt.primary((index + 1).toString().padStart(2, ' ') + '.')} ${description}`
      );
    }

    fmt.newLine();

    if (options.json) report.setItems(describeTestsets(testsets));
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO LIST TESTSETS!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Lists all available solutions in the configuration.
 * Shows solution names, source files, and tags (MA/OK/WA/TLE/etc).
 *
 * @returns {void}
 *
 * @throws {Error} If Config.json is invalid or missing solutions
 *
 * @example
 * // From CLI: polyman list solutions
 * listSolutionsAction();
 * // Displays:
 * //   1. main       → ./solutions/acc.cpp        (MA - Main Accepted)
 * //   2. wa-sol     → ./solutions/wa.cpp         (WA - Wrong Answer)
 * //   3. tle-sol    → ./solutions/tle.py         (TL - Time Limit)
 */
export const listSolutionsAction = (options: { json?: boolean } = {}) => {
  if (options.json) {
    report.startList('list solutions');
  }
  fmt.section('📋 AVAILABLE SOLUTIONS');

  try {
    const config = readConfigFile();

    if (!config.solutions || config.solutions.length === 0) {
      fmt.warning(`${fmt.warningIcon()} No solutions found in Config.json`);
      fmt.newLine();
      report.finish(true);
      return;
    }

    fmt.info(
      `  ${fmt.infoIcon()} Found ${fmt.highlight(config.solutions.length.toString())} solution(s)`
    );
    fmt.newLine();

    const tagDescriptions: Record<string, string> = {
      MA: 'Main Accepted',
      OK: 'Accepted',
      RJ: 'Rejected',
      WA: 'Wrong Answer',
      PE: 'Presentation Error',
      TL: 'Time Limit',
      ML: 'Memory Limit',
      RE: 'Runtime Error',
      CE: 'Compilation Error',
    };

    for (const [index, solution] of config.solutions.entries()) {
      const tagDesc = tagDescriptions[solution.tag] || solution.tag;
      const tagInfo = `(${solution.tag} - ${tagDesc})`;

      fmt.log(
        `  ${fmt.primary((index + 1).toString().padStart(2, ' ') + '.')} ${fmt.highlight(solution.name.padEnd(15))} ${fmt.dim('→')} ${solution.source.padEnd(30)} ${fmt.dim(tagInfo)}`
      );
    }

    fmt.newLine();

    report.setItems(
      config.solutions.map(solution => ({
        name: solution.name,
        source: solution.source,
        tag: solution.tag,
      }))
    );
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO LIST SOLUTIONS!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Lists all available generators in the configuration.
 * Shows generator names and source files.
 *
 * @returns {void}
 *
 * @throws {Error} If Config.json is invalid or missing generators
 *
 * @example
 * // From CLI: polyman list generators
 * listGeneratorsAction();
 * // Displays:
 * //   1. gen-random    → ./generators/gen-random.cpp
 * //   2. gen-max       → ./generators/gen-max.cpp
 * //   3. gen-special   → ./generators/gen-special.py
 */
export const listGeneratorsAction = (options: { json?: boolean } = {}) => {
  if (options.json) {
    report.startList('list generators');
  }
  fmt.section('📋 AVAILABLE GENERATORS');

  try {
    const config = readConfigFile();

    if (!config.generators || config.generators.length === 0) {
      fmt.warning(`${fmt.warningIcon()} No generators found in Config.json`);
      fmt.newLine();
      report.finish(true);
      return;
    }

    fmt.info(
      `  ${fmt.infoIcon()} Found ${fmt.highlight(config.generators.length.toString())} generator(s)`
    );
    fmt.newLine();

    for (const [index, generator] of config.generators.entries()) {
      fmt.log(
        `  ${fmt.primary((index + 1).toString().padStart(2, ' ') + '.')} ${fmt.highlight(generator.name.padEnd(20))} ${fmt.dim('→')} ${generator.source}`
      );
    }

    fmt.newLine();

    report.setItems(
      config.generators.map(generator => ({
        name: generator.name,
        source: generator.source,
      }))
    );
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO LIST GENERATORS!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Shows the compilation cache of the problem in the current directory:
 * where it lives, how big it is, and which sources it holds.
 *
 * @returns {void}
 *
 * @example
 * // From CLI: polyman cache status
 * cacheStatusAction();
 * // Displays:
 * //   1. solutions/main.cpp   1.9 MB  compiled in 3.1s  last used 2026-09-24 10:15
 */
export const cacheStatusAction = () => {
  fmt.section('⚡ COMPILATION CACHE');

  try {
    const dir = getCompiledCacheDir();
    const entries = listCacheEntries();

    fmt.info(`  ${fmt.infoIcon()} Location: ${fmt.dim(dir)}`);
    for (const prebuilt of listPrebuiltTestlibs()) {
      const version = prebuilt.version === null ? '' : ` ${prebuilt.version}`;
      fmt.info(
        `  ${fmt.infoIcon()} Prebuilt testlib${version}: ${fmt.highlight(formatBytes(prebuilt.objectSize))}, linked into every testlib program`
      );
    }
    if (entries.length === 0) {
      fmt.info(`  ${fmt.infoIcon()} Cache is empty`);
      fmt.newLine();
      return;
    }

    const totalBytes = entries.reduce((sum, e) => sum + e.binarySize, 0);
    fmt.info(
      `  ${fmt.infoIcon()} ${fmt.highlight(entries.length.toString())} cached binar${entries.length === 1 ? 'y' : 'ies'}, ${fmt.highlight(formatBytes(totalBytes))}`
    );
    fmt.newLine();

    for (const [index, entry] of entries.entries()) {
      // Shift by the timezone offset so the ISO string reads in local time.
      const lastUsed = new Date(
        entry.lastUsedAt.getTime() -
          entry.lastUsedAt.getTimezoneOffset() * 60_000
      )
        .toISOString()
        .slice(0, 16)
        .replace('T', ' ');
      fmt.log(
        `  ${fmt.primary((index + 1).toString().padStart(2, ' ') + '.')} ${fmt.highlight(entry.source.padEnd(30))} ${formatBytes(entry.binarySize).padStart(8)}  ${fmt.dim(`compiled in ${formatDuration(entry.compileMs)}, last used ${lastUsed}`)}`
      );
    }
    fmt.newLine();
  } catch (error) {
    fmt.errorBox('FAILED TO READ CACHE!');
    throw error;
  }
};

/**
 * Deletes the compilation cache of the problem in the current directory.
 * The next compile of every source runs the compiler again.
 *
 * @returns {void}
 *
 * @example
 * // From CLI: polyman cache clear
 * cacheClearAction();
 */
export const cacheClearAction = () => {
  try {
    const removed = clearCache();
    fmt.success(
      `  ${fmt.checkmark()} Cleared compilation cache (${removed} entr${removed === 1 ? 'y' : 'ies'} removed)`
    );
  } catch (error) {
    fmt.errorBox('FAILED TO CLEAR CACHE!');
    throw error;
  }
};

/**
 * Registers Polygon API credentials locally for use in remote commands.
 * Stores the API key and secret in user's home directory (~/.polyman/).
 * This data is only stored locally and used for authenticated Polygon API requests.
 *
 * @param {string} apiKey - Polygon API key from user's Polygon settings
 * @param {string} secret - Polygon API secret
 * @returns {Promise<void>} Resolves when credentials are saved
 *
 * @throws {Error} If file system operations fail
 *
 * @example
 * // From CLI: polyman register <api-key> <secret>
 * await registerApiKeyAndSecretAction('991d9b...', 'a4c7c2f...');
 * // Saves credentials to ~/.polyman/api_key and ~/.polyman/secret_key
 */
export const registerApiKeyAndSecretAction = (
  apiKey: string,
  secret: string
) => {
  fmt.section('🔐 REGISTER POLYGON API CREDENTIALS');

  try {
    const homeDir = process.env['HOME'] || process.env['USERPROFILE'] || '';
    const polymanDir = path.join(homeDir, '.polyman');

    // Create .polyman directory if it doesn't exist
    if (!fs.existsSync(polymanDir)) {
      fs.mkdirSync(polymanDir, { recursive: true });
      fmt.info(`  ${fmt.infoIcon()} Created directory: ${polymanDir}`);
    }

    // Save API key
    const apiKeyPath = path.join(polymanDir, 'api_key');
    fs.writeFileSync(apiKeyPath, apiKey, 'utf-8');
    fmt.success(`  ${fmt.checkmark()} API key saved to: ${apiKeyPath}`);

    // Save secret
    const secretPath = path.join(polymanDir, 'secret_key');
    fs.writeFileSync(secretPath, secret, 'utf-8');
    fmt.success(`  ${fmt.checkmark()} Secret saved to: ${secretPath}`);

    fmt.newLine();
    fmt.successBox('CREDENTIALS REGISTERED SUCCESSFULLY!');
    fmt.info(
      '  You can now use remote commands like: polyman remote-list, remote-pull, remote-push'
    );
    fmt.newLine();
  } catch (error) {
    fmt.errorBox('REGISTRATION FAILED!');
    throw error;
  }
};

/**
 * Lists all problems accessible to the authenticated user on Polygon.
 * Displays problem ID, name, owner, and access level.
 * Requires registered API credentials.
 *
 * @returns {void} Resolves when listing completes
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If Polygon API request fails
 *
 * @param {string} [owner] - Optional owner username to filter problems
 *
 * @example
 * // From CLI: polyman remote-list
 * await remoteListProblemsAction();
 * // Displays:
 * //   1. [123456] My Problem (owner: username, access: OWNER)
 * //   2. [789012] Another Problem (owner: other, access: READ)
 *
 * @example
 * // From CLI: polyman remote-list --owner tourist
 * await remoteListProblemsAction('tourist');
 * // Displays only problems owned by 'tourist'
 */
export const remoteListProblemsAction = async (
  owner?: string
): Promise<void> => {
  fmt.section('📋 LIST POLYGON PROBLEMS');

  try {
    let stepNum = 1;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: List problems
    const problems = await stepListProblems(stepNum++, sdk);

    // step 4: Filter by owner if specified
    const filteredProblems = owner
      ? problems.filter(p => p.owner.toLowerCase() === owner.toLowerCase())
      : problems;

    if (owner && filteredProblems.length === 0) {
      fmt.warning(`  ⚠️  No problems found for owner: ${owner}`);
    }

    // step 5: Display problems
    stepDisplayProblems(stepNum++, filteredProblems);

    // Final success message
    fmt.successBox('PROBLEMS LISTED SUCCESSFULLY!');
  } catch (error) {
    fmt.errorBox('FAILED TO LIST PROBLEMS!');
    throw error;
  }
};

/**
 * Pulls a Polygon problem or every problem registered in a local collection.
 * Collection downloads are staged, then installed with backups of changed files.
 * Single-problem pulls retain their direct-download behavior.
 *
 * @param {string} problemIdOrPath - Problem ID or path to directory with Config.json
 * @param {string} savePath - Directory path where problem should be saved
 * @param {object} options - Pull options for selective download
 * @returns {void} Resolves when pull completes
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If problem not found on Polygon
 * @throws {Error} If file operations fail
 *
 * @example
 * // From CLI: polyman remote-pull 123456 ./my-problem
 * await remotePullProblemAction('123456', './my-problem');
 * // Downloads problem 123456 to ./my-problem/
 *
 * @example
 * // Pull to current directory
 * await remotePullProblemAction('.', '.');
 * // Uses problem ID from Config.json in current directory
 */
export const remotePullProblemAction = async (
  source: string,
  destination: string,
  options: RemotePullOptions = {}
): Promise<void> => {
  parseBatchSize(options.batchSize);
  const manifest = collectionManifest(source);
  if (!manifest)
    return remotePullSingleProblemAction(source, destination, options);
  if (options.json) fmt.setOutput('stderr');
  let outcome: ProblemsetPullReport;
  try {
    const plan = loadCollectionPull(source, destination);
    outcome = await runCollectionPull(
      plan,
      options,
      remotePullSingleProblemAction
    );
  } catch (error) {
    outcome = {
      schemaVersion: 1,
      polymanVersion: readPolymanVersion(),
      command: 'remote pull',
      scope: path.basename(manifest) === 'Group.json' ? 'group' : 'problemset',
      path: path.dirname(manifest),
      destination: path.resolve(destination),
      name: path.basename(path.dirname(manifest)),
      ok: false,
      exitCode: exitCodeFor(error),
      durationMs: 0,
      errors: [error instanceof Error ? error.message : String(error)],
      summary: { total: 0, succeeded: 0, failed: 0 },
      problems: [],
    };
    if (options.json)
      writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
    throw error;
  }
  if (options.json)
    writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
  else {
    fmt.section('COLLECTION PULL SUMMARY');
    for (const problem of outcome.problems) {
      fmt.info(
        `${problem.ok ? 'OK' : 'FAILED'} ${problem.id}: ${problem.name}${problem.error ? ` — ${problem.error}` : ''}`
      );
      if (problem.backupPath) fmt.info(`  Backup: ${problem.backupPath}`);
    }
    fmt.info(
      `${outcome.summary.succeeded}/${outcome.summary.total} problems pulled`
    );
    for (const error of outcome.errors) fmt.error(error);
  }
  if (!outcome.ok)
    throw new PolymanError(
      'Collection pull failed; see the per-problem report',
      outcome.exitCode === 2
        ? 2
        : outcome.exitCode === 3
          ? 3
          : outcome.exitCode === 4
            ? 4
            : 1
    );
};

const remotePullSingleProblemAction = async (
  problemIdOrPath: string,
  savePath: string,
  options?: RemotePullOptions
): Promise<void> => {
  if (options?.json) {
    report.startRemote('remote pull');
  }
  fmt.section('⬇️  PULL PROBLEM FROM POLYGON');

  let pullWarnings: string[];
  let pullFailures: PullFailure[];
  let pullResources: string[];
  let pullTests: boolean;
  let defaultTestsDownloaded = false;

  try {
    let stepNum = 1;

    // Determine what to pull
    const hasSpecificOptions =
      options &&
      (options.solutions ||
        options.checker ||
        options.validator ||
        options.generators ||
        options.statements ||
        options.tests ||
        options.metadata ||
        options.info);

    const pullAll = !hasSpecificOptions || options?.all;
    pullTests = Boolean(pullAll || options?.tests);
    const pullInfo = pullAll || options?.info;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: Get problem ID
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);

    // step 4: Fetch problem info
    if (pullInfo) {
      await stepFetchProblemInfo(stepNum++, sdk, problemId);
    }

    // step 5: Create directory structure
    stepCreatePulledProblemDirectory(stepNum++, savePath);

    // step 6: Download problem files and create Config.json
    // Note: Currently pulls all files - selective pull will be implemented in future
    const downloadResult = await stepDownloadProblemFilesAndSetUpConfig(
      stepNum++,
      sdk,
      problemId,
      savePath
    );
    pullWarnings = downloadResult.warnings;
    pullFailures = downloadResult.failures;
    pullResources = downloadResult.resources;

    // step 7: Download test files
    if (pullTests) {
      const testsets = options?.tests;
      if (!testsets) {
        defaultTestsDownloaded = await stepDownloadTests(
          stepNum++,
          sdk,
          problemId,
          'tests',
          savePath
        );
      } else {
        const testsetsArr = testsets.split(',');
        for (const testset of testsetsArr) {
          await stepDownloadTests(stepNum++, sdk, problemId, testset, savePath);
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO PULL PROBLEM!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }

  fmt.newLine();
  if (pullFailures.length > 0) {
    // The other files are written; a file that could not be downloaded
    // still fails the pull, like a failed upload fails `remote push`.
    fmt.errorBox('PULL COMPLETED WITH ERRORS');
    fmt.error(`  ${pullFailures.length} file(s) failed to download:`);
    for (const failure of pullFailures) {
      fmt.error(`   ${fmt.cross()} ${failure.message}`);
      report.addError(failure.message);
    }
  } else {
    fmt.successBox('PROBLEM PULLED SUCCESSFULLY!');
  }
  fmt.info(`  ${fmt.infoIcon()} Problem saved to: ${fmt.highlight(savePath)}`);
  if (pullResources.length > 0) {
    fmt.info(
      `  ${fmt.infoIcon()} Resource files (next to Config.json): ${fmt.highlight(pullResources.join(', '))}`
    );
  }
  fmt.info(
    `  ${fmt.infoIcon()} Review Config.json and update solution tags as needed`
  );
  if (pullTests && !options?.tests) {
    if (defaultTestsDownloaded) {
      fmt.info(
        `  ${fmt.infoIcon()} Testsets downloaded: ${fmt.highlight('tests')}`
      );
    }
    fmt.info(
      `  ${fmt.infoIcon()} Other testsets were not pulled (Polygon's API cannot list them). Name them with ${fmt.highlight('-t a,b')}`
    );
  }
  for (const warning of pullWarnings) {
    fmt.warning(`  ⚠️  ${warning}`);
  }
  fmt.newLine();
  if (pullFailures.length > 0) {
    const error = new PolymanError(
      'Some files were not downloaded from Polygon',
      4
    );
    report.finish(false, error.exitCode);
    throw error;
  }
  report.finish(true);
};

/** What each diff status means when it is printed for a human. */
const DIFF_STATUS_LABELS: Record<DiffStatus, string> = {
  same: 'same',
  changed: 'changed',
  'local-only': 'local only',
  'remote-only': 'remote only',
};

/** Heading used for each diff component group in the printed listing. */
const DIFF_GROUP_LABELS: Record<string, string> = {
  solution: 'Solutions',
  checker: 'Checker',
  validator: 'Validator',
  generator: 'Generators',
  'generator-script': 'Generator scripts',
  'manual-test': 'Manual tests',
  statement: 'Statements',
};

function diffStatusIcon(status: DiffStatus): string {
  const icons: Record<DiffStatus, string> = {
    same: fmt.checkmark(),
    changed: fmt.cross(),
    'local-only': fmt.warningIcon(),
    'remote-only': fmt.infoIcon(),
  };
  return icons[status];
}

/**
 * Prints a comparison as one listing grouped by component and returns the
 * number of components that differ. `same` rows are printed too: they are
 * what proves a component was really compared rather than skipped.
 */
function printDiffListing(diff: ProblemDiff): void {
  const groupNames: string[] = [];
  const groups = new Map<string, DiffComponent[]>();
  for (const component of diff.components) {
    const group = groups.get(component.component);
    if (group) {
      group.push(component);
    } else {
      groups.set(component.component, [component]);
      groupNames.push(component.component);
    }
  }

  for (const groupName of groupNames) {
    const components = groups.get(groupName) ?? [];
    fmt.newLine();
    fmt.info(`  ${fmt.bold(DIFF_GROUP_LABELS[groupName] ?? groupName)}`);
    for (const component of components) {
      const line = `${diffStatusIcon(component.status)} ${component.name}  ${fmt.dim(
        DIFF_STATUS_LABELS[component.status]
      )}`;
      fmt.info(
        component.status === 'same' ? `  ${fmt.dim(line)}` : `  ${line}`
      );
    }
  }

  const changes = diff.components.filter(
    component => component.status !== 'same'
  ).length;
  for (const warning of diff.warnings) {
    fmt.warning(`  ${fmt.warningIcon()} ${warning}`);
  }
  fmt.newLine();
  if (changes === 0) {
    fmt.successBox('NOTHING TO PUSH');
    fmt.info(
      `  ${fmt.infoIcon()} All ${fmt.highlight(
        String(diff.components.length)
      )} component(s) match Polygon.`
    );
  } else {
    fmt.section('DIFFERENCE SUMMARY');
    fmt.info(
      `  ${fmt.infoIcon()} ${fmt.highlight(String(changes))} of ${fmt.highlight(
        String(diff.components.length)
      )} component(s) differ from Polygon.`
    );
  }
}

/**
 * Compares a local problem with its Polygon copy and reports what a push
 * would change. Reads only: it downloads nothing, uploads nothing and writes
 * no files.
 *
 * @param {string} problemPath - Path to problem directory with Config.json
 * @param {{ json?: boolean }} [options] - With `json`, print a diff report to
 *   stdout and human output to stderr.
 * @returns {Promise<void>} Resolves when the comparison is printed
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If Config.json is missing or has no problem ID
 * @throws {Error} If a Polygon request fails
 *
 * @example
 * // From CLI: polyman remote diff ./my-problem
 * await remoteDiffAction('./my-problem');
 */
export const remoteDiffAction = async (
  problemPath: string,
  options: { json?: boolean } = {}
): Promise<void> => {
  if (options.json) {
    report.startDiff('remote diff');
  }
  fmt.section('🔍  COMPARE PROBLEM WITH POLYGON');
  let taskExport: PolygonExport | undefined;

  try {
    let stepNum = 1;

    const credentials = stepReadCredentials(stepNum++);
    const sdk = stepInitializeSDK(stepNum++, credentials);
    const problemDir = path.resolve(process.cwd(), problemPath);
    const config = stepReadConfig(stepNum++, problemDir);

    if (!config.problemId) {
      throw new PolymanError(
        `Config.json has no problem ID, so this problem is not on Polygon yet and there is nothing to compare. Run ${fmt.highlight(
          'polyman remote push <directory> --dry-run'
        )} to see what a first push would upload`,
        2
      );
    }

    taskExport = preparePolygonExport(problemDir, config, {
      skipMissingInputs: true,
    });
    const diff = await stepDiffProblem(
      stepNum++,
      sdk,
      config.problemId,
      taskExport.directory,
      taskExport.config,
      taskExport
    );
    printDiffListing(diff);
    fmt.newLine();
    fmt.info(
      `  ${fmt.infoIcon()} Push what differs with: ${fmt.highlight(
        `polyman remote push ${problemPath}`
      )}`
    );
    fmt.newLine();
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO COMPARE WITH POLYGON!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  } finally {
    taskExport?.dispose();
  }
};

/**
 * Pushes local problem to Polygon.
 * Creates new problem if Config.json doesn't contain problem ID.
 * Updates existing problem if ID is present.
 * Uploads all files including solutions, tests, checker, validator, statements.
 *
 * @param {string} problemPath - Path to problem directory with Config.json
 * @param {object} [options] - What to push; `dryRun` only compares with
 *   Polygon and uploads nothing
 * @returns {void} Resolves when push completes
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If Config.json is invalid or missing
 * @throws {Error} If Polygon API request fails
 *
 * @example
 * // From CLI: polyman remote-push ./my-problem
 * await remotePushProblemAction('./my-problem');
 * // Creates new problem or updates existing one
 */
function requiresCompilePreflight(options: RemotePushOptions): boolean {
  if (options.dryRun) return false;
  const selected =
    options.solutions ||
    options.checker ||
    options.validator ||
    options.generators ||
    options.statements ||
    options.tests ||
    options.metadata ||
    options.info ||
    options.attachments;
  return Boolean(
    options.all ||
    !selected ||
    options.solutions ||
    options.checker ||
    options.validator ||
    options.generators ||
    options.tests
  );
}

async function stageVerifiedPolygonExport(
  directory: string,
  options: RemotePushOptions
): Promise<PolygonExport> {
  const config = readJson(path.join(directory, 'Config.json')) as ConfigFile;
  assertRemoteTaskSupported(config);
  fmt.info(`  Local pre-push tests: ${path.basename(directory)}`);
  const local = await verifyLocalBeforePush(directory, config);
  if (!local.ok)
    throw new PolymanError(
      `Local pre-push tests failed for ${path.basename(directory)}:\n` +
        local.checks
          .filter(check => !check.ok)
          .flatMap(check => check.diagnostics)
          .join('\n'),
      2
    );
  fmt.info(
    `  Local pre-push tests passed (${local.checks.map(check => check.command).join(', ')})`
  );
  const plan = preparePolygonExport(directory, config, {
    attachments: options.attachments === true,
    generators: options.generators === true,
  });
  try {
    plan.warnings.push(...inspectPolygonUpload(plan, directory));
    const result = await verifyPolygonExport(plan);
    if (!result.ok) {
      const failures = result.checks
        .filter(check => !check.ok)
        .map(
          check =>
            `${check.role} ${check.name} (${check.target}, ${check.machine}): ${check.diagnostics.join('; ')}`
        );
      throw new PolymanError(
        `Polygon compile preflight failed for ${path.basename(directory)}:\n` +
          [...failures, ...result.warnings].join('\n'),
        2
      );
    }
    fmt.info(
      `  Compile preflight: ${path.basename(directory)} (${result.coverage}, ${result.checks.length} checks)`
    );
    for (const warning of result.warnings) fmt.warning(warning);
    return plan;
  } catch (error) {
    plan.dispose();
    throw error;
  }
}

export const remotePushProblemAction = async (
  problemPath: string,
  options: RemotePushOptions = {}
): Promise<void> => {
  parseBatchSize(options.batchSize);
  const manifest = problemsetManifest(problemPath);
  if (!manifest) return remotePushSingleProblemAction(problemPath, options);
  if (options.json) fmt.setOutput('stderr');
  let outcome: ProblemsetPushReport;
  const staged = new Map<string, PolygonExport>();
  try {
    const plan = loadProblemsetRemote(manifest);
    if (requiresCompilePreflight(options)) {
      const failures: string[] = [];
      for (const [index, problem] of plan.problems.entries()) {
        const tag = [
          'VERIFY',
          `${index + 1}/${plan.problems.length}`,
          problem.id,
        ];
        remoteProgress('push', tag, 'START');
        try {
          staged.set(
            problem.path,
            await stageVerifiedPolygonExport(problem.path, options)
          );
          remoteProgress('push', tag, 'OK');
        } catch (error) {
          remoteProgress('push', tag, 'FAILED');
          failures.push(
            `${problem.id}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
      if (failures.length)
        throw new PolymanError(
          `Polygon compile preflight failed; no problems were uploaded:\n${failures.join('\n')}`,
          2
        );
    }
    outcome = await runProblemsetPush(plan, options, (directory, selected) =>
      remotePushSingleProblemAction(directory, selected, staged.get(directory))
    );
  } catch (error) {
    outcome = {
      schemaVersion: 1,
      polymanVersion: readPolymanVersion(),
      ok: false,
      command: 'remote push',
      scope: 'problemset',
      path: path.dirname(manifest),
      name: path.basename(path.dirname(manifest)),
      dryRun: options.dryRun === true,
      exitCode: exitCodeFor(error),
      durationMs: 0,
      errors: [error instanceof Error ? error.message : String(error)],
      summary: { total: 0, succeeded: 0, failed: 0 },
      problems: [],
    };
    if (options.json)
      writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
    throw error;
  } finally {
    for (const plan of staged.values()) plan.dispose();
  }
  if (options.json)
    writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
  else {
    fmt.section('PROBLEMSET PUSH SUMMARY');
    for (const result of outcome.problems)
      fmt.info(
        `${result.ok ? 'OK' : 'FAILED'} ${result.id}: ${result.name}${result.problemId ? ` (Polygon ${result.problemId})` : ''}${result.error ? ` — ${result.error}` : ''}`
      );
    fmt.info(
      `${outcome.summary.succeeded}/${outcome.summary.total} problems succeeded`
    );
  }
  if (!outcome.ok)
    throw new PolymanError(
      `${outcome.summary.failed} problem(s) failed to push; successful problems retain their Polygon IDs`,
      outcome.exitCode === 2
        ? 2
        : outcome.exitCode === 3
          ? 3
          : outcome.exitCode === 4
            ? 4
            : 1
    );
};

const remotePushSingleProblemAction = async (
  problemPath: string,
  options?: RemotePushOptions,
  staged?: PolygonExport
): Promise<void> => {
  if (options?.json) {
    if (options.dryRun) {
      report.startDiff('remote push');
    } else {
      report.startRemote('remote push');
    }
  }
  fmt.section('⬆️  PUSH PROBLEM TO POLYGON');

  const failures: string[] = [];
  let pushedProblemId: number;
  let taskExport: PolygonExport | undefined;
  let pushCache: PushCache | undefined;

  try {
    let stepNum = 1;

    // Compile the exact upload snapshot before credentials or network actions.
    if (staged) taskExport = staged;
    else if (requiresCompilePreflight(options ?? {}))
      taskExport = await stageVerifiedPolygonExport(
        path.resolve(process.cwd(), problemPath),
        options ?? {}
      );

    // Determine what to push
    const hasSpecificOptions =
      options &&
      (options.solutions ||
        options.checker ||
        options.validator ||
        options.generators ||
        options.statements ||
        options.tests ||
        options.metadata ||
        options.info ||
        options.attachments);

    const pushAll = !hasSpecificOptions || options?.all;
    const pushSolutions = pushAll || options?.solutions;
    const pushChecker = pushAll || options?.checker;
    const pushValidator = pushAll || options?.validator;
    const pushGenerators = options?.generators === true;
    const pushStatements = pushAll || options?.statements;
    const pushTests = pushAll || options?.tests;
    const pushMetadata = pushAll || options?.metadata;
    const pushInfo = pushAll || options?.info;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: Read Config.json
    const problemDir = path.resolve(process.cwd(), problemPath);
    const originalConfig = stepReadConfig(stepNum++, problemDir);
    assertRemoteTaskSupported(originalConfig);
    taskExport ??= preparePolygonExport(problemDir, originalConfig, {
      attachments: options?.attachments === true,
      generators: options?.generators === true,
      skipMissingInputs: options?.dryRun === true || !(pushAll || pushTests),
    });
    if (pushTests || pushChecker)
      taskExport.warnings = [
        ...new Set([
          ...taskExport.warnings,
          ...inspectPolygonUpload(taskExport, problemDir),
        ]),
      ];
    const config = taskExport.config;
    const uploadDir = taskExport.directory;
    const nonstandard = taskType(originalConfig) !== 'standard';
    for (const warning of taskExport.warnings) {
      fmt.warning(warning);
      report.addWarning(warning);
    }

    // --dry-run: compare and stop. A real push creates a problem on Polygon
    // and wipes testsets here, so the dry run must return before any of that.
    if (options?.dryRun) {
      if (!config.problemId) {
        fmt.newLine();
        fmt.warning(
          `  ${fmt.warningIcon()} Config.json has no problem ID: this problem is not on Polygon yet.`
        );
        fmt.info(
          `  ${fmt.infoIcon()} A real push would create it and upload every component.`
        );
        fmt.info(
          `  ${fmt.infoIcon()} Dry run: nothing was created or uploaded.`
        );
        report.addWarning(
          'Config.json has no problem ID: the problem is not on Polygon yet, so every component would be uploaded.'
        );
        fmt.newLine();
        report.finish(true);
        return;
      }

      const diff = await stepDiffProblem(
        stepNum++,
        sdk,
        config.problemId,
        uploadDir,
        config,
        taskExport
      );
      printDiffListing(diff);
      if (!pushAll) {
        const selected = [
          pushSolutions && 'solutions',
          pushChecker && 'checker',
          pushValidator && 'validator',
          pushGenerators && 'generators',
          pushStatements && 'statements',
          pushTests && 'tests',
          pushMetadata && 'metadata',
          pushInfo && 'info',
          options?.attachments && 'attachments',
        ].filter(Boolean);
        fmt.info(
          `  ${fmt.infoIcon()} This command would push only: ${fmt.highlight(
            selected.join(', ')
          )}.`
        );
      }
      fmt.newLine();
      fmt.info(`  ${fmt.infoIcon()} Dry run: nothing was created or uploaded.`);
      fmt.newLine();
      report.finish(true);
      return;
    }

    // step 4: Get problem ID (or create new problem)
    let problemId = config.problemId;

    if (!problemId) {
      // Prompt user to create new problem (or skip with --yes)
      const shouldProceed = await stepPromptCreateProblem(stepNum++, {
        yes: options?.yes,
      });

      if (!shouldProceed) {
        fmt.newLine();
        fmt.info('  Push cancelled.');
        fmt.newLine();
        report.finish(true);
        return;
      }

      // Validate and get problem name (--name wins over Config.json)
      const problemName = await stepGetValidProblemName(
        stepNum++,
        sdk,
        config.name,
        { explicitName: options?.name }
      );

      // Create the problem on Polygon
      problemId = await stepCreateProblemOnPolygon(stepNum++, sdk, problemName);

      // Update Config.json with new problem ID and name
      stepUpdateConfigWithProblemId(
        stepNum++,
        problemDir,
        originalConfig,
        problemId,
        problemName
      );
      fmt.newLine();
    }

    pushCache = await PushCache.open(
      problemDir,
      credentials.apiKey,
      problemId,
      () => readPushCheckpoint(sdk, problemId),
      options?.force === true
    );
    const upload = async (
      component: string,
      work: () => Promise<void>,
      salt = ''
    ) => {
      const prior = failures.length;
      const fingerprint = pushFingerprint(component, taskExport!);
      await pushCache!.run(
        component,
        // A salt keeps a `--prune` push from being skipped as already done.
        fingerprint && fingerprint + salt,
        work,
        () =>
          failures.length === prior &&
          (component !== 'tests' || !nonstandard || failures.length === 0)
      );
    };
    remoteProgress('push', `#${problemId}`, 'START', config.name);

    // step 5: Update problem information
    if (pushInfo) {
      await upload('info', () =>
        stepUpdateProblemInfo(stepNum++, sdk, problemId, config)
      );
    }

    if (
      nonstandard &&
      (pushInfo ||
        pushSolutions ||
        pushChecker ||
        pushValidator ||
        pushGenerators ||
        pushTests)
    )
      await upload('support', () =>
        uploadPolygonTaskSupport(sdk, problemId, taskExport!)
      );

    // step 6: Upload solutions
    if (pushSolutions) {
      if (config.solutions && config.solutions.length > 0) {
        await upload(
          'solutions',
          () =>
            stepUploadSolutions(
              stepNum++,
              sdk,
              problemId,
              uploadDir,
              config,
              options?.prune === true,
              failures
            ),
          options?.prune === true ? '+prune' : ''
        );
      } else if (!pushAll) {
        fmt.error(`   ${fmt.cross()} Solutions not found in Config.json`);
      } else {
        fmt.warning(`   ${fmt.warningIcon()} No solutions to upload`);
      }
    }

    // step 7: Upload checker
    if (pushChecker) {
      if (config.checker) {
        await upload('checker', () =>
          stepUploadChecker(
            stepNum++,
            sdk,
            problemId,
            uploadDir,
            config,
            failures
          )
        );
      } else if (!pushAll) {
        fmt.error(`   ${fmt.cross()} Checker not found in Config.json`);
      } else {
        fmt.warning(`   ${fmt.warningIcon()} No checker to upload`);
      }
    }

    // step 8: Upload validator
    if (pushValidator) {
      if (config.validator) {
        await upload('validator', () =>
          stepUploadValidator(
            stepNum++,
            sdk,
            problemId,
            uploadDir,
            config,
            failures
          )
        );
      } else if (!pushAll) {
        fmt.error(`   ${fmt.cross()} Validator not found in Config.json`);
      } else {
        fmt.warning(`   ${fmt.warningIcon()} No validator to upload`);
      }
    }

    // step 9: Upload generators
    if (pushGenerators) {
      if (config.generators && config.generators.length > 0) {
        await upload('generators', () =>
          stepUploadGenerators(
            stepNum++,
            sdk,
            problemId,
            uploadDir,
            config,
            failures
          )
        );
      } else if (!pushAll) {
        fmt.error(`   ${fmt.cross()}  Generators not found in Config.json`);
      } else {
        fmt.warning(`   ${fmt.warningIcon()} No generators to upload`);
      }
    }

    // step 10: Upload statements
    if (pushStatements) {
      if (config.statements) {
        await upload('statements', () =>
          stepUploadStatements(
            stepNum++,
            sdk,
            problemId,
            uploadDir,
            config,
            failures
          )
        );
      } else if (!pushAll) {
        fmt.error(`   ${fmt.cross()}  Statements not found in Config.json`);
      } else {
        fmt.warning(`   ${fmt.warningIcon()} No statements to upload`);
      }
    }

    // step 11: Upload metadata
    if (pushMetadata) {
      await upload('metadata', () =>
        stepUploadMetadata(stepNum++, sdk, problemId, config, failures)
      );
    }

    // step 12: Upload testsets and tests
    if (pushTests) {
      if (config.testsets && config.testsets.length > 0) {
        await upload('tests', async () => {
          await stepUploadTestsets(
            stepNum++,
            sdk,
            problemId,
            uploadDir,
            config,
            failures
          );
          if (nonstandard && failures.length === 0)
            await uploadPolygonTaskScoring(sdk, problemId, taskExport!);
        });
      } else if (!pushAll) {
        fmt.error(`${fmt.cross()}  Testsets not found in Config.json`);
      } else {
        fmt.warning(`${fmt.warningIcon()} No testsets to upload`);
      }
    }

    if (options?.attachments && failures.length === 0)
      await upload('attachments', () =>
        uploadPolygonTaskMaterials(sdk, problemId, taskExport!)
      );
    pushedProblemId = problemId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO PUSH PROBLEM!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  } finally {
    await pushCache?.finish();
    taskExport?.dispose();
  }

  fmt.newLine();
  if (failures.length > 0) {
    fmt.errorBox('PUSH COMPLETED WITH ERRORS');
    fmt.error(`  ${failures.length} item(s) failed to upload:`);
    for (const failure of failures) {
      fmt.error(`   ${fmt.cross()} ${failure}`);
      report.addError(failure);
    }
    fmt.info(
      `  ${fmt.infoIcon()} Problem ID: ${fmt.highlight(pushedProblemId.toString())}`
    );
    const error = new PolymanError(
      'Some items were not uploaded to Polygon',
      4
    );
    report.finish(false, error.exitCode);
    throw error;
  }

  fmt.successBox('PROBLEM PUSHED SUCCESSFULLY!');
  fmt.info(
    `  ${fmt.infoIcon()} Problem ID: ${fmt.highlight(pushedProblemId.toString())}`
  );
  fmt.info(
    `  ${fmt.infoIcon()} Don't forget to commit your changes on Polygon using: ${fmt.highlight('polyman remote commit')}`
  );
  fmt.newLine();
  report.finish(true);
};

/**
 * Displays detailed information about a Polygon problem.
 * Shows problem metadata, files, solutions, tests, and current status.
 * Can read problem ID from Config.json or accept it as argument.
 *
 * @param {string} problemIdOrPath - Problem ID or path to directory with Config.json
 * @returns {void} Resolves when view completes
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If problem not found on Polygon
 *
 * @example
 * // From CLI: polyman remote-view 123456
 * await remoteViewProblemAction('123456');
 * // Displays problem details in formatted UI
 *
 * @example
 * // View problem in current directory
 * await remoteViewProblemAction('.');
 * // Uses problem ID from Config.json
 */
export const remoteViewProblemAction = async (
  problemIdOrPath: string,
  options: { json?: boolean } = {}
): Promise<void> => {
  if (options.json) {
    report.startRemote('remote view');
  }
  fmt.section('👁️  VIEW PROBLEM ON POLYGON');

  try {
    let stepNum = 1;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: Get problem ID
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);

    // step 4: Fetch problem info
    const info = await stepFetchProblemInfo(stepNum++, sdk, problemId);

    // step 5: Fetch statements
    const statements = await stepFetchStatements(stepNum++, sdk, problemId);

    // step 6: Fetch solutions
    const solutions = await stepFetchSolutions(stepNum++, sdk, problemId);

    // step 7: Fetch files
    const files = await stepFetchFiles(stepNum++, sdk, problemId);

    // step 8: Fetch packages
    const packages = await stepFetchPackages(stepNum++, sdk, problemId);

    // step 9: Fetch checker
    const checker = await stepFetchChecker(stepNum++, sdk, problemId);

    // step 10: Fetch validator
    const validator = await stepFetchValidator(stepNum++, sdk, problemId);

    // step 11: Identify generators from source files
    const generators = stepFetchGenerators(
      stepNum++,
      files,
      checker,
      validator
    );

    // step 12: Fetch sample tests
    const samples = await stepFetchSampleTests(stepNum++, sdk, problemId);

    // step 13: Display comprehensive view
    stepDisplayProblemView(
      stepNum++,
      info,
      statements,
      solutions,
      files,
      packages,
      checker,
      validator,
      generators,
      samples
    );

    // Final success message
    fmt.successBox('PROBLEM DETAILS RETRIEVED!');
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO VIEW PROBLEM!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Reads stored invocations (`polyman remote invocations <target> [id]`).
 * Read-only: nothing is started, rejudged or changed. Without an id it lists
 * the invocations (newest first, optionally only a package's); with one it
 * summarises each solution's verdicts.
 */
export const remoteInvocationsAction = async (
  problemIdOrPath: string,
  invocationId?: string,
  options: { package?: string; json?: boolean } = {}
): Promise<void> => {
  if (options.json) report.startRemote('remote invocations');
  fmt.section('📋 POLYGON INVOCATIONS');
  try {
    const wholeNumber = (name: string, value: string): number => {
      if (!/^\d+$/.test(value))
        throw new PolymanError(`${name} must be a whole number`, 2);
      return Number(value);
    };
    const id =
      invocationId === undefined
        ? undefined
        : wholeNumber('invocation id', invocationId);
    const packageId =
      options.package === undefined
        ? undefined
        : wholeNumber('--package', options.package);
    if (id !== undefined && packageId !== undefined)
      throw new PolymanError('--package only applies when listing', 2);

    let stepNum = 1;
    const credentials = stepReadCredentials(stepNum++);
    const sdk = stepInitializeSDK(stepNum++, credentials);
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);
    if (id === undefined) {
      const list = await sdk.getInvocations(problemId, packageId);
      for (const i of list) fmt.info(`  ${invocationLine(i)}`);
      if (list.length === 0) fmt.info('  No invocations');
      report.addAction({
        component: 'invocation',
        name: String(list.length),
        action: 'list',
        ok: true,
      });
    } else {
      const details = await sdk.getInvocation(problemId, id);
      fmt.info(`  ${invocationLine(details.invocation)}`);
      for (const line of invocationSummary(details)) fmt.info(`  ${line}`);
      report.addAction({
        component: 'invocation',
        name: String(id),
        action: 'fetch',
        ok: true,
      });
    }
    fmt.successBox('INVOCATIONS RETRIEVED!');
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED TO READ INVOCATIONS!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Shared shell of the small read/write remote commands: credentials, SDK,
 * problem id, one body, and the report/box handling.
 */
async function runRemote(
  command: string,
  title: string,
  target: string,
  json: boolean | undefined,
  body: (sdk: PolygonSDK, problemId: number) => Promise<void>
): Promise<void> {
  if (json) report.startRemote(command);
  fmt.section(title);
  try {
    let stepNum = 1;
    const credentials = stepReadCredentials(stepNum++);
    const sdk = stepInitializeSDK(stepNum++, credentials);
    const problemId = stepGetProblemId(stepNum++, target);
    await body(sdk, problemId);
    fmt.successBox('DONE!');
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
}

/** `remote note`: prints the problem note, or saves/clears it. */
export const remoteNoteAction = async (
  target: string,
  options: { set?: string; clear?: boolean; json?: boolean } = {}
): Promise<void> => {
  if (options.set !== undefined && options.clear)
    throw new PolymanError('Use --set or --clear, not both', 2);
  if (options.set !== undefined && options.set.length > 50)
    throw new PolymanError('A note is at most 50 characters', 2);
  await runRemote(
    'remote note',
    '📝 POLYGON NOTE',
    target,
    options.json,
    async (sdk, problemId) => {
      const next = options.clear ? '' : options.set;
      if (next === undefined) {
        fmt.info(`  ${(await sdk.getNote(problemId)) || '(no note)'}`);
        return;
      }
      await sdk.saveNote(problemId, next);
      fmt.info(next ? `  Saved note: ${next}` : '  Note cleared');
      report.addAction({
        component: 'note',
        name: String(problemId),
        action: next ? 'save' : 'clear',
        ok: true,
      });
    }
  );
};

/** `remote accesses`: lists direct access entries (read-only). */
export const remoteAccessesAction = async (
  target: string,
  options: { json?: boolean } = {}
): Promise<void> =>
  runRemote(
    'remote accesses',
    '🔑 POLYGON ACCESS',
    target,
    options.json,
    async (sdk, problemId) => {
      const list = await sdk.getAccesses(problemId);
      for (const a of list) fmt.info(`  ${a.accessType.padEnd(5)} ${a.login}`);
      if (list.length === 0) fmt.info('  No entries');
    }
  );

/**
 * `remote access`: sets one user's direct access. Applied at once, emails the
 * user and is never retried. Changes that lower an access need confirmation
 * (`--yes`), and without a prompt also `--allow-lockout`, because polyman
 * cannot tell which login is the caller's.
 */
export const remoteAccessAction = async (
  target: string,
  login: string,
  accessType: string,
  options: { yes?: boolean; allowLockout?: boolean; json?: boolean } = {}
): Promise<void> =>
  runRemote(
    'remote access',
    '🔑 SET POLYGON ACCESS',
    target,
    options.json,
    async (sdk, problemId) => {
      const requested = accessType.toUpperCase();
      let plan;
      try {
        plan = planAccessChange(
          await sdk.getAccesses(problemId),
          login,
          requested
        );
      } catch (error) {
        if (error instanceof PolymanError) throw error;
        throw new PolymanError(
          `Could not read the access list (${error instanceof Error ? error.message : String(error)}). Changing access needs direct WRITE or OWNER access to the problem; access received only through a group is not enough.`,
          1
        );
      }
      if (plan.unchanged) {
        fmt.info(`  ${login} already has direct access ${plan.current}`);
        report.addAction({
          component: 'access',
          name: login,
          action: requested,
          ok: true,
        });
        return;
      }
      if (plan.lowers && options.yes && !options.allowLockout)
        throw new PolymanError(
          'This lowers an existing access. If it is your own login you lose access and cannot undo it. Pass --allow-lockout with --yes to go ahead.',
          2
        );
      const confirmed = await stepConfirmChange(
        4,
        [
          `${login}: ${plan.current} -> ${requested}, applied immediately (no commit needed)`,
          'Polygon emails the user on every real change; 60 changes a minute are allowed',
          ...(plan.lowers
            ? [
                'This lowers an access. If it is your own login you lose access and cannot repeat the call.',
              ]
            : []),
        ],
        { yes: options.yes }
      );
      if (!confirmed) {
        fmt.info('  Cancelled; nothing changed');
        return;
      }
      await sdk.setAccess(
        problemId,
        login,
        requested as 'READ' | 'WRITE' | 'NONE'
      );
      fmt.info(`  ${login}: ${plan.current} -> ${requested}`);
      report.addAction({
        component: 'access',
        name: login,
        action: requested,
        ok: true,
      });
    }
  );

/** `remote render`: renders statements on Polygon and fails if any render fails. */
export const remoteRenderAction = async (
  target: string,
  options: { json?: boolean } = {}
): Promise<void> =>
  runRemote(
    'remote render',
    '🖨️  RENDER STATEMENTS ON POLYGON',
    target,
    options.json,
    async (sdk, problemId) => {
      const rendered = await sdk.renderStatements(problemId);
      const failed: string[] = [];
      for (const [kind, items] of [
        ['statement', rendered.statements],
        ['tutorial', rendered.tutorials],
      ] as const)
        for (const item of items)
          for (const [format, result] of [
            ['html', item.html],
            ['pdf', item.pdf],
          ] as const) {
            const label = `${kind} ${item.language} ${format}`;
            const ok = result.status === 'OK';
            fmt.info(
              ok
                ? `  OK     ${label} (${result.sizeBytes ?? '?'} bytes)`
                : `  FAILED ${label}: ${result.message ?? 'unknown error'}`
            );
            report.addAction({
              component: kind,
              name: `${item.language} ${format}`,
              action: 'render',
              ok,
              ...(ok ? {} : { error: result.message ?? 'unknown error' }),
            });
            if (!ok) failed.push(label);
          }
      if (failed.length)
        throw new PolymanError(
          `${failed.length} render(s) failed: ${failed.join(', ')}`,
          1
        );
    }
  );

export type IssueOperation = 'list' | 'show' | 'add' | 'update';

/**
 * Problem issues (`polyman remote issues <target> <operation> [id]`).
 * Issues live at problem level, not in the working copy, and every add or
 * update sends emails and cannot be undone. Nothing here retries a write: if
 * the answer is lost, list the issues before trying again.
 */
export const remoteIssuesAction = async (
  target: string,
  operation: IssueOperation,
  id?: string,
  options: {
    type?: string;
    content?: string;
    comment?: string;
    status?: string;
    assignee?: string;
    json?: boolean;
  } = {}
): Promise<void> => {
  // Everything is checked before credentials or the network are touched.
  const issueId =
    operation === 'show' || operation === 'update'
      ? parseIssueId(id)
      : undefined;
  if ((operation === 'list' || operation === 'add') && id !== undefined)
    throw new PolymanError(`${operation} takes no issue id`, 2);
  const type =
    options.type !== undefined ? parseIssueType(options.type) : undefined;
  const status =
    options.status !== undefined ? parseIssueStatus(options.status) : undefined;
  if (operation === 'add') {
    if (options.content === undefined || type === undefined)
      throw new PolymanError('add needs --type and --content', 2);
    checkText('--content', options.content, true);
  }
  if (operation === 'update') {
    if (options.comment !== undefined)
      checkText('--comment', options.comment, false);
    if (
      !options.comment?.trim() &&
      !type &&
      !status &&
      options.assignee === undefined
    )
      throw new PolymanError(
        'update needs --comment or a change (--status, --type, --assignee)',
        2
      );
  }
  await runRemote(
    'remote issues',
    '🐞 POLYGON ISSUES',
    target,
    options.json,
    async (sdk, problemId) => {
      const lost = (error: unknown): never => {
        if (error instanceof PolymanError && error.exitCode === 4)
          throw new PolymanError(
            error.message,
            4,
            'The issue may have been saved. Run "remote issues <target> list" before trying again.',
            { cause: error }
          );
        throw error;
      };
      if (operation === 'list') {
        const issues = await sdk.getIssues(problemId);
        for (const i of issues) fmt.info(`  ${issueLine(i)}`);
        if (issues.length === 0) fmt.info('  No issues');
      } else if (operation === 'show') {
        const found = (await sdk.getIssues(problemId)).find(
          i => i.id === issueId
        );
        if (!found) throw new PolymanError(`Issue ${issueId} not found`, 2);
        for (const line of issueDetail(found)) fmt.info(`  ${line}`);
      } else if (operation === 'add') {
        const added = await sdk
          .addIssue(problemId, {
            type: type!,
            content: options.content!,
            ...(options.assignee ? { assignee: options.assignee } : {}),
          })
          .catch(lost);
        fmt.info(`  Created issue #${added.id}`);
        report.addAction({
          component: 'issue',
          name: String(added.id),
          action: 'create',
          ok: true,
        });
      } else {
        const updated = await sdk
          .updateIssue(problemId, issueId!, {
            ...(options.comment !== undefined && { comment: options.comment }),
            ...(status && { status }),
            ...(type && { type }),
            ...(options.assignee !== undefined && {
              assignee: options.assignee,
            }),
          })
          .catch(lost);
        fmt.info(`  Updated issue #${updated.id}: ${updated.status}`);
        report.addAction({
          component: 'issue',
          name: String(updated.id),
          action: 'update',
          ok: true,
        });
      }
    }
  );
};

export type StressOperation =
  'list' | 'save' | 'delete' | 'run' | 'cancel' | 'add-test';

/**
 * Manages Polygon stresses (`polyman remote stress <target> <operation>`).
 * Everything is explicit: nothing runs, cancels or deletes unless named, and
 * a run only waits for results with `wait`. Stresses live on the working
 * copy; `remote commit` publishes them.
 */
export const remoteStressAction = async (
  problemIdOrPath: string,
  operation: StressOperation,
  options: StressFlags & {
    indices?: string;
    wait?: boolean;
    json?: boolean;
  } = {}
): Promise<void> => {
  if (options.json) report.startRemote('remote stress');
  fmt.section('🧪 POLYGON STRESS');
  try {
    // Validate flags before any credential or network work.
    const save = operation === 'save' ? saveStressOptions(options) : undefined;
    const one =
      options.index !== undefined ? parseIndices(options.index) : undefined;
    // run and cancel treat no list as "all stresses", so --index must never
    // be silently ignored there: it names a one-item list instead.
    if (
      (operation === 'run' || operation === 'cancel') &&
      options.index !== undefined &&
      options.indices !== undefined
    )
      throw new PolymanError('Use --index or --indices, not both', 2);
    const indices =
      options.indices !== undefined
        ? parseIndices(options.indices)
        : operation === 'run' || operation === 'cancel'
          ? one
          : undefined;
    if (
      (operation === 'delete' || operation === 'add-test') &&
      (!one || one.length !== 1)
    )
      throw new PolymanError(`${operation} needs one --index`, 2);
    if (operation === 'add-test' && !options.testset)
      throw new PolymanError('add-test needs --testset', 2);

    let stepNum = 1;
    const credentials = stepReadCredentials(stepNum++);
    const sdk = stepInitializeSDK(stepNum++, credentials);
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);
    const note = (action: string, name: string) =>
      report.addAction({ component: 'stress', name, action, ok: true });

    if (operation === 'list') {
      const stresses = await sdk.getStresses(problemId);
      for (const s of stresses) fmt.info(`  ${stressLine(s)}`);
      if (stresses.length === 0) fmt.info('  No stresses');
      note('list', String(stresses.length));
    } else if (operation === 'save') {
      const saved = await sdk.saveStress(problemId, save!);
      fmt.info(`  Saved stress #${saved.index}`);
      note('save', String(saved.index));
    } else if (operation === 'delete') {
      await sdk.deleteStress(problemId, one![0]);
      fmt.info(`  Deleted stress #${one![0]}`);
      note('delete', String(one![0]));
    } else if (operation === 'cancel') {
      await sdk.cancelStresses(problemId, indices);
      fmt.info('  Cancel requested');
      note('cancel', indices?.join(',') ?? 'all');
    } else if (operation === 'add-test') {
      const test = await sdk.addStressCountertest(
        problemId,
        one![0],
        options.testset!
      );
      fmt.info(`  Added test #${test.index} to ${options.testset!}`);
      note('add-test', String(test.index));
    } else {
      await sdk.runStresses(problemId, indices);
      note('run', indices?.join(',') ?? 'all');
      fmt.info('  Started; poll with: remote stress <target> list');
      if (options.wait) {
        const all =
          indices ?? (await sdk.getStresses(problemId)).map(s => s.index);
        const { stresses, timedOut } = await waitForStresses(
          sdk,
          problemId,
          all
        );
        for (const s of stresses) fmt.info(`  ${stressLine(s)}`);
        if (timedOut) fmt.warning('  Stopped waiting; runs may still be going');
      }
    }
    fmt.successBox('STRESS DONE!');
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('STRESS FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Commits local changes to Polygon problem.
 * Similar to git commit - creates new revision on Polygon.
 * Requires problem ID in Config.json or as argument.
 *
 * @param {string} problemIdOrPath - Problem ID or path to directory with Config.json
 * @param {string} commitMessage - Commit message describing changes
 * @returns {void} Resolves when commit completes
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If problem not found or no uncommitted changes
 * @throws {Error} If Polygon API request fails
 *
 * @example
 * // From CLI: polyman remote-commit ./my-problem "Updated time limits"
 * await remoteCommitProblemAction('./my-problem', 'Updated time limits');
 * // Commits changes with message
 */
export const remoteCommitProblemAction = async (
  problemIdOrPath: string,
  commitMessage: string,
  options: { json?: boolean; cautions?: boolean } = {}
): Promise<void> => {
  const manifest = /^\d+$/.test(problemIdOrPath)
    ? undefined
    : problemsetManifest(problemIdOrPath);
  if (!manifest)
    return remoteCommitSingleProblemAction(
      problemIdOrPath,
      commitMessage,
      options
    );
  if (options.json) fmt.setOutput('stderr');
  let outcome: ProblemsetCommitReport;
  try {
    const plan = loadProblemsetRemote(manifest, 'commit');
    outcome = await runProblemsetCommit(
      plan,
      commitMessage,
      (target, message, selected) =>
        remoteCommitSingleProblemAction(
          target,
          message,
          { ...selected, cautions: options.cautions === true },
          plan.problems.find(problem => String(problem.problemId) === target)
            ?.path
        )
    );
  } catch (error) {
    outcome = {
      schemaVersion: 1,
      polymanVersion: readPolymanVersion(),
      ok: false,
      command: 'remote commit',
      scope: 'problemset',
      path: path.dirname(manifest),
      name: path.basename(path.dirname(manifest)),
      message: commitMessage,
      exitCode: exitCodeFor(error),
      durationMs: 0,
      errors: [error instanceof Error ? error.message : String(error)],
      summary: { total: 0, succeeded: 0, failed: 0 },
      problems: [],
    };
    if (options.json)
      writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
    throw error;
  }
  if (options.json)
    writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
  else {
    fmt.section('PROBLEMSET COMMIT SUMMARY');
    for (const result of outcome.problems)
      fmt.info(
        `${result.ok ? 'OK' : 'FAILED'} ${result.id}: ${result.name} (Polygon ${result.problemId})${result.error ? ` — ${result.error}` : ''}`
      );
    fmt.info(
      `${outcome.summary.succeeded}/${outcome.summary.total} problems succeeded`
    );
  }
  if (!outcome.ok)
    throw new PolymanError(
      `${outcome.summary.failed} problem(s) failed to commit; see the problemset summary`,
      outcome.exitCode === 2
        ? 2
        : outcome.exitCode === 3
          ? 3
          : outcome.exitCode === 4
            ? 4
            : 1
    );
};

const remoteCommitSingleProblemAction = async (
  problemIdOrPath: string,
  commitMessage: string,
  options: { json?: boolean; cautions?: boolean } = {},
  cacheDirectory?: string
): Promise<void> => {
  if (options.json) {
    report.startRemote('remote commit');
  }
  fmt.section('💾 COMMIT CHANGES TO POLYGON');

  try {
    let stepNum = 1;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: Get problem ID
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);

    remoteProgress('commit', `#${problemId}`, 'START');
    // step 4: Commit changes
    await stepCommitChanges(
      stepNum++,
      sdk,
      problemId,
      commitMessage,
      options.cautions === true
    );

    const local =
      cacheDirectory ??
      (/^\d+$/.test(problemIdOrPath)
        ? undefined
        : path.resolve(problemIdOrPath));
    if (local)
      await refreshPushCacheCheckpoint(
        local,
        credentials.apiKey,
        problemId,
        () => readPushCheckpoint(sdk, problemId)
      );
    remoteProgress('commit', `#${problemId}`, 'OK');

    // Final success message
    fmt.successBox('CHANGES COMMITTED SUCCESSFULLY!');
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    remoteProgress('commit', 'PROBLEM', 'FAILED', problemIdOrPath);
    fmt.errorBox('FAILED TO COMMIT CHANGES!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};

/**
 * Builds verified packages on Polygon for a problem or complete problemset.
 * Package types: standard, full, linux and windows. Files are not downloaded.
 *
 * @param {string} problemIdOrPath - Problem ID or path to directory with Config.json
 * @param {string} packageType - Package type: 'standard', 'full', 'linux', 'windows'
 * @returns {void} Resolves when package is downloaded
 *
 * @throws {Error} If credentials are not registered
 * @throws {Error} If problem not found on Polygon
 * @throws {Error} If package build fails
 *
 * @example
 * // From CLI: polyman remote-package ./my-problem standard
 * await remotePackageProblemAction('./my-problem', 'standard');
 * // Builds and downloads standard package
 *
 * @example
 * // Full package with all data
 * await remotePackageProblemAction('123456', 'full');
 */
export const remotePackageProblemAction = async (
  problemIdOrPath: string,
  packageType: string,
  options: { json?: boolean } = {}
): Promise<void> => {
  const manifest = /^\d+$/.test(problemIdOrPath)
    ? undefined
    : problemsetManifest(problemIdOrPath);
  if (!manifest)
    return remotePackageSingleProblemAction(
      problemIdOrPath,
      packageType,
      options
    );
  if (options.json) fmt.setOutput('stderr');
  let outcome: ProblemsetPackageReport;
  try {
    const plan = loadProblemsetRemote(manifest, 'package');
    stepValidatePackageType(1, packageType);
    const credentials = stepReadCredentials(2);
    outcome = await runProblemsetPackage(
      plan,
      packageType,
      (target, type) => {
        // Each job has its own request queue, so a slow problem cannot block others.
        const sdk = stepInitializeSDK(3, credentials);
        return stepBuildPackage(4, sdk, Number(target), type);
      },
      [credentials.apiKey, credentials.secret]
    );
  } catch (error) {
    outcome = {
      schemaVersion: 1,
      polymanVersion: readPolymanVersion(),
      ok: false,
      command: 'remote package',
      scope: 'problemset',
      path: path.dirname(manifest),
      name: path.basename(path.dirname(manifest)),
      packageType,
      exitCode: exitCodeFor(error),
      durationMs: 0,
      errors: [error instanceof Error ? error.message : String(error)],
      summary: { total: 0, succeeded: 0, failed: 0 },
      problems: [],
    };
    if (options.json)
      writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
    throw error;
  }
  if (options.json)
    writeAllSync(process.stdout.fd, JSON.stringify(outcome, null, 2) + '\n');
  else {
    fmt.section('PROBLEMSET PACKAGE SUMMARY');
    for (const result of outcome.problems)
      fmt.info(
        `${result.ok ? 'OK' : 'FAILED'} ${result.id}: ${result.name} (Polygon ${result.problemId})${result.packageId ? ` — Package ${result.packageId}` : ''}${result.error ? ` — ${result.error}` : ''}`
      );
    fmt.info(
      `${outcome.summary.succeeded}/${outcome.summary.total} problems succeeded`
    );
  }
  if (!outcome.ok)
    throw new PolymanError(
      `${outcome.summary.failed} problem(s) failed to package; see the problemset summary`,
      outcome.exitCode === 2
        ? 2
        : outcome.exitCode === 3
          ? 3
          : outcome.exitCode === 4
            ? 4
            : 1
    );
};

const remotePackageSingleProblemAction = async (
  problemIdOrPath: string,
  packageType: string,
  options: { json?: boolean } = {}
): Promise<void> => {
  if (options.json) {
    report.startRemote('remote package');
  }
  fmt.section('📦 BUILD PACKAGE');

  try {
    let stepNum = 1;

    // step 1: Read API credentials
    const credentials = stepReadCredentials(stepNum++);

    // step 2: Initialize SDK
    const sdk = stepInitializeSDK(stepNum++, credentials);

    // step 3: Get problem ID
    const problemId = stepGetProblemId(stepNum++, problemIdOrPath);

    // step 4: Validate package type
    stepValidatePackageType(stepNum++, packageType);

    remoteProgress('package', `#${problemId}`, 'START');

    // step 5: Build package and wait for completion
    const packageInfo = await stepBuildPackage(
      stepNum++,
      sdk,
      problemId,
      packageType
    );

    report.addAction({
      component: 'package',
      name: String(packageInfo.id),
      action: 'ready',
      ok: packageInfo.state === 'READY',
    });
    remoteProgress(
      'package',
      `#${problemId}`,
      packageInfo.state === 'READY' ? 'OK' : 'FAILED'
    );
    if (packageInfo.state !== 'READY')
      throw new PolymanError(`Package build failed: ${packageInfo.comment}`, 4);
    fmt.newLine();
    // Final success message

    fmt.successBox('PACKAGE BUILT SUCCESSFULLY!');
    fmt.info(
      `  ${fmt.infoIcon()} Package ID: ${fmt.highlight(packageInfo.id.toString())}`
    );
    fmt.info(`  ${fmt.infoIcon()} State: ${fmt.highlight(packageInfo.state)}`);
    if (packageInfo.comment) {
      fmt.info(`  ${fmt.infoIcon()} Message: ${packageInfo.comment}`);
    }
    // fmt.info(`  ${fmt.infoIcon()} You can download the package from Polygon`);
    fmt.newLine();
    report.finish(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fmt.errorBox('PACKAGE OPERATION FAILED!');
    report.fail(message);
    report.finish(false, exitCodeFor(error));
    throw error;
  }
};
