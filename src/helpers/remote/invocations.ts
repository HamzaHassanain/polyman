/** Summaries for `polyman remote invocations`. */
import type { Invocation, InvocationDetails } from '../../types';

export function invocationLine(i: Invocation): string {
  const when = new Date(i.creationTimeSeconds * 1000).toISOString();
  const source =
    i.packageId !== undefined ? `package ${i.packageId}` : 'manual';
  const flag = i.violateTag ? ' VIOLATES TAG' : '';
  return `#${i.id} ${i.status} ${i.testset} (${source}, ${i.solutions.length} solutions x ${i.tests.length} tests, ${when})${flag}${i.description ? ` — ${i.description}` : ''}`;
}

/**
 * One line per solution: verdict counts, plus the tests where a run violates
 * the solution's tag. The summary says so when results are incomplete.
 */
export function invocationSummary(d: InvocationDetails): string[] {
  const per = new Map<
    string,
    { counts: Map<string, number>; violations: number[] }
  >();
  for (const run of d.runs) {
    const name = run.solution ?? '(source removed)';
    const entry = per.get(name) ?? {
      counts: new Map<string, number>(),
      violations: [] as number[],
    };
    entry.counts.set(run.verdict, (entry.counts.get(run.verdict) ?? 0) + 1);
    if (run.violateTag) entry.violations.push(run.test);
    per.set(name, entry);
  }
  const lines = [...per].map(([name, e]) => {
    const tag = d.solutionTags?.find(t => t.name === name)?.tag;
    const counts = [...e.counts].map(([v, n]) => `${v}:${n}`).join(' ');
    const bad = e.violations.length
      ? ` — violates tag on test(s) ${e.violations.join(', ')}`
      : '';
    return `${name}${tag ? ` [${tag}]` : ''}: ${counts}${bad}`;
  });
  const expected = d.invocation.solutions.length * d.invocation.tests.length;
  if (d.invocation.status !== 'FINISHED' || d.runs.length < expected)
    lines.push(
      `Incomplete: ${d.invocation.status}, ${d.runs.length}/${expected} runs stored; read again later`
    );
  return lines;
}
