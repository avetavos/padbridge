'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');

const source = readFileSync(require.resolve('../src/prompts'), 'utf8');

// The matcher has separate stroke tests. Here vary the arrangement of discs.
const glyphs = runInNewContext(source + '\nletters', { module: {} });
function promptHud(order = 'XAB', x = 210, offset = 0, gap = 35) {
  const data = new Uint8ClampedArray(240 * 240 * 4);
  [...order].forEach((button, row) => {
    const cx = x + (row === 1 ? offset : 0), cy = [145, 180, 180 + gap][row];
    for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) {
      if (Math.hypot(x, y) >= 9 || glyphs[button][y + 4]?.[x + 4] === '#') continue;
      const i = ((cy + y) * 240 + cx + x) * 4;
      data.fill(180, i, i + 3);
    }
  });
  return data;
}

// Synthetic centre crop. Draw the track, stick and lettering independently.
function lockHud({ track = true, marker = true, ink = true, offset = 0 } = {}) {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const radius = Math.hypot(x - 48, y - 48);
      const dx = x - 48 - offset, dy = y - 48;
      let color = [28, 28, 28, 255];
      if (track && radius >= 27 && radius <= 34) color = [138, 94, 150, 255];
      if (marker && Math.hypot(dx, dy) <= 11) {
        color = ink && Math.abs(dx) <= 2 && Math.abs(dy) <= 6 ? [20, 20, 20, 255] : [240, 219, 230, 255];
      }
      data.set(color, (y * 96 + x) * 4);
    }
  }
  return data;
}

// Run the generated worker on demand so a binding or stream can change mid-scan.
function scanner(t, blocked = false, recognition) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const work = [], seen = [], reads = [];
  const video = { videoWidth: 1920, videoHeight: 1080, readyState: 4, srcObject: {}, currentTime: 0 };
  const clock = recognition ? { now: () => video.currentTime * 1000 } : performance;
  const pad = { watching: () => true, saw: (result) => seen.push(result.map) };
  let closed = 0;
  class OffscreenCanvas {
    getContext() {
      return {
        clearRect() {},
        drawImage(frame, ...args) { if (args[6] === 96) video.crop = args; },
        getImageData(x, y, w, h) {
          reads.push(w);
          if (w === 96) return { data: video.centre };
          if (w === 240 && video.icons) return { data: video.icons };
          return { data: new Uint8ClampedArray(w * h * 4) };
        },
      };
    }
  }
  class Worker {
    constructor(script) {
      if (blocked) {
        work.push(() => this.onerror());
        return;
      }
      this.self = { postMessage: (data) => queueMicrotask(() => this.onmessage({ data })) };
      runInNewContext(script, { self: this.self, OffscreenCanvas });
    }
    postMessage(data, transfer) {
      assert.equal(blocked, false, 'never transfer a video frame to a blocked worker');
      assert.equal(transfer[0], data.frame);
      work.push(() => this.self.onmessage({ data }));
    }
    terminate() {}
  }
  const world = {
    process: { type: 'renderer' }, document: { createElement: () => ({ style: {} }) },
    setTimeout, clearTimeout, performance: clock, Worker, OffscreenCanvas,
    URL: { createObjectURL: (blob) => blob.source, revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.source = parts.join(''); } },
    VideoFrame: class { close() { closed++; } },
  };
  runInNewContext(source, world);
  const update = world.startPadScanner(pad, () => ({ map: true }), () => video, recognition);
  const tick = async (ms = 0) => { t.mock.timers.tick(ms); await setImmediate(); };
  const finish = async () => { work.shift()(); await setImmediate(); };
  return { video, pad, update, tick, finish, work, seen, reads, get closed() { return closed; } };
}

test('OCR never queues or delays HUD decisions and works with labels hidden', async (t) => {
  const { layout } = require('../src/recognition');
  const reads = [];
  const s = scanner(t, false, { layout, read(pixels) {
    assert.equal(pixels.byteLength, layout.width * layout.height * 4);
    return new Promise((resolve) => reads.push(resolve));
  } });
  s.pad.saw = (frame) => s.seen.push(frame);
  s.update(null, null, false, false, true);
  await s.tick();
  await s.finish();
  assert.equal(s.seen.length, 1);
  assert.equal(reads.length, 1);
  s.video.currentTime = 0.5;
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen.length, 2);
  assert.equal(reads.length, 1);
  reads[0]({ cue: 'locked' });
  await setImmediate();
  s.video.currentTime = 0.65;
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen[2].text.cue, 'locked');
  assert.equal(s.seen[2].text.sampled, 0);
  assert.equal(reads.length, 2);
  // A new stream invalidates both the cached reading and outstanding work.
  s.video.srcObject = {};
  s.video.currentTime = 0.75;
  await s.tick(180);
  await s.finish();
  reads[1]({ cue: 'menu' });
  await setImmediate();
  s.video.currentTime = 0.85;
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen[3].text, undefined);
  assert.equal(s.seen[4].text, undefined);
  s.update(null, null, false, false, false);
  s.video.currentTime = 1.5;
  await s.tick();
  await s.finish();
  assert.equal(reads.length, 2);
  assert.equal(s.reads.at(-1), 640);
});

test('a stale or superseded OCR result cannot inform a later frame', async (t) => {
  const { layout } = require('../src/recognition');
  const replies = [];
  const s = scanner(t, false, { layout, read: () => new Promise((resolve) => replies.push(resolve)) });
  s.pad.saw = (frame) => s.seen.push(frame);
  const start = () => s.update(null, null, false, false, true);
  start();
  await s.tick();
  await s.finish();
  s.video.currentTime = 0.65;
  replies.shift()({ cue: 'menu' });
  await setImmediate();
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen[1].text, undefined);
  start();
  replies.shift()({ cue: 'locked' });
  await setImmediate();
  s.video.currentTime = 0.75;
  await s.tick();
  await s.finish();
  assert.equal(s.seen[2].text, undefined);
});

test('menu evidence needs a fresh, aligned lower-right X/A/B stack with even spacing', async (t) => {
  const s = scanner(t);
  s.pad.saw = ({ menu }) => s.seen.push(menu);
  s.update(null, null, false, true);
  const cases = [[], ['AB'], ['XBA'], ['XAB', 60], ['XAB', 210, 10], ['XAB', 210, 0, 47]];
  for (const [frame, args] of cases.entries()) {
    s.video.icons = promptHud(...args);
    s.video.currentTime = frame;
    await s.tick(frame ? 180 : 0);
    await s.finish();
  }
  assert.deepEqual(s.seen, [true, false, false, false, false, false]);
  await s.tick(180);
  assert.equal(s.work.length, 0, 'a frozen frame cannot add menu evidence');
  s.video.currentTime++;
  s.update(null);
  await s.tick();
  await s.finish();
  assert.equal(s.reads.at(-1), 640, 'no extra crop when labels and menu scanning are both off');
  assert.equal(s.seen.at(-1), undefined);
});

test('local menu detection shares the prompt crop and ignores a stale result', async (t) => {
  const s = scanner(t, true);
  s.pad.saw = ({ menu }) => s.seen.push(menu);
  s.video.icons = promptHud();
  s.update('auto', null);
  await s.tick();
  await s.finish(); // blocked worker
  await s.tick();
  assert.deepEqual(s.seen, [true]);
  assert.deepEqual(s.reads, [640, 240]);
  s.update('auto', null, false, true);
  await s.tick();
  assert.deepEqual(s.seen, [true]);
  assert.deepEqual(s.reads, [640, 240, 240]);
});

test('Break In scans fresh frames with prompts hidden and resets on stream change', async (t) => {
  const s = scanner(t);
  let frames = 5;
  s.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames });
  s.video.centre = lockHud();
  s.pad.saw = ({ breakIn, newStream }) => s.seen.push([breakIn, newStream]);
  s.update(null, null, true);
  await s.tick();
  await s.finish();
  assert.deepEqual(s.video.crop, [902.4, 482.4, 115.2, 115.2, 0, 0, 96, 96]);
  s.video.currentTime = 1; // Playback clock advanced but the decoded frame did not.
  await s.tick(180);
  assert.equal(s.work.length, 0);
  assert.deepEqual(s.reads, [640, 96]);
  frames++;
  s.video.centre = lockHud({ offset: 17 });
  await s.tick(180);
  await s.finish();
  s.video.srcObject = {};
  await s.tick(180);
  await s.finish();
  assert.deepEqual(s.seen, [[true, true], [true, false], [true, true]]);
  frames++;
  s.update(null);
  await s.tick();
  await s.finish();
  assert.equal(s.reads.at(-1), 640);
  assert.deepEqual(s.seen.at(-1), [undefined, false]);
});

test('vehicle evidence uses the sample time and counts each displayed frame once across binding changes', async (t) => {
  const s = scanner(t);
  const quality = { totalVideoFrames: 42, droppedVideoFrames: 2 };
  s.video.getVideoPlaybackQuality = () => quality;
  s.pad.saw = (result) => s.seen.push(result);
  s.update(null);
  await s.tick();
  const beforeCompletion = performance.now();
  await s.finish();
  assert.ok(s.seen[0].sampled <= beforeCompletion);
  assert.equal(s.seen[0].newStream, true);
  s.video.currentTime = 1;
  quality.totalVideoFrames++;
  quality.droppedVideoFrames++;
  await s.tick(180);
  assert.equal(s.work.length, 0, 'dropped frames do not confirm a vehicle');
  s.update('auto', { A: 'Enter' });
  await s.tick();
  await s.finish();
  s.update('auto', { A: 'Space' });
  await s.tick();
  await s.finish();
  assert.deepEqual(s.reads, [640, 240, 240], 'keep updating labels without repeating the HUD read');
  assert.equal(s.seen.length, 1);
  quality.totalVideoFrames++;
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen[1].newStream, false);
  quality.totalVideoFrames = 4;
  await s.tick(180);
  await s.finish();
  assert.equal(s.seen[2].newStream, true, 'a restarted frame counter invalidates old evidence');
});

test('local Break In detection requires the track, bright marker and dark lettering', async (t) => {
  const s = scanner(t, true);
  s.pad.saw = ({ breakIn }) => s.seen.push(breakIn);
  s.update(null, null, true);
  await s.tick();
  await s.finish(); // Worker blocked, retry locally.
  const cases = [{}, { track: false }, { marker: false }, { ink: false }];
  for (const [frame, parts] of cases.entries()) {
    s.video.centre = lockHud(parts);
    s.video.currentTime = frame;
    await s.tick(frame ? 180 : 0);
  }
  assert.deepEqual(s.seen, [true, false, false, false]);
});

test('one frame feeds both detectors and stale layer or stream results are discarded', async (t) => {
  const s = scanner(t);
  s.update('auto', { A: 'Enter' });
  await s.tick();
  s.update(null); // F4 hides prompts while vehicle detection stays active.
  await s.tick(200);
  assert.equal(s.work.length, 1);
  await s.finish();
  assert.deepEqual(s.reads, [640, 240]);
  await s.tick();
  s.video.srcObject = {};
  await s.finish();
  assert.deepEqual(s.seen, []);
  await s.tick();
  await s.finish();
  assert.deepEqual(s.seen, [true]);
  assert.deepEqual(s.reads, [640, 240, 640, 640]);
  assert.equal(s.closed, 3);
  s.pad.watching = () => false;
  await s.tick(500);
  assert.equal(s.work.length, 0);
});

test('blocked worker switches to local crops without retrying the worker', async (t) => {
  const s = scanner(t, true);
  s.update('auto', { A: 'Enter' });
  await s.tick();
  await s.finish();
  await s.tick();
  await s.tick(200);
  assert.deepEqual(s.seen, [true]);
  s.video.currentTime = 1;
  await s.tick(200);
  assert.equal(s.work.length, 0);
  assert.equal(s.closed, 1);
  assert.deepEqual(s.seen, [true, true]);
  assert.deepEqual(s.reads, [640, 240, 240, 640, 240]);
});

test('a stalled worker gets one fresh start before falling back locally', async (t) => {
  const s = scanner(t);
  s.update(null);
  await s.tick();
  await s.tick(1000);
  await s.tick();
  assert.equal(s.work.length, 2);
  assert.equal(s.closed, 1);
  await s.tick(1000);
  await s.tick();
  assert.equal(s.closed, 2);
  assert.equal(s.work.length, 2);
  assert.deepEqual(s.seen, [true]);
});
