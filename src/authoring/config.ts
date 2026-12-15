import { TASK_TYPES } from '../helpers/task-config';
import type { TaskType } from '../types';
import fs from 'fs';
import path from 'path';
import { component, inside, invalid, object, readJson, string } from './files';
import type {
  ImportConfig,
  LatexProfile,
  SourceProblem,
  SourceSet,
} from './types';

function optional(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : string(value, name);
}

function problem(value: unknown): SourceProblem {
  const data = object(value, 'problem');
  const result: SourceProblem = {
    source: string(data['source'], 'problem.source'),
  };
  const id = optional(data['id'], 'problem.id');
  const tex = optional(data['tex'], 'problem.tex');
  const name = optional(data['name'], 'problem.name');
  if (id !== undefined) result.id = component(id);
  if (tex !== undefined) result.tex = tex;
  if (name !== undefined) result.name = name;
  if (data['interactive'] !== undefined) {
    if (typeof data['interactive'] !== 'boolean')
      return invalid('problem.interactive must be a boolean');
    result.interactive = data['interactive'];
  }
  if (data['taskType'] !== undefined) {
    if (
      typeof data['taskType'] !== 'string' ||
      !TASK_TYPES.includes(data['taskType'] as TaskType)
    )
      return invalid('problem.taskType is not a supported task mode');
    result.taskType = data['taskType'] as TaskType;
    if (result.interactive && result.taskType !== 'interactive')
      return invalid('problem.interactive conflicts with problem.taskType');
  }
  return result;
}

/** Validate configuration at runtime: JSON types alone cannot guarantee its shape. */
export function loadConfig(
  source: string,
  explicit?: string
): { config: ImportConfig; root: string } {
  let file = explicit
    ? path.resolve(explicit)
    : path.join(path.resolve(source), 'polyman-import.json');
  if (!explicit) {
    while (!fs.existsSync(file)) {
      const parent = path.dirname(path.dirname(file));
      if (parent === path.dirname(file))
        return invalid('No polyman-import.json found; pass --config <file>');
      file = path.join(parent, 'polyman-import.json');
    }
  }
  const root = fs.realpathSync(path.dirname(file));
  const data = object(readJson(file), 'import configuration');
  if (data['version'] !== 1)
    return invalid('Import configuration version must be 1');
  const group = object(data['group'], 'group');
  const latex = object(data['latex'], 'latex');
  const profiles: Record<string, LatexProfile> = {};
  for (const [id, value] of Object.entries(
    object(latex['profiles'], 'latex.profiles')
  )) {
    component(id);
    const profile = object(value, `profile ${id}`);
    if (profile['engine'] !== undefined && profile['engine'] !== 'xelatex')
      return invalid('Only the local xelatex engine is supported');
    const directory = string(profile['directory'], 'profile.directory');
    const entry = path.posix.normalize(
      string(profile['entry'] ?? 'style.sty', 'profile.entry')
    );
    const absolute = path.isAbsolute(directory)
      ? directory
      : inside(root, directory);
    if (!fs.existsSync(absolute) || fs.lstatSync(absolute).isSymbolicLink())
      return invalid(`Missing or symlinked package directory: ${absolute}`);
    const packageEntry = inside(absolute, entry);
    if (fs.existsSync(packageEntry) && !fs.statSync(packageEntry).isFile())
      return invalid(`Package entry must be a file: ${entry}`);
    const stylesheet = optional(profile['stylesheet'], 'profile.stylesheet');
    const resolvedStyle =
      stylesheet === undefined
        ? packageEntry
        : path.isAbsolute(stylesheet)
          ? stylesheet
          : inside(root, stylesheet);
    if (
      !fs.existsSync(resolvedStyle) ||
      fs.lstatSync(resolvedStyle).isSymbolicLink() ||
      !fs.statSync(resolvedStyle).isFile()
    )
      return invalid(`Missing or symlinked package entry: ${resolvedStyle}`);
    if (stylesheet !== undefined && !/\.sty$/i.test(resolvedStyle))
      return invalid('profile.stylesheet must be a .sty file');
    const selected: LatexProfile = {
      directory: fs.realpathSync(absolute),
      entry,
      engine: 'xelatex',
    };
    if (stylesheet !== undefined)
      selected.stylesheet = fs.realpathSync(resolvedStyle);
    profiles[id] = selected;
  }
  const defaultProfile = string(
    latex['defaultProfile'],
    'latex.defaultProfile'
  );
  if (!Object.hasOwn(profiles, defaultProfile))
    return invalid(`Unknown default profile: ${defaultProfile}`);
  const pathAliases: Record<string, string> = {};
  for (const [prefix, value] of Object.entries(
    object(latex['pathAliases'] ?? {}, 'latex.pathAliases')
  )) {
    const id = string(value, 'path alias profile');
    if (!Object.hasOwn(profiles, id))
      return invalid(`Unknown path alias profile: ${id}`);
    if (
      !prefix ||
      prefix.endsWith('/') ||
      prefix.includes('\\') ||
      ['__proto__', 'constructor', 'prototype'].includes(prefix)
    )
      return invalid(`Invalid path alias: ${prefix}`);
    pathAliases[prefix] = id;
  }
  if (!Array.isArray(data['problemsets']))
    return invalid('problemsets must be an array');
  const ids = new Set<string>();
  const problemsets = data['problemsets'].map((value): SourceSet => {
    const set = object(value, 'problemset');
    const id = component(string(set['id'], 'problemset.id'));
    if (ids.has(id.toLowerCase()))
      return invalid(`Duplicate problemset id: ${id}`);
    ids.add(id.toLowerCase());
    const result: SourceSet = {
      id,
      name: string(set['name'], 'problemset.name'),
      source: string(set['source'], 'problemset.source'),
    };
    inside(root, result.source);
    const profile = optional(set['latexProfile'], 'problemset.latexProfile');
    if (profile !== undefined) {
      if (!Object.hasOwn(profiles, profile))
        return invalid(`Unknown profile: ${profile}`);
      result.latexProfile = profile;
    }
    const language = optional(set['language'], 'problemset.language');
    if (language !== undefined) result.language = component(language);
    const pdfOutput = optional(set['pdfOutput'], 'problemset.pdfOutput');
    if (pdfOutput !== undefined) {
      inside(root, pdfOutput);
      result.pdfOutput = pdfOutput;
    }
    if (set['problems'] !== undefined) {
      if (!Array.isArray(set['problems']))
        return invalid('problemset.problems must be an array');
      result.problems = set['problems'].map(problem);
    }
    return result;
  });
  return {
    root,
    config: {
      version: 1,
      group: { name: string(group['name'], 'group.name') },
      latex: { defaultProfile, profiles, pathAliases },
      problemsets,
    },
  };
}
