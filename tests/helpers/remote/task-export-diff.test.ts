import { afterEach, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import type ConfigFile from '../../../src/types';
import type { PolygonSDK } from '../../../src/polygon';
import { preparePolygonExport } from '../../../src/helpers/remote/task-export';
import { diffProblem } from '../../../src/helpers/remote/diffing';
const camp = path.resolve(
  __dirname,
  '../../../../test/Jotes_Camp_2_POSN___2026/Set 1 - Inductory Problems/C0004 - Broken Numpad'
);
const disposes: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposes.splice(0)) dispose();
});
it.skipIf(!fs.existsSync(camp))(
  'diffs native grader resources, interactor and two-run settings using the same export snapshot',
  async () => {
    const original = JSON.parse(
      fs.readFileSync(path.join(camp, 'Config.json'), 'utf8')
    ) as ConfigFile;
    const plan = preparePolygonExport(camp, original, { attachments: true });
    disposes.push(plan.dispose);
    const sdk = {
      getProblemInfo: () => Promise.resolve({ ...plan.info, runTwice: false }),
      getSolutions: () => Promise.resolve([]),
      getChecker: () => Promise.resolve(''),
      getValidator: () => Promise.resolve(''),
      getStatements: () => Promise.resolve([]),
      getScript: () => Promise.resolve(''),
      getTestInput: () => Promise.resolve(''),
      getFiles: () =>
        Promise.resolve({
          resourceFiles: [],
          sourceFiles: [],
          auxFiles: [],
        }),
      getInteractor: () => Promise.resolve(''),
      getMaterials: () => Promise.resolve([]),
      viewTestGroup: () => Promise.resolve([]),
      getTests: () => Promise.resolve([]),
    } as unknown as PolygonSDK;
    const diff = await diffProblem(sdk, 123, plan.directory, plan.config, plan);
    expect(diff.components).toContainEqual({
      component: 'resource',
      name: 'grader.cpp',
      status: 'local-only',
    });
    expect(diff.components).toContainEqual({
      component: 'interactor',
      name: 'polyman-relay.cpp',
      status: 'local-only',
    });
    expect(diff.components).toContainEqual({
      component: 'info',
      name: 'runTwice',
      status: 'changed',
    });
    expect(
      diff.components.some(
        c => c.component === 'material' && c.name === 'attachments'
      )
    ).toBe(true);
    expect(diff.warnings.some(w => w.includes('Solution file'))).toBe(false);
    const library = plan.resources.find(r => r.filename === 'testlib.h')!;
    const remoteHeader = {
      name: 'testlib.h',
      length: library.content.length,
      modificationTimeSeconds: 1,
    };
    sdk.viewFile = () => Promise.resolve(library.content);
    sdk.getFiles = () =>
      Promise.resolve({
        resourceFiles: [
          {
            ...remoteHeader,
            resourceAdvancedProperties: {
              forTypes: 'cpp.*',
              main: false,
              stages: ['COMPILE'],
              assets: ['SOLUTION'],
            },
          },
        ],
        sourceFiles: [],
        auxFiles: [],
      });
    const restricted = await diffProblem(
      sdk,
      123,
      plan.directory,
      plan.config,
      plan
    );
    expect(restricted.components).toContainEqual({
      component: 'resource',
      name: 'testlib.h',
      status: 'changed',
    });
    sdk.getFiles = () =>
      Promise.resolve({
        resourceFiles: [remoteHeader],
        sourceFiles: [],
        auxFiles: [],
      });
    const shared = await diffProblem(
      sdk,
      123,
      plan.directory,
      plan.config,
      plan
    );
    expect(shared.components).toContainEqual({
      component: 'resource',
      name: 'testlib.h',
      status: 'same',
    });
  }
);
