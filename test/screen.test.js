'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');
const { findHud, findExit, findSlot, createScan, PARTS } = require('../src/screen');

// ── What is found in a picture ──
const NOTHING = { map: false, clock: false, card: false, panel: false, air: false };
const MAP = { ...NOTHING, map: true };
function randomizer(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }

/** A noisy corner of a picture, with the game's small map drawn on it if asked. */
function corner({ map, clock, card, sign, district, turn, air, icons = 1, x = 32, y = 284, size = 1, noise = 30, night = false } = {}) {
  const W = 640, H = 480, grey = new Uint8Array(W * H);
  const random = randomizer(3);
  for (let i = 0; i < grey.length; i++) grey[i] = (night ? 25 : 90) + random() * noise;
  const fill = (x0, y0, w, h, value) => {
    for (let j = Math.round(y0); j < y0 + h; j++) for (let i = Math.round(x0); i < x0 + w; i++) if (i >= 0 && i < W && j >= 0 && j < H) grey[j * W + i] = value(i, j);
  };
  const w = 301 * size, h = 167 * size, round = 14 * size;
  if (map) {
    const inside = night ? 55 : 185;
    fill(x, y, w, h, () => inside);
    fill(x + 100 * size, y, 60 * size, h, () => inside - 15);
    for (const at of [y, y + h - 2]) fill(x + round, at, w - 2 * round, 2, () => inside + 20);
    for (const at of [x, x + w - 2]) fill(at, y + round, 2, h - 2 * round, () => inside + 20);
    for (let k = 0; k < icons; k++) fill(x + 20 + k * 30 * size, y + h - 12, 26, 24, () => 60);
    if (air) for (let at = y + 3 * size; at < y + h - 4; at += 15.9 * size) fill(x + w / 2 - 8 * size, at, 16 * size, 2, () => 250);
  }
  const text = (x0, y0, w0, h0) => fill(x0, y0, w0, h0, (i, j) => (i % 6 < 2 ? 245 : grey[j * W + i]));
  if (clock) {
    fill(x + 182 * size, y + 8 * size, 112 * size, 30 * size, () => 80);
    text(x + 194 * size, y + 14 * size, 64 * size, 18 * size);
    fill(x + 262 * size, y + 17 * size, 20 * size, 16 * size, () => 40);
    fill(x + 264 * size, y + 19 * size, 16 * size, 3 * size, () => 245);
    for (const stem of [264, 271, 278]) fill(x + stem * size, y + 19 * size, 2 * size, 12 * size, () => 245);
  }
  if (card || sign) {
    const up = y - ((district ? 48 : 0) + (turn ? 73 : 0)) * size;
    fill(x, up - 145 * size, w, 97 * size, (i) => 45 - (i - x) * 0.06);
    // Up to three lines of text, or something else that is lit, right in the middle.
    const lines = sign ? [[-100, 180]] : { 1: [[-79, 180]], 2: [[-107, 180], [-79, 40]], 3: [[-135, 90], [-107, 180], [-79, 40]] }[card];
    for (const [at, wide] of lines) text(x + (151 - wide / 2) * size, up + at * size, wide * size, 19 * size);
    fill(x, up - 48 * size, w, 39 * size, (i) => 68 - (i - x) * 0.06);
  }
  if (district) {
    fill(x, y - 50 * size, w, 40 * size, () => 38);
    text(x + 100 * size, y - 40 * size, 100 * size, 20 * size);
  }
  if (turn) {
    const up = y - (district ? 48 : 0) * size;
    fill(x, up - 73 * size, w * 0.78, 64 * size, () => 33);
    fill(x + w * 0.78, up - 73 * size, w * 0.22, 64 * size, () => 180);
    text(x + 16 * size, up - 64 * size, 120 * size, 20 * size);
  }
  return grey;
}
test('the map, its clock, the vehicle card and the scale of an aircraft are found, and nothing else is', () => {
  const usual = { x: 33, y: 284, w: 300, h: 167 };
  const look = (options, known) => { const { at, ...seen } = findHud(corner(options), known); return seen; };
  for (const night of [false, true]) {
    for (const known of [usual, undefined]) {
      assert.deepEqual(look({ night }, known), NOTHING);
      assert.deepEqual(look({ night, map: true }, known), MAP);
      assert.deepEqual(look({ night, map: true, clock: true }, known), { ...MAP, clock: true });
      for (const card of [1, 2, 3]) assert.deepEqual(look({ night, map: true, card }, known), { ...MAP, card: true, panel: true }, `${card} lines`);
      assert.deepEqual(look({ night, map: true, sign: true }, known), { ...MAP, panel: true }, 'a lit window at night');
      assert.deepEqual(look({ night, map: true, air: true }, known), { ...MAP, air: true });
      assert.deepEqual(look({ night, map: true, district: true }, known), MAP, 'the name of a district');
      assert.deepEqual(look({ night, map: true, turn: true }, known), MAP, 'the next turn');
      for (const between of [{ district: true }, { turn: true }, { district: true, turn: true }]) {
        assert.deepEqual(look({ night, map: true, card: 2, clock: true, ...between }, known), { ...MAP, card: true, panel: true, clock: true }, `above ${Object.keys(between)}`);
      }
      assert.deepEqual(look({ night, map: true, card: 2, x: 90, y: 250 }, known), { ...MAP, card: true, panel: true }, 'moved');
      assert.deepEqual(look({ night, map: true, size: 1.2, y: 260 }, known), MAP, 'larger');
      assert.deepEqual(look({ night, map: true, card: 2, size: 1.2, y: 260 }, known), { ...MAP, card: true, panel: true }, 'larger, with its card');
    }
    assert.deepEqual(look({ night, map: true, icons: 9 }, usual), MAP, 'icons along one side');
  }
});

// Capital letters as narrow as in the game, 9 high.
const LETTERS = {
  A: '..##..|..##..|..##..|.####.|.####.|.#..#.|.####.|######|##..##',
  B: '####.|#####|##.##|##.##|####.|##.##|##.##|##.##|#####',
  C: '.###.|#####|##.##|##...|##...|##...|##.##|##.##|####.',
  D: '####.|#####|##.##|##.##|##.##|##.##|##.##|#####|####.',
  E: '#####|#####|##...|####.|####.|##...|##...|#####|#####',
  I: '##|##|##|##|##|##|##|##|##',
  K: '##.##..|##.##..|##.##..|####...|#####..|##.##..|##.##..|##..#..|##..##.',
  M: '##...##|##...##|###.###|#######|##.#.##|##.#.##|##...##|##...##|##...##',
  N: '##..##|##..##|##..##|###.##|######|##.###|##..##|##..##|##..##',
  O: '.###.|#####|##.##|##.##|##.##|##.##|##.##|#####|.###.',
  P: '####.|#####|##.##|##.##|#####|####.|##...|##...|##...',
  R: '####.|#####|##.##|##.##|####.|##.##|##.##|##.##|##.##',
  T: '######|######|..##..|..##..|..##..|..##..|..##..|..##..|..##..',
  U: '##..##|##..##|##..##|##..##|##..##|##..##|##..##|######|.####.',
  X: '##.##|##.##|####.|.###.|.###.|####.|##.##|##.##|##.##',
};
/** A prompt in the bottom right corner: a word, dark around its letters, and a white disc with a B. */
function prompt(word, { light = 235, behind = 60, noise = 12 } = {}) {
  const random = randomizer(7);
  const grey = Uint8Array.from({ length: 800 }, () => behind + random() * noise);
  const lit = [];
  let x = 31;
  for (const letter of [...word].reverse()) {
    const rows = LETTERS[letter].split('|');
    x -= rows[0].length + 1;
    rows.forEach((row, j) => [...row].forEach((c, i) => { if (c === '#') lit.push([x + i, 3 + j]); }));
  }
  const inside = '####|#..#|#..#|####|#..#|#..#|####'.split('|');
  for (let j = 1; j <= 13; j++) {
    for (let i = 36; i <= 49; i++) if (Math.hypot(i - 42.5, j - 7) < 6.9 && inside[j - 4]?.[i - 41] !== '#') lit.push([i, j]);
  }
  if (word) {
    for (const [i, j] of lit) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) grey[(j + dy) * 50 + i + dx] = 20;
    for (const [i, j] of lit) grey[j * 50 + i] = light;
  }
  return grey;
}
test('BACK, EXIT and CLOSE MENU tell that something is open, other prompts do not', () => {
  for (const behind of [20, 60, 150]) {
    assert.equal(findExit(prompt('BACK', { behind })), true, `BACK on ${behind}`);
    assert.equal(findExit(prompt('EXIT', { behind })), true, `EXIT on ${behind}`);
    assert.equal(findExit(prompt('MENU', { behind })), true, `the end of CLOSE MENU on ${behind}`);
    for (const word of ['DROP', 'TAXI', 'ROPE', 'PUTON', '']) assert.equal(findExit(prompt(word, { behind })), false, `${word} on ${behind}`);
  }
  assert.equal(findExit(new Uint8Array(800).fill(255)), false);
});

test('the weapon wheel: which place is chosen, and which have something in them', () => {
  const W = 400, centres = [[200, 37], [315, 92], [345, 173], [315, 254], [200, 309], [85, 254], [55, 173], [85, 92]];
  const draw = (chosen, filled) => {
    const random = randomizer(5);
    const grey = Uint8Array.from({ length: W * 345 }, () => 70 + random() * 10);
    centres.forEach(([cx, cy], n) => {
      for (let y = -32; y <= 32; y++) {
        for (let x = -48; x <= 48; x++) {
          const at = (cy + y) * W + cx + x;
          if (at < 0 || at >= grey.length) continue;
          if (n === chosen && (Math.abs(x) >= 46 || Math.abs(y) >= 30)) grey[at] = 252;
          else if (filled.includes(n) && Math.abs(x) < 34 && y > -20 && y < 8) grey[at] = (x + 40) % 8 < 4 ? 200 : 60;
        }
      }
    });
    return grey;
  };
  for (let n = 0; n < 8; n++) assert.deepEqual(findSlot(draw(n, [0, 2, n])), { slot: n, filled: 0b101 | (1 << n) });
  assert.equal(findSlot(draw(null, [1])).slot, null, 'still fading in');
});

test('the black bars of the cinematic camera', () => {
  /** Reads a 1080p picture given as brightness at (x, y). */
  const read = (picture) => {
    const parts = [];
    globalThis.OffscreenCanvas = class {
      getContext() {
        return {
          drawImage: (_frame, ...part) => parts.push(part),
          getImageData(_x, _y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            for (const [sx, sy, sw, sh, dx, dy, dw, dh] of parts) {
              for (let j = 0; j < dh; j++) for (let i = 0; i < dw; i++) data.fill(picture(sx + (i + 0.5) * sw / dw, sy + (j + 0.5) * sh / dh), ((dy + j) * w + dx + i) * 4, ((dy + j) * w + dx + i) * 4 + 3);
            }
            return { data };
          },
        };
      }
    };
    try { return createScan(PARTS, () => () => [])({}, { width: 1920, height: 1080 }).bars; }
    finally { delete globalThis.OffscreenCanvas; }
  };
  const bar = (y) => y < 60 || y >= 1020;
  const world = (x, y) => 90 + (x + y) % 40;
  const map = (x, y) => x > 32 && x < 334 && y > 884 && y < 1051;
  assert.equal(read((x, y) => (bar(y) ? 0 : world(x, y))), true);
  assert.equal(read((x, y) => (map(x, y) ? 180 : bar(y) ? 0 : world(x, y))), true, 'the small map comes up near the destination');
  assert.equal(read((x, y) => (y > 1025 && y < 1050 && x > 1640 ? 255 : bar(y) ? 1 : world(x, y))), true, 'prompts');
  assert.equal(read((x, y) => (bar(y) ? 0 : y > 300 && y < 700 ? world(x, y) : 2)), null, 'too dark next to the bars to tell');
  assert.equal(read(world), false);
  assert.equal(read((x, y) => (y < 540 ? 1 : world(x, y))), false, 'a black sky');
});

test('a video frame is drawn once, because each draw converts all of it again', () => {
  const video = {};
  let draws = 0;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      return {
        canvas: this, drawImage(from) { if (from === video) draws += 1; },
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      };
    }
  };
  try { createScan(PARTS, () => () => [])(video, { width: 1920, height: 1080, wheel: true, prompts: true }); }
  finally { delete globalThis.OffscreenCanvas; }
  assert.equal(draws, 1);
});

// ── Reading the stream ──
const sources = ['prompts', 'screen'].map((name) => readFileSync(require.resolve(`../src/${name}`), 'utf8'));
/** Run the generated worker on demand, so that the stream can change in the middle of a read. */
function watcher(t, blocked = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const work = [], seen = [], reads = [], frames = [];
  let closed = 0, now = 0;
  const video = { videoWidth: 1920, videoHeight: 1080, requestVideoFrameCallback: (fn) => { frames.push(fn); } };
  const s = { video, work, seen, reads, wait: 0, get closed() { return closed; } };
  const pad = { watching: () => s.wait, choosing: () => false, pressing: () => ['LT'], saw: (result) => seen.push(result) };
  class OffscreenCanvas {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      return { canvas: this, drawImage() {}, getImageData(x, y, w, h) { reads.push(w); return { data: new Uint8ClampedArray(w * h * 4) }; } };
    }
  }
  class Worker {
    constructor(script) {
      this.self = { postMessage: (data) => this.onmessage({ data }) };
      runInNewContext(script, { self: this.self, OffscreenCanvas });
    }
    postMessage(data, transfer) {
      assert.equal(transfer[0], data.frame);
      work.push(() => (blocked ? this.onerror() : this.self.onmessage({ data })));
    }
    terminate() {}
  }
  const world = {
    process: { type: 'renderer' }, document: { createElement: () => ({ style: {} }) }, performance: { now: () => now },
    setTimeout, clearTimeout, setInterval, Worker, OffscreenCanvas,
    URL: { createObjectURL: (blob) => blob.source, revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.source = parts.join(''); } },
    VideoFrame: class { close() { closed++; } },
  };
  runInNewContext(sources.join('\n').replaceAll("'use strict';", ''), world);
  s.label = world.watchScreen(pad, () => s.video);
  s.tick = async (ms) => { now += ms; t.mock.timers.tick(ms); await setImmediate(); };
  s.frame = async () => { for (const fn of frames.splice(0)) fn(); await setImmediate(); };
  s.finish = async () => { work.shift()(); await setImmediate(); };
  return s;
}

test('every frame is looked at while something is changing, one at a time', async (t) => {
  const s = watcher(t);
  await s.tick(500);                                              // notices the video
  assert.equal(s.work.length, 1);
  await s.tick(16);
  await s.frame();
  assert.equal(s.work.length, 1, 'the first is still being read');
  await s.finish();
  assert.deepEqual(s.reads, [640, 292, 1280], 'one frame feeds everything');
  assert.deepEqual({ ...s.seen[0], hits: [...s.seen[0].hits] }, { ui: null, ...NOTHING, bars: null, blank: true, hits: [] });
  await s.tick(16);
  await s.frame();
  assert.equal(s.work.length, 1);
  await s.finish();
  s.wait = 90;
  for (const [ms, expected] of [[16, 0], [16, 0], [64, 1]]) {
    await s.tick(ms);
    await s.frame();
    assert.equal(s.work.length, expected);
  }
  await s.finish();
  assert.equal(s.closed, 3, 'frames are given back');
  s.wait = null;
  await s.tick(500);
  await s.frame();
  assert.equal(s.work.length, 0);
});
test('a stream that changed during the read, or a picture that is too old, does not count', async (t) => {
  const s = watcher(t);
  await s.tick(500);
  s.video.videoWidth = 1280;
  await s.finish();
  await s.tick(16);
  await s.frame();
  await s.tick(300);
  await s.finish();
  assert.equal(s.seen.length, 0);
});
test('a blocked worker switches to reading here, without trying the worker again', async (t) => {
  const s = watcher(t, true);
  await s.tick(500);
  await s.finish();
  for (let i = 0; i < 2; i++) { await s.tick(16); await s.frame(); }
  assert.equal(s.work.length, 0);
  assert.equal(s.closed, 1);
  assert.equal(s.seen.length, 2);
  assert.deepEqual(s.reads, [640, 292, 1280, 640, 292, 1280]);
});
test('a stalled worker gets one fresh start before that', async (t) => {
  const s = watcher(t);
  await s.tick(500);
  await s.tick(1000);
  await s.tick(16);
  await s.frame();
  assert.equal(s.work.length, 2);
  assert.equal(s.closed, 1);
  await s.tick(1000);
  await s.tick(16);
  await s.frame();
  assert.equal(s.closed, 2);
  assert.equal(s.work.length, 2);
  assert.equal(s.seen.length, 1);
});

test('a button on something in the world is found and followed, and forgotten when it is gone', () => {
  // A canvas that only remembers which part of the picture it holds, and a matcher that looks there.
  let source, target = null, heading = 0;
  const saved = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      return { canvas: this, drawImage(_, x, y, w) { source = { x: x / 1.5, y: y / 1.5, w: w / 1.5 }; }, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).map((_, i) => (w === 250 && (i >> 2) % w < heading ? 255 : 0)) }) };
    }
  };
  const matcher = () => (data, w, h, known = []) => {
    const at = target && { x: target.x - source.x, y: target.y - source.y };
    const room = at && Math.min(at.x, at.y, w - at.x, h - at.y);
    if (target?.pale && !known.some(({ button, x, y }) => button === (target.button ?? 'Y') && Math.hypot(x - at.x, y - at.y) < 5)) return [];
    return room > 9 ? [{ button: 'Y', size: 18, wide: 18, ...target, ...at, ring: room > 15 }] : [];
  };
  try {
    const scan = createScan(PARTS, matcher);
    let followed;
    const look = (down) => { followed = null; return scan({}, { width: 1920, height: 1080, prompts: true, down }, ({ marks }) => { followed = marks; }); };
    const until = (times) => { let seen; for (let i = 0; i < times; i++) seen = look(); return seen; };
    target = { x: 500, y: 300 };
    assert.deepEqual(until(6).marks.map(({ x, y }) => [x, y]), [[500, 300]]);
    for (let i = 0; i < 20; i++) {
      target = { x: target.x + 30, y: target.y - 10 };
      const { marks, hits } = look();
      assert.deepEqual(marks.map(({ x, y }) => [Math.round(x), Math.round(y)]), [[target.x, target.y]], `step ${i}`);
      assert.deepEqual(followed, marks, 'and told before the rest is read');
      assert.deepEqual(hits, [], 'only the corner tells what E does');
    }
    const { x } = target;
    target = { x: x + 0.6, y: target.y };
    assert.equal(look().marks[0].x, x, 'a label does not tremble');
    target = { x, y: target.y, pale: true };
    assert.equal(until(9).marks.length, 1, 'one that is down and only known to be there');
    target = null;
    assert.deepEqual(until(3).marks, []);
    target = { x: 1244, y: 691 };
    const seen = look();
    assert.equal(seen.marks.length, 1);
    target = { x: 1244.4, y: 691, pale: true };
    assert.equal(until(9).marks.length, 1, 'in the corner too');
    for (const [size, down] of [[14.8, true], [14.8, true], [16.4, false], [18, false], [17, false]]) {
      target = { x: 1244, y: 691, size };
      const [mark] = look().marks;
      assert.deepEqual([!!mark.down, mark.size], [down, down ? 18 : size], `a disc of ${size}, after one of 18, is down or not`);
    }
    target = { x: 1244, y: 691, size: 18 };
    look();
    // The name of who the player looks at comes with an LT that is down from the start.
    target = { x: 1244, y: 690, button: 'LT', pale: true };
    assert.deepEqual(look(['RT']).marks, []);
    assert.equal(look(['LT']).marks.length, 1);
    assert.equal(look([]).marks.length, 1, 'the picture is later than the key');
    assert.equal(seen.marks[0].first, true);
    assert.equal(seen.hits[0].button, 'Y');
    for (const [x, y] of [[1030, 600], [1036, 600], [1044, 600], [1050, 600], [1100, 470], [1100, 484], [1100, 490]]) {
      target = { x, y };
      assert.deepEqual(until(6).marks.map((mark) => [mark.x, mark.y, mark.ring]), [[x, y, true]], `with all that is around it, at ${x}, ${y}`);
    }
    // The page with the controls always has View here. The heading over the controller says what they are for.
    target = { x: 664, y: 176, button: 'VIEW' };
    for (const [wide, about] of [[188, 'drive'], [67, undefined], [64, 'drive'], [76, 'fly'], [80, undefined]]) {
      heading = wide;
      assert.equal(until(6).about, about, `a heading of ${wide}`);
    }
  } finally { globalThis.OffscreenCanvas = saved; }
});
