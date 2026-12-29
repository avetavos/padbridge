'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { FFMPEG, FRAME_COUNT } = require('../src/video');
const { WIDTH, HEIGHT } = require('../src/cloud-vision');
const { startCollector } = require('../src/shadow');
const { replay, sampleFrames, options } = require('../scripts/video-replay');

function fixture(t, files) {
  const root = fs.mkdtempSync(join(tmpdir(), 'padbridge-video-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [path, value] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, path)), { recursive: true });
    fs.writeFileSync(join(root, path), value);
  }
  return root;
}

test('paired CLI accepts only a positive pair limit and no input URLs or paths', () => {
  assert.deepEqual(options([]), { limit: 8 });
  assert.deepEqual(options(['--limit', '3']), { limit: 3 });
  for (const args of [['--limit'], ['--limit', '0'], ['--limit', '1.5'], ['../path'], ['https://example.org']]) {
    assert.throws(() => options(args), /Usage/);
  }
});

test('paired replay shares the last frame and excludes duplicates, unscored labels and preprocessing time', async (t) => {
  const root = fixture(t, {
    'foot/secret.mp4': 'abc', 'driver/a.MP4': 'xyz', 'unlabeled/a.mp4': 'def',
    'foot/secret2.mp4': 'abc', 'driver/b.mp4': 'uvw', 'driver/c.mp4': '000',
    'foot/nested/1.mp4': '111', 'menu/2.webp': '222', 'private/0.mp4': '333',
  });
  if (process.platform !== 'win32') fs.symlinkSync(join(root, 'private/0.mp4'), join(root, 'menu/3.mp4'));
  const sent = [];
  let clock = 0, busy = false;
  async function classify(buffer) {
    assert.equal(busy, false);
    busy = true;
    sent.push(buffer.toString());
    clock += [10, 20, 30, 40, 50, 60, 70, 80][sent.length - 1];
    await Promise.resolve();
    busy = false;
    return { prediction: ['driver', 'foot', 'foot', 'driver', 'menu', 'unknown', 'driver', 'driver'][sent.length - 1] };
  }
  const result = await replay(root, { model: 'mock', classify, classifyVideo: classify }, {
    limit: 4, now: () => clock,
    sample(file) { clock += 250; return [...fs.readFileSync(file)].map((n) => Buffer.from([n])); },
    still: (pixels) => pixels, encode: async (samples) => Buffer.concat(samples),
  });
  assert.equal(result.errors, 0);
  assert.deepEqual(sent, ['c', 'abc', 'xyz', 'z', 'f', 'def', 'uvw', 'w']);
  assert.match(result.text, /pairs 4\/4, requests 8, duplicates 1/);
  assert.match(result.text, /image 2\/3, video 2\/3/);
  assert.match(result.text, /Both correct 1, image only 1, video only 1, neither 0/);
  assert.match(result.text, /image cloud round trip p50 40.0 ms, p95 80.0 ms/);
  assert.match(result.text, /video cloud round trip p50 30.0 ms, p95 70.0 ms/);
  assert.doesNotMatch(result.text, /secret|\.mp4/);
});

test('a conversion or request failure stops the batch without retries or partial pairs', async (t) => {
  const root = fixture(t, { 'foot/a.mp4': 'a', 'foot/b.mp4': 'b' });
  let calls = 0;
  const client = {
    async classify() { calls++; return { prediction: 'foot' }; },
    async classifyVideo() { calls++; throw new Error('HTTP 429'); },
  };
  const bad = await replay(root, client, { sample() { throw new Error('sensitive file name'); } });
  assert.equal(bad.errors, 1);
  assert.doesNotMatch(bad.text, /sensitive/);
  assert.equal(calls, 0);
  const limited = await replay(root, client, {
    sample: () => [Buffer.from('a')], still: (b) => b, encode: async () => Buffer.from('abc'),
  });
  assert.equal(calls, 2);
  assert.equal(limited.errors, 1);
  assert.match(limited.text, /HTTP 429/);
  assert.deepEqual(limited.pairs, []);
});

function canSampleVideo() {
  try {
    return execFileSync(FFMPEG, ['-v', 'error', '-protocols']).toString().includes('  fd\n') &&
      execFileSync(FFMPEG, ['-v', 'error', '-encoders']).toString().includes('libx264');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

test('local collection produces a private replayable clip with no decision request or baseline', async (t) => {
  if (!canSampleVideo()) return t.skip('Needs FFmpeg with fd and libx264');
  t.mock.method(globalThis, 'fetch', assert.fail);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const root = fixture(t, {});
  const collector = startCollector(() => {}, root);
  const baseline = { state: 'ENTERING_VEHICLE', reason: 'door', layer: 'foot', wHeld: true };
  const sample = (value) => {
    now += 550;
    return collector.sample(new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(value), baseline, 1);
  };
  await sample(1);
  await sample(2);
  collector.cancel();
  assert.deepEqual(fs.readdirSync(root), []);
  for (const value of [20, 120, 220]) assert.equal(await sample(value), true);
  const files = fs.readdirSync(root);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[\da-f-]+\.mp4$/);
  const file = join(root, files[0]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
  assert.equal(fs.readFileSync(file).includes(baseline.state), false);
  const samples = sampleFrames(file);
  for (const [i, expected] of [20, 120, 220].entries()) assert.ok(Math.abs(samples[i][0] - expected) < 6);
});

test('FFmpeg samples the last frame off the half-second grid and excludes source metadata', async (t) => {
  if (!canSampleVideo()) return t.skip('Needs FFmpeg with fd and libx264');
  const root = fixture(t, { 'driver/test.mp4': '' });
  const file = join(root, 'driver/test.mp4');
  function create(n, fps) {
    const input = Buffer.concat(Array.from({ length: n }, (_, i) => Buffer.alloc(32 * 32 * 3, 10 + i * 20)));
    execFileSync(FFMPEG, [
      '-v', 'error', '-y', '-threads', '1', '-filter_threads', '1', '-f', 'rawvideo', '-pixel_format', 'rgb24',
      '-video_size', '32x32', '-framerate', String(fps), '-i', 'pipe:0', '-metadata', 'title=PRIVATE_TITLE',
      '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '1', file,
    ], { input });
  }
  create(11, 8);
  const samples = sampleFrames(file);
  assert.equal(samples.length, FRAME_COUNT);
  for (const [i, expected] of [50, 130, 210].entries()) {
    assert.equal(samples[i].length, WIDTH * HEIGHT * 4);
    assert.ok(Math.abs(samples[i][0] - expected) < 6);
  }
  const result = await replay(root, {
    model: 'mock',
    async classify(image) {
      assert.equal(image.readUInt16BE(0), 0xffd8);
      assert.equal(image.includes('PRIVATE_TITLE'), false);
      return { prediction: 'driver' };
    },
    async classifyVideo(video) {
      assert.equal(video.toString('ascii', 4, 8), 'ftyp');
      assert.equal(video.includes('PRIVATE_TITLE'), false);
      return { prediction: 'driver' };
    },
  });
  assert.equal(result.errors, 0, result.text);
  assert.equal(result.pairs.length, 1);
  create(3, 2);
  assert.equal(sampleFrames(file).length, 3);
  create(3, 10);
  assert.throws(() => sampleFrames(file), /half-second/);
  create(11, 1);
  assert.throws(() => sampleFrames(file), /short clip/);
});
