import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../types';
import type {
  LocalSolution,
  LocalTestset,
  SolutionTag,
  TestResult,
} from '../types';
import { executor } from '../executor';
import type { ExecutionResult } from '../executor';
import { fmt } from '../formatter';
import { report } from '../report';
import { getCompiledCommandToRun, getTestFiles, testFileIndex } from './utils';
import { quoteShellArgument } from './shell';
import { solutionTimeLimit } from './solution';
import { getTestIndicesForGroup, getResolvedTests } from './testset';
import { taskType, validateTaskConfig } from './task-config';
import { compileTaskSolution } from './task-compile';
import { readSubmittedOutput, OutputArchiveError } from './task-output';
import { ensureCheckerExists } from './checker';
import { JudgeError, judgeVerdict } from './task-judge';
import type { JudgeVerdict } from './task-judge';

const noCallback = () => {};
const failure = (
  verdict: TestResult['verdict'],
  message: string
): JudgeVerdict => ({ verdict, score: 0, message });

function executionFailure(result: ExecutionResult): JudgeVerdict | undefined {
  if (result.timedOut) return failure('TLE', 'Time limit exceeded');
  if (result.memoryExceeded) return failure('MLE', 'Memory limit exceeded');
  if (!result.success)
    return failure(
      'RTE',
      result.stderr || `Runtime error (exit ${result.exitCode})`
    );
  return undefined;
}

function requireFile(file: string, label: string): string {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    throw new JudgeError(`Missing ${label}: ${file}`);
  return file;
}

async function runTaskProgram(
  config: ConfigFile,
  solution: LocalSolution,
  input: string,
  output: string,
  work: string
): Promise<JudgeVerdict | undefined> {
  const command = getCompiledCommandToRun(solution);
  const deadline = Date.now() + solutionTimeLimit(config, solution).timeLimit;
  let stdin = input;
  const phases =
    taskType(config) === 'communication'
      ? config.communication!.phases
      : [{ args: [] }];
  for (const [i, phase] of phases.entries()) {
    const phaseDir = path.join(work, `phase-${i}`);
    fs.mkdirSync(phaseDir);
    const stdout =
      i === phases.length - 1 ? output : path.join(work, `message-${i}`);
    const commandLine = [command, ...phase.args.map(quoteShellArgument)].join(
      ' '
    );
    const result = await executor.executeWithRedirect(
      commandLine,
      {
        timeout: Math.max(1, deadline - Date.now()),
        memoryLimitMB: config.memoryLimit,
        silent: true,
        onError: noCallback,
        onTimeout: noCallback,
        onMemoryExceeded: noCallback,
        cwd: phaseDir,
      },
      stdin,
      stdout
    );
    const failed = executionFailure(result);
    if (failed) return failed;
    stdin = stdout;
  }
  return undefined;
}

/** Judge one generated test; expected contestant failures are values, judge failures throw. */
export async function judgeTaskTest(
  config: ConfigFile,
  solution: LocalSolution,
  testset: LocalTestset,
  index: number
): Promise<TestResult> {
  const started = Date.now();
  const mode = taskType(config);
  const input = requireFile(
    path.resolve('testsets', testset.name, `test${index}.txt`),
    'test input'
  );
  const manual = testset.manualTests?.find(t => t.index === index);
  const group = getResolvedTests(testset, config.generators ?? []).find(
    t => t.index === index
  )?.group;
  const output = path.resolve(
    'solutions-outputs',
    solution.name,
    testset.name,
    `output_test${index}.txt`
  );
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (mode === 'output-only') fs.rmSync(output, { force: true });

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-task-'));
  try {
    let answer: string;
    if (manual?.output)
      answer = requireFile(path.resolve(manual.output), 'jury answer');
    else if (
      config.checker?.needsAnswer === false ||
      ((mode === 'interactive' || mode === 'communication') &&
        config.interactor)
    ) {
      answer = path.join(work, 'empty-answer');
      fs.writeFileSync(answer, '');
    } else {
      if (mode === 'output-only')
        throw new JudgeError(
          'Output-only tasks require explicit jury answers or checker.needsAnswer=false'
        );
      const main = config.solutions.find(s => s.tag === 'MA');
      if (!main)
        throw new JudgeError(
          'A jury answer (manualTests[].output) or MA solution is required; set checker.needsAnswer=false only for a self-contained checker.'
        );
      answer = requireFile(
        path.resolve(
          'solutions-outputs',
          main.name,
          testset.name,
          `output_test${index}.txt`
        ),
        'jury answer'
      );
    }
    if (path.resolve(answer) === output) {
      const copy = path.join(work, 'jury-answer');
      fs.copyFileSync(answer, copy);
      answer = copy;
    }
    fs.rmSync(output, { force: true });
    const limit = solutionTimeLimit(config, solution).timeLimit;
    const options = () => ({
      timeout: limit,
      memoryLimitMB: config.memoryLimit,
      silent: true,
      onError: noCallback,
      onTimeout: noCallback,
      onMemoryExceeded: noCallback,
    });
    const finish = (result: JudgeVerdict): TestResult => ({
      testset: testset.name,
      ...(group !== undefined ? { group } : {}),
      index,
      timeMs: Date.now() - started,
      ...result,
      maxScore: 1,
    });
    if (mode === 'output-only') {
      const basename = manual
        ? path.basename(manual.input, path.extname(manual.input))
        : String(index);
      try {
        const submitted = readSubmittedOutput(
          path.resolve(solution.source),
          `${basename}.out`
        );
        if (!submitted)
          return finish(failure('WA', `Missing output file: ${basename}.out`));
        fs.writeFileSync(output, submitted);
      } catch (error) {
        if (error instanceof OutputArchiveError)
          return finish(failure('WA', error.message));
        throw error;
      }
    } else if (
      (mode === 'interactive' || mode === 'communication') &&
      config.interactor
    ) {
      const transcript = path.join(work, 'transcript');
      const judge = [
        getCompiledCommandToRun(config.interactor),
        input,
        transcript,
        answer,
      ]
        .map((a, i) => (i ? quoteShellArgument(a) : a))
        .join(' ');
      const student = getCompiledCommandToRun(solution);
      fs.mkdirSync(path.join(work, 'interaction'));
      const result = await executor.executeInteractive(student, judge, {
        ...options(),
        cwd: path.join(work, 'interaction'),
        judgeAccepted: result => {
          try {
            return judgeVerdict(result).score > 0;
          } catch {
            return false;
          }
        },
      });
      if (fs.existsSync(transcript)) fs.copyFileSync(transcript, output);
      else fs.writeFileSync(output, result.solution.stdout);
      // Check genuine judge failures before classifying the contestant. Ignore
      // only the SIGKILL this runner itself sent to a still-running peer.
      const judged =
        !result.timedOut && !result.judge.terminatedByPeer
          ? judgeVerdict(result.judge)
          : undefined;
      if (result.stoppedBy === 'judge' && judged) return finish(judged);
      if (result.timedOut && result.solution.success)
        throw new JudgeError(
          'Interactor timed out after the contestant exited'
        );
      if (result.timedOut)
        return finish(failure('TLE', 'Interaction timed out'));
      const crashed = executionFailure(result.solution);
      if (crashed) return finish(crashed);
      return finish(judged ?? judgeVerdict(result.judge));
    } else {
      const failed = await runTaskProgram(
        config,
        solution,
        input,
        output,
        work
      );
      if (failed) return finish(failed);
    }
    ensureCheckerExists(config.checker);
    const checkerCommand = [
      getCompiledCommandToRun(config.checker),
      input,
      output,
      answer,
    ]
      .map((a, i) => (i ? quoteShellArgument(a) : a))
      .join(' ');
    const checked = await executor.execute(checkerCommand, {
      timeout: 10000,
      memoryLimitMB: 1024,
      silent: true,
      onError: noCallback,
      onTimeout: noCallback,
      onMemoryExceeded: noCallback,
    });
    return finish(judgeVerdict(checked));
  } finally {
    fs.rmSync(work, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

/** Correct-but-suboptimal OK submissions may earn partial points; MA must earn full marks. */
export function matchesTaskTag(tag: SolutionTag, tests: TestResult[]): boolean {
  if (!tests.length) return false;
  const failures = tests.filter(t => t.verdict !== 'OK');
  const has = (verdict: TestResult['verdict']) =>
    failures.some(t => t.verdict === verdict);
  switch (tag) {
    case 'MA':
      return failures.length === 0;
    case 'OK':
      return failures.every(t => t.verdict === 'PARTIAL');
    case 'WA':
      return (
        failures.every(
          t =>
            t.verdict === 'WA' || t.verdict === 'PE' || t.verdict === 'PARTIAL'
        ) &&
        (has('WA') || has('PE'))
      );
    case 'PE':
      return failures.every(t => t.verdict === 'PE') && has('PE');
    case 'TL':
      return failures.every(t => t.verdict === 'TLE') && has('TLE');
    case 'TO':
      return failures.every(t => t.verdict === 'TLE');
    case 'ML':
      return failures.every(t => t.verdict === 'MLE') && has('MLE');
    case 'RE':
      return failures.every(t => t.verdict === 'RTE') && has('RTE');
    case 'RJ':
      return failures.length > 0;
  }
}

export function scoreTaskResults(
  config: ConfigFile,
  results: TestResult[]
): { score: number; maxScore: number } {
  let score = 0;
  let maxScore = 0;
  for (const testset of config.testsets ?? []) {
    const tests = results.filter(t => t.testset === testset.name);
    const groups = testset.groups ?? [];
    const groupFractions = new Map<string, number>();
    for (const group of groups) {
      const members = tests.filter(t => t.group === group.name);
      if (!members.length) continue;
      const fraction = Math.min(
        ...members.map(t => t.score ?? (t.verdict === 'OK' ? 1 : 0))
      );
      groupFractions.set(
        group.name,
        group.scoring === 'minimum' ? fraction : Number(fraction === 1)
      );
    }
    const resolved = new Map<string, number>();
    const resolve = (name: string, visiting = new Set<string>()): number => {
      if (visiting.has(name))
        throw new JudgeError(`Cyclic scoring dependency: ${name}`);
      if (resolved.has(name)) return resolved.get(name)!;
      const group = groups.find(g => g.name === name);
      if (!group) throw new JudgeError(`Unknown scoring dependency: ${name}`);
      visiting.add(name);
      const dependenciesMet = (group.dependencies ?? []).every(
        d => resolve(d, visiting) === 1
      );
      visiting.delete(name);
      const fraction = dependenciesMet ? (groupFractions.get(name) ?? 0) : 0;
      resolved.set(name, fraction);
      return fraction;
    };
    for (const group of groups.filter(g => g.points !== undefined)) {
      if (!tests.some(t => t.group === group.name)) continue;
      maxScore += group.points!;
      score += group.points! * resolve(group.name);
    }
    for (const test of tests) {
      if (groups.some(g => g.name === test.group && g.points !== undefined))
        continue;
      const points =
        testset.manualTests?.find(t => t.index === test.index)?.points ?? 1;
      maxScore += points;
      score += points * (test.score ?? Number(test.verdict === 'OK'));
    }
  }
  return { score, maxScore };
}

export interface TaskSelection {
  modifierKind?: 'group';
  target?: string;
  modifier?: string;
}

/** Executes and judges every selected test. Judge failures escape the expected-tag loop. */
export async function runTaskSolutions(
  config: ConfigFile,
  solutions: LocalSolution[],
  selection: TaskSelection = {},
  checkTags = false
): Promise<void> {
  validateTaskConfig(config);
  if (!config.testsets?.length) throw new Error('No testsets configured');
  const selected =
    selection.target && selection.target !== 'all'
      ? config.testsets.filter(t => t.name === selection.target)
      : config.testsets;
  if (!selected.length) throw new Error(`Unknown testset: ${selection.target}`);
  const selectedTests = selected.map(testset => {
    const declared = getResolvedTests(testset, config.generators ?? []);
    let indices = declared.length
      ? declared.map(t => t.index)
      : getTestFiles(path.resolve('testsets', testset.name))
          .map(testFileIndex)
          .filter((i): i is number => i !== null);
    if (selection.modifier) {
      const wanted =
        selection.modifierKind !== 'group' && /^\d+$/.test(selection.modifier)
          ? [Number(selection.modifier)]
          : getTestIndicesForGroup(testset, selection.modifier);
      indices = indices.filter(i => wanted.includes(i));
    }
    if (!indices.length)
      throw new Error(`No selected tests in ${testset.name}`);
    return { testset, indices };
  });
  if (
    taskType(config) !== 'output-only' &&
    !config.interactor &&
    config.checker?.needsAnswer !== false &&
    selectedTests.some(({ testset, indices }) =>
      indices.some(
        index => !testset.manualTests?.find(t => t.index === index)?.output
      )
    )
  ) {
    const main = config.solutions.find(s => s.tag === 'MA');
    if (!main)
      throw new JudgeError('Jury answers or an MA solution are required');
    await compileTaskSolution(config, main);
    for (const { testset, indices } of selectedTests) {
      for (const index of indices) {
        if (testset.manualTests?.find(t => t.index === index)?.output) continue;
        const output = path.resolve(
          'solutions-outputs',
          main.name,
          testset.name,
          `output_test${index}.txt`
        );
        fs.mkdirSync(path.dirname(output), { recursive: true });
        const work = fs.mkdtempSync(
          path.join(os.tmpdir(), 'polyman-reference-')
        );
        try {
          const failure = await runTaskProgram(
            config,
            main,
            requireFile(
              path.resolve('testsets', testset.name, `test${index}.txt`),
              'test input'
            ),
            output,
            work
          );
          if (failure)
            throw new JudgeError(
              `MA reference execution failed: ${failure.message}`
            );
        } finally {
          fs.rmSync(work, { recursive: true, force: true });
        }
      }
    }
  }
  let failed = false;
  for (const solution of solutions) {
    report.beginStep('compile-solutions');
    await compileTaskSolution(config, solution);
    const results: TestResult[] = [];
    report.beginStep('judge-tests');
    for (const { testset, indices } of selectedTests) {
      for (const index of indices) {
        const result = await judgeTaskTest(config, solution, testset, index);
        results.push(result);
        report.recordTest(solution, result);
        fmt.info(
          `  ${solution.name} ${testset.name}/${index}: ${result.verdict}${result.verdict === 'PARTIAL' ? ` (${result.score})` : ''}`
        );
      }
    }
    const score = scoreTaskResults(config, results);
    report.setSolutionScore(solution, score.score, score.maxScore);
    fmt.info(
      `  ${solution.name}: ${score.score.toFixed(6).replace(/\.?0+$/, '')}/${score.maxScore} points`
    );
    const matches = checkTags
      ? matchesTaskTag(solution.tag, results)
      : results.every(t => t.verdict === 'OK' || t.verdict === 'PARTIAL');
    report.setSolutionOutcome(
      solution,
      matches,
      matches
        ? 'Behaves as expected'
        : 'Observed verdicts do not match expected behavior'
    );
    if (!matches) failed = true;
  }
  if (failed)
    throw new Error(
      checkTags
        ? 'Some solutions did not behave as expected'
        : 'Some submissions were rejected'
    );
}
