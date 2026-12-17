import fs from 'fs';
import path from 'path';
import {
  inside,
  invalid,
  object,
  readJson,
  string,
} from '../helpers/safe-files';

/** Discover only explicitly registered collections/problems, never arbitrary trees. */
function logDirectories(target: string): string[] {
  const root = path.resolve(target);
  if (path.basename(root) === 'logs') {
    const parent = path.dirname(root);
    if (
      !['Config.json', 'Group.json', 'Problemset.json'].some(name =>
        fs.existsSync(path.join(parent, name))
      )
    )
      invalid(`Not a problem, group or problemset logs folder: ${root}`);
    return [root];
  }
  const directories: string[] = [];
  const visited = new Set<string>();
  const visit = (directory: string, expected?: string) => {
    if (visited.has(directory))
      invalid(`Duplicate or cyclic collection: ${directory}`);
    visited.add(directory);
    const group = fs.existsSync(path.join(directory, 'Group.json'));
    const set = fs.existsSync(path.join(directory, 'Problemset.json'));
    const kind = group ? 'group' : set ? 'problemset' : 'problem';
    if ((group && set) || (expected && expected !== kind))
      invalid(`Unexpected collection at ${directory}`);
    directories.push(inside(directory, 'logs'));
    if (kind === 'problem') {
      if (!fs.existsSync(path.join(directory, 'Config.json')))
        invalid(
          `Expected Group.json, Problemset.json or problem config at ${directory}`
        );
      return;
    }
    const manifest = object(
      readJson(inside(directory, group ? 'Group.json' : 'Problemset.json')),
      'collection'
    );
    if (
      manifest['version'] !== 1 ||
      manifest['kind'] !== kind ||
      !Array.isArray(manifest['entries'])
    )
      return invalid(`Invalid collection at ${directory}`);
    for (const value of manifest['entries']) {
      const entry = object(value, 'collection entry');
      visit(
        inside(directory, string(entry['path'], 'entry.path')),
        group ? 'problemset' : 'problem'
      );
    }
  };
  visit(root);
  for (const logs of directories)
    for (const member of visited) {
      const relative = path.relative(logs, member);
      if (
        !relative ||
        (!relative.startsWith('..' + path.sep) &&
          relative !== '..' &&
          !path.isAbsolute(relative))
      )
        invalid(`Registered sources are inside logs: ${member}`);
    }
  return directories;
}

const pullRecoveryDirectories = ['backups', 'downloads'];

function latestPullRuns(logs: string): Set<string> {
  const runs = [];
  for (const entry of fs.readdirSync(logs, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('polygon-pull-'))
      continue;
    const directory = inside(logs, entry.name);
    const recoveryTimes = pullRecoveryDirectories.flatMap(name => {
      const stat = fs.lstatSync(inside(directory, name), {
        throwIfNoEntry: false,
      });
      return stat?.isDirectory() ? [stat.mtimeMs] : [];
    });
    if (recoveryTimes.length)
      runs.push({ directory, time: Math.max(...recoveryTimes) });
  }
  // Cleanup removes run logs, so use the recovery folders' timestamps.
  runs.sort(
    (a, b) => b.time - a.time || b.directory.localeCompare(a.directory)
  );
  return new Set(runs.slice(0, 2).map(run => run.directory));
}

/** Plan every deletion first and keep the two latest pull recovery runs per root. */
export function clearLogs(
  target: string,
  options: { dryRun?: boolean; includeBackups?: boolean } = {}
) {
  const roots = logDirectories(target);
  const files: string[] = [],
    directories: string[] = [],
    preserved: string[] = [];
  const scan = (directory: string, retainedRuns: Set<string>): boolean => {
    let retained = false;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = inside(directory, entry.name);
      if (entry.isDirectory()) {
        if (
          retainedRuns.has(directory) &&
          pullRecoveryDirectories.includes(entry.name)
        ) {
          preserved.push(file);
          retained = true;
        } else if (scan(file, retainedRuns)) directories.push(file);
        else retained = true;
      } else if (entry.isFile()) files.push(file);
      else invalid(`Unsupported log entry: ${file}`);
    }
    return !retained;
  };
  for (const directory of roots) {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink())
      invalid(`Expected ordinary logs directory: ${directory}`);
    scan(
      directory,
      options.includeBackups ? new Set() : latestPullRuns(directory)
    );
  }
  if (!options.dryRun) {
    for (const file of files) fs.unlinkSync(file);
    for (const directory of directories) fs.rmdirSync(directory);
  }
  return {
    schemaVersion: 1,
    command: 'clearlog',
    ok: true,
    target: path.resolve(target),
    dryRun: options.dryRun === true,
    logDirectories: roots,
    matchedFiles: files.length,
    removedFiles: options.dryRun ? 0 : files.length,
    removedDirectories: options.dryRun ? 0 : directories.length,
    preserved,
  };
}
