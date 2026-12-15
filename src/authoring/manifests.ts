import fs from 'fs';
import path from 'path';
import {
  component,
  inside,
  invalid,
  json,
  object,
  readJson,
  slug,
  string,
} from './files';
import type { CollectionManifest, TargetKind } from './types';

export function createAuthoringTarget(
  kind: TargetKind,
  target: string,
  name: string
): void {
  if (kind === 'problem')
    return invalid(
      'Use polyman new <directory> to create a non-imported problem'
    );
  target = path.resolve(target);
  if (fs.existsSync(target)) return invalid(`Target already exists: ${target}`);
  fs.mkdirSync(target, { recursive: true });
  const manifest: CollectionManifest = {
    version: 1,
    kind,
    name: string(name, 'name'),
    entries: [],
    ...(kind === 'problemset' ? { pdfOutput: 'output/pdfs' } : {}),
  };
  fs.writeFileSync(
    path.join(target, kind === 'group' ? 'Group.json' : 'Problemset.json'),
    json(manifest)
  );
}

/** Register an already-created child inside its parent, in explicit order. */
export function addAuthoringChild(
  kind: 'group' | 'problemset',
  target: string,
  child: string,
  id?: string
): void {
  target = fs.realpathSync(path.resolve(target));
  child = path.resolve(child);
  const relative = path.relative(target, child).split(path.sep).join('/');
  inside(target, relative);
  const file = path.join(
    target,
    kind === 'group' ? 'Group.json' : 'Problemset.json'
  );
  const manifest = object(readJson(file), 'collection manifest');
  if (
    manifest['version'] !== 1 ||
    manifest['kind'] !== kind ||
    !Array.isArray(manifest['entries'])
  )
    return invalid('Invalid parent manifest');
  const ordinary =
    kind === 'problemset' && !fs.existsSync(path.join(child, 'Latex.json'));
  const expected =
    kind === 'group'
      ? 'Problemset.json'
      : ordinary
        ? 'Config.json'
        : 'Latex.json';
  const childManifest = object(
    readJson(inside(child, expected)),
    'child manifest'
  );
  if (
    !ordinary &&
    (childManifest['version'] !== 1 ||
      childManifest['kind'] !== (kind === 'group' ? 'problemset' : 'problem'))
  )
    return invalid('Invalid child manifest');
  const key = component(id ?? slug(path.basename(child)));
  if (
    relative === '' ||
    manifest['entries'].some(value => {
      const entry = object(value, 'entry');
      return (
        string(entry['id'], 'entry.id').toLowerCase() === key.toLowerCase() ||
        entry['path'] === relative
      );
    })
  )
    return invalid(`Duplicate collection entry: ${key}`);
  const statements = ordinary
    ? object(childManifest['statements'] ?? {}, 'statements')
    : {};
  const english = ordinary
    ? object(statements['english'] ?? {}, 'English statement')
    : {};
  const thai = ordinary
    ? object(statements['thai'] ?? {}, 'Thai statement')
    : {};
  manifest['entries'].push({
    id: key,
    name: string(
      thai['name'] ?? english['name'] ?? childManifest['name'],
      'child.name'
    ),
    path: relative,
  });
  const temporary = file + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(temporary, json(manifest), { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Traverse explicitly ordered manifests, rejecting escaping paths and cycles. */
export function importedProblems(
  target: string,
  ancestors = new Set<string>()
): string[] {
  target = fs.realpathSync(target);
  if (ancestors.has(target)) return invalid(`Manifest cycle: ${target}`);
  if (fs.existsSync(path.join(target, 'Latex.json'))) return [target];
  const group = fs.existsSync(path.join(target, 'Group.json'));
  const file = path.join(target, group ? 'Group.json' : 'Problemset.json');
  const manifest = object(readJson(file), 'collection manifest');
  if (
    manifest['version'] !== 1 ||
    manifest['kind'] !== (group ? 'group' : 'problemset') ||
    !Array.isArray(manifest['entries'])
  )
    return invalid(`Invalid collection manifest: ${file}`);
  const next = new Set(ancestors).add(target);
  const seen = new Set<string>();
  return manifest['entries'].flatMap(value => {
    const entry = object(value, 'manifest entry');
    const id = component(string(entry['id'], 'entry.id'));
    const relative = string(entry['path'], 'entry.path');
    if (relative === '.' || seen.has(id.toLowerCase()))
      return invalid('Duplicate or self-referencing manifest entry');
    seen.add(id.toLowerCase());
    const child = inside(target, relative);
    const expected = group ? 'Problemset.json' : 'Latex.json';
    if (!fs.existsSync(path.join(child, expected)))
      return invalid(`Expected ${expected} at ${child}`);
    return importedProblems(child, next);
  });
}
