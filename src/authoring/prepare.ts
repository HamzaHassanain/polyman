import fs from 'fs';
import path from 'path';
import { inside, invalid, object, readJson, string } from './files';
import {
  isLatexEntry,
  statementEnglishName,
  statementPolygonName,
  polygonNameFromEnglish,
} from './tex';
import { randomUUID } from 'crypto';

interface Rename {
  from: string;
  to: string;
}
interface Preparation {
  path: string;
  name: string;
  renamed: Rename[];
  changed: boolean;
}

const ignored = new Set([
  'node_modules',
  'build',
  'dist',
  'testsets',
  'solutions-outputs',
  'statements',
  'attachments',
]);

function problemDirectories(target: string): string[] {
  if (fs.lstatSync(target).isSymbolicLink())
    return invalid(`Symlink is not supported: ${target}`);
  if (fs.existsSync(path.join(target, 'Config.json'))) return [target];
  return fs
    .readdirSync(target, { withFileTypes: true })
    .filter(
      e =>
        e.isDirectory() &&
        !e.isSymbolicLink() &&
        !e.name.startsWith('.') &&
        !ignored.has(e.name)
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(e => problemDirectories(path.join(target, e.name)));
}

function statementName(
  directory: string,
  config: Record<string, unknown>
): { title: string; polygon: string } {
  const latex = path.join(directory, 'Latex.json');
  let entry: string | undefined;
  if (fs.existsSync(latex)) {
    const manifest = object(readJson(latex), 'Latex.json');
    entry = inside(directory, string(manifest['entry'], 'Latex.json.entry'));
  } else {
    const sources = fs.readdirSync(directory).filter(isLatexEntry);
    if (sources.length > 1)
      return invalid(
        `Multiple .tex statements in ${directory}; use a Latex.json entry`
      );
    if (sources.length === 1) entry = inside(directory, sources[0]);
  }
  if (entry) {
    const text = fs.readFileSync(entry, 'utf8');
    return {
      title: statementEnglishName(text),
      polygon: statementPolygonName(
        text,
        string(config['name'], 'problem name')
      ),
    };
  }
  const statements = object(config['statements'] ?? {}, 'statements');
  const english = object(statements['english'] ?? {}, 'statements.english');
  const thai = object(statements['thai'] ?? {}, 'statements.thai');
  const name = string(
    thai['name'] ?? english['name'] ?? config['name'],
    'Problem statement name'
  );
  return {
    title: name,
    polygon: polygonNameFromEnglish(
      name,
      string(config['name'], 'problem name')
    )!,
  };
}

/** Normalize every existing problem using data from its own TeX and Config.json. */
export function prepareProblems(
  target: string,
  options: { dryRun?: boolean } = {}
): {
  ok: true;
  dryRun: boolean;
  changed: number;
  problems: Preparation[];
} {
  target = path.resolve(target);
  const directories = problemDirectories(target);
  if (!directories.length)
    return invalid(`No Config.json problems found under ${target}`);
  const plans = directories.map(directory => {
    const file = inside(directory, 'Config.json');
    const original = fs.readFileSync(file, 'utf8');
    const config = object(readJson(file), 'Config.json');
    const names = statementName(directory, config);
    const name = names.title;
    config['name'] = names.polygon;
    const statements = object(config['statements'] ?? {}, 'statements');
    const english = object(statements['english'] ?? {}, 'statements.english');
    const thai = object(statements['thai'] ?? {}, 'statements.thai');
    statements['thai'] = {
      ...english,
      ...thai,
      encoding: thai['encoding'] ?? english['encoding'] ?? 'UTF-8',
      name,
    };
    delete statements['english'];
    config['statements'] = statements;
    config['removeEnglishStatement'] = true;
    const renames = new Map<string, Rename>();
    const destinations = new Map<string, string>();
    const roles = new Map<string, string>();
    const normalizeFile = (
      value: unknown,
      extension: '.in' | '.out'
    ): string => {
      const source = string(value, 'manual test filename');
      const from = inside(directory, source);
      if (!fs.existsSync(from) || !fs.statSync(from).isFile())
        return invalid(`Manual test file not found: ${from}`);
      const role = roles.get(from);
      if (role && role !== extension)
        return invalid(`Conflicting input/output use of ${source}`);
      roles.set(from, extension);
      if (path.posix.extname(source) === extension) return source;
      const filename =
        path.posix.basename(source, path.posix.extname(source)) + extension;
      const destination = path.posix.join(path.posix.dirname(source), filename);
      const to = inside(directory, destination);
      const existing = renames.get(from);
      if (existing && existing.to !== to)
        return invalid(`Conflicting input/output use of ${source}`);
      if (
        fs.existsSync(to) ||
        (destinations.has(to) && destinations.get(to) !== from)
      )
        return invalid(`Destination already exists or conflicts: ${to}`);
      renames.set(from, { from, to });
      destinations.set(to, from);
      return destination;
    };
    const testsets = config['testsets'] ?? [];
    if (!Array.isArray(testsets)) return invalid('testsets must be an array');
    for (const raw of testsets) {
      const testset = object(raw, 'testset');
      const manuals = testset['manualTests'] ?? [];
      if (!Array.isArray(manuals))
        return invalid('manualTests must be an array');
      for (const rawTest of manuals) {
        const test = object(rawTest, 'manual test');
        test['input'] = normalizeFile(test['input'], '.in');
        if (test['output'] !== undefined)
          test['output'] = normalizeFile(test['output'], '.out');
      }
    }
    const content = JSON.stringify(config, null, 2) + '\n';
    return {
      file,
      original,
      content,
      result: {
        path: directory,
        name,
        renamed: [...renames.values()],
        changed:
          JSON.stringify(JSON.parse(original)) !== JSON.stringify(config) ||
          renames.size > 0,
      },
    };
  });
  // Validate every problem before renaming any file or changing any config.
  if (!options.dryRun) {
    const staged: { file: string; temporary: string; original: string }[] = [];
    const renamed: Rename[] = [];
    const committed: typeof staged = [];
    try {
      // Stage all configs before touching inputs, so a denied write cannot
      // interrupt rollback or leave any earlier problem half-prepared.
      for (const plan of plans.filter(p => p.result.changed)) {
        const temporary = plan.file + '.prepare-' + randomUUID();
        staged.push({ file: plan.file, temporary, original: plan.original });
        fs.writeFileSync(temporary, plan.content, {
          flag: 'wx',
          mode: fs.statSync(plan.file).mode,
        });
      }
      for (const plan of plans)
        for (const rename of plan.result.renamed) {
          fs.renameSync(rename.from, rename.to);
          renamed.push(rename);
        }
      for (const stage of staged) {
        fs.renameSync(stage.temporary, stage.file);
        committed.push(stage);
      }
    } catch (error) {
      const failures: unknown[] = [];
      for (const stage of committed.reverse()) {
        try {
          fs.writeFileSync(stage.temporary, stage.original, { flag: 'wx' });
          fs.renameSync(stage.temporary, stage.file);
        } catch (failure) {
          failures.push(failure);
        }
      }
      for (const rename of renamed.reverse()) {
        try {
          fs.renameSync(rename.to, rename.from);
        } catch (failure) {
          failures.push(failure);
        }
      }
      if (failures.length)
        throw new AggregateError(
          [error, ...failures],
          'Preparation failed and rollback was incomplete',
          { cause: error }
        );
      throw error;
    } finally {
      for (const stage of staged) {
        try {
          fs.rmSync(stage.temporary, { force: true });
        } catch {
          /* Original data is already restored or committed. */
        }
      }
    }
  }

  return {
    ok: true,
    dryRun: options.dryRun === true,
    changed: plans.filter(p => p.result.changed).length,
    problems: plans.map(p => p.result),
  };
}
