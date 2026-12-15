import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { remoteCommitProblemAction } from '../src/actions';
import { report } from '../src/report';
import { fmt } from '../src/formatter';

vi.mock('../src/steps', async original => ({
  ...(await original<typeof import('../src/steps')>()),
  stepReadCredentials: () => {
    report.setSecrets(['unit-key', 'unit-secret']);
    return { apiKey: 'unit-key', secret: 'unit-secret' };
  },
}));

const roots: string[] = [];
afterEach(() => {
  report.reset();
  fmt.setOutput('stdout');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-set-commit-'));
  roots.push(root);
  const names = ['b', 'a', 'c'];
  for (const [index, name] of names.entries()) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(
      path.join(root, name, 'Config.json'),
      JSON.stringify({
        name,
        problemId: 100 + index,
      })
    );
  }
  const manifest = {
    version: 1,
    kind: 'problemset',
    name: 'Camp set',
    entries: names.map(name => ({ id: name, path: name })),
  };
  const file = path.join(root, 'Problemset.json');
  fs.writeFileSync(file, JSON.stringify(manifest));
  return { root, file, manifest };
}

function server(failId?: string) {
  const requests: { method: string; params: Record<string, string> }[] = [];
  const fetch = vi.fn((url: string, init: { body: URLSearchParams }) => {
    const params = Object.fromEntries(init.body);
    requests.push({ method: url.split('/').pop()!, params });
    const payload =
      params['problemId'] === failId
        ? { status: 'FAILED', comment: 'Rejected unit-secret' }
        : {
            status: 'OK',
            result: {
              committed: params['problemId'] !== '101',
              conflictOccurred: false,
              message: 'No changes',
            },
          };
    return Promise.resolve({ json: () => Promise.resolve(payload) });
  });
  vi.stubGlobal('fetch', fetch);
  return { requests, fetch };
}

function jsonOutput() {
  const write = vi.spyOn(fs, 'writeSync').mockReturnValue(1_000_000);
  return () => {
    expect(write).toHaveBeenCalledTimes(1);
    return JSON.parse(String(write.mock.calls[0][1])) as unknown;
  };
}

describe('problemset commit through the signed Polygon SDK', () => {
  it.each(['folder', 'manifest'])(
    'commits every registered member in order from the %s',
    async target => {
      const { root, file } = fixture();
      const { requests } = server();
      const before = ['b', 'a', 'c'].map(p =>
        fs.readFileSync(path.join(root, p, 'Config.json'), 'utf8')
      );
      const output = jsonOutput();
      const message = 'Finalize camp set\nKeep $ and `literal` text';
      await remoteCommitProblemAction(
        target === 'folder' ? root : file,
        message,
        { json: true }
      );
      expect(requests.map(r => r.method)).toEqual(
        Array(3).fill('problem.commitChanges')
      );
      expect(requests.map(r => r.params['problemId'])).toEqual([
        '100',
        '101',
        '102',
      ]);
      expect(requests.map(r => r.params['message'])).toEqual(
        Array(3).fill(message)
      );
      expect(output()).toMatchObject({
        command: 'remote commit',
        scope: 'problemset',
        ok: true,
        message,
        summary: { total: 3, succeeded: 3, failed: 0 },
        problems: [
          {
            id: 'b',
            problemId: 100,
            ok: true,
            report: { command: 'remote commit', problemId: 100 },
          },
          { id: 'a', problemId: 101, ok: true },
          { id: 'c', problemId: 102, ok: true },
        ],
      });
      expect(
        ['b', 'a', 'c'].map(p =>
          fs.readFileSync(path.join(root, p, 'Config.json'), 'utf8')
        )
      ).toEqual(before);
    }
  );

  it('continues after a failed commit without retrying it and emits one redacted aggregate', async () => {
    const { root } = fixture();
    const { requests } = server('101');
    const output = jsonOutput();
    await expect(
      remoteCommitProblemAction(root, 'Finalize', { json: true })
    ).rejects.toMatchObject({ exitCode: 4 });
    expect(requests.map(r => r.params['problemId'])).toEqual([
      '100',
      '101',
      '102',
    ]);
    const doc = output();
    expect(doc).toMatchObject({
      ok: false,
      summary: { total: 3, succeeded: 2, failed: 1 },
      problems: [
        { id: 'b', ok: true },
        { id: 'a', ok: false, error: 'Polygon API Error: Rejected [REDACTED]' },
        { id: 'c', ok: true },
      ],
    });
    expect(JSON.stringify(doc)).not.toContain('unit-secret');
  });

  it.each([
    'missing-id',
    'invalid-id',
    'unsafe-id',
    'duplicate-id',
    'escape',
    'malformed',
    'symlink',
    'duplicate-member',
    'ambiguous',
  ])('rejects %s before committing any member', async mode => {
    const { root, file, manifest } = fixture();
    if (mode === 'missing-id')
      fs.writeFileSync(path.join(root, 'c/Config.json'), '{"name":"c"}');
    if (mode === 'invalid-id')
      fs.writeFileSync(
        path.join(root, 'c/Config.json'),
        '{"name":"c","problemId":"102"}'
      );
    if (mode === 'unsafe-id')
      fs.writeFileSync(
        path.join(root, 'c/Config.json'),
        '{"name":"c","problemId":1e21}'
      );
    if (mode === 'duplicate-id')
      fs.writeFileSync(
        path.join(root, 'c/Config.json'),
        '{"name":"c","problemId":100}'
      );
    if (mode === 'escape') manifest.entries[2].path = '../outside';
    if (mode === 'duplicate-member') manifest.entries[2].path = 'b';
    if (mode === 'ambiguous')
      fs.writeFileSync(path.join(root, 'Config.json'), '{}');
    if (mode === 'symlink') {
      fs.unlinkSync(path.join(root, 'c/Config.json'));
      fs.symlinkSync('../b/Config.json', path.join(root, 'c/Config.json'));
    }
    fs.writeFileSync(
      file,
      mode === 'malformed' ? '{' : JSON.stringify(manifest)
    );
    const { fetch } = server();
    const output = jsonOutput();
    await expect(
      remoteCommitProblemAction(root, 'Finalize', { json: true })
    ).rejects.toMatchObject({ exitCode: 2 });
    expect(fetch).not.toHaveBeenCalled();
    expect(output()).toMatchObject({
      command: 'remote commit',
      scope: 'problemset',
      ok: false,
      problems: [],
    });
  });

  it('does not require pushable local task artifacts to commit a registered member', async () => {
    const { root } = fixture();
    fs.writeFileSync(
      path.join(root, 'a/Config.json'),
      '{"name":"a","problemId":101,"taskType":"unrecognized-local-mode"}'
    );
    const { requests } = server();
    await remoteCommitProblemAction(root, 'Finalize');
    expect(requests).toHaveLength(3);
  });

  it('keeps a numeric target as a Polygon ID even if a same-named set directory exists', async () => {
    const { root } = fixture();
    const numericSet = path.join(root, '100');
    fs.mkdirSync(numericSet);
    fs.writeFileSync(path.join(numericSet, 'Problemset.json'), '{}');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    const { requests } = server();
    await remoteCommitProblemAction('100', 'Single');
    expect(requests.map(r => r.params['problemId'])).toEqual(['100']);
  });

  it.each(['id', 'folder'])(
    'preserves single-problem %s behavior and JSON shape',
    async target => {
      const { root } = fixture();
      const { requests } = server();
      const output = jsonOutput();
      await remoteCommitProblemAction(
        target === 'id' ? '100' : path.join(root, 'b'),
        'Single',
        { json: true }
      );
      expect(requests).toHaveLength(1);
      expect(output()).toMatchObject({
        command: 'remote commit',
        ok: true,
        problemId: 100,
      });
    }
  );
});
