import { mapBatch, parseBatchSize } from './batch';
import fs from 'fs';
import path from 'path';
import {
  component,
  inside,
  invalid,
  object,
  readJson,
  string,
} from '../safe-files';
import { exitCodeFor } from '../../errors';
import { readPolymanVersion, report } from '../../report';
import type { ProblemsetPullReport, RemotePullOptions } from '../../types';
import { loadProblemsetRemote, problemsetManifest } from './problemset';
import { remoteProgress } from './progress';

interface CollectionPullPlan {
  path: string;
  destination: string;
  scope: 'problemset' | 'group';
  name: string;
  manifests: string[];
  problems: {
    id: string;
    name: string;
    path: string;
    problemId: number;
    testsets: string[];
  }[];
}

export function collectionManifest(target: string): string | undefined {
  if (/^\d+$/.test(target)) return undefined;
  const resolved = path.resolve(target);
  if (path.basename(resolved) === 'Group.json') return resolved;
  const group = path.join(resolved, 'Group.json');
  if (fs.lstatSync(group, { throwIfNoEntry: false })) return group;
  return problemsetManifest(target);
}

/** Validate the complete registry before creating directories or contacting Polygon. */
export function loadCollectionPull(
  source: string,
  destination: string
): CollectionPullPlan {
  const manifest =
    collectionManifest(source) ??
    invalid('Expected Group.json or Problemset.json');
  const root = path.dirname(manifest);
  if (fs.lstatSync(root).isSymbolicLink())
    invalid('Symlink collections are not supported');
  inside(root, path.basename(manifest));
  const scope =
    path.basename(manifest) === 'Group.json' ? 'group' : 'problemset';
  const data = object(readJson(manifest), path.basename(manifest));
  const name = string(data['name'], 'collection.name');
  const manifests = [manifest];
  let sets = [manifest];
  if (scope === 'group') {
    if (
      data['version'] !== 1 ||
      data['kind'] !== 'group' ||
      !Array.isArray(data['entries']) ||
      !data['entries'].length
    )
      invalid('Group.json needs version 1, kind "group" and nonempty entries');
    const ids = new Set<string>();
    sets = (data['entries'] as unknown[]).map(value => {
      const entry = object(value, 'group entry');
      const id = component(string(entry['id'], 'entry.id'));
      if (ids.has(id.toLowerCase())) invalid(`Duplicate group entry: ${id}`);
      ids.add(id.toLowerCase());
      const directory = inside(root, string(entry['path'], 'entry.path'));
      if (directory === root) invalid('Self-referencing group entry');
      return inside(directory, 'Problemset.json');
    });
    if (new Set(sets).size !== sets.length)
      invalid('Duplicate problemset paths');
    manifests.push(...sets);
  }
  const problems = sets.flatMap(file =>
    loadProblemsetRemote(file, 'pull').problems.map(problem => ({
      ...problem,
      id:
        scope === 'group'
          ? `${path.relative(root, path.dirname(file))}/${problem.id}`
          : problem.id,
      problemId: problem.problemId!,
      testsets: (() => {
        const config = object(
          readJson(path.join(problem.path, 'Config.json')),
          'Config.json'
        );
        const values = config['testsets'];
        if (!Array.isArray(values) || values.length === 0) return ['tests'];
        return values.map(value =>
          component(string(object(value, 'testset')['name'], 'testset.name'))
        );
      })(),
    }))
  );
  if (new Set(problems.map(p => p.problemId)).size !== problems.length)
    invalid('Duplicate Polygon problemId in collection');
  const target = path.resolve(destination);
  // Check every existing ancestor, including the destination root itself.
  inside(
    path.parse(target).root,
    path.relative(path.parse(target).root, target)
  );
  for (const problem of problems)
    inside(target, path.relative(root, problem.path));
  return { path: root, destination: target, scope, name, manifests, problems };
}

/** Include all downloaded files, rejecting symlinks rather than following them. */
function downloadedFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.push(path.relative(root, file));
      else invalid(`Unsupported downloaded file: ${file}`);
    }
  };
  visit(root);
  return files;
}

/** A Polygon download cannot reproduce task settings kept only locally (task
 * type, graders, group scoring, generator scripts); carry them into the
 * staged Config.json so installing it does not drop them. */
function keepLocalSettings(staging: string, target: string): void {
  const localFile = path.join(target, 'Config.json');
  if (!fs.existsSync(localFile)) return;
  const local = object(readJson(localFile), 'local Config.json');
  const stagedFile = path.join(staging, 'Config.json');
  const next = object(readJson(stagedFile), 'downloaded Config.json');
  for (const key of ['taskType', 'grader', 'interactor', 'communication'])
    if (local[key] !== undefined && next[key] === undefined)
      next[key] = local[key];
  const named = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  for (const testset of named(next['testsets'])) {
    const old = named(local['testsets']).find(
      t => t['name'] === testset['name']
    );
    if (!old) continue;
    if (
      old['generatorScript'] !== undefined &&
      testset['generatorScript'] === undefined
    )
      testset['generatorScript'] = old['generatorScript'];
    for (const group of named(testset['groups'])) {
      const oldGroup = named(old['groups']).find(
        g => g['name'] === group['name']
      );
      for (const key of ['points', 'scoring'])
        if (oldGroup?.[key] !== undefined && group[key] === undefined)
          group[key] = oldGroup[key];
    }
  }
  fs.writeFileSync(stagedFile, JSON.stringify(next, null, 2) + '\n');
}

/** Backup first, then replace files; roll back this problem if copying fails. */
function installFiles(
  source: string,
  destination: string,
  files: string[],
  backup: string
): boolean {
  const changes = files
    .map(relative => {
      const target = inside(destination, relative);
      const stat = fs.lstatSync(target, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) invalid(`Cannot replace non-file: ${target}`);
      return { relative, target, existed: !!stat };
    })
    .filter(
      ({ relative, target, existed }) =>
        !existed ||
        !fs
          .readFileSync(target)
          .equals(fs.readFileSync(path.join(source, relative)))
    );
  for (const change of changes.filter(c => c.existed)) {
    const saved = inside(backup, change.relative);
    fs.mkdirSync(path.dirname(saved), { recursive: true });
    fs.copyFileSync(change.target, saved);
  }
  const applied: typeof changes = [];
  try {
    for (const change of changes) {
      fs.mkdirSync(path.dirname(change.target), { recursive: true });
      applied.push(change);
      fs.copyFileSync(path.join(source, change.relative), change.target);
    }
  } catch (error) {
    for (const change of applied.reverse()) {
      if (change.existed)
        fs.copyFileSync(path.join(backup, change.relative), change.target);
      else fs.rmSync(change.target, { force: true });
    }
    throw error;
  }
  return changes.some(change => change.existed);
}

export async function runCollectionPull(
  plan: CollectionPullPlan,
  options: RemotePullOptions,
  pull: (
    id: string,
    directory: string,
    options: RemotePullOptions
  ) => Promise<void>
): Promise<ProblemsetPullReport> {
  const started = Date.now();
  const batchSize = parseBatchSize(options.batchSize);
  const logs = inside(plan.destination, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const work = fs.mkdtempSync(path.join(logs, 'polygon-pull-'));
  fs.chmodSync(work, 0o700);
  const problems = await mapBatch(
    plan.problems,
    batchSize,
    async (
      problem,
      index
    ): Promise<ProblemsetPullReport['problems'][number]> => {
      const tag = [`${index + 1}/${plan.problems.length}`, problem.id];
      remoteProgress('pull', tag, 'START', problem.name);
      const relative = path.relative(plan.path, problem.path);
      const target = inside(plan.destination, relative);
      const staging = inside(work, `downloads/${relative}`);
      const backup = inside(work, `backups/${relative}`);
      const hasSelection =
        options.solutions ||
        options.checker ||
        options.validator ||
        options.generators ||
        options.statements ||
        options.tests ||
        options.metadata ||
        options.info;
      const tests =
        options.tests ??
        (options.all || !hasSelection ? problem.testsets.join(',') : undefined);
      const captured = await report.capture(() =>
        pull(String(problem.problemId), staging, {
          ...options,
          ...(tests ? { tests } : {}),
          json: true,
        })
      );
      const child = captured.document;
      let error =
        captured.error === undefined
          ? undefined
          : captured.error instanceof Error
            ? captured.error
            : new Error('Download failed');
      let backedUp = false;
      try {
        if (error) throw error;
        if (
          child &&
          'actions' in child &&
          child.actions.some(
            action => action.component === 'testset' && !action.ok
          )
        )
          throw new Error(
            child.actions
              .filter(action => action.component === 'testset' && !action.ok)
              .map(action => action.error ?? action.name)
              .join('; ')
          );
        if (child?.ok === false)
          throw new Error(
            'errors' in child ? child.errors.join('; ') : 'Download failed'
          );
        const config = object(
          readJson(path.join(staging, 'Config.json')),
          'downloaded Config.json'
        );
        if (config['problemId'] !== problem.problemId)
          invalid('Downloaded problemId does not match requested problem');
        keepLocalSettings(staging, target);
        backedUp = installFiles(
          staging,
          target,
          downloadedFiles(staging),
          backup
        );
      } catch (failure) {
        error =
          failure instanceof Error
            ? failure
            : new Error('Failed to install downloaded files');
      }
      const message = error?.message;
      remoteProgress(
        'pull',
        tag,
        error === undefined ? 'OK' : 'FAILED',
        problem.name
      );
      return {
        ...problem,
        path: target,
        ok: error === undefined,
        exitCode: error === undefined ? 0 : exitCodeFor(error),
        downloadPath: staging,
        ...(backedUp ? { backupPath: backup } : {}),
        ...(message === undefined ? {} : { error: message }),
        ...(child && 'actions' in child ? { report: child } : {}),
      };
    }
  );
  const errors = problems.filter(p => !p.ok).map(p => `${p.id}: ${p.error}`);
  if (problems.some(p => p.ok)) {
    try {
      installFiles(
        plan.path,
        plan.destination,
        plan.manifests.map(file => path.relative(plan.path, file)),
        inside(work, 'backups/manifests')
      );
    } catch (error) {
      errors.push(
        `Manifests: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  const failed = problems.filter(p => !p.ok);
  const result: ProblemsetPullReport = {
    schemaVersion: 1,
    polymanVersion: readPolymanVersion(),
    command: 'remote pull',
    scope: plan.scope,
    path: plan.path,
    destination: plan.destination,
    name: plan.name,
    ok: errors.length === 0,
    exitCode: errors.length ? (failed[0]?.exitCode ?? 1) : 0,
    durationMs: Date.now() - started,
    errors,
    summary: {
      total: problems.length,
      succeeded: problems.length - failed.length,
      failed: failed.length,
    },
    problems,
  };
  fs.writeFileSync(
    path.join(work, 'summary.json'),
    JSON.stringify(result, null, 2) + '\n',
    { mode: 0o600 }
  );
  return result;
}
