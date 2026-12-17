import fs from 'fs';
import path from 'path';
import { PolymanError } from '../errors';

export const invalid = (message: string): never => {
  throw new PolymanError(message, 2);
};

export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim())
    return invalid(`${label} must be a non-empty string`);
  return value;
}

export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    return invalid(`Cannot read JSON ${file}: ${String(error)}`);
  }
}

export const json = (value: unknown): Buffer =>
  Buffer.from(JSON.stringify(value, null, 2) + '\n');

export function component(value: string): string {
  if (
    value === '.' ||
    value === '..' ||
    /[<>:"/\\|?*]/.test(value) ||
    [...value].some(character => character.charCodeAt(0) < 32) ||
    /[. ]$/.test(value) ||
    ['__proto__', 'constructor', 'prototype'].includes(value)
  ) {
    return invalid(`Invalid path component: ${value}`);
  }
  return string(value, 'path component');
}

export function slug(value: string): string {
  return component(
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
  );
}

export function inside(root: string, relative: string): string {
  if (
    path.isAbsolute(relative) ||
    /^[A-Za-z]:/.test(relative) ||
    (path.sep === '/' && relative.includes('\\'))
  )
    return invalid(`Expected relative path: ${relative}`);
  const target = path.resolve(root, relative);
  const rel = path.relative(root, target);
  if (rel.startsWith('..' + path.sep) || rel === '..')
    return invalid(`Path escapes root: ${relative}`);
  // Check each existing component; a symlink must not bypass the boundary.
  let current = path.resolve(root);
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      return invalid(`Symlink is not supported: ${current}`);
  }
  return target;
}

export function tree(root: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (directory: string, prefix: string) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink())
        invalid(
          `Symlink is not supported: ${path.join(directory, entry.name)}`
        );
      if (
        entry.name.startsWith('.') ||
        entry.name === 'build' ||
        entry.name === 'node_modules'
      )
        continue;
      const rel = prefix + entry.name;
      if (entry.isDirectory())
        walk(path.join(directory, entry.name), rel + '/');
      else if (
        entry.isFile() &&
        !/\.(aux|log|synctex\.gz|fls|fdb_latexmk)$/i.test(entry.name)
      )
        files.set(rel, fs.readFileSync(path.join(directory, entry.name)));
    }
  };
  if (!fs.statSync(root).isDirectory())
    return invalid(`Expected directory: ${root}`);
  walk(root, '');
  return files;
}
