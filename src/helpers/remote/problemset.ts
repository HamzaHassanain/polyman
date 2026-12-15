import { mapBatch } from './batch';
import { remoteProgress } from './progress';
import fs from 'fs';
import path from 'path';
import {
  component,
  inside,
  invalid,
  object,
  readJson,
  string,
} from '../../authoring/files';
import { exitCodeFor } from '../../errors';
import { fmt } from '../../formatter';
import { readPolymanVersion, report } from '../../report';
import type {
  ProblemsetReport,
  ProblemsetPushReport,
  ProblemsetCommitReport,
  ProblemsetPackageReport,
  RemotePushOptions,
} from '../../types';
import type ConfigFile from '../../types';
import { assertRemoteTaskSupported, validateTaskConfig } from '../task-config';

export interface ProblemsetRemotePlan {
  path: string;
  name: string;
  problems: {
    id: string;
    name: string;
    path: string;
    problemId: number | null;
  }[];
}

/** Detection does no parsing, so malformed manifests get a batch JSON error too. */
export function problemsetManifest(target: string): string | undefined {
  target = path.resolve(target);
  if (path.basename(target) === 'Problemset.json') return target;
  const file = path.join(target, 'Problemset.json');
  return fs.lstatSync(file, { throwIfNoEntry: false }) ? file : undefined;
}

export function loadProblemsetRemote(
  file: string,
  operation: 'push' | 'commit' | 'package' | 'pull' = 'push'
): ProblemsetRemotePlan {
  file = path.resolve(file);
  const root = path.dirname(file);
  if (fs.lstatSync(root).isSymbolicLink())
    return invalid('Symlink problemsets are not supported');
  inside(root, 'Problemset.json');
  if (fs.existsSync(path.join(root, 'Config.json')))
    return invalid(
      'Ambiguous remote target: both Config.json and Problemset.json exist'
    );
  const data = object(readJson(file), 'Problemset.json');
  if (data['version'] !== 1 || data['kind'] !== 'problemset')
    return invalid('Problemset.json needs version 1 and kind "problemset"');
  const name = string(data['name'], 'problemset.name');
  if (!Array.isArray(data['entries']) || data['entries'].length === 0)
    return invalid('Problemset.json entries must be a nonempty array');
  const ids = new Set<string>(),
    paths = new Set<string>(),
    remoteIds = new Set<number>();
  const problems = data['entries'].map(value => {
    const entry = object(value, 'problemset entry');
    const id = component(string(entry['id'], 'entry.id'));
    const directory = inside(root, string(entry['path'], 'entry.path'));
    if (directory === root || ids.has(id.toLowerCase()) || paths.has(directory))
      return invalid(`Duplicate or self-referencing problemset entry: ${id}`);
    ids.add(id.toLowerCase());
    paths.add(directory);
    const config = object(
      readJson(inside(directory, 'Config.json')),
      `Config.json for ${id}`
    );
    string(config['name'], `problem ${id} name`);
    if (operation === 'push') {
      try {
        validateTaskConfig(config as unknown as ConfigFile);
        assertRemoteTaskSupported(config as unknown as ConfigFile);
      } catch (error) {
        return invalid(
          `Invalid Config.json for ${id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    const problemId = config['problemId'] ?? null;
    if (operation !== 'push' && problemId === null)
      return invalid(
        `Missing Polygon problemId for ${id}; push this problem first`
      );
    if (
      problemId !== null &&
      (typeof problemId !== 'number' ||
        !Number.isSafeInteger(problemId) ||
        problemId <= 0)
    )
      return invalid(`Invalid problemId for ${id}`);
    if (problemId !== null) {
      if (remoteIds.has(problemId))
        return invalid(`Duplicate Polygon problemId: ${problemId}`);
      remoteIds.add(problemId);
    }
    return {
      id,
      path: directory,
      name: string(entry['name'] ?? config['name'], 'entry.name'),
      problemId: problemId,
    };
  });
  return { path: root, name, problems };
}

function savedProblemId(directory: string): number | null {
  try {
    const config = object(
      readJson(path.join(directory, 'Config.json')),
      'Config.json'
    );
    const id = config['problemId'];
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      ? id
      : null;
  } catch {
    return null;
  }
}

/** Each problem keeps its own ordered writes; independent problems may overlap. */
export async function runProblemsetPush(
  plan: ProblemsetRemotePlan,
  options: RemotePushOptions,
  push: (directory: string, options: RemotePushOptions) => Promise<void>
): Promise<ProblemsetPushReport> {
  if (options.name !== undefined)
    return invalid(
      '--name applies to a single problem; set each child Config.json name instead'
    );
  return {
    ...(await runProblemsetRemote(
      plan,
      'push',
      problem => push(problem.path, { ...options, json: true }),
      options.batchSize
    )),
    command: 'remote push',
    dryRun: options.dryRun === true,
  };
}

export async function runProblemsetCommit(
  plan: ProblemsetRemotePlan,
  message: string,
  commit: (
    target: string,
    message: string,
    options: { json: boolean }
  ) => Promise<void>
): Promise<ProblemsetCommitReport> {
  for (const problem of plan.problems)
    if (problem.problemId === null)
      return invalid(
        `Missing Polygon problemId for ${problem.id}; push this problem first`
      );
  return {
    ...(await runProblemsetRemote(plan, 'commit', problem =>
      commit(String(problem.problemId), message, { json: true })
    )),
    command: 'remote commit',
    message,
  };
}

/** Independent package jobs run concurrently; reports are assembled only once. */
export async function runProblemsetPackage(
  plan: ProblemsetRemotePlan,
  packageType: string,
  build: (
    target: string,
    type: string
  ) => Promise<{ id: number; state: string; comment: string }>,
  secrets: string[] = []
): Promise<ProblemsetPackageReport> {
  for (const problem of plan.problems)
    if (problem.problemId === null)
      return invalid(
        `Missing Polygon problemId for ${problem.id}; push this problem first`
      );
  const started = Date.now();
  const redact = (text: string) =>
    secrets
      .filter(Boolean)
      .reduce((value, secret) => value.split(secret).join('[REDACTED]'), text);
  const problems: ProblemsetReport['problems'] = await Promise.all(
    plan.problems.map(async (problem, index) => {
      const tag = [`${index + 1}/${plan.problems.length}`, problem.id];
      remoteProgress('package', tag, 'START', problem.name);
      let info: { id: number; state: string; comment: string } | undefined;
      try {
        info = await build(String(problem.problemId), packageType);
        if (info.state !== 'READY')
          throw new Error(`Package build failed: ${info.comment}`);
        remoteProgress(
          'package',
          tag,
          'OK',
          `Package ${info.id}: ${problem.name}`
        );
        return {
          ...problem,
          ok: true,
          exitCode: 0,
          packageId: info.id,
          packageState: info.state,
        };
      } catch (error) {
        const message = redact(
          error instanceof Error ? error.message : String(error)
        );
        remoteProgress('package', tag, 'FAILED', `${problem.name}: ${message}`);
        return {
          ...problem,
          ok: false,
          exitCode: exitCodeFor(error),
          error: message,
          ...(info ? { packageId: info.id, packageState: info.state } : {}),
        };
      }
    })
  );
  const failed = problems.filter(problem => !problem.ok);
  return {
    schemaVersion: 1,
    polymanVersion: readPolymanVersion(),
    command: 'remote package',
    scope: 'problemset',
    path: plan.path,
    name: plan.name,
    packageType,
    ok: failed.length === 0,
    exitCode: failed[0]?.exitCode ?? 0,
    durationMs: Date.now() - started,
    errors: failed.map(problem => `${problem.id}: ${problem.error}`),
    summary: {
      total: problems.length,
      succeeded: problems.length - failed.length,
      failed: failed.length,
    },
    problems,
  };
}

/** Results retain manifest order; commits remain sequential and are never retried. */
async function runProblemsetRemote(
  plan: ProblemsetRemotePlan,
  operation: 'push' | 'commit' | 'package',
  work: (problem: ProblemsetRemotePlan['problems'][number]) => Promise<void>,
  batchSize = 1
): Promise<ProblemsetReport> {
  const started = Date.now();
  const problems = await mapBatch(
    plan.problems,
    batchSize,
    async (problem, index): Promise<ProblemsetReport['problems'][number]> => {
      fmt.section(`[${index + 1}/${plan.problems.length}] ${problem.name}`);
      const tag = [`${index + 1}/${plan.problems.length}`, problem.id];
      remoteProgress(operation, tag, 'START', problem.name);
      const captured = await report.capture(() => work(problem));
      const child = captured.document;
      const failed = captured.error !== undefined || child?.ok === false;
      const exitCode =
        captured.error !== undefined
          ? exitCodeFor(captured.error)
          : child && 'exitCode' in child
            ? child.exitCode
            : failed
              ? 1
              : 0;
      const error = failed
        ? child && 'errors' in child && child.errors.length
          ? child.errors.join('; ')
          : captured.error instanceof Error
            ? captured.error.message
            : `Problem ${operation} failed`
        : undefined;
      remoteProgress(operation, tag, failed ? 'FAILED' : 'OK', problem.name);
      return {
        ...problem,
        ok: !failed,
        exitCode,
        problemId:
          operation === 'push'
            ? (savedProblemId(problem.path) ?? problem.problemId)
            : problem.problemId,
        ...(error === undefined ? {} : { error }),
        ...(child &&
        'problemId' in child &&
        ('actions' in child || 'components' in child)
          ? { report: child }
          : {}),
      };
    }
  );
  const failed = problems.filter(p => !p.ok);
  return {
    schemaVersion: 1,
    polymanVersion: readPolymanVersion(),
    ok: failed.length === 0,
    command: `remote ${operation}`,
    scope: 'problemset',
    path: plan.path,
    name: plan.name,
    exitCode: failed[0]?.exitCode ?? 0,
    durationMs: Date.now() - started,
    errors: failed.map(p => `${p.id}: ${p.error ?? `${operation} failed`}`),
    summary: {
      total: problems.length,
      succeeded: problems.length - failed.length,
      failed: failed.length,
    },
    problems,
  };
}
