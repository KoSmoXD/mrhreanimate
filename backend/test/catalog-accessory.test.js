'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { registerCatalogAccessory } = require('../catalog-accessory');

const catalog = 'https://catalog.roblox.com/v1/catalog/items/details';
const images = 'https://thumbnails.roblox.com/v1/assets';
const assetId = 1029025;
const imageUrl = 'https://tr.rbxcdn.com/180DAY-1de084fa35fdeace0b12fd5b21077677/150/150/Hat/Png/noFilter';
const asset = { id: assetId, itemType: 'Asset', assetType: 8, name: 'The Classic ROBLOX Fedora' };
const image = { targetId: assetId, state: 'Completed', imageUrl };
const data = (...items) => Response.json({ data: items });

function route(fetchUpstream, timeoutMs) {
  let handler;
  registerCatalogAccessory({ get(path, fn) {
    assert.equal(path, '/api/accessories/:id');
    handler = fn;
  } }, { fetchUpstream, timeoutMs });
  return async (id = assetId) => {
    const result = { status: 200, headers: {} };
    await handler({ params: { id: String(id) }, headers: { cookie: 'private', authorization: 'private' } }, {
      status(code) { result.status = code; return this; },
      set(key, value) { result.headers[key] = value; return this; },
      json(body) { result.body = body; }
    });
    return result;
  };
}

test('uses only fixed anonymous Roblox endpoints and caches the resolved public accessory', async () => {
  const calls = [];
  const get = route(async (url, options) => {
    calls.push({ url, options });
    switch (calls.length) {
      case 1: return new Response('challenge', { status: 403, headers: { 'x-csrf-token': 'test/token+1' } });
      case 2: return data({ ...asset, id: 11 }, asset);
      case 3: return data({ ...image, targetId: 11 }, image);
      default: assert.fail('Unexpected upstream call');
    }
  });
  const expected = { status: 200, headers: { 'Cache-Control': 'no-store' }, body: { id: assetId, name: asset.name, thumbnail: imageUrl } };
  assert.deepEqual(await get(), expected);
  assert.deepEqual(await get(), expected);
  assert.deepEqual(calls.map(call => call.url), [catalog, catalog, `${images}?assetIds=${assetId}&size=150x150&format=Png&isCircular=false`]);
  for (const { options } of calls) {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal, calls[0].options.signal);
  }
  assert.deepEqual(calls.slice(0, 2).map(call => [call.options.method, JSON.parse(call.options.body)]), [
    ['POST', { items: [{ itemType: 1, id: assetId }] }],
    ['POST', { items: [{ itemType: 1, id: assetId }] }]
  ]);
  assert.deepEqual(calls[0].options.headers, { Accept: 'application/json', 'Content-Type': 'application/json' });
  assert.deepEqual(calls[1].options.headers, { ...calls[0].options.headers, 'x-csrf-token': 'test/token+1' });
  assert.equal(calls[2].options.method, 'GET');
  assert.deepEqual(calls[2].options.headers, { Accept: 'application/json' });
});

test('rejects invalid IDs without making an upstream request', async () => {
  let count = 0;
  const get = route(() => { count++; });
  for (const bad of ['0', '01', '-1', '+1', '1e3', '1.0', '1\n', ' 1', '9007199254740992', 'https://www.roblox.com/catalog/1']) {
    assert.equal((await get(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(count, 0);
});

test('queries thumbnails only for matching rigid catalog asset types', async () => {
  for (const assetType of [8, 41, 42, 43, 44, 45, 46, 47]) {
    const get = route(async url => url === catalog ? data({ ...asset, itemType: 1, assetType }) : data(image));
    assert.equal((await get()).status, 200);
  }
  const cases = [
    [[], 404], [[{ ...asset, id: 1 }], 404], [[{ ...asset, itemType: 'Bundle' }], 422],
    ...[10, 11, 64, 65, 66, 67, 68, 69, 70, 71, 72, 76, 77].map(assetType => [[{ ...asset, assetType }], 422])
  ];
  for (const [items, status] of cases) {
    const calls = [];
    const get = route(async url => { calls.push(url); return data(...items); });
    assert.equal((await get()).status, status);
    assert.deepEqual(calls, [catalog]);
  }
});

test('rejects untrusted thumbnail URLs, including lookalike domains and unsafe URL syntax', async () => {
  const bad = [
    'http://tr.rbxcdn.com/image', 'https://tr.rbxcdn.com.evil.example/image',
    'https://evil.example/tr.rbxcdn.com', 'https://tr.rbxcdn.com@evil.example/image',
    'https://user@tr.rbxcdn.com/image', 'https://tr.rbxcdn.com:443/image', 'https://t8.rbxcdn.com/image',
    'https://tr.rbxcdn.com/a/../image', 'https://tr.rbxcdn.com/%2e%2e/image',
    'https://tr.rbxcdn.com/\\image', 'https://tr.rbxcdn.com/image?query=evil', 'https://tr.rbxcdn.com/image#x',
    'https://tr.rbxcdn.com/image\n'
  ];
  for (const imageUrl of bad) {
    const calls = [];
    const get = route(async url => { calls.push(url); return url === catalog ? data(asset) : data({ ...image, imageUrl }); });
    assert.match((await get()).body.error, /unsupported thumbnail/);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].startsWith(`${images}?`));
  }
});

test('does not cache thumbnail failures; a later request can succeed', async () => {
  let attempt = 0;
  const get = route(async url => url === catalog ? data(asset) : [
    () => data({ ...image, targetId: 1 }), // Never trust a thumbnail for the wrong ID.
    () => data({ ...image, state: 'Pending' }),
    () => data({ ...image, state: 'Blocked' }),
    () => data({ ...image, imageUrl: 'https://t7.rbxcdn.com/image' })
  ][attempt++]());
  for (let i = 0; i < 2; i++) {
    const unavailable = await get();
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers['Retry-After'], '10');
  }
  assert.equal((await get()).status, 422);
  assert.equal((await get()).body.thumbnail, 'https://t7.rbxcdn.com/image');
  assert.equal(attempt, 4);
});

test('caps catalog retries and returns useful errors for unavailable Roblox upstreams', async () => {
  let count = 0;
  const blocked = route(async () => {
    count++;
    return new Response('not public', { status: 403, headers: { 'x-csrf-token': 'challenge' } });
  });
  assert.deepEqual((await blocked()).body, { error: 'Roblox catalog lookup is unavailable. Try again shortly.' });
  assert.equal(count, 2);
  const throttled = await route(async () => new Response(null, { status: 429 }))();
  assert.equal(throttled.status, 503);
  assert.equal(throttled.headers['Retry-After'], '15');
  assert.equal((await route(async () => new Response('invalid json'))()).status, 502);
  assert.equal((await route(async () => new Response(null, { headers: { 'content-length': '1000000' } }))()).status, 502);
  assert.equal((await route(async () => new Response(Buffer.alloc(65 * 1024)))()).status, 502);
});

test('aborts timed-out lookups, returns a retryable timeout, and releases the slot', async () => {
  let attempts = 0;
  const get = route(async (url, { signal }) => {
    if (++attempts === 1) {
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    return url === catalog ? data(asset) : data(image);
  }, 50);
  assert.equal((await get()).status, 504);
  assert.equal((await get()).status, 200);
});

test('coalesces duplicate in-flight IDs and caps concurrent unique lookups', async () => {
  const pending = new Map();
  const get = route(async (url, options) => {
    if (url === catalog) {
      const id = JSON.parse(options.body).items[0].id;
      assert.equal(pending.has(id), false);
      return new Promise(resolve => pending.set(id, () => resolve(data({ ...asset, id }))));
    }
    return data({ ...image, targetId: Number(new URL(url).searchParams.get('assetIds')) });
  });
  const requests = [1, 2, 3, 4, 5, 6, 1].map(get);
  assert.equal(pending.size, 6);
  const busy = await get(7);
  assert.equal(busy.status, 503);
  assert.equal(busy.headers['Retry-After'], '5');
  for (const resolve of pending.values()) resolve();
  assert.deepEqual((await Promise.all(requests)).map(r => r.body.id), [1, 2, 3, 4, 5, 6, 1]);
});

test('bounds the success cache and evicts the least recently used entry', async () => {
  const lookedUp = [];
  const get = route(async (url, options) => {
    if (url === catalog) {
      const id = JSON.parse(options.body).items[0].id;
      lookedUp.push(id);
      return data({ ...asset, id });
    }
    return data({ ...image, targetId: Number(new URL(url).searchParams.get('assetIds')) });
  });
  for (let id = 1; id <= 128; id++) assert.equal((await get(id)).status, 200);
  assert.equal((await get(1)).status, 200);
  assert.equal((await get(129)).status, 200);
  assert.equal((await get(1)).status, 200);
  assert.equal((await get(2)).status, 200);
  assert.equal(lookedUp.length, 130);
  assert.deepEqual(lookedUp.slice(-2), [129, 2]);
});
