'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, WIDTH, HEIGHT } = require('../src/cloud-vision');
const { observe } = require('../src/shadow');

const scores = { foot: 0.1, driver: 0.85, passenger: 0, transition: 0, menu: 0.05, unknown: 0 };
const jpeg = Buffer.from([255, 216, 30, 255, 217]);
const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
const baseline = { state: 'ENTERING_VEHICLE', layer: 'foot', reason: 'door', wHeld: true };
const result = { scores, prediction: 'driver', confidence: 0.85 };

for (const provider of ['jev', 'openai']) {
  test(provider + ' uses the fixed provider endpoint and sends only the JPEG and classification prompt', async () => {
    let request;
    const openai = provider === 'openai';
    const answer = { type: 'choice', name: 'mode', choice: 'driver', probabilities: openai
      ? Object.entries(scores).map(([value, probability]) => ({ value, probability })) : scores };
    const client = createClient(provider, { key: 'example-secret', request: async (url, options) => {
      request = { url, ...options };
      return Response.json({ answers: openai ? [answer] : { mode: answer } });
    } });
    const records = [];
    const observer = observe(client, () => jpeg, (row) => records.push(row), () => {});
    assert.equal(await observer.sample(pixels, { ...baseline, region: 'private' }), true);
    assert.equal(request.url, openai ? 'https://api.openai.com/v1/decisions' : 'https://api.typesafe.ai/v1/systemone');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.Authorization, 'Bearer example-secret');
    assert.doesNotMatch(request.body, /example-secret|private|ENTERING_VEHICLE|wHeld/);
    const body = JSON.parse(request.body);
    assert.equal(body.model, client.model);
    const data = openai ? body.input[0].content[0].image_url.split(',')[1] : body.assets['game-frame'].data_base64;
    assert.deepEqual(Buffer.from(data, 'base64'), jpeg);
    if (!openai) assert.equal(request.headers['TypeSafe-Danger-Zone-Images'], 'true');
    const [{ at, ms, ...row }] = records;
    assert.ok(Number.isFinite(at) && ms >= 0);
    assert.deepEqual(row, { ...baseline, model: client.model, ...result });
  });
}

for (const model of ['gemini-decision-1', 'gemini-decision-2']) {
  test(model + ' sends inline JPEG bytes and keeps the key out of URLs and payloads', async () => {
    let request;
    const client = createClient(model, { key: 'google-secret', request: async (url, options) => {
      request = { url, ...options };
      const mode = { type: 'choice', choice: 'driver', probabilities: scores, confidence: 0.72 };
      return Response.json({ answers: { mode } });
    } });
    assert.deepEqual(await client.classify(jpeg), result);
    assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
    assert.equal(request.headers['x-goog-api-key'], 'google-secret');
    assert.equal(request.headers.Authorization, undefined);
    assert.equal(request.headers['TypeSafe-Danger-Zone-Images'], undefined);
    assert.equal(request.redirect, 'error');
    assert.doesNotMatch(request.body, /google-secret/);
    const body = JSON.parse(request.body);
    assert.equal(body.model, model);
    assert.deepEqual(body.input, [{ type: 'image', mime_type: 'image/jpeg', data: jpeg.toString('base64') }]);
    assert.equal(body.questions.mode.type, 'choice');
    assert.deepEqual(Object.keys(body.questions.mode.criteria), Object.keys(scores));
  });
}

for (const model of ['clef-flash', 'clef', 'clef-2', 'clef-omni']) {
  test(model + ' sends a single data URL to Workers AI and unpacks only its decision', async () => {
    const accountId = 'a'.repeat(32);
    const key = JSON.stringify({ accountId, token: 'stub-token' });
    let request;
    const client = createClient(model, { key, request: async (url, options) => {
      request = { url, ...options };
      const mode = { type: 'choice', choice: 'driver', probabilities: scores, confidence: 0.72 };
      return Response.json({ success: true, result: { answers: { mode } } });
    } });
    assert.deepEqual(await client.classify(jpeg), result);
    assert.equal(request.url, 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/run/@cf/cloudflare/' + model);
    assert.equal(request.headers.Authorization, 'Bearer stub-token');
    assert.equal(request.headers['TypeSafe-Danger-Zone-Images'], undefined);
    assert.equal(request.redirect, 'error');
    assert.ok(!request.body.includes(accountId) && !request.body.includes('stub-token'));
    const body = JSON.parse(request.body);
    assert.equal(body.model, model);
    assert.deepEqual(body.images, ['data:image/jpeg;base64,' + jpeg.toString('base64')]);
    assert.deepEqual(Object.keys(body.questions.mode.criteria), Object.keys(scores));
  });
}

test('Workers AI rejects malformed credentials and an unsuccessful envelope without leaking details', async () => {
  for (const key of ['stub-token', '{"accountId":"../other","token":"stub-token"}']) {
    assert.throws(() => createClient('clef', { key }), { message: 'Cloudflare account ID or token unavailable' });
  }
  const key = JSON.stringify({ accountId: 'a'.repeat(32), token: 'stub-token' });
  const client = createClient('clef', { key, request: async () => Response.json({
    success: false, result: { answers: { mode: { type: 'choice', choice: 'driver', probabilities: scores } } },
  }) });
  await assert.rejects(client.classify(jpeg), /Invalid cloud vision decision/);
});

test('unknown providers, non-images, malformed scores and arbitrary model replies fail closed', async () => {
  assert.throws(() => createClient('other', { key: 'test' }));
  const client = createClient('jev', { key: 'test', request: async () => Response.json({ answers: {
    mode: { type: 'choice', choice: 'driver', probabilities: { ...scores, driver: 1.2 } },
  } }) });
  await assert.rejects(client.classify(Buffer.alloc(12)), /Invalid JPEG/);
  await assert.rejects(client.classify(jpeg), /Invalid cloud vision/);
  const http = createClient('openai', { key: 'test', request: async () => new Response('sensitive', { status: 403 }) });
  await assert.rejects(http.classify(jpeg), { message: 'Cloud vision HTTP 403', status: 403 });
});

test('invalid inputs, repeated polls, cancellation and the request cap cannot enqueue uploads', async () => {
  const records = [], calls = [];
  const client = { classify: (image, signal) => new Promise((resolve) => calls.push({ signal, resolve })) };
  const observer = observe(client, () => jpeg, (r) => records.push(r), () => {}, 1);
  assert.equal(await observer.sample(pixels.subarray(1), baseline), null);
  assert.equal(await observer.sample(pixels, { ...baseline, state: 'MENU' }), null);
  assert.equal(await observer.sample(pixels, { ...baseline, reason: 'private' }), null);
  assert.equal(calls.length, 0);
  const inFlight = observer.sample(pixels, baseline);
  assert.equal(await observer.sample(pixels, baseline), null);
  observer.cancel();
  assert.ok(calls[0].signal.aborted);
  calls[0].resolve(result);
  assert.equal(await inFlight, false);
  assert.equal(await observer.sample(pixels, baseline), false);
  assert.equal(calls.length, 1);
  assert.deepEqual(records, []);
});

test('cloud failure disables sampling without exposing response text or retrying', async () => {
  const messages = [];
  const client = { classify: async () => { throw Object.assign(new Error('secret'), { status: 429 }); } };
  const observer = observe(client, () => jpeg, assert.fail, (message) => messages.push(message));
  assert.equal(await observer.sample(pixels, baseline), false);
  assert.equal(await observer.sample(pixels, baseline), false);
  assert.deepEqual(messages, ['disabled after HTTP 429']);
});
