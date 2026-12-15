import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type ConfigFile from '../src/types';
import { remotePushProblemAction } from '../src/actions';
import { report } from '../src/report';
import { preparePolygonExport } from '../src/helpers/remote/task-export';
vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: () => ({ apiKey: 'test', secret: 'test' }),
}));
const camp = path.resolve(
  __dirname,
  '../../test/Jotes_Camp_2_POSN___2026/Set 1 - Inductory Problems'
);
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  report.reset();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
describe.skipIf(!fs.existsSync(camp))(
  'task mode push through signed Polygon requests',
  () => {
    for (const id of ['C0002', 'C0003', 'C0004', 'C0005']) {
      it.each([false, true])(
        `uploads ${id} with required resources and attachments opt-in=%s`,
        async publish => {
          const name = fs.readdirSync(camp).find(n => n.startsWith(id))!;
          const root = fs.mkdtempSync(
            path.join(os.tmpdir(), 'polyman-push-task-')
          );
          roots.push(root);
          fs.cpSync(path.join(camp, name), root, {
            recursive: true,
            filter: p =>
              !['.polyman', 'testsets', 'solutions-outputs'].includes(
                path.basename(p)
              ),
          });
          const config = JSON.parse(
            fs.readFileSync(path.join(root, 'Config.json'), 'utf8')
          ) as ConfigFile;
          if (id !== 'C0002') config.problemId = 123;
          else delete config.problemId;
          fs.writeFileSync(
            path.join(root, 'Config.json'),
            JSON.stringify(config)
          );
          const requests: { method: string; params: Record<string, string> }[] =
            [];
          vi.stubGlobal(
            'fetch',
            vi.fn((url: string, init: { body: URLSearchParams }) => {
              requests.push({
                method: url.split('/').pop()!,
                params: Object.fromEntries(init.body),
              });
              const payload =
                url.endsWith('/problem.saveScript') &&
                !init.body.get('source')?.trim()
                  ? {
                      status: 'FAILED',
                      comment: 'source: Field should not be empty',
                    }
                  : url.endsWith('/problem.saveScript') &&
                      init.body.get('source')?.includes('<#') &&
                      />\s*\d+/.test(init.body.get('source')!)
                    ? {
                        status: 'FAILED',
                        comment:
                          'source: When using Freemarker it is only allowed to use $ as a test index.',
                      }
                    : {
                        status: 'OK',
                        result: url.endsWith('/problem.create')
                          ? { id: 123, name: config.name }
                          : url.endsWith('/problem.statements')
                            ? { english: { name: 'Old English' } }
                            : [],
                      };
              return Promise.resolve({
                json: () => Promise.resolve(payload),
                text: () => Promise.resolve(JSON.stringify(payload)),
              });
            })
          );
          await remotePushProblemAction(root, {
            all: true,
            yes: true,
            attachments: publish,
          });
          const find = (method: string) =>
            requests.filter(r => r.method === method);
          expect(find('problem.create')).toHaveLength(id === 'C0002' ? 1 : 0);
          expect(find('problem.saveSolution').length).toBe(
            config.solutions.length
          );
          if (id !== 'C0005')
            expect(
              find('problem.saveFile').some(
                r => r.params['assets'] === 'SOLUTION'
              )
            ).toBe(true);
          if (id === 'C0003' || id === 'C0004')
            expect(find('problem.setInteractor')).toHaveLength(1);
          if (id === 'C0004')
            expect(
              find('problem.updateInfo').some(
                r =>
                  r.params['runTwice'] === 'true' &&
                  r.params['interactive'] === 'true'
              )
            ).toBe(true);
          // Polygon supplies testlib; never upload the full library.
          const libraries = find('problem.saveFile').filter(
            r => r.params['name'] === 'testlib.h'
          );
          expect(libraries).toHaveLength(0);
          for (const request of requests.filter(
            r =>
              ['problem.saveFile', 'problem.saveSolution'].includes(r.method) &&
              r.params['name'] !== 'testlib.h'
          ))
            expect(request.params['file'] ?? '').not.toContain(
              '#define _TESTLIB_H_'
            );
          const statements = find('problem.saveStatement');
          expect(statements).toHaveLength(1);
          expect(statements[0].params['name']).toBe(
            config.statements['thai'].name
          );
          expect(statements[0].params['legend']).toBeUndefined();
          expect(statements[0].params['lang']).toBe('thai');
          expect(find('problem.deleteStatement')).toHaveLength(1);
          expect(find('problem.deleteStatement')[0].params['lang']).toBe(
            'english'
          );
          const materials = find('problem.setMaterial');
          if (publish) expect(materials.length).toBeGreaterThan(0);
          else {
            expect(materials).toHaveLength(0);
            expect(
              find('problem.saveFile').filter(r => r.params['type'] === 'aux')
            ).toHaveLength(0);
          }
          for (const material of materials)
            expect(material.params['items']).not.toMatch(
              /TEST_ANSWERS|SOLUTIONS|manager/
            );
          if (publish && id === 'C0005')
            expect(
              materials.some(r => r.params['items'].includes('TEST_INPUTS'))
            ).toBe(true);
          expect(
            find('problem.enablePoints').some(
              r => r.params['enable'] === 'true'
            )
          ).toBe(true);
          expect(
            JSON.parse(fs.readFileSync(path.join(root, 'Config.json'), 'utf8'))
          ).toEqual({ ...config, problemId: 123 });
        }
      );
    }
    it('preserves original minimum group declarations in the export snapshot', () => {
      for (const id of ['C0003', 'C0004']) {
        const name = fs.readdirSync(camp).find(n => n.startsWith(id))!;
        const file = path.join(camp, name, 'Config.json');
        const original = JSON.parse(
          fs.readFileSync(file, 'utf8')
        ) as ConfigFile;
        const plan = preparePolygonExport(path.dirname(file), original);
        try {
          expect(
            plan.config.testsets
              ?.flatMap(t => t.groups ?? [])
              .some(
                g =>
                  g.scoring === 'minimum' && g.pointsPolicy === 'COMPLETE_GROUP'
              )
          ).toBe(true);
          expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(original);
        } finally {
          plan.dispose();
        }
      }
    });
  }
);
