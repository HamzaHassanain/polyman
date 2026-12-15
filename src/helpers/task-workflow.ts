import type ConfigFile from '../types';
import { report } from '../report';
import { validateTaskConfig } from './task-config';
import { compileGeneratorsForTestsets } from './generator';
import { generateAllTestsets } from './testset';
import { compileChecker, testCheckerItself } from './checker';
import {
  compileValidator,
  testValidatorItself,
  validateAllTestsets,
} from './validator';
import {
  compileCPP,
  cppStandardFromSourceType,
  resolveCppStandard,
} from './utils';

/** Prepares judge tools; full verification also regenerates and validates inputs. */
export async function prepareTaskJudging(
  config: ConfigFile,
  generate = false
): Promise<void> {
  validateTaskConfig(config);
  if (!config.testsets?.length) throw new Error('No testsets configured');
  if (generate) {
    report.beginStep('generate-tests');
    await compileGeneratorsForTestsets(
      config.testsets,
      config.generators ?? []
    );
    await generateAllTestsets(config.testsets, config.generators ?? []);
    if (config.validator?.source) {
      report.beginStep('validate-tests');
      await compileValidator(config.validator);
      if (config.validator.testsFilePath) await testValidatorItself();
      await validateAllTestsets(config.validator, config.testsets);
    }
  }
  if (config.interactor) {
    report.beginStep('compile-interactor');
    await compileCPP(config.interactor.source, {
      cppStandard: resolveCppStandard(
        cppStandardFromSourceType(config.interactor.sourceType)
      ),
    });
  } else {
    if (!config.checker?.source)
      throw new Error('A checker is required for this task mode');
    report.beginStep('compile-checker');
    await compileChecker(config.checker);
    if (generate && config.checker.testsFilePath) await testCheckerItself();
  }
}
