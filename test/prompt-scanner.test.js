'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');

const source = readFileSync(require.resolve('../src/prompts'), 'utf8');

// Run the generated worker on demand so a binding or stream can change mid-scan.
function scanner(t, blocked = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const work = [], seen = [], reads = [];
  const video = { videoWidth: 1920, videoHeight: 1080, readyState: 4, srcObject: {} };
  const pad = { watching: () => true, saw: (result) => seen.push(result.map) };
  let closed = 0;
  class OffscreenCanvas {
    getContext() {
      return {
        drawImage() {},
        getImageData(x, y, w, h) {
          reads.push(w);
          return { data: new Uint8ClampedArray(w * h * 4) };
        },
      };
    }
  }
  class Worker {
    constructor(script) {
      this.self = { postMessage: (data) => this.onmessage({ data }) };
      runInNewContext(script, { self: this.self, OffscreenCanvas });
    }
    postMessage(data, transfer) {
      assert.equal(transfer[0], data.frame);
      work.push(() => blocked ? this.onerror() : this.self.onmessage({ data }));
    }
    terminate() {}
  }
  const world = {
    process: { type: 'renderer' }, document: { createElement: () => ({ style: {} }) },
    setTimeout, clearTimeout, performance, Worker, OffscreenCanvas,
    URL: { createObjectURL: (blob) => blob.source, revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.source = parts.join(''); } },
    VideoFrame: class { close() { closed++; } },
  };
  runInNewContext(source, world);
  const update = world.startPadScanner(pad, () => ({ map: true }), () => video);
  const tick = async (ms = 0) => { t.mock.timers.tick(ms); await setImmediate(); };
  const finish = async () => { work.shift()(); await setImmediate(); };
  return { video, pad, update, tick, finish, work, seen, reads, get closed() { return closed; } };
}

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
  assert.equal(s.work.length, 0);
  assert.equal(s.closed, 1);
  assert.deepEqual(s.seen, [true, true]);
  assert.deepEqual(s.reads, [640, 240, 640, 240]);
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
