import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  addAuthoringChild,
  createAuthoringTarget,
  importedProblems,
} from '../../src/authoring/manifests';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe('authoring collections', () => {
  it('registers an ordinary Config.json problem in a problemset without requiring LaTeX import', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-problemset-'));
    roots.push(root);
    const set = path.join(root, 'set');
    createAuthoringTarget('problemset', set, 'Set');
    const problem = path.join(set, 'c0001');
    fs.mkdirSync(problem);
    fs.writeFileSync(
      path.join(problem, 'Config.json'),
      JSON.stringify({
        name: 'c0001',
        statements: { thai: { name: 'C0001 - Entire English Name' } },
      })
    );
    addAuthoringChild('problemset', set, problem, 'c0001');
    expect(
      JSON.parse(fs.readFileSync(path.join(set, 'Problemset.json'), 'utf8'))
    ).toMatchObject({
      entries: [
        { id: 'c0001', name: 'C0001 - Entire English Name', path: 'c0001' },
      ],
    });
  });
  it('creates and connects a group, problemset and imported problem without editing JSON', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'authoring-collections-')
    );
    roots.push(root);
    const group = path.join(root, 'group'),
      set = path.join(group, 'set'),
      problem = path.join(set, 'problems/a');
    createAuthoringTarget('group', group, 'Group');
    createAuthoringTarget('problemset', set, 'Set');
    fs.mkdirSync(problem, { recursive: true });
    fs.writeFileSync(
      path.join(problem, 'Latex.json'),
      JSON.stringify({ version: 1, kind: 'problem', name: 'A' })
    );
    addAuthoringChild('problemset', set, problem);
    addAuthoringChild('group', group, set);
    expect(importedProblems(group)).toEqual([fs.realpathSync(problem)]);
    expect(() => addAuthoringChild('group', group, set)).toThrow(/duplicate/i);
    expect(() => addAuthoringChild('group', group, root)).toThrow(/escapes/i);
  });
});
