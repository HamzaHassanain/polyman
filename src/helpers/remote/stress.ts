/**
 * Helpers for `polyman remote stress`: option parsing, waiting for runs and
 * one-line summaries. The Polygon calls themselves live in `PolygonSDK`.
 */
import { PolymanError } from '../../errors';
import type { PolygonSDK } from '../../polygon';
import type { SaveStressOptions, Stress } from '../../types';

export interface StressFlags {
  index?: string;
  pattern?: string;
  solutions?: string;
  timeLimit?: string;
  memoryLimit?: string;
  totalTime?: string;
  testset?: string;
  group?: string;
  description?: string;
  ignoreValidators?: boolean;
}

const TOTAL_TIMES = [5000, 15000, 30000, 60000, 90000, 120000] as const;

function usage(message: string): never {
  throw new PolymanError(message, 2);
}

function int(name: string, value: string): number {
  if (!/^\d+$/.test(value)) usage(`${name} must be a whole number`);
  return Number(value);
}

/** "1,3" -> [1, 3]. Range and duplicate checks are left to the SDK. */
export function parseIndices(value: string): number[] {
  return value.split(',').map(part => int('stress index', part.trim()));
}

/** Turns `--pattern/--solutions/...` into `saveStress` options. */
export function saveOptions(flags: StressFlags): SaveStressOptions {
  const out: SaveStressOptions = {};
  if (flags.index !== undefined) out.stressIndex = int('--index', flags.index);
  else if (!flags.pattern || !flags.solutions)
    usage('Creating a stress needs --pattern and --solutions');
  if (flags.pattern !== undefined) out.scriptPattern = flags.pattern;
  if (flags.solutions !== undefined)
    out.solutionNames = flags.solutions.split(',').map(s => s.trim());
  if (flags.timeLimit !== undefined)
    out.timeLimit = int('--time-limit', flags.timeLimit);
  if (flags.memoryLimit !== undefined)
    out.memoryLimit = int('--memory-limit', flags.memoryLimit);
  if (flags.totalTime !== undefined) {
    const total = int('--total-time', flags.totalTime);
    const allowed = TOTAL_TIMES.find(t => t === total);
    if (allowed === undefined)
      usage(`--total-time must be one of ${TOTAL_TIMES.join(', ')} (ms)`);
    out.totalTimeLimit = allowed;
  }
  if (flags.testset !== undefined) out.testset = flags.testset;
  if (flags.group !== undefined) out.group = flags.group;
  if (flags.description !== undefined) out.description = flags.description;
  if (flags.ignoreValidators) out.ignoreValidators = true;
  return out;
}

/** One line per stress. A countertest, not the verdict, means a failing test was found. */
export function stressLine(stress: Stress): string {
  const run = stress.run;
  let state = 'not run';
  if (run) {
    if (run.status !== 'FINISHED') state = run.status;
    // FAILED/CRASHED runs can still carry the test they failed on; the
    // failure comes first so a broken generator is not read as a bad solution.
    else if (run.verdict === 'FAILED' || run.verdict === 'CRASHED')
      state = `${run.verdict}${run.comment ? `: ${run.comment}` : ''}${run.countertest ? ` (test: ${run.countertest.scriptLine})` : ''}`;
    else if (run.countertest) state = 'COUNTERTEST FOUND';
    else if (run.verdict === 'OK')
      state = 'nothing found (does not prove correctness)';
    else
      state = `${run.verdict ?? 'FINISHED'}${run.comment ? `: ${run.comment}` : ''}`;
  }
  return `#${stress.index} ${stress.scriptPattern} [${stress.solutionNames.join(', ')}] — ${state}`;
}

/**
 * Polls `problem.stresses` until none of `indices` is PENDING or RUNNING.
 * Returns the last stresses read, and `timedOut` when the limit was hit.
 */
export async function waitForStresses(
  sdk: PolygonSDK,
  problemId: number,
  indices: number[],
  { intervalMs = 3000, timeoutMs = 10 * 60_000 } = {}
): Promise<{ stresses: Stress[]; timedOut: boolean }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const all = await sdk.getStresses(problemId);
    const stresses = all.filter(s => indices.includes(s.index));
    const busy = stresses.some(
      s => s.run?.status === 'PENDING' || s.run?.status === 'RUNNING'
    );
    if (!busy) return { stresses, timedOut: false };
    if (Date.now() >= deadline) return { stresses, timedOut: true };
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
}
