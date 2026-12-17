import type { PolygonSDK } from '../../polygon';
import type { PolygonExport } from './task-export';
import { readSourcePayload } from './local-payloads';
import { resolveSourceType } from './pushing';
import { report } from '../../report';

async function record(
  component: string,
  name: string,
  run: () => Promise<void>
): Promise<void> {
  try {
    await run();
    report.addAction({ component, name, action: 'upload', ok: true });
  } catch (error) {
    report.addAction({
      component,
      name,
      action: 'upload',
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** Required dependencies precede solutions and tests; failures abort the push. */
export async function uploadPolygonTaskSupport(
  sdk: PolygonSDK,
  id: number,
  plan: PolygonExport
): Promise<void> {
  await record('info', 'task mode', () =>
    sdk.updateProblemInfo(id, {
      interactive: plan.info.interactive!,
      runTwice: plan.info.runTwice!,
      ...(plan.info.interactiveSecondRun !== undefined
        ? { interactiveSecondRun: plan.info.interactiveSecondRun }
        : {}),
    })
  );
  for (const resource of plan.resources.filter(r => r.type === 'resource')) {
    await record(resource.type, resource.filename, () =>
      sdk.saveFile(
        id,
        resource.type,
        resource.filename,
        resource.content,
        resource.solution
          ? {
              forTypes: 'cpp.*',
              stages: 'COMPILE',
              assets: 'SOLUTION',
              checkExisting: false,
            }
          : resource.type === 'resource'
            ? { checkExisting: false, forTypes: '' }
            : { checkExisting: false }
      )
    );
  }
  if (plan.config.interactor) {
    const interactor = plan.config.interactor;
    const { filename, content } = readSourcePayload(
      plan.directory,
      interactor.source,
      'Interactor'
    );
    await record('interactor', filename, async () => {
      await sdk.saveFile(id, 'source', filename, content, {
        sourceType: resolveSourceType(filename, interactor.sourceType),
        checkExisting: false,
      });
      await sdk.setInteractor(id, filename);
    });
  }
  if (plan.config.testsets?.some(t => t.pointsEnabled)) {
    await record('scoring', 'checker percentages', async () => {
      await sdk.enablePoints(id, true);
      await sdk.enableTreatPointsFromCheckerAsPercent(id, true);
    });
  }
}

/** Apply native group configuration only after the referenced tests exist. */
export async function uploadPolygonTaskScoring(
  sdk: PolygonSDK,
  id: number,
  plan: PolygonExport
): Promise<void> {
  for (const test of plan.testPoints)
    await record('test-points', `${test.testset}/${test.index}`, () =>
      sdk.saveTest(id, test.testset, test.index, '', {
        testPoints: test.points,
      })
    );
  for (const testset of plan.config.testsets ?? [])
    for (const group of testset.groups ?? [])
      await record('test-group', `${testset.name}/${group.name}`, () =>
        sdk.saveTestGroup(id, testset.name, group.name, {
          ...(group.pointsPolicy ? { pointsPolicy: group.pointsPolicy } : {}),
          feedbackPolicy: group.feedbackPolicy ?? 'COMPLETE',
          dependencies: (group.dependencies ?? []).join(','),
        })
      );
}

export async function uploadPolygonTaskMaterials(
  sdk: PolygonSDK,
  id: number,
  plan: PolygonExport
): Promise<void> {
  for (const resource of plan.resources.filter(r => r.type === 'aux'))
    await record('aux', resource.filename, () =>
      sdk.saveFile(id, 'aux', resource.filename, resource.content, {
        checkExisting: false,
      })
    );
  for (const material of plan.materials)
    await record('material', material.name, () =>
      sdk.setMaterial(id, material)
    );
}
