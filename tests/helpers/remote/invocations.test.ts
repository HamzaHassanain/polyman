import { describe, expect, it } from 'vitest';
import {
  invocationLine,
  invocationSummary,
} from '../../../src/helpers/remote/invocations';
import type { InvocationDetails } from '../../../src/types';

const details = (
  status: 'FINISHED' | 'RUNNING',
  runs: InvocationDetails['runs']
): InvocationDetails => ({
  invocation: {
    id: 5,
    description: 'verify',
    testset: 'tests',
    status,
    creationTimeSeconds: 0,
    packageId: 9,
    violateTag: true,
    solutions: ['main.cpp', 'wa.cpp'],
    tests: [1, 2],
  },
  solutionTags: [{ name: 'wa.cpp', tag: 'WA' }],
  runs,
});

const run = (
  id: number,
  solution: string | undefined,
  test: number,
  verdict: InvocationDetails['runs'][number]['verdict'],
  violateTag = false
) => ({ id, ...(solution && { solution }), test, verdict, violateTag });

describe('invocation summaries', () => {
  it('describes an invocation and its source', () => {
    const line = invocationLine(details('FINISHED', []).invocation);
    expect(line).toContain(
      '#5 FINISHED tests (package 9, 2 solutions x 2 tests'
    );
    expect(line).toContain('VIOLATES TAG');
    expect(line).toContain('verify');
  });

  it('counts verdicts per solution and lists tag violations', () => {
    const lines = invocationSummary(
      details('FINISHED', [
        run(1, 'main.cpp', 1, 'OK'),
        run(2, 'main.cpp', 2, 'OK'),
        run(3, 'wa.cpp', 1, 'OK', true),
        run(4, 'wa.cpp', 2, 'OK', true),
      ])
    );
    expect(lines).toEqual([
      'main.cpp: OK:2',
      'wa.cpp [WA]: OK:2 — violates tag on test(s) 1, 2',
    ]);
  });

  it('says so when results are incomplete or a source is gone', () => {
    const lines = invocationSummary(
      details('RUNNING', [run(1, undefined, 1, 'TS')])
    );
    expect(lines[0]).toBe('(source removed): TS:1');
    expect(lines.at(-1)).toMatch(/Incomplete: RUNNING, 1\/4 runs/);
    expect(
      invocationSummary(details('FINISHED', [run(1, 'main.cpp', 1, 'OK')])).at(
        -1
      )
    ).toMatch(/Incomplete: FINISHED, 1\/4/);
  });
});
