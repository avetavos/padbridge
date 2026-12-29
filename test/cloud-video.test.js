'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, WIDTH, HEIGHT, VIDEO_MODEL, MAX_VIDEO_BYTES } = require('../src/cloud-vision');
const { observe, startShadow } = require('../src/shadow');
const { encodeVideo } = require('../src/video');

const mp4 = Buffer.from('000000186674797069736f6d00000200', 'hex');
const scores = { foot: 0.1, driver: 0, passenger: 0, transition: 0.9, menu: 0, unknown: 0 };
const result = { prediction: 'transition', confidence: 0.9, scores };
const baseline = { state: 'ENTERING_VEHICLE', layer: 'foot', reason: 'door', wHeld: true };
const frame = (id) => new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(id);

test('only Gemini Decision 2 receives an inline video with a final-frame question', async () => {
  let calls = 0;
  const config = { key: 'private-key', request: async (url, options) => {
    calls++;
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
    assert.equal(options.headers['x-goog-api-key'], 'private-key');
    assert.equal(options.redirect, 'error');
    assert.doesNotMatch(options.body, /private-key/);
    const body = JSON.parse(options.body);
    assert.equal(body.model, VIDEO_MODEL);
    assert.deepEqual(body.input, [{ type: 'video', mime_type: 'video/mp4', data: mp4.toString('base64') }]);
    assert.match(body.questions.mode.instructions, /last frame/i);
    assert.deepEqual(Object.keys(body.questions.mode.criteria), Object.keys(scores));
    return Response.json({ answers: { mode: { type: 'choice', choice: 'transition', probabilities: scores } } });
  } };
  assert.throws(() => startShadow('jev', assert.fail, true), /requires/);
  for (const name of ['gemini-decision-1', 'openai', 'jev']) {
    await assert.rejects(createClient(name, config).classifyVideo(mp4), /requires/);
  }
  const client = createClient(VIDEO_MODEL, config);
  const oversized = Buffer.alloc(MAX_VIDEO_BYTES + 1);
  mp4.copy(oversized);
  for (const invalid of [Buffer.alloc(40), new Uint8Array(mp4), mp4.subarray(0, 8), oversized]) {
    await assert.rejects(client.classifyVideo(invalid), /Invalid MP4/);
  }
  await assert.rejects(client.classifyVideo(mp4, AbortSignal.abort()), /abort/i);
  assert.equal(calls, 0);
  assert.deepEqual(await client.classifyVideo(mp4), result);
  assert.equal(calls, 1);
});

test('encoder checks count, dimensions and cancellation before starting FFmpeg', async () => {
  const a = frame(0);
  for (const bad of [[a, a], [a, a, a, a], [a, a, a.subarray(1)], [a, a, {}]]) {
    await assert.rejects(encodeVideo(bad), /Invalid video frames/);
  }
  await assert.rejects(encodeVideo([a, a, a], AbortSignal.abort()), /abort/i);
});

test('three recent samples from one stream count as one request with the final baseline', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const records = [], messages = [], clips = [];
  const client = { model: VIDEO_MODEL, classifyVideo: async (clip) => {
    assert.equal(clip, mp4);
    now += 400;
    return result;
  } };
  const observer = observe(client, async (frames) => {
    clips.push(frames.map((p) => p[0]));
    now += 15;
    return mp4;
  }, (row) => records.push(row), (s) => messages.push(s), 1, true);
  async function sample(time, stream, id, state = baseline) {
    now = time;
    return observer.sample(frame(id), state, stream);
  }
  assert.match(observer.label, /video/);
  assert.equal(await sample(0, undefined, 1), null);
  assert.equal(await sample(0, 1, 1), true);
  assert.equal(await sample(100, 1, 2), null);
  await sample(520, 1, 3);
  await sample(1090, 2, 4); // new stream
  await sample(1640, 2, 5);
  observer.cancel(); // lost capture
  await sample(2200, 2, 6);
  await sample(3300, 2, 7); // long gap
  await sample(3850, 2, 8);
  assert.deepEqual(clips, []);
  const final = { state: 'ON_FOOT', layer: 'foot', reason: 'return', wHeld: false };
  assert.equal(await sample(4400, 2, 9, { ...final, text: 'private' }), false);
  assert.deepEqual(clips, [[7, 8, 9]]);
  const [{ at, ...row }] = records;
  assert.deepEqual(row, { model: VIDEO_MODEL, ...final, ...result, historyMs: 1100, ms: 415 });
  assert.deepEqual(messages, ['sample limit reached']);
  assert.equal(observer.label, null);
  assert.equal(await sample(6000, 2, 10), false);
});

test('cancelling during encoding prevents upload and pending work cannot queue another sample', async (t) => {
  let now = 0, release;
  t.mock.method(performance, 'now', () => now);
  const observer = observe({ classifyVideo: assert.fail }, () => new Promise((resolve) => { release = resolve; }),
    assert.fail, assert.fail, 3, true);
  const submit = () => { now += 600; return observer.sample(frame(1), baseline, 1); };
  await submit();
  await submit();
  const pending = submit();
  assert.equal(await submit(), null);
  observer.cancel();
  release(mp4);
  assert.equal(await pending, true);
  assert.equal(await submit(), true);
  observer.cancel();
});
