import { describe, expect, it } from 'vitest';
import type ConfigFile from '../../src/types';
import {
  taskType,
  validateTaskConfig,
  assertRemoteTaskSupported,
} from '../../src/helpers/task-config';

const config = (patch: Partial<ConfigFile> = {}): ConfigFile => ({
  name: 'task',
  timeLimit: 1000,
  memoryLimit: 256,
  inputFile: 'stdin',
  outputFile: 'stdout',
  interactive: false,
  statements: {},
  solutions: [],
  checker: { name: 'n', source: 'ncmp.cpp', isStandard: true },
  validator: { name: 'v', source: '' },
  ...patch,
});

describe('task configuration', () => {
  it('preserves batch defaults and honors the legacy interactive flag', () => {
    expect(taskType(config())).toBe('standard');
    // A bare Polygon `interactive: true` (what pull writes) stays standard.
    expect(taskType(config({ interactive: true }))).toBe('standard');
    expect(() =>
      validateTaskConfig(config({ interactive: true }))
    ).not.toThrow();
    expect(
      taskType(
        config({ interactive: true, interactor: { source: 'i.cpp' } as never })
      )
    ).toBe('interactive');
  });
  it('rejects unknown and contradictory modes before execution', () => {
    expect(() =>
      validateTaskConfig(config({ taskType: 'mystery' as never }))
    ).toThrow(/taskType/);
    expect(() =>
      validateTaskConfig(config({ taskType: 'output-only', interactive: true }))
    ).toThrow(/interactive/);
    expect(() => validateTaskConfig(config({ taskType: 'function' }))).toThrow(
      /grader/
    );
    expect(() =>
      validateTaskConfig(config({ taskType: 'interactive' }))
    ).toThrow(/interactor|grader/);
    expect(() =>
      validateTaskConfig(
        config({
          taskType: 'communication',
          grader: { sources: ['grader.cpp'] },
          communication: { phases: [{ args: ['1'] }] },
        })
      )
    ).toThrow(/two|2/);
    expect(() =>
      validateTaskConfig(
        config({
          taskType: 'interactive',
          grader: { sources: ['g.cpp'] },
          interactor: { name: 'i', source: 'i.cpp' },
        })
      )
    ).not.toThrow();
  });
  it('accepts explicit graders and phase argument vectors', () => {
    expect(() =>
      validateTaskConfig(
        config({
          taskType: 'communication',
          grader: { sources: ['g.cpp'], includeDirectories: ['grader'] },
          communication: { phases: [{ args: ['1'] }, { args: ['2'] }] },
        })
      )
    ).not.toThrow();
  });
  it('accepts exportable modes and rejects unsupported communication shapes', () => {
    expect(() =>
      assertRemoteTaskSupported(config({ taskType: 'output-only' }))
    ).not.toThrow();
    expect(() =>
      assertRemoteTaskSupported(
        config({ taskType: 'function', grader: { sources: ['g.cpp'] } })
      )
    ).not.toThrow();
    expect(() =>
      assertRemoteTaskSupported(
        config({
          interactive: true,
          interactor: { name: 'i', source: 'i.cpp' },
        })
      )
    ).not.toThrow();
    expect(() =>
      assertRemoteTaskSupported(
        config({
          taskType: 'communication',
          grader: { sources: ['g.cpp'] },
          communication: { phases: [{ args: [] }, { args: [] }, { args: [] }] },
        })
      )
    ).toThrow(/two/);
    expect(() => assertRemoteTaskSupported(config())).not.toThrow();
  });
  it('accepts minimum fractional groups for native Polygon grouped scoring', () => {
    expect(() =>
      assertRemoteTaskSupported(
        config({
          taskType: 'output-only',
          testsets: [
            {
              name: 'tests',
              groups: [{ name: 'score', points: 100, scoring: 'minimum' }],
            },
          ],
        })
      )
    ).not.toThrow();
  });
});

it('rejects invalid new-mode limits, points, paths and scoring dependencies before processes start', () => {
  const valid = config({
    taskType: 'output-only',
    testsets: [
      {
        name: 'tests',
        groups: [{ name: 'a', points: 100, scoring: 'minimum' }],
      },
    ],
  });
  for (const patch of [
    { timeLimit: 0 },
    { timeLimit: 2147483648 },
    { memoryLimit: -1 },
    {
      solutions: [{ name: '../escape', source: 'answers', tag: 'OK' as const }],
    },
    { testsets: [{ name: '../escape' }] },
    {
      testsets: [
        {
          name: 'tests',
          manualTests: [{ index: 1, input: '01.in', points: -1 }],
        },
      ],
    },
    {
      testsets: [
        {
          name: 'tests',
          groups: [{ name: 'a', points: 100, dependencies: ['a'] }],
        },
      ],
    },
    {
      testsets: [
        {
          name: 'tests',
          groups: [{ name: 'a', points: 100, dependencies: ['missing'] }],
        },
      ],
    },
  ])
    expect(() => validateTaskConfig({ ...valid, ...patch })).toThrow();
});
