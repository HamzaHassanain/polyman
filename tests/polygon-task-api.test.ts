import { afterEach, describe, expect, it, vi } from 'vitest';
import { PolygonSDK } from '../src/polygon';
afterEach(() => vi.unstubAllGlobals());

it('clears generation scripts through the dedicated API without an empty source field', async () => {
  const calls: { url: string; params: Record<string, string> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: { body: URLSearchParams }) => {
      calls.push({ url, params: Object.fromEntries(init.body) });
      return Promise.resolve({
        json: () => Promise.resolve({ status: 'OK' }),
        text: () => Promise.resolve('{"status":"OK"}'),
      });
    })
  );
  await new PolygonSDK({ apiKey: 'test', apiSecret: 'test' }).clearScript(
    123,
    'tests'
  );
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toMatch(/problem\.clearScript$/);
  expect(calls[0].params).toMatchObject({ problemId: '123', testset: 'tests' });
  expect(calls[0].params['source']).toBeUndefined();
  await expect(
    new PolygonSDK({ apiKey: 'test', apiSecret: 'test' }).saveScript(
      123,
      'tests',
      ' '
    )
  ).rejects.toThrow(/clearScript/);
  expect(calls).toHaveLength(1);
});

it('sends run-twice settings, checker percentage mode and public material selections as signed POSTs', async () => {
  const fetch = vi.fn().mockResolvedValue({
    json: () => Promise.resolve({ status: 'OK' }),
    text: () => Promise.resolve('{"status":"OK"}'),
  });
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await sdk.updateProblemInfo(123, {
    interactive: true,
    runTwice: true,
    interactiveSecondRun: false,
  });
  await sdk.enableTreatPointsFromCheckerAsPercent(123, true);
  await sdk.setMaterial(123, {
    name: 'inputs',
    publishStrategy: 'WITH_STATEMENT',
    items: [{ type: 'TEST_INPUTS', tests: [{ testset: 'tests', all: true }] }],
  });
  const calls = fetch.mock.calls as [
    string,
    { method: string; body: URLSearchParams },
  ][];
  expect(calls.map(c => c[0].split('/').pop())).toEqual([
    'problem.updateInfo',
    'problem.enableTreatPointsFromCheckerAsPercent',
    'problem.setMaterial',
  ]);
  expect(calls[0][1].body.get('runTwice')).toBe('true');
  expect(calls[0][1].body.get('interactiveSecondRun')).toBe('false');
  expect(calls[1][1].body.get('enable')).toBe('true');
  expect(JSON.parse(calls[2][1].body.get('items')!)).toEqual([
    { type: 'TEST_INPUTS', tests: [{ testset: 'tests', all: true }] },
  ]);
  expect(
    calls.every(c => c[1].method === 'POST' && !!c[1].body.get('apiSig'))
  ).toBe(true);
});

it('deletes the English statement with its exact language key and PIN', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ json: () => Promise.resolve({ status: 'OK' }) });
  vi.stubGlobal('fetch', fetch);
  await new PolygonSDK({ apiKey: 'test', apiSecret: 'test' }).deleteStatement(
    123,
    'english',
    'pin'
  );
  const init = fetch.mock.calls[0][1] as { body: URLSearchParams };
  expect(String(fetch.mock.calls[0][0])).toContain('/problem.deleteStatement');
  expect(Object.fromEntries(init.body)).toMatchObject({
    problemId: '123',
    lang: 'english',
    pin: 'pin',
  });
});

it('deletes a previously inspected batch using the dedicated endpoint and refuses unsafe indices', async () => {
  const fetch = vi.fn().mockResolvedValue({
    text: () => Promise.resolve('{"status":"OK"}'),
    json: () => Promise.resolve({ status: 'OK' }),
  });
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await sdk.deleteTests(123, 'tests', [3, 4]);
  const [url, init] = fetch.mock.calls[0] as [
    string,
    { body: URLSearchParams },
  ];
  expect(url).toMatch(/problem\.deleteTest$/);
  expect(Object.fromEntries(init.body)).toMatchObject({
    problemId: '123',
    testset: 'tests',
    testIndices: '3,4',
  });
  for (const indices of [[], [1, 1], [0], [-1], [1.5]])
    await expect(sdk.deleteTests(123, 'tests', indices)).rejects.toThrow(
      /distinct positive integer/
    );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('never retries a test deletion after an ambiguous lost response', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValue(new Error('connection lost after deletion'));
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await expect(sdk.deleteTests(123, 'tests', [1, 2])).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('sends each delete with its exact parameters and never retries a lost response', async () => {
  const fetch = vi.fn().mockResolvedValue({
    text: () => Promise.resolve('{"status":"OK"}'),
    json: () => Promise.resolve({ status: 'OK' }),
  });
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await sdk.deleteSolution(1, 'a.cpp', 'pin');
  await sdk.deleteFile(1, 'aux', 'x.txt');
  await sdk.deleteValidatorTest(1, 3);
  await sdk.deleteCheckerTest(1, 4);
  await sdk.deleteStatementResource(1, 'p.png');
  const calls = fetch.mock.calls.map(c => {
    const [url, init] = c as [string, { body: URLSearchParams }];
    const params = Object.fromEntries(init.body);
    for (const key of ['apiKey', 'time', 'apiSig']) delete params[key];
    return [url.split('/').pop(), params];
  });
  expect(calls).toEqual([
    ['problem.deleteSolution', { problemId: '1', name: 'a.cpp', pin: 'pin' }],
    ['problem.deleteFile', { problemId: '1', type: 'aux', name: 'x.txt' }],
    ['problem.deleteValidatorTest', { problemId: '1', testIndex: '3' }],
    ['problem.deleteCheckerTest', { problemId: '1', testIndex: '4' }],
    ['problem.deleteStatementResource', { problemId: '1', name: 'p.png' }],
  ]);
  fetch.mockClear();
  fetch.mockRejectedValue(new Error('connection lost'));
  await expect(sdk.deleteSolution(1, 'a.cpp')).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});

describe('stress API', () => {
  const setup = (result: unknown = []) => {
    const fetch = vi.fn().mockResolvedValue({
      text: () => Promise.resolve(JSON.stringify({ status: 'OK', result })),
      json: () => Promise.resolve({ status: 'OK', result }),
    });
    vi.stubGlobal('fetch', fetch);
    const sent = () =>
      fetch.mock.calls.map(c => {
        const [url, init] = c as [string, { body: URLSearchParams }];
        const params = Object.fromEntries(init.body);
        for (const key of ['apiKey', 'time', 'apiSig']) delete params[key];
        return [url.split('/').pop(), params];
      });
    return {
      fetch,
      sent,
      sdk: new PolygonSDK({ apiKey: 'test', apiSecret: 'test' }),
    };
  };

  it('sends each stress call with the documented parameters', async () => {
    const { sdk, sent } = setup();
    await sdk.getStresses(1);
    await sdk.getStresses(1, 2, 'pin');
    await sdk.saveStress(1, {
      scriptPattern: 'gen 10 [5..100]',
      solutionNames: ['main.cpp', 'wa.cpp'],
      totalTimeLimit: 15000,
      ignoreValidators: false,
      group: '',
    });
    await sdk.runStresses(1);
    await sdk.runStresses(1, [1, 3]);
    await sdk.cancelStresses(1);
    await sdk.deleteStress(1, 3);
    await sdk.addStressCountertest(1, 2, 'tests');
    expect(sent()).toEqual([
      ['problem.stresses', { problemId: '1' }],
      ['problem.stresses', { problemId: '1', stressIndex: '2', pin: 'pin' }],
      [
        'problem.saveStress',
        {
          problemId: '1',
          scriptPattern: 'gen 10 [5..100]',
          solutionNames: 'main.cpp,wa.cpp',
          totalTimeLimit: '15000',
          ignoreValidators: 'false',
          group: '',
        },
      ],
      ['problem.runStresses', { problemId: '1' }],
      ['problem.runStresses', { problemId: '1', stressIndices: '1,3' }],
      ['problem.cancelStresses', { problemId: '1' }],
      ['problem.deleteStress', { problemId: '1', stressIndex: '3' }],
      [
        'problem.addStressCountertest',
        { problemId: '1', stressIndex: '2', testset: 'tests' },
      ],
    ]);
  });

  it('refuses index lists that could mean something else, before any request', async () => {
    const { sdk, fetch } = setup();
    for (const bad of [[], [1, 1], [0], [1001], [1.5]]) {
      await expect(sdk.runStresses(1, bad)).rejects.toThrow(/stressIndices/);
      await expect(sdk.cancelStresses(1, bad)).rejects.toThrow(/stressIndices/);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries only the read after a lost response', async () => {
    const { sdk, fetch } = setup();
    fetch.mockRejectedValue(new Error('connection lost'));
    await expect(sdk.runStresses(1)).rejects.toThrow();
    await expect(
      sdk.saveStress(1, { scriptPattern: 'g', solutionNames: ['a'] })
    ).rejects.toThrow();
    await expect(sdk.deleteStress(1, 1)).rejects.toThrow();
    await expect(sdk.cancelStresses(1)).rejects.toThrow();
    await expect(sdk.addStressCountertest(1, 1, 't')).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});

it('reads invocations with the documented parameters and retries only reads', async () => {
  const fetch = vi.fn().mockResolvedValue({
    text: () => Promise.resolve('{"status":"OK","result":[]}'),
    json: () => Promise.resolve({ status: 'OK', result: [] }),
  });
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await sdk.getInvocations(1);
  await sdk.getInvocations(1, 12);
  await sdk.getInvocation(1, 345);
  const sent = fetch.mock.calls.map(c => {
    const [url, init] = c as [string, { body: URLSearchParams }];
    const params = Object.fromEntries(init.body);
    for (const key of ['apiKey', 'time', 'apiSig']) delete params[key];
    return [url.split('/').pop(), params];
  });
  expect(sent).toEqual([
    ['problem.invocations', { problemId: '1' }],
    ['problem.invocations', { problemId: '1', packageId: '12' }],
    ['problem.invocation', { problemId: '1', invocationId: '345' }],
  ]);
});

describe('PIN rejection', () => {
  const pinFailure = (comment: string) =>
    vi.fn().mockResolvedValue({
      status: 400,
      ok: false,
      headers: new Headers(),
      text: () =>
        Promise.resolve(JSON.stringify({ status: 'FAILED', comment })),
      json: () => Promise.resolve({ status: 'FAILED', comment }),
    });

  it.each([
    'Pin is incorrect',
    'Too many incorrect pin attempts, try again later',
  ])(
    'stops after the first "%s" so later calls send nothing',
    async comment => {
      const fetch = pinFailure(comment);
      vi.stubGlobal('fetch', fetch);
      const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
      const first = await sdk.getStresses(1).catch((e: unknown) => e);
      expect(first).toMatchObject({ exitCode: 3 });
      await expect(sdk.getCautions(1)).rejects.toBe(first);
      await expect(sdk.deleteSolution(1, 'a.cpp')).rejects.toBe(first);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves other failures alone and lets a caller-supplied PIN be retried', async () => {
    const fetch = pinFailure('Solution not found');
    vi.stubGlobal('fetch', fetch);
    const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
    await expect(sdk.deleteSolution(1, 'a')).rejects.toThrow(/not found/);
    await expect(sdk.deleteSolution(1, 'a')).rejects.toThrow(/not found/);
    expect(fetch).toHaveBeenCalledTimes(2);

    const wrong = pinFailure('Pin is incorrect');
    vi.stubGlobal('fetch', wrong);
    await expect(sdk.deleteSolution(1, 'a', 'bad')).rejects.toThrow(/Pin is/);
    await expect(sdk.deleteSolution(1, 'a', 'good')).rejects.toThrow(/Pin is/);
    expect(wrong).toHaveBeenCalledTimes(2);
  });
});

it('sends note, access and render calls with the documented parameters', async () => {
  const fetch = vi.fn().mockResolvedValue({
    text: () => Promise.resolve('{"status":"OK","result":""}'),
    json: () => Promise.resolve({ status: 'OK', result: '' }),
  });
  vi.stubGlobal('fetch', fetch);
  const sdk = new PolygonSDK({ apiKey: 'test', apiSecret: 'test' });
  await sdk.getNote(1);
  await sdk.saveNote(1, '');
  await sdk.getAccesses(1);
  await sdk.renderStatements(1);
  await sdk.renderStatements(1, true);
  const sent = fetch.mock.calls.map(c => {
    const [url, init] = c as [string, { body: URLSearchParams }];
    const params = Object.fromEntries(init.body);
    for (const key of ['apiKey', 'time', 'apiSig']) delete params[key];
    return [url.split('/').pop(), params];
  });
  expect(sent).toEqual([
    ['problem.note', { problemId: '1' }],
    ['problem.saveNote', { problemId: '1', note: '' }],
    ['problem.accesses', { problemId: '1' }],
    ['problem.renderStatements', { problemId: '1' }],
    ['problem.renderStatements', { problemId: '1', includeContent: 'true' }],
  ]);
});

describe('issue API', () => {
  const setup = () => {
    const fetch = vi.fn().mockResolvedValue({
      text: () => Promise.resolve('{"status":"OK","result":[]}'),
      json: () => Promise.resolve({ status: 'OK', result: [] }),
    });
    vi.stubGlobal('fetch', fetch);
    return {
      fetch,
      sdk: new PolygonSDK({ apiKey: 'test', apiSecret: 'test' }),
    };
  };

  it('sends the documented parameters', async () => {
    const { fetch, sdk } = setup();
    await sdk.getIssues(1);
    await sdk.addIssue(1, { type: 'BUG', content: 'broken' });
    await sdk.updateIssue(1, 5, { status: 'CLOSED', assignee: '' });
    const sent = fetch.mock.calls.map(c => {
      const [url, init] = c as [string, { body: URLSearchParams }];
      const params = Object.fromEntries(init.body);
      for (const key of ['apiKey', 'time', 'apiSig']) delete params[key];
      return [url.split('/').pop(), params];
    });
    expect(sent).toEqual([
      ['problem.issues', { problemId: '1' }],
      ['problem.addIssue', { problemId: '1', type: 'BUG', content: 'broken' }],
      [
        'problem.updateIssue',
        { problemId: '1', issueId: '5', status: 'CLOSED', assignee: '' },
      ],
    ]);
  });

  it('refuses an empty update before any request', async () => {
    const { fetch, sdk } = setup();
    await expect(sdk.updateIssue(1, 5, {})).rejects.toThrow(
      /comment or at least one/
    );
    await expect(sdk.updateIssue(1, 5, { comment: '  ' })).rejects.toThrow(
      /comment or at least one/
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never repeats an issue write after a lost response', async () => {
    const { fetch, sdk } = setup();
    fetch.mockRejectedValue(new Error('connection lost'));
    await expect(
      sdk.addIssue(1, { type: 'BUG', content: 'x' })
    ).rejects.toThrow();
    await expect(sdk.updateIssue(1, 5, { comment: 'x' })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
