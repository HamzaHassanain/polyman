import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { loadConfig } from './config';
import {
  component,
  inside,
  invalid,
  json,
  object,
  readJson,
  slug,
  string,
  tree,
} from './files';
import { isLatexEntry, parseStatement, statementPolygonName } from './tex';
import type {
  CollectionManifest,
  ImportOptions,
  LatexManifest,
  SourceProblem,
  SourceSet,
  TargetKind,
} from './types';

const RECEIPT = '.polyman-import-state.json';
const digest = (data: Buffer) =>
  crypto.createHash('sha256').update(data).digest('hex');
// Generated manifests are at the root or one direct problemset below it.
// Source/package resources live deeper and retain normal edit protection.
const isSetManifest = (name: string) =>
  /^(?:[^/]+\/)?Problemset\.json$/.test(name);
/** PDF destination is user-owned configuration; other imported fields stay protected. */
function managedDigest(name: string, data: Buffer): string {
  if (!isSetManifest(name)) return digest(data);
  const manifest = object(
    JSON.parse(data.toString('utf8')) as unknown,
    'Problemset.json'
  );
  delete manifest['pdfOutput'];
  return digest(json(manifest));
}
const sectionNames: Record<string, string> = {
  legend: 'legend',
  input: 'input-format',
  output: 'output-format',
  notes: 'notes',
  scoring: 'scoring',
  interaction: 'interaction',
  tutorial: 'tutorial',
};

function sourceProblems(root: string, set: SourceSet): SourceProblem[] {
  if (set.problems) return set.problems;
  const directory = inside(root, set.source);
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter(entry => {
      if (entry.isSymbolicLink())
        invalid(`Symlink is not supported: ${entry.name}`);
      return entry.isDirectory() && !entry.name.startsWith('.');
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .map(entry => ({ source: `${set.source}/${entry.name}` }));
}

function entryFile(files: Map<string, Buffer>, explicit?: string): string {
  if (explicit !== undefined) {
    if (!files.has(explicit) || !isLatexEntry(explicit))
      return invalid(`Missing configured TeX entry: ${explicit}`);
    return explicit;
  }
  const candidates = [...files.keys()].filter(
    name =>
      isLatexEntry(name) &&
      /\\documentclass\b/.test(files.get(name)!.toString())
  );
  if (candidates.length !== 1)
    return invalid(
      `Expected one TeX document root, found ${candidates.length}; configure problem.tex`
    );
  return candidates[0];
}

function writeFiles(root: string, files: Map<string, Buffer>): void {
  for (const [relative, data] of files) {
    const target = inside(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

/** Preflight every managed file before staging any change to an existing target. */
function apply(
  target: string,
  files: Map<string, Buffer>,
  update: boolean,
  directories: string[],
  dryRun: boolean
): void {
  const exists = fs.existsSync(target);
  const old: Record<string, string> = {};
  if (exists) {
    if (!update)
      return invalid(
        `Target exists: ${target}; use --update after reviewing changes`
      );
    const receipt = object(
      readJson(path.join(target, RECEIPT)),
      'import receipt'
    );
    if (receipt['version'] !== 1)
      return invalid('Unsupported import receipt version');
    for (const [name, value] of Object.entries(
      object(receipt['files'], 'receipt files')
    )) {
      old[name] = string(value, 'file hash');
      const destination = inside(target, name);
      if (
        !fs.existsSync(destination) ||
        !fs.statSync(destination).isFile() ||
        (digest(fs.readFileSync(destination)) !== value &&
          managedDigest(name, fs.readFileSync(destination)) !== value)
      )
        return invalid(`Imported file was modified or removed: ${name}`);
    }
    for (const name of files.keys()) {
      const destination = inside(target, name);
      if (!Object.hasOwn(old, name) && fs.existsSync(destination))
        return invalid(`Import would overwrite unmanaged file: ${name}`);
      if (Object.hasOwn(old, name) && isSetManifest(name)) {
        const existing = object(readJson(destination), 'Problemset.json');
        if (existing['pdfOutput'] !== undefined) {
          const output = string(existing['pdfOutput'], 'pdfOutput');
          inside(path.dirname(destination), output);
          const incoming = object(
            JSON.parse(files.get(name)!.toString('utf8')) as unknown,
            'Problemset.json'
          );
          incoming['pdfOutput'] = output;
          files.set(name, json(incoming));
        }
      }
    }
    // Reject symlinks even in unmanaged directories before copying/updating.
    const inspect = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink())
          invalid(`Symlink is not supported in import target: ${entry.name}`);
        if (entry.isDirectory()) inspect(path.join(directory, entry.name));
      }
    };
    inspect(target);
  }
  if (dryRun) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const stage = fs.mkdtempSync(
    path.join(path.dirname(target), '.polyman-import-')
  );
  const backup = stage + '-previous';
  try {
    if (exists) fs.cpSync(target, stage, { recursive: true });
    for (const name of Object.keys(old))
      if (!files.has(name)) fs.rmSync(inside(stage, name));
    writeFiles(stage, files);
    for (const dir of directories)
      fs.mkdirSync(inside(stage, dir), { recursive: true });
    fs.writeFileSync(
      path.join(stage, RECEIPT),
      json({
        version: 1,
        files: Object.fromEntries(
          [...files].map(([name, data]) => [name, managedDigest(name, data)])
        ),
      })
    );
    if (exists) fs.renameSync(target, backup);
    try {
      fs.renameSync(stage, target);
    } catch (error) {
      if (exists) fs.renameSync(backup, target);
      throw error;
    }
    if (exists) fs.rmSync(backup, { recursive: true });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export function importOverleaf(
  kind: TargetKind,
  source: string,
  options: ImportOptions
): {
  kind: TargetKind;
  target: string;
  dryRun: boolean;
  problems: string[];
  warnings: string[];
  files: number;
} {
  source = fs.realpathSync(path.resolve(source));
  const { config, root } = loadConfig(source, options.config);
  const target = path.resolve(options.target);
  const parent = path.dirname(target);
  const existingParent = (directory: string): string =>
    fs.existsSync(directory)
      ? fs.realpathSync(directory)
      : path.join(
          existingParent(path.dirname(directory)),
          path.basename(directory)
        );
  const physicalTarget = path.join(
    existingParent(parent),
    path.basename(target)
  );
  for (const base of [
    root,
    ...Object.values(config.latex.profiles).map(profile => profile.directory),
    ...Object.values(config.latex.profiles).flatMap(profile =>
      profile.stylesheet === undefined ? [] : [profile.stylesheet]
    ),
  ]) {
    if (
      [
        path.relative(base, physicalTarget),
        path.relative(physicalTarget, base),
      ].some(
        relative =>
          relative === '' ||
          (!relative.startsWith('..' + path.sep) &&
            relative !== '..' &&
            !path.isAbsolute(relative))
      )
    )
      return invalid('Import source/package and destination must not overlap');
  }
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())
    return invalid('Symlink import target is not supported');
  if (options.set && options.update)
    return invalid(
      '--set with --update is not supported; update the complete group configuration'
    );
  const files = new Map<string, Buffer>();
  const problems: string[] = [],
    warnings: string[] = [],
    directories: string[] = [];
  const put = (name: string, data: Buffer) => {
    if (files.has(name)) invalid(`Duplicate imported file: ${name}`);
    files.set(name, data);
  };
  const sets = config.problemsets
    .filter(set => !options.set || set.id === options.set)
    .filter(
      set =>
        kind === 'group' ||
        (kind === 'problemset'
          ? inside(root, set.source) === source
          : sourceProblems(root, set).some(
              problem => inside(root, problem.source) === source
            ))
    );
  if (!sets.length)
    return invalid('No configured problemset matches this source/--set');
  if (kind !== 'group' && sets.length !== 1)
    return invalid('Source belongs to multiple configured problemsets');
  const group: CollectionManifest = {
    version: 1,
    kind: 'group',
    name: config.group.name,
    entries: [],
  };
  const setDirectories = new Set<string>();
  for (const set of sets) {
    let setPrefix = '';
    if (kind === 'group') {
      const directory = component(path.basename(inside(root, set.source)));
      if (setDirectories.has(directory.toLowerCase()))
        return invalid(`Duplicate problemset directory: ${directory}`);
      setDirectories.add(directory.toLowerCase());
      setPrefix = `${directory}/`;
      group.entries.push({ id: set.id, name: set.name, path: directory });
    }
    const manifest: CollectionManifest = {
      version: 1,
      kind: 'problemset',
      pdfOutput: set.pdfOutput ?? 'output/pdfs',
      name: set.name,
      entries: [],
    };
    const ids = new Set<string>();
    const problemDirectories = new Set<string>();
    for (const problem of sourceProblems(root, set).filter(
      problem => kind !== 'problem' || inside(root, problem.source) === source
    )) {
      const sourceDirectory = inside(root, problem.source);
      const id = component(problem.id ?? slug(path.basename(sourceDirectory)));
      if (ids.has(id.toLowerCase()))
        return invalid(`Duplicate problem id: ${id}`);
      ids.add(id.toLowerCase());
      const directory = component(path.basename(sourceDirectory));
      if (problemDirectories.has(directory.toLowerCase()))
        return invalid(`Duplicate problem directory: ${directory}`);
      problemDirectories.add(directory.toLowerCase());
      const prefix =
        kind === 'problem' ? '' : `${setPrefix}problems/${directory}/`;
      const language = set.language ?? 'thai';
      const bundle = `statements/${language}/source/`;
      const original = tree(sourceDirectory);
      const entry = entryFile(original, problem.tex);
      original.delete(entry.replace(/\.tex$/i, '.pdf'));
      original.delete(entry.replace(/\.tex$/i, '.out'));
      const parsed = parseStatement(
        original.get(entry)!.toString('utf8'),
        filename => {
          if (!options.statementContent) return undefined;
          if (path.posix.isAbsolute(filename) || /^[A-Za-z]:/.test(filename))
            return invalid(`Expected relative sample input path: ${filename}`);
          const relative = path.posix.normalize(
            path.posix.join(path.posix.dirname(entry), filename)
          );
          inside(sourceDirectory, relative);
          return original.get(relative)?.toString('utf8');
        },
        { content: options.statementContent === true }
      );
      const name = problem.name ?? parsed.name;
      const rootEntry = bundle + entry;
      for (const [relative, content] of original)
        put(prefix + bundle + relative, content);
      const aliases: Record<string, string> = {};
      const packageAliases: Record<string, string> = {};
      const profileId = set.latexProfile ?? config.latex.defaultProfile;
      const effectiveProfile = (selected: string) =>
        selected === config.latex.defaultProfile ? profileId : selected;
      const usedProfiles = new Set([
        profileId,
        ...Object.values(config.latex.pathAliases).map(effectiveProfile),
      ]);
      const packagePath = (selected: string) =>
        path.posix.relative(path.posix.dirname(entry), `latex/${selected}`) ||
        '.';
      for (const selected of usedProfiles) {
        const profile = config.latex.profiles[selected];
        const resources = tree(profile.directory);
        if (profile.stylesheet !== undefined)
          resources.set(profile.entry, fs.readFileSync(profile.stylesheet));
        for (const [relative, content] of resources)
          put(`${prefix}${bundle}latex/${selected}/${relative}`, content);
      }
      for (const [alias, configuredProfile] of Object.entries(
        config.latex.pathAliases
      )) {
        const selected = effectiveProfile(configuredProfile);
        const relativePackage = packagePath(selected);
        aliases[alias] = relativePackage;
        const configuredEntry = config.latex.profiles[selected].entry.replace(
          /\.sty$/i,
          ''
        );
        packageAliases[alias + '/style'] =
          `${relativePackage}/${configuredEntry}`;
      }
      // Resource macros can use either document-relative or project-relative
      // package paths. Explicit aliases above retain precedence.
      for (const selected of usedProfiles) {
        const profile = config.latex.profiles[selected];
        for (const base of [
          path.dirname(path.join(sourceDirectory, entry)),
          root,
        ]) {
          const resourcePath = path
            .relative(base, profile.directory)
            .split(path.sep)
            .join('/');
          if (
            resourcePath &&
            resourcePath !== '.' &&
            !Object.hasOwn(aliases, resourcePath)
          )
            aliases[resourcePath] = packagePath(selected);
          if (
            resourcePath &&
            resourcePath !== '.' &&
            !Object.hasOwn(packageAliases, resourcePath + '/style')
          )
            packageAliases[resourcePath + '/style'] =
              `${packagePath(selected)}/${profile.entry.replace(/\.sty$/i, '')}`;
        }
      }
      // Bind only the exact package name, never a local style/ asset directory.
      const profile = config.latex.profiles[profileId];
      const packageDirectory = packagePath(profileId);
      packageAliases['style'] =
        `${packageDirectory}/${profile.entry.replace(/\.sty$/i, '')}`;
      // References sometimes include the full Overleaf set/problem prefix.
      aliases[problem.source.replace(/\/$/, '')] =
        path.posix.relative(path.posix.dirname(entry), '.') || '.';
      const latex: LatexManifest = {
        version: 1,
        kind: 'problem',
        name,
        entry: rootEntry,
        sourceRoot: bundle.replace(/\/$/, ''),
        engine: 'xelatex',
        aliases,
        packageAliases,
      };
      put(prefix + 'Latex.json', json(latex));
      const statement: Record<string, string> = {
        name: parsed.name,
        encoding: 'UTF-8',
      };
      for (const [section, content] of Object.entries(
        options.statementContent ? parsed.sections : {}
      )) {
        const file = `statements/${language}/${sectionNames[section]}.tex`;
        put(prefix + file, Buffer.from(content));
        statement[section] = './' + file;
      }
      const manualTests = (options.statementContent ? parsed.samples : []).map(
        (sample, i) => {
          const input = `manual/tests/sample-${i + 1}.in`;
          put(prefix + input, Buffer.from(sample.input));
          const test: {
            input: string;
            index: number;
            useInStatements: boolean;
          } = { input: './' + input, index: i + 1, useInStatements: true };
          return test;
        }
      );
      put(
        prefix + 'Config.json',
        json({
          name: statementPolygonName(original.get(entry)!.toString('utf8'), id),
          timeLimit: parsed.timeLimit,
          memoryLimit: parsed.memoryLimit,
          inputFile: parsed.inputFile,
          outputFile: parsed.outputFile,
          interactive:
            problem.taskType === 'interactive' ||
            (problem.interactive ?? false),
          ...(problem.taskType !== undefined
            ? { taskType: problem.taskType }
            : {}),
          statements: { [language]: statement },
          ...(language === 'thai' ? { removeEnglishStatement: true } : {}),
          solutions: [],
          generators: [],
          testsets: [{ name: 'tests', manualTests }],
        })
      );
      for (const dir of [
        'solutions',
        'generators',
        'validator',
        'checker',
        'manual/tests',
        'build',
      ])
        directories.push(prefix + dir);
      warnings.push(
        ...parsed.warnings.map(warning => `${set.id}/${id}: ${warning}`)
      );
      warnings.push(
        `${set.id}/${id}: authoring incomplete; add reviewed solution, validator, checker and tests before verify`
      );
      manifest.entries.push({ id, name, path: `problems/${directory}` });
      problems.push(prefix.replace(/\/$/, '') || '.');
    }
    if (kind !== 'problem') put(setPrefix + 'Problemset.json', json(manifest));
  }
  if (!problems.length) return invalid('No problems found in selected source');
  if (kind === 'group') put('Group.json', json(group));
  const result = {
    kind,
    target,
    dryRun: options.dryRun === true,
    problems,
    warnings,
    files: files.size,
  };
  put('import-report.json', json(result));
  apply(
    target,
    files,
    options.update === true,
    directories,
    options.dryRun === true
  );
  return result;
}
