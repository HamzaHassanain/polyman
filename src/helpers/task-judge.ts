import type { ExecutionResult } from '../executor';
import type { TestVerdict } from '../types';

export class JudgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JudgeError';
  }
}

export interface JudgeVerdict {
  verdict: TestVerdict;
  score: number;
  message: string;
}

/** testlib quitp scores must be normalized fractions in [0, 1]. */
export function judgeVerdict(result: ExecutionResult): JudgeVerdict {
  if (result.timedOut || result.memoryExceeded)
    throw new JudgeError(`Judge exceeded resource limits: ${result.stderr}`);
  const message = result.stderr.trim();
  if (result.exitCode === 0 && result.success)
    return { verdict: 'OK', score: 1, message };
  if (result.exitCode === 1) return { verdict: 'WA', score: 0, message };
  if ([2, 4, 8].includes(result.exitCode))
    return { verdict: 'PE', score: 0, message };
  if (result.exitCode === 7) {
    const match = /^points\s+([0-9.eE+-]+)(?:\s|$)/.exec(message);
    const score = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(score) || score < 0 || score > 1)
      throw new JudgeError(
        `Invalid judge points score (expected fraction 0..1): ${message}`
      );
    return {
      verdict: score === 1 ? 'OK' : score === 0 ? 'WA' : 'PARTIAL',
      score,
      message,
    };
  }
  throw new JudgeError(`Judge failed (exit ${result.exitCode}): ${message}`);
}
