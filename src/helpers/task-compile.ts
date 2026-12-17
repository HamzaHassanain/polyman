import path from 'path';
import fs from 'fs';
import type ConfigFile from '../types';
import type { LocalSolution } from '../types';
import { executor } from '../executor';
import { compileSolution } from './solution';
import {
  COMPILE_TIMEOUT,
  cppStandardFromSourceType,
  isCppSource,
  readCompilerConfig,
  resolveCppCompiler,
  resolveCppFlags,
  resolveCppStandard,
  stripCppExtension,
} from './utils';
import { quoteShellArgument } from './shell';
import { taskType } from './task-config';

/** Linked builds deliberately bypass the single-source cache: every grader and header matters. */
export async function compileTaskSolution(
  config: ConfigFile,
  solution: LocalSolution
): Promise<void> {
  if (taskType(config) === 'output-only') return;
  if (!config.grader) {
    await compileSolution(solution.source, solution.sourceType);
    return;
  }
  const sources = [solution.source, ...config.grader.sources].map(p =>
    path.resolve(p)
  );
  for (const source of sources) {
    if (!isCppSource(source))
      throw new Error(`Linked graders require C++ sources: ${source}`);
    if (!fs.existsSync(source))
      throw new Error(`Source file not found: ${source}`);
  }
  const compiler = readCompilerConfig();
  const flags = resolveCppFlags(
    {
      cppStandard: resolveCppStandard(
        cppStandardFromSourceType(solution.sourceType)
      ),
      onlineJudge: true,
    },
    compiler
  );
  const includes = [
    process.cwd(),
    ...sources.map(s => path.dirname(s)),
    ...(config.grader.includeDirectories ?? []).map(p => path.resolve(p)),
  ];
  const command = [
    resolveCppCompiler(compiler),
    ...flags,
    ...[...new Set(includes)].flatMap(dir => ['-I', dir]),
    ...sources,
    '-o',
    stripCppExtension(path.resolve(solution.source)),
  ];
  await executor.execute(command.map(quoteShellArgument).join(' '), {
    timeout: COMPILE_TIMEOUT,
    silent: true,
  });
}
