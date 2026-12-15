import { afterEach, expect, it, vi } from 'vitest';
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
