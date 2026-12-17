import type ConfigFile from '../types';
import type { TaskType } from '../types';
import { PolymanError } from '../errors';

export const TASK_TYPES: readonly TaskType[] = [
  'standard',
  'function',
  'interactive',
  'communication',
  'output-only',
];

export function taskType(
  config: Pick<ConfigFile, 'taskType' | 'interactive' | 'grader' | 'interactor'>
): TaskType {
  // A bare `interactive: true` is the legacy Polygon flag (what pull writes):
  // only a grader/interactor makes it the local interactive task type.
  return (
    config.taskType ??
    (config.interactive && (config.grader || config.interactor)
      ? 'interactive'
      : 'standard')
  );
}

function invalid(message: string): never {
  throw new PolymanError(`Invalid task configuration: ${message}`, 2);
}

function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every(s => typeof s === 'string' && s.length > 0 && !s.includes('\0'))
  );
}

export function validateTaskConfig(config: ConfigFile): void {
  const mode = taskType(config);
  if (!TASK_TYPES.includes(mode)) invalid(`unknown taskType ${String(mode)}`);
  if (mode !== 'standard') {
    if (
      !Number.isFinite(config.timeLimit) ||
      config.timeLimit < 1 ||
      config.timeLimit > 2147483647
    )
      invalid('timeLimit must be between 1 and 2147483647 ms');
    if (!Number.isFinite(config.memoryLimit) || config.memoryLimit < 1)
      invalid('memoryLimit must be positive');
    const validName = (name: string) =>
      typeof name === 'string' &&
      name.length > 0 &&
      !/[\\/\0]/.test(name) &&
      name !== '.' &&
      name !== '..';
    for (const solution of config.solutions ?? [])
      if (!validName(solution.name))
        invalid('solution name must be a plain name');
    for (const testset of config.testsets ?? []) {
      if (!validName(testset.name))
        invalid('testset name must be a plain name');
      for (const test of testset.manualTests ?? [])
        if (
          test.points !== undefined &&
          (!Number.isFinite(test.points) || test.points < 0)
        )
          invalid('test points must be nonnegative');
      const groups = testset.groups ?? [];
      if (new Set(groups.map(g => g.name)).size !== groups.length)
        invalid('duplicate scoring group names');
      const complete = new Set<string>();
      const visit = (name: string, pending = new Set<string>()) => {
        if (complete.has(name)) return;
        if (pending.has(name)) invalid(`cyclic scoring dependency: ${name}`);
        const group = groups.find(g => g.name === name);
        if (!group) invalid(`unknown scoring dependency: ${name}`);
        pending.add(name);
        for (const dep of group.dependencies ?? []) visit(dep, pending);
        pending.delete(name);
        complete.add(name);
      };
      for (const group of groups) {
        if (group.scoring !== undefined && group.points === undefined)
          invalid('scoring policy requires group points');
        visit(group.name);
      }
    }
  }
  if (config.taskType && config.interactive && mode !== 'interactive')
    invalid('interactive flag conflicts with taskType');
  if (config.grader !== undefined) {
    if (
      !config.grader ||
      !strings(config.grader.sources) ||
      !config.grader.sources.length
    )
      invalid('grader.sources must be a nonempty array of C++ source paths');
    if (
      config.grader.includeDirectories !== undefined &&
      !strings(config.grader.includeDirectories)
    )
      invalid('grader.includeDirectories must be an array of directory paths');
  }
  if (
    (mode === 'function' || (mode === 'communication' && !config.interactor)) &&
    !config.grader
  )
    invalid(`${mode} requires a grader`);
  if (
    config.interactor &&
    (typeof config.interactor.source !== 'string' || !config.interactor.source)
  )
    invalid('interactor.source is required');
  if (mode === 'interactive') {
    if (!config.grader && !config.interactor)
      invalid('interactive requires a grader or interactor');
    if (
      config.interactor &&
      (typeof config.interactor.source !== 'string' ||
        !config.interactor.source)
    )
      invalid('interactor.source is required');
    if (config.inputFile !== 'stdin' || config.outputFile !== 'stdout')
      invalid('interactive tasks require stdin/stdout');
  } else if (config.interactor !== undefined && mode !== 'communication')
    invalid('interactor requires interactive or communication taskType');
  if (mode === 'standard' || mode === 'output-only') {
    if (config.grader) invalid(`${mode} cannot have a grader`);
  }
  if (
    mode !== 'standard' &&
    mode !== 'output-only' &&
    (config.inputFile !== 'stdin' || config.outputFile !== 'stdout')
  )
    invalid(
      'function, interactive and communication graders require stdin/stdout'
    );
  if (mode === 'communication' && !config.interactor) {
    const phases = config.communication?.phases;
    if (!Array.isArray(phases) || phases.length < 2)
      invalid('communication requires at least two phases');
    if (
      phases.some(
        p =>
          !p ||
          !Array.isArray(p.args) ||
          !p.args.every(a => typeof a === 'string' && !a.includes('\0'))
      )
    )
      invalid('communication phase args must be string arrays');
  } else if (config.communication !== undefined)
    invalid(
      'communication phases require communication taskType without an interactor'
    );
  for (const testset of config.testsets ?? []) {
    for (const group of testset.groups ?? []) {
      if (
        group.points !== undefined &&
        (!Number.isFinite(group.points) || group.points < 0)
      )
        invalid(`group ${group.name} points must be nonnegative`);
      if (
        group.scoring !== undefined &&
        !['minimum', 'all-or-nothing'].includes(group.scoring)
      )
        invalid(`group ${group.name} has unknown scoring policy`);
    }
  }
}

/** Validate the modes Polygon can represent before any remote mutation. */
export function assertRemoteTaskSupported(config: ConfigFile): void {
  if (taskType(config) === 'standard') return;
  validateTaskConfig(config);
  if (taskType(config) === 'interactive' && !config.interactor)
    throw new PolymanError(
      'Polygon export requires an external interactor for interactive tasks',
      2
    );
  if (
    taskType(config) === 'communication' &&
    (config.interactor || config.communication?.phases.length !== 2)
  )
    throw new PolymanError(
      'Polygon export supports exactly two communication phases with a grader',
      2
    );
}
