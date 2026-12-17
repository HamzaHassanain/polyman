import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { inside, object, readJson } from '../safe-files';
import { readPolymanVersion, report } from '../../report';
import type { PolygonExport } from './task-export';
import { remoteProgress } from './progress';
import { STATEMENT_SECTIONS } from './local-payloads';

export interface PushCheckpoint {
  revision: number;
  modified: boolean;
}
export type CheckpointReader = () => Promise<PushCheckpoint>;
const hash = (value: string | Buffer) =>
  crypto.createHash('sha256').update(value).digest('hex');
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b))
        )
      : item
  );
}
const cachePath = (root: string) => inside(root, '.polyman/cache/push.json');
const scopeFor = (account: string, id: number) =>
  hash(stable([1, readPolymanVersion(), account, id]));

/** Hash upload inputs only. Raw sources, trusted inputs and API keys never enter the cache. */
export function pushFingerprint(
  component: string,
  plan: PolygonExport
): string | undefined {
  try {
    const c = plan.config;
    const file = (source?: string, seen = new Set<string>()): unknown => {
      if (!source) return undefined;
      const absolute = path.resolve(plan.directory, source);
      const relative = path
        .relative(plan.directory, absolute)
        .split(path.sep)
        .join('/');
      const resolved = inside(plan.directory, relative);
      if (seen.has(resolved)) return undefined;
      seen.add(resolved);
      const bytes = fs.readFileSync(resolved);
      const headers = [
        ...bytes.toString().matchAll(/^\s*#\s*include\s*"([^"\r\n]+)"/gm),
      ]
        .map(match =>
          path
            .relative(
              plan.directory,
              path.resolve(path.dirname(resolved), match[1])
            )
            .split(path.sep)
            .join('/')
        )
        .filter(
          name =>
            path.basename(name) !== 'testlib.h' &&
            fs.existsSync(inside(plan.directory, name))
        )
        .map(name => file(name, seen));
      return [hash(bytes), headers];
    };
    const tool = (
      value:
        | { source: string; testsFilePath?: string; isStandard?: boolean }
        | undefined
    ) =>
      value && [
        value,
        value.isStandard ? undefined : file(value.source),
        file(value.testsFilePath),
      ];
    const info = {
      inputFile: c.inputFile,
      outputFile: c.outputFile,
      interactive: c.interactive,
      skipDuplicatedTestsValidation: c.skipDuplicatedTestsValidation,
      wellFormed: c.wellFormed,
      useInteractionLogInExampleTests: c.useInteractionLogInExampleTests,
      timeLimit: c.timeLimit,
      memoryLimit: c.memoryLimit,
      mode: plan.info,
    };
    const support = [
      info,
      plan.resources.filter(r => r.type === 'resource'),
      tool(c.interactor),
      c.testsets?.some(t => t.pointsEnabled),
    ];
    let value: unknown;
    switch (component) {
      case 'info':
        value = info;
        break;
      case 'support':
        value = support;
        break;
      case 'solutions':
        value = [support, c.solutions?.map(s => [s, file(s.source)])];
        break;
      case 'checker':
        value = [support, tool(c.checker)];
        break;
      case 'validator':
        value = [support, tool(c.validator)];
        break;
      case 'generators':
        value = c.generators?.map(g => [g, file(g.source)]);
        break;
      case 'statements':
        value = [
          c.name,
          c.statements,
          Object.values(c.statements ?? {}).map(s =>
            STATEMENT_SECTIONS.map(section => file(s[section]))
          ),
        ];
        break;
      case 'metadata':
        value = [c.description, c.tags];
        break;
      case 'tests':
        value = [
          c.testsets,
          plan.testPoints,
          c.testsets?.map(t => [
            file(t.generatorScript?.scriptFile),
            t.manualTests?.map(m => file(m.input)),
          ]),
          c.generators?.map(g => [g, file(g.source)]),
        ];
        break;
      case 'attachments':
        value = [plan.resources.filter(r => r.type === 'aux'), plan.materials];
        break;
      default:
        return undefined;
    }
    return hash(stable([1, component, value]));
  } catch {
    // A cache failure must never hide an upload or replace its normal diagnostics.
    return undefined;
  }
}

/** Last-successful-section cache; remote revision checkpoints prevent cross-revision reuse. */
export class PushCache {
  private entries: Record<string, string> = {};
  private checkpoint: PushCheckpoint | undefined;
  private enabled = true;
  private hits = 0;
  private uploads = 0;
  private constructor(
    private root: string,
    private scope: string,
    private readCheckpoint: CheckpointReader,
    private force: boolean
  ) {}

  static async open(
    root: string,
    account: string,
    id: number,
    readCheckpoint: CheckpointReader,
    force = false
  ): Promise<PushCache> {
    const cache = new PushCache(
      root,
      scopeFor(account, id),
      readCheckpoint,
      force
    );
    try {
      const file = cachePath(root);
      if (fs.existsSync(file)) {
        const state = object(readJson(file), 'push cache');
        if (
          state['version'] === 1 &&
          state['scope'] === cache.scope &&
          typeof state['savedAt'] === 'number' &&
          Date.now() - state['savedAt'] < 24 * 60 * 60 * 1000
        ) {
          const checkpoint = await readCheckpoint();
          if (stable(checkpoint) === stable(state['checkpoint'])) {
            cache.checkpoint = checkpoint;
            const entries = object(state['entries'], 'push cache entries');
            for (const [key, value] of Object.entries(entries))
              if (/^[a-z]+$/.test(key) && typeof value === 'string')
                cache.entries[key] = value;
          }
        }
      }
    } catch {
      cache.entries = {};
      try {
        cachePath(root);
      } catch {
        cache.enabled = false;
      }
    }
    if (!cache.enabled)
      remoteProgress(
        'push',
        'CACHE',
        'DISABLED',
        'Local cache unavailable; uploads continue'
      );
    return cache;
  }

  private save(): void {
    if (!this.enabled) return;
    let temporary: string | undefined;
    try {
      const file = cachePath(this.root);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      temporary = file + '.' + crypto.randomUUID() + '.tmp';
      fs.writeFileSync(
        temporary,
        JSON.stringify({
          version: 1,
          scope: this.scope,
          checkpoint: this.checkpoint ?? null,
          savedAt: Date.now(),
          entries: this.entries,
        }) + '\n',
        { mode: 0o600 }
      );
      fs.renameSync(temporary, file);
    } catch {
      this.enabled = false;
      remoteProgress(
        'push',
        'CACHE',
        'DISABLED',
        'Local cache unavailable; uploads continue'
      );
    } finally {
      if (temporary) {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          /* optional cleanup */
        }
      }
    }
  }

  async run(
    component: string,
    fingerprint: string | undefined,
    work: () => Promise<void>,
    successful: () => boolean = () => true
  ): Promise<boolean> {
    const tag = component.toUpperCase();
    if (
      this.enabled &&
      !this.force &&
      fingerprint !== undefined &&
      this.entries[component] === fingerprint
    ) {
      this.hits++;
      remoteProgress('push', tag, 'CACHED');
      report.addAction({
        component,
        name: component,
        action: 'cached',
        ok: true,
      });
      return true;
    }
    this.uploads++;
    delete this.entries[component];
    this.save(); // An interrupted or forced replacement must invalidate the old success.
    remoteProgress('push', tag, 'START');
    try {
      await work();
      if (successful()) {
        if (fingerprint !== undefined) this.entries[component] = fingerprint;
        this.save();
        remoteProgress('push', tag, 'OK');
      } else remoteProgress('push', tag, 'FAILED');
    } catch (error) {
      remoteProgress('push', tag, 'FAILED');
      throw error;
    }
    return false;
  }

  async finish(): Promise<void> {
    try {
      this.checkpoint = await this.readCheckpoint();
    } catch {
      this.checkpoint = undefined;
      remoteProgress(
        'push',
        'CACHE',
        'DISABLED',
        'Remote checkpoint unavailable; reuse disabled for the next push'
      );
    }
    this.save();
    remoteProgress(
      'push',
      'CACHE',
      'SUMMARY',
      `${this.hits} cached, ${this.uploads} upload section(s)`
    );
  }
}

/** Rebind a known local cache after a successful Polyman commit; never retry commits. */
export async function refreshPushCacheCheckpoint(
  root: string,
  account: string,
  id: number,
  readCheckpoint: CheckpointReader
): Promise<void> {
  try {
    const file = cachePath(root);
    if (!fs.existsSync(file)) return;
    const state = object(readJson(file), 'push cache');
    if (state['version'] !== 1 || state['scope'] !== scopeFor(account, id))
      return;
    const checkpoint = await readCheckpoint();
    fs.writeFileSync(
      file,
      JSON.stringify({ ...state, checkpoint, savedAt: Date.now() }) + '\n',
      { mode: 0o600 }
    );
  } catch {
    /* Commit success must not depend on an optional local cache. */
  }
}

/** A read-only remote checkpoint; an unavailable/invalid response disables reuse. */
export async function readPushCheckpoint(
  sdk: Pick<import('../../polygon').PolygonSDK, 'listProblems'>,
  id: number
): Promise<PushCheckpoint> {
  const list = await sdk.listProblems({ id });
  const problem = Array.isArray(list) ? list.find(p => p.id === id) : undefined;
  if (
    !problem ||
    problem.deleted ||
    !Number.isSafeInteger(problem.revision) ||
    typeof problem.modified !== 'boolean'
  )
    throw new Error('Polygon cache checkpoint unavailable');
  return { revision: problem.revision, modified: problem.modified };
}
