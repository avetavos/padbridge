'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');
const { findHud, findExit, findSlot, findRing, createScan, PARTS } = require('../src/screen');
const { createMatcher } = require('../src/prompts');
const { layout } = require('../src/recognition');
const { makeWorld } = require('./world');

// ── What is found in a picture ──
const NOTHING = { map: false, clock: false, card: false, panel: false, air: false, route: false };
const MAP = { ...NOTHING, map: true };
function randomizer(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }

/** A noisy corner of a picture, with the game's small map drawn on it if asked. */
function corner({ map, clock, card, sign, district, turn, air, lit, route, mark, dots, icons = 1, x = 32, y = 284, size = 1, noise = 30, night = false } = {}) {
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
  // How far it is to the destination, as "444 ft": pure white. `mark`: something else that is lit there, two letters wide.
  if (route) fill(x + 11 * size, y + 12 * size, 52 * size, 15 * size, (i, j) => (i % 6 < 2 ? 255 : grey[j * W + i]));
  if (mark) fill(x + 12 * size, y + 12 * size, 28 * size, 14 * size, (i, j) => (i % 6 < 2 ? 255 : grey[j * W + i]));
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
    if (dots) for (const at of [95, 101]) fill(x + at * size, up - 112 * size, 4 * size, 4 * size, () => 160);       // of an Ü
    fill(x, up - 48 * size, w, 39 * size, (i) => 68 - (i - x) * 0.06);
    // The two icons under the name, lit as on a boat or in a plane: a ring with something in it.
    if (lit) {
      for (const middle of [131, 171]) {
        fill(x + (middle - 14) * size, up - 42 * size, 28 * size, 28 * size, (i, j) => {
          const far = Math.hypot(i - x - middle * size, j - up + 28 * size) / size;
          return (far > 10.3 && far < 13) || far < 6.8 ? 200 : grey[j * W + i];
        });
      }
    }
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
      assert.deepEqual(look({ night, map: true, card: 2, clock: true, lit: true }, known), { ...MAP, card: true, panel: true, clock: true }, 'its icons lit, as on a boat');
      assert.deepEqual(look({ night, map: true, card: 2, dots: true }, known), { ...MAP, card: true, panel: true }, 'the dots of a name with an Ü');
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

test('the distance of a route is read off the top left corner of the map, and an icon there is not one', () => {
  const usual = { x: 33, y: 284, w: 300, h: 167 };
  const look = (options, known) => { const { at, ...seen } = findHud(corner({ map: true, ...options }), known); return seen; };
  for (const night of [false, true]) {
    for (const known of [usual, undefined]) {
      assert.deepEqual(look({ night, route: true }, known), { ...MAP, route: true });
      assert.deepEqual(look({ night, route: true, turn: true, clock: true, card: 2 }, known), { ...MAP, route: true, clock: true, card: true, panel: true }, 'with all the rest');
      assert.deepEqual(look({ night, route: true, size: 1.2, y: 260 }, known), { ...MAP, route: true }, 'larger');
      assert.deepEqual(look({ night, mark: true }, known), MAP, 'too short for a distance');
    }
  }
});

test('on a bright street two sides of the map can fade, if the player is on it', () => {
  const usual = { x: 33, y: 284, w: 300, h: 167 };
  const grey = corner({ map: true });
  const fill = (x, y, w, h, level) => { for (let j = y; j < y + h; j++) grey.fill(level, 640 * j + x, 640 * j + x + w); };
  for (const x of [32, 333]) fill(x - 10, 350, 20, 94, 185);
  assert.equal(findHud(grey, usual).map, false);
  fill(174, 405, 18, 18, 36);
  fill(181, 412, 4, 4, 232);
  assert.equal(findHud(grey, usual).map, true);
});
test('one bright icon is not the time, on a map of any size', () => {
  const size = 1.2, known = { x: 33, y: 240, w: 361, h: 200 };
  const clock = (lit, wide) => {
    const grey = corner({ map: true, y: 240, size });
    const fill = (x, y, w, h, level) => { for (let j = Math.round(240 + y * size); j < 240 + (y + h) * size; j++) grey.fill(level, 640 * j + Math.round(32 + x * size), 640 * j + Math.round(32 + (x + w) * size)); };
    fill(183, 8, 112, 30, 64);
    for (const x of lit) fill(x, 13, wide, 16, 245);
    return findHud(grey, known).clock;
  };
  assert.equal(clock([254], 20), false);
  assert.equal(clock([214, 220, 226, 232, 238, 244, 250, 256, 262, 268, 274, 280], 2), true);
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
  O: '.####.|######|##..##|##..##|##..##|##..##|##..##|######|.####.',
  P: '####.|#####|##.##|##.##|#####|####.|##...|##...|##...',
  R: '####.|#####|##.##|##.##|####.|##.##|##.##|##.##|##.##',
  T: '######|######|..##..|..##..|..##..|..##..|..##..|..##..|..##..',
  U: '##..##|##..##|##..##|##..##|##..##|##..##|##..##|######|.####.',
  X: '##.##|##.##|####.|.###.|.###.|####.|##.##|##.##|##.##',
};
/** A prompt in the bottom right corner: a word, dark around its letters, and a white disc with a B, or with the circle of a PlayStation. */
function prompt(word, { light = 235, behind = 60, noise = 12, circle = false } = {}) {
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
    for (let i = 36; i <= 49; i++) {
      const far = Math.hypot(i - 42, j - 7);
      if (circle ? far < 6.6 && !(far > 3.3 && far < 4.7) : Math.hypot(i - 42.5, j - 7) < 6.9 && inside[j - 4]?.[i - 41] !== '#') lit.push([i, j]);
    }
  }
  if (word) {
    for (const [i, j] of lit) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) grey[(j + dy) * 50 + i + dx] = 20;
    for (const [i, j] of lit) grey[j * 50 + i] = light;
  }
  return grey;
}
/** The end of SELECT, as wide as in the game, and a round A. */
function select(behind, word = [['####|##..|##..|####|####|##..|##..|####|####', 5], ['##..|##..|##..|##..|##..|##..|##..|####|####', 10], ['####|##..|##..|####|####|##..|##..|####|####', 15],
  ['.###.|##.##|##.##|##...|##...|##...|##.##|##.##|.###.', 21], ['#####|..#..|..#..|..#..|..#..|..#..|..#..|..#..|..#..', 27]]) {
  const grey = prompt('', { behind }), lit = [];
  for (const [rows, x] of word) rows.split('|').forEach((row, j) => [...row].forEach((c, i) => { if (c === '#') lit.push([x + i - 3, 3 + j]); }));
  const inside = '..##..|..##..|.#..#.|.#..#.|.####.|##..##|#....#'.split('|');
  for (let j = 1; j <= 13; j++) for (let i = 36; i <= 49; i++) if (Math.hypot(i - 42.5, j - 7) < 6.9 && inside[j - 4]?.[i - 40] !== '#') lit.push([i, j]);
  for (const [i, j] of lit) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (i + dx >= 0) grey[(j + dy) * 50 + i + dx] = 20;
  for (const [i, j] of lit) grey[j * 50 + i] = 235;
  return grey;
}
test('BACK, EXIT, CLOSE MENU and the NO of a question tell that something is open, other prompts do not', () => {
  for (const behind of [20, 60, 150]) {
    assert.equal(findExit(prompt('BACK', { behind })), true, `BACK on ${behind}`);
    assert.equal(findExit(prompt('EXIT', { behind })), true, `EXIT on ${behind}`);
    assert.equal(findExit(prompt('MENU', { behind })), true, `the end of CLOSE MENU on ${behind}`);
    assert.equal(findExit(prompt('NO', { behind })), true, `YES or NO on ${behind}`);
    assert.equal(findExit(select(behind)), true, `SELECT alone, in a shop that does not let go yet, on ${behind}`);
    assert.equal(findExit(select(behind, [])), false, `an A without a word on ${behind}`);
    for (const word of ['DROP', 'TAXI', 'ROPE', 'PUTON', 'ON', 'NOD', 'RUNTO', '']) assert.equal(findExit(prompt(word, { behind })), false, `${word} on ${behind}`);
  }
  assert.equal(findExit(new Uint8Array(800).fill(255)), false);
});

test('a PlayStation says the same with its circle where an Xbox has the B', () => {
  for (const behind of [20, 60, 150]) {
    for (const word of ['BACK', 'EXIT', 'MENU', 'NO']) assert.equal(findExit(prompt(word, { behind, circle: true })), true, `${word} on ${behind}`);
    for (const word of ['DROP', 'TAXI', 'ROPE', 'ON', 'RUNTO']) assert.equal(findExit(prompt(word, { behind, circle: true })), false, `${word} on ${behind}`);
  }
});

test('the weapon wheel: which place is chosen, and which have something in them', () => {
  const W = 400, centres = [[200, 37], [315, 92], [345, 173], [315, 254], [200, 309], [85, 254], [55, 173], [85, 92]];
  const draw = (chosen, filled, knife) => {
    const random = randomizer(5);
    const grey = Uint8Array.from({ length: W * 345 }, () => 70 + random() * 10);
    centres.forEach(([cx, cy], n) => {
      for (let y = -32; y <= 32; y++) {
        for (let x = -48; x <= 48; x++) {
          const at = (cy + y) * W + cx + x;
          if (at < 0 || at >= grey.length) continue;
          if (n === chosen && (Math.abs(x) >= 46 || Math.abs(y) >= 30)) grey[at] = 252;
          else if (n === knife && Math.abs(x) < 17 && Math.abs(y) < 3) grey[at] = (x + 40) % 8 < 4 ? 200 : 60;
          else if (filled.includes(n) && Math.abs(x) < 34 && y > -20 && y < 8) grey[at] = (x + 40) % 8 < 4 ? 200 : 60;
        }
      }
    });
    return grey;
  };
  for (let n = 0; n < 8; n++) assert.deepEqual(findSlot(draw(n, [0, 2, n])), { slot: n, filled: 0b101 | (1 << n) });
  assert.equal(findSlot(draw(null, [1])).slot, null, 'still fading in');
  assert.deepEqual(findSlot(draw(0, [0, 2], 5)), { slot: 0, filled: 0b100101 }, 'a knife is a thin thing');
});

/** The middle of a picture with the ring of a lock: a shaded track, and a marker with lettering on it. */
function lock({ track = true, marker = true, ink = true, offset = 0, filled = 0, half = false, roof = false } = {}) {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const radius = Math.hypot(x - 48, y - 48), dx = x - 48 - offset, dy = y - 48;
      let color = [28, 28, 28, 255];
      if (track && radius >= 27 && radius <= 34) color = Math.atan2(y - 48, x - 48) / Math.PI < 2 * filled - 1 ? [252, 251, 253, 255] : [138, 94, 150, 255];
      if (track && half && y < 48 && radius >= 27 && radius <= 34) color = [70, 48, 60, 255];
      if (roof && y >= 48 && radius > 34) color = [180, 170, 150, 255];
      if (roof && track && y >= 48 && radius >= 27 && radius <= 34) color = [165, 122, 170, 255];
      if (marker && Math.hypot(dx, dy) <= 11) color = ink && Math.abs(dx) <= 2 && Math.abs(dy) <= 6 ? [20, 20, 20, 255] : [240, 219, 230, 255];
      data.set(color, (y * 96 + x) * 4);
    }
  }
  return data;
}
test('the ring of a lock has a track, a bright marker and dark lettering', () => {
  for (const offset of [0, 17, -17]) assert.ok(Math.hypot(findRing(lock({ offset })).x - 48 - offset, findRing(lock({ offset })).y - 48) < 2, `pushed ${offset}`);
  for (const filled of [0.3, 0.75, 1]) assert.ok(findRing(lock({ offset: 17, filled })), `white for ${filled}, as at the wrong angle`);
  for (const offset of [0, 17]) assert.equal(findRing(lock({ offset, half: true })).half, true, 'only down, as on an old car');
  for (const filled of [0, 0.3, 0.75, 1]) assert.equal(findRing(lock({ filled })).half, false, `all around, ${filled} of it white`);
  assert.equal(findRing(lock({ roof: true })).half, false, 'with something bright behind the lower half');
  for (const missing of ['track', 'marker', 'ink']) assert.equal(findRing(lock({ [missing]: false })), null, `no ${missing}`);
});

/** What the reader makes of a 1080p picture, given as the brightness or the [red, green, blue] at (x, y). */
function readPicture(picture, job, matcher = () => () => []) {
  const parts = [];
  globalThis.OffscreenCanvas = class {
    getContext(kind) {
      if (kind !== '2d') return null;
      return { clearRect() {},
        drawImage: (_frame, ...part) => parts.push(part),
        getImageData(_x, _y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (const [sx, sy, sw, sh, dx, dy, dw, dh] of parts) {
            for (let j = 0; j < dh; j++) {
              for (let i = 0; i < dw; i++) {
                const at = ((dy + j) * w + dx + i) * 4, colour = picture(sx + (i + 0.5) * sw / dw, sy + (j + 0.5) * sh / dh);
                if (Array.isArray(colour)) data.set(colour, at); else data.fill(colour, at, at + 3);
              }
            }
          }
          return { data };
        },
      };
    }
  };
  try { return createScan(PARTS, matcher)({}, { width: 1920, height: 1080, ...job }, () => {}); }
  finally { delete globalThis.OffscreenCanvas; }
}
test('the black bars of the cinematic camera', () => {
  const read = (picture) => readPicture(picture).bars;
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

test('the sign to skip a scene comes up with its A down already, and has a label from then on', () => {
  // As on an Xbox: a disc of 14 px at 720p, a grey ring, and a letter that the stream washes out.
  const sign = (x, y) => { const r = Math.hypot(x - 1866.3, y - 1037.2); return r < 10.8 ? (Math.abs(y - 1037) < 2 && r < 4 ? 205 : 252) : r > 16.8 && r < 21 ? 115 : undefined; };
  const bars = (x, y) => (y < 60 || y >= 1020 ? 0 : 90 + (x + y) % 40), world = () => 40;
  const look = (behind, down, drawn = sign) => readPicture((x, y) => drawn(x, y) ?? behind(x, y), { prompts: true, down }, createMatcher).hits.map(({ button, ring, held }) => [button, ring, held]);
  assert.deepEqual(look(bars, ['A']), [['A', true, 0]]);
  assert.deepEqual(look(bars, ['LB', 'A']), [['A', true, 0]], 'with another one');
  assert.deepEqual(look(bars, []), [], 'nobody holds A');
  assert.deepEqual(look(bars, ['A'], () => undefined), [], 'no sign');
  assert.deepEqual(look(world, ['A']), [], 'outside of a scene it can be any button: LT is as pale');
});
test('the map is told from a list by the word MAP in pink among the tabs, three of them or four', () => {
  const exit = prompt('EXIT');
  // Tabs as [first x, last x] of their words at 1080p, and which one is written in pink.
  const ui = (tabs, on) => readPicture((x, y) => {
    if (x >= 1782 && x < 1882 && y >= 1022 && y < 1054) return exit[Math.floor((y - 1022) / 2) * 50 + Math.floor((x - 1782) / 2)];
    const tab = y >= 40 && y < 60 ? tabs.findIndex(([from, to]) => x >= from && x <= to + 1 && Math.floor(x - from) % 6 < 4) : -1;
    return tab < 0 ? 30 : tab === on ? [240, 90, 150] : 235;
  }).ui;
  const three = [[808, 849], [896, 956], [1003, 1114]], four = [[702, 864], [912, 953], [1000, 1060], [1106, 1218]];
  assert.equal(ui(four, 1), 'map');
  assert.equal(ui(three, 0), 'map', 'before the story has a tab for the two of them');
  assert.equal(ui(three, 1), 'list', 'BRIEF, which is where MAP is among four');
  assert.equal(ui(three, 2), 'list', 'PROGRESS');
  assert.equal(ui(four, 0), 'list', 'JASON & LUCIA, which reaches over where MAP is among three');
  assert.equal(ui(four, 2), 'list', 'BRIEF among four');
  assert.equal(ui([], 0), 'list', 'a page without tabs');
});
test('the line of a route that crosses the place of the distance is not taken for it: that is white', () => {
  const read = (colour, options) => {
    const grey = corner({ map: true, night: true, ...options });
    return readPicture((x, y) => {
      if (x >= 640 || y < 600) return 40;
      const light = grey[Math.floor(y - 600) * 640 + Math.floor(x)];
      return light > 200 ? light : colour(x, y) ?? light;              // the distance stands over the line
    }).route;
  };
  // 4 px thick, sloping up through all of it, as in a recording.
  const line = (colour) => (x, y) => (x > 34 && x < 180 && Math.abs(y - 908 + (x - 34) * 0.1) < 2 ? colour : undefined);
  for (const colour of [[255, 120, 180], [40, 230, 200]]) {
    assert.equal(read(line(colour)), false, `${colour}`);
    assert.equal(read(line(colour), { route: true }), true, 'with the distance over it');
  }
});
test('a route is told from shops, which are as pink, by its line on the small map', () => {
  // The corner of the picture at 1080p, with something coloured on the small map.
  const pink = [250, 80, 160], dark = [30, 20, 30];
  const way = (options, colour) => {
    const grey = corner({ map: true, ...options });
    return readPicture((x, y) => (x >= 640 || y < 600 ? 40 : colour(x, y) ?? grey[Math.floor(y - 600) * 640 + Math.floor(x)])).way;
  };
  const near = (x, y, cx, cy) => Math.hypot(x - cx, y - cy);
  const dot = (cx, cy, r = 5.5, what = pink) => (x, y) => (near(x, y, cx, cy) < r ? what : undefined);
  // A shop: 22 px with rounded corners, and something dark in it that leaves 3 to 5 px around. Here it leaves up to 6.
  const shop = (cx, cy) => (x, y) => (Math.abs(x - cx) < 11 && Math.abs(y - cy) < 11 && near(x, y, cx, cy) < 14 ? (Math.abs(x - cx) < 7 && Math.abs(y - cy) < 5 ? dark : pink) : undefined);
  const line = (width) => (x, y) => (Math.abs(y - 980 + (x - 180) * 0.6) < width / 2 && x > 180 && x < 290 ? pink : undefined);
  const all = (...drawn) => (x, y) => { for (const draw of drawn) { const colour = draw(x, y); if (colour) return colour; } };
  for (const night of [false, true]) {
    assert.equal(way({ night }, () => undefined), undefined, 'nothing pink');
    assert.equal(way({ night }, line(16)), 'line', 'the way there');
    assert.equal(way({ night }, all(line(16), shop(80, 930), dot(290, 915))), 'line', 'with a shop beside it');
    assert.equal(way({ night }, dot(250, 960)), 'pink', 'the dot where it ends');
    for (let by = 0; by < 8; by++) assert.equal(way({ night }, all(shop(80 + by, 930), shop(180, 930 + by), shop(250 + by, 1000 + by))), 'pink', `three shops, ${by} px on`);
  }
  assert.equal(way({}, dot(250, 960, 5.5, [230, 60, 50])), undefined, 'a red dot is somebody else');
  assert.equal(way({}, dot(250, 960, 2.5)), undefined, 'a few pink points are nothing');
  assert.equal(way({}, dot(480, 960, 9)), undefined, 'pink beside the map is not on it');
});
test('a video frame is drawn once, because each draw converts all of it again', () => {
  const video = {};
  let draws = 0;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext(kind) {
      if (kind !== '2d') return null;
      return { clearRect() {},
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
function watcher(t, blocked = false, recognition, report, ps) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const work = [], seen = [], reads = [], frames = [];
  let closed = 0, now = 0;
  const video = { videoWidth: 1920, videoHeight: 1080, srcObject: { active: true, getVideoTracks: () => [{}] }, requestVideoFrameCallback: (fn) => { frames.push(fn); } };
  const s = { video, work, seen, reads, sweeps: [], rows: [], scripts: [], wait: 0, also: { ring: false, words: !!recognition }, get closed() { return closed; } };
  const pad = { watching: () => s.wait, choosing: () => false, pressing: () => ['LT'], looksFor: () => s.also, gameState: () => s.state(), saw: (result) => { seen.push(result); s.saw?.(result); } };
  class OffscreenCanvas {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext(kind) {
      if (kind !== '2d') return null;
      return { clearRect() {},
        canvas: this, drawImage(_frame, ...to) { if (this.canvas.width === 96) s.ringFrom = to; },
        getImageData(x, y, w, h) {
          reads.push(w);
          if (w === 96) return { data: lock() };
          if (w === 512 && s.broken) throw new Error('not allowed');
          const data = new Uint8ClampedArray(w * h * 4);
          if (report && w === 640) data.fill(200, 4 * (480 * w + 120), 4 * (480 * w + 122));       // not a blank picture
          return { data };
        },
      };
    }
  }
  class Worker {
    constructor(script) {
      s.scripts.push(script);
      if (blocked) { work.push(() => this.onerror()); return; }
      this.self = { postMessage: (data) => queueMicrotask(() => this.onmessage({ data })) };
      runInNewContext(script, { self: this.self, OffscreenCanvas });
    }
    postMessage(data, transfer) {
      assert.equal(blocked, false, 'a blocked worker never gets a frame, which it could not give back');
      assert.equal(transfer[0], data.frame);
      if (data.job.sweep) { s.sweeps.push(this); s.rows.push(data.job.sweep); return; }
      work.push(() => this.self.onmessage({ data }));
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
  s.label = world.watchScreen(pad, () => s.video, undefined, recognition, report, ps);
  s.tick = async (ms) => { now += ms; t.mock.timers.tick(ms); await setImmediate(); };
  s.frame = async () => { for (const fn of frames.splice(0)) fn(); await setImmediate(); };
  s.finish = async () => { work.shift()(); await setImmediate(); };
  /** One picture, `ms` after the last one, from arriving to what comes of it. */
  s.picture = async (ms = 100) => { await s.tick(ms); await s.frame(); if (work.length) await s.finish(); };
  return s;
}

test('a PlayStation gets the matcher of its own buttons, here and in the worker', async (t) => {
  const asked = [];
  for (const ps of [true, undefined]) createScan(PARTS, (which) => { asked.push(which); return () => []; }, ps);
  assert.deepEqual(asked, [true, undefined]);
  for (const ps of [true, undefined]) {
    const s = watcher(t, false, undefined, undefined, ps);
    await s.tick(500);                                            // notices the video, and starts the worker
    assert.equal(s.scripts.length > 0 && s.scripts.every((script) => script.includes(`}, ${!!ps});`)), true, `the worker is made with ${!!ps}`);
    t.mock.timers.reset();
  }
});

test('every frame is looked at while something is changing, one at a time', async (t) => {
  const s = watcher(t);
  await s.tick(500);                                              // notices the video
  assert.equal(s.work.length, 1);
  await s.tick(16);
  await s.frame();
  assert.equal(s.work.length, 1, 'the first is still being read');
  await s.finish();
  assert.deepEqual(s.reads, [640, 292, 880, 1280], 'one frame feeds everything');
  assert.deepEqual({ ...s.seen[0], hits: [...s.seen[0].hits] }, { ui: null, ...NOTHING, bars: null, blank: true, hits: [] });
  await s.tick(16);
  await s.frame();
  assert.equal(s.work.length, 1);
  await s.finish();
  await s.tick(16);
  await s.frame();
  await s.tick(30);
  await s.finish();
  s.wait = 90;
  for (const [ms, expected] of [[16, 0], [16, 0], [64, 1]]) {
    await s.tick(ms);
    await s.frame();
    assert.equal(s.work.length, expected);
  }
  await s.tick(10);
  await s.finish();
  for (const [ms, expected] of [[16, 0], [16, 1]]) {
    await s.tick(ms);
    await s.frame();
    assert.equal(s.work.length, expected, 'a computer that reads in 10 ms does not wait that long');
  }
  await s.finish();
  assert.equal(s.closed, 5, 'frames are given back');
  s.wait = null;
  await s.tick(500);
  await s.frame();
  assert.equal(s.work.length, 0);
});
test('a label goes where the latest picture has its button, also while a whole picture is being read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 0, frame, shown, wait = 0;
  const jobs = [], sweeps = [], video = { videoWidth: 1920, videoHeight: 1080, requestVideoFrameCallback: (fn) => { frame = fn; } };
  class Worker {
    constructor() { queueMicrotask(() => this.onmessage({ data: 'ready' })); }
    postMessage({ job }) { if (job.sweep) sweeps.push(async (data) => { this.onmessage({ data }); await setImmediate(); }); else jobs.push({ ...job, answer: async (data) => { this.onmessage({ data }); await setImmediate(); } }); }
    terminate() {}
  }
  const world = {
    process: { type: 'renderer' }, document: {}, performance: { now: () => now }, setTimeout, clearTimeout, setInterval, Worker, OffscreenCanvas: class {},
    URL: { createObjectURL() {}, revokeObjectURL() {} }, Blob: class {}, VideoFrame: class { close() {} },
    padPrompts: { createMatcher() {}, createLabels: () => (_labels, _video, marks) => { shown = marks?.map(({ x }) => x); } },
  };
  runInNewContext(sources[1].replace("'use strict';", ''), world);
  const pad = { watching: () => wait, choosing: () => false, pressing: () => [], looksFor: () => ({}), saw() {} };
  world.watchScreen(pad, () => video)('auto', {});
  const picture = async (ms = 16) => { now += ms; frame(); await setImmediate(); };
  const mark = (x, more) => ({ marks: [{ id: 1, button: 'Y', x, y: 50, ...more }] });
  t.mock.timers.tick(500);
  await setImmediate();
  await jobs.shift().answer(mark(100));
  await picture();
  assert.equal(jobs.length, 1, 'nothing has moved');
  await jobs.shift().answer(mark(110));

  await picture();
  const [whole, chase] = jobs.splice(0);
  assert.deepEqual([whole.only, chase.only.map(({ x }) => x)], [undefined, [110]]);
  await chase.answer(mark(130));
  assert.deepEqual([...shown], [130]);
  await picture();
  await jobs.shift().answer(mark(140));
  await whole.answer(mark(120));
  assert.deepEqual([...shown], [140], 'the whole picture is an older one');

  await picture();
  const [next, blurred] = jobs.splice(0);
  assert.equal(next.at[1].x, 140);
  await blurred.answer({ marks: [] });
  assert.deepEqual([...shown], [140]);
  await next.answer(mark(150));
  assert.deepEqual([...shown], [150], 'one that was not found tells nothing about where it is');
  await picture(600);
  assert.equal(jobs.length, 1, 'it stands still');

  // New buttons are looked for by a reader of their own, one part after another.
  assert.equal(sweeps.length, 1, 'one part at a time');
  assert.equal(jobs[0].found, undefined, 'until it answers, the whole picture is gone through here');
  const hit = { button: 'X', x: 300, y: 200 };
  await sweeps.shift()({ hits: [hit] });
  await jobs.shift().answer(mark(150));
  await picture();
  assert.deepEqual([...jobs[0].found].map(({ x }) => x), [300]);
  assert.equal(sweeps.length, 1, 'and on with the next part');
  await jobs.shift().answer(mark(150));
  await picture();
  assert.deepEqual([...jobs[0].found], [], 'told once');
  await jobs.shift().answer(mark(150));
  await picture(600);
  assert.equal(jobs[0].found, undefined, 'one that does not answer any more is not waited for');

  // With nothing going on there is time between two pictures, but not for a button that has just come.
  wait = 90;
  now += 20;
  await jobs.shift().answer(mark(150));
  await sweeps.shift()({ hits: [{ button: 'Y', x: 150, y: 50 }] });
  assert.equal(jobs.length, 0, 'this one has its label');
  await picture();
  assert.equal(jobs.length, 0);
  await sweeps.shift()({ hits: [{ button: 'A', x: 900, y: 300 }] });
  assert.equal(jobs.length, 1);
});
test('a computer that is quick goes through all of the picture for new buttons at once', async (t) => {
  const s = watcher(t);
  const rows = async (ms) => {
    await s.tick(ms);
    s.sweeps.at(-1).onmessage({ data: { hits: [] } });
    await setImmediate();
    await s.frame();
    return s.rows.at(-1);
  };
  s.label('auto', {});
  await s.tick(500);
  assert.deepEqual([s.rows[0], await rows(20), await rows(8), await rows(25), await rows(40)], [1, 1, 4, 4, 1]);
});
test('a picture that stands still is read all the same: a PlayStation sends none while nothing moves', async (t) => {
  const s = watcher(t);
  await s.tick(500);                                              // notices the video: a page is fading in
  assert.equal(s.work.length, 1);
  await s.tick(30);
  await s.frame();                                                // the page as it stays comes during that read, and is the last
  await s.tick(30);
  await s.finish();
  assert.equal(s.seen.length, 1);
  await s.tick(200);
  assert.equal(s.work.length, 1, 'what stands on the screen is read, without a new picture');
  await s.finish();
  assert.equal(s.seen.length, 2);
  s.wait = 90;
  await s.tick(300);
  assert.equal(s.work.length, 1, 'and again, as often as when pictures come');
  await s.finish();
  s.wait = null;
  await s.tick(300);
  assert.equal(s.work.length, 0, 'not when nobody needs to know');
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
  assert.deepEqual(s.reads, [640, 292, 880, 1280, 640, 292, 880, 1280]);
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

test('the stick in the ring of a lock has its label, also when its letter cannot be read', () => {
  const saved = globalThis.OffscreenCanvas;
  let offset = 0, track = true;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext(kind) {
      if (kind !== '2d') return null;
      return { clearRect() {}, canvas: this, drawImage() {}, getImageData: (x, y, w, h) => ({ data: w === 96 ? lock({ offset, track }) : new Uint8ClampedArray(w * h * 4) }) };
    }
  };
  try {
    const scan = createScan(PARTS, () => () => []);
    const look = () => scan({}, { width: 1920, height: 1080, prompts: true, ring: true }, () => {}).marks;
    let id;
    for (offset of [0, 17, -17]) {
      const [mark, ...more] = look();
      assert.deepEqual([mark.button, more.length], ['R', 0]);
      assert.ok(Math.hypot(mark.x - 640 - offset * 0.8, mark.y - 360) < 2, `${offset}: ${mark.x}, ${mark.y}`);
      assert.equal(id ??= mark.id, mark.id, 'the same one, so that its label moves');
    }
    track = false;
    for (let i = 0; i < 3; i++) look();
    assert.deepEqual(look(), []);
  } finally { globalThis.OffscreenCanvas = saved; }
});
test('the ring of a lock is looked for in the middle, only when asked', async (t) => {
  const s = watcher(t);
  await s.picture(500);
  assert.equal('breakIn' in s.seen[0], false);
  s.also.ring = true;
  await s.picture();
  assert.equal(s.seen[1].breakIn, true);
  assert.deepEqual(s.ringFrom, [902.4, 482.4, 115.2, 115.2, 0, 0, 96, 96]);
});

test('reading words holds nothing up, and tells only about the pictures right after', async (t) => {
  const replies = [];
  const s = watcher(t, false, { layout, read(pixels) {
    assert.equal(pixels.byteLength, layout.width * layout.height * 4);
    return new Promise((resolve) => replies.push(resolve));
  } });
  const answer = async (words) => { replies.shift()(words); await setImmediate(); };
  await s.picture(500);
  await s.picture(480);
  assert.equal(s.seen.length, 2);
  assert.equal(replies.length, 1, 'one at a time');
  await answer({ cue: 'locked' });
  await s.picture(60);
  assert.deepEqual({ ...s.seen[2].text }, { cue: 'locked', sampled: 500, ms: 480 });
  assert.equal('pixels' in s.seen[2], false, 'the pixels stay here');
  assert.equal(replies.length, 1);
  s.video.srcObject = { ...s.video.srcObject };
  await s.picture(60);
  await answer({ cue: 'menu' });
  await s.picture(60);
  assert.deepEqual([s.seen[3].text, s.seen[4].text], [undefined, undefined], 'nor about another stream');
  await s.picture(460);
  await s.tick(700);
  await answer({ cue: 'menu' });
  await s.picture(20);
  assert.equal(s.seen.at(-1).text, undefined, 'too late');
  const crops = s.reads.filter((w) => w === layout.width).length;
  s.also.words = false;
  await s.picture(500);
  assert.equal(s.reads.filter((w) => w === layout.width).length, crops);
});

// ── What a developer can compare with a model in the cloud: when pictures may be taken for it ──
const unclear = { state: 'ENTERING_VEHICLE', reason: 'door', layer: 'foot', wHeld: true };
const copies = (s) => s.reads.filter((w) => w === 512).length;

test('no picture is taken of an ordinary video, a dead stream, or before somebody plays', async (t) => {
  const s = watcher(t, false, undefined, assert.fail);
  const stream = s.video.srcObject;
  s.state = () => ({ state: 'UNKNOWN', reason: 'initial', layer: 'foot', wHeld: false });
  await s.picture(500);
  s.state = () => unclear;
  for (const srcObject of [null, { ...stream, active: false }, { active: true, getVideoTracks: () => [] }]) {
    s.video.srcObject = srcObject;
    await s.picture(600);
  }
  assert.equal(s.seen.length, 4);
  assert.equal(copies(s), 0);
});

test('comparing takes one picture at a time, and neither waits for it nor changes what W does', async (t) => {
  const w = await makeWorld({}, { shadow: true });
  const requests = [];
  const s = watcher(t, false, undefined, (pixels, said) => new Promise((resolve) => requests.push({ pixels, said: { ...said }, resolve })));
  s.state = w.api.gameState;
  s.saw = w.api.saw;
  w.down('KeyW');
  w.tap('KeyF');
  for (const ms of [500, 600, 600]) { w.advance(ms); await s.picture(ms); }
  assert.equal(s.seen.length, 3);
  assert.equal(s.closed, 3, 'no frame is kept back');
  assert.equal(requests.length, 1);
  assert.equal(copies(s), 1);
  assert.equal(requests[0].pixels.length, 512 * 288 * 4);
  assert.deepEqual(requests[0].said, unclear);
  assert.equal('shadowPixels' in s.seen[0], false);
  requests[0].resolve({ state: 'IN_VEHICLE', layer: 'drive' });
  await s.tick(16);
  assert.deepEqual(w.using(), ['LY']);
});

test('what is compared is what the same picture made of it, for a second after it became clear', async (t) => {
  const reports = [];
  const s = watcher(t, false, undefined, (_pixels, said) => { reports.push({ ...said }); });
  let now = { state: 'ON_FOOT', reason: 'noMap', layer: 'foot', wHeld: false };
  s.state = () => ({ ...now, text: 'private', region: 'private' });
  await s.picture(500);
  assert.equal(reports.length, 0, 'clear all along');
  now = { state: 'UNKNOWN', reason: 'lostMap', layer: 'foot', wHeld: true };
  s.saw = () => { now = { state: 'IN_VEHICLE', reason: 'card', layer: 'drive', wHeld: false }; };
  await s.picture(200);
  await s.picture(200);
  await s.picture(400);
  await s.picture(700);
  assert.deepEqual(reports, [
    { state: 'IN_VEHICLE', reason: 'card', layer: 'drive', wHeld: true },
    { state: 'IN_VEHICLE', reason: 'card', layer: 'drive', wHeld: false },
  ]);
  assert.equal(copies(s), 2);
});

test('nothing is sent of a stream that is gone, or once the player stopped, and one failure ends it all', async (t) => {
  let reports = 0;
  const s = watcher(t, false, undefined, () => { reports += 1; return false; });
  s.state = () => ({ ...unclear, state: 'EXITING_VEHICLE' });
  await s.tick(500);
  s.video.srcObject = { ...s.video.srcObject };
  await s.finish();
  await s.tick(600);
  await s.frame();
  s.wait = null;
  await s.finish();
  s.wait = 0;
  assert.deepEqual([s.seen.length, reports], [0, 0]);
  s.broken = true;
  await s.picture(600);
  assert.deepEqual([s.seen.length, reports], [1, 0], 'the game is read all the same');
  s.broken = false;
  for (let i = 0; i < 3; i++) await s.picture(600);
  assert.deepEqual([s.seen.length, reports], [4, 1]);
});

test('a new stream is told apart, so that a clip never has pictures of two', async (t) => {
  const streams = [];
  const s = watcher(t, false, undefined, (_pixels, _said, stream) => { streams.push(stream); });
  s.state = () => unclear;
  for (const ms of [500, 600, 200, 400]) {
    if (ms === 200) s.video.srcObject = { ...s.video.srcObject };
    await s.picture(ms);
  }
  assert.deepEqual(streams, [1, 1, 2]);
});

test('both triggers side by side over a B are weights to lift, and nothing else is', () => {
  let source, shown = [];
  const saved = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    getContext(kind) { if (kind !== '2d') return null; return { clearRect() {},  canvas: this, drawImage(_, x, y) { source = { x: x / 1.5, y: y / 1.5 }; }, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }; }
  };
  const matcher = () => (_, w, h) => shown.map(([button, x, y]) => ({ button, x: x - source.x, y: y - source.y, size: 17, wide: 17, ring: true })).filter(({ x, y }) => x > 9 && y > 9 && x < w - 9 && y < h - 9);
  try {
    const lifts = (...marks) => { shown = marks; return createScan(PARTS, matcher)({}, { width: 1920, height: 1080, prompts: true, down: [] }, () => {}).lift; };
    const LT = ['LT', 1215, 656], RT = ['RT', 1244, 656], B = ['B', 1244, 691];
    assert.equal(lifts(LT, RT, B), true, 'LIFT, and PUT DOWN');
    for (const marks of [[RT, B], [LT, B], [LT, RT], [['LT', 1244, 621], RT, B], [['LT', 1100, 656], RT, B]]) assert.equal(lifts(...marks), undefined, JSON.stringify(marks));
    const stick = (...marks) => { shown = marks; return createScan(PARTS, matcher)({}, { width: 1920, height: 1080, prompts: true, down: [] }, () => {}).stick; };
    assert.deepEqual([stick(['LY', 1244, 656], B), stick(['LY', 1244, 656]), stick(['RY', 1244, 656], B)], [true, undefined, undefined], 'RAISE / LOWER, and EXIT');
    const studio = (...marks) => { shown = marks; return createScan(PARTS, matcher)({}, { width: 1920, height: 1080, prompts: true, down: [] }, () => {}).studio; };
    assert.equal(studio(['L', 1244, 482], ['R', 1244, 517], B), true, 'MOVE and ANGLE of the Photo Studio');
    assert.equal(studio(['L', 1244, 482], B), undefined);
    // The stick to pull back in a car without its key is in the middle of the screen. New buttons there have to be seen twice.
    const pulls = (x, y) => {
      shown = [['RS_DOWN', x, y]];
      const scan = createScan(PARTS, matcher), look = () => scan({}, { width: 1920, height: 1080, prompts: true, down: [] }, () => {}).pull;
      return Array.from({ length: 12 }, look).at(-1);
    };
    assert.equal(pulls(642, 362), true);
    assert.equal(pulls(400, 362), undefined, 'and nowhere else');
  } finally { globalThis.OffscreenCanvas = saved; }
});

test('a button on something in the world is found and followed, and forgotten when it is gone', () => {
  // A canvas that only remembers which part of the picture it holds, and a matcher that looks there.
  let source, target = null, heading = 0, street = null, asked = [];
  const saved = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext(kind) {
      if (kind !== '2d') return null;
      return { clearRect() {}, canvas: this, drawImage(_, x, y, w) { source = { x: x / 1.5, y: y / 1.5, w: w / 1.5 }; }, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).map((_, i) => (w === 640 && street ? street[i >> 2] ?? i % 97 : w === 250 && (i >> 2) % w < heading ? 255 : 0)) }) };
    }
  };
  const matcher = () => (data, w, h, known = []) => {
    asked.push(...known);
    const at = target && { x: target.x - source.x, y: target.y - source.y };
    const room = at && Math.min(at.x, at.y, w - at.x, h - at.y);
    if (target?.pale && !known.some(({ button, x, y, along = 0 }) => button === (target.button ?? 'Y') && Math.abs(x - at.x) < along + 5 && Math.abs(y - at.y) < 5)) return [];
    return room > 9 ? [{ button: 'Y', size: 18, wide: 18, ...target, ...at, ring: room > 15 }] : [];
  };
  try {
    const scan = createScan(PARTS, matcher);
    let followed;
    const look = (down) => { followed = null; asked = []; return scan({}, { width: 1920, height: 1080, prompts: true, down }, ({ marks }) => { followed = marks; }); };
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
    for (const [size, down] of [[14.8, true], [14.8, true], [16.4, false], [18, false], [17, false], [21, false], [18, false], [19, false], [17, false], [18, false]]) {
      target = { x: 1244, y: 691, size };
      const [mark] = look().marks;
      assert.deepEqual([!!mark.down, mark.size], [down, down ? 18 : size], `a disc of ${size}, after one of 18, is down or not`);
    }
    target = { x: 1244, y: 691, size: 18 };
    look();
    look(['Y']);
    assert.ok(asked.some(({ button, pressed }) => button === 'Y' && pressed), 'the matcher is told what the player holds');
    look();
    assert.ok(!asked.some(({ pressed }) => pressed));
    target.size = 14.8;
    look(['Y']);
    look();
    assert.ok(asked.some(({ button, pressed }) => button === 'Y' && pressed), 'the picture is later than the key');
    target.size = 18;
    look();
    // The name of who the player looks at comes with an LT that is down from the start.
    target = { x: 1244, y: 690, button: 'LT', pale: true };
    assert.deepEqual(look(['RT']).marks, []);
    assert.equal(look(['LT']).marks.length, 1);
    assert.equal(look([]).marks.length, 1, 'the picture is later than the key');
    assert.equal(seen.marks[0].first, true);
    assert.equal(seen.hits[0].button, 'Y');
    // A button that floats on a thing can come by the corner. It is not of the list there.
    target = { x: 1075, y: 630, size: 18 };
    const floating = until(4);
    assert.deepEqual([floating.marks.length, floating.marks[0].first, floating.hits], [1, undefined, []]);
    // The help text is one line in the middle. It can change from one picture to the next, with the button in the same place or not.
    target = null;
    until(3);
    for (const [button, x] of [['X', 573], ['R', 576], ['X', 573], ['R', 640], ['X', 573]]) {
      target = { button, x, y: 690 };
      const { marks, hits } = look();
      assert.deepEqual([marks.map((mark) => [mark.button, mark.x]), hits], [[[button, x]], []], `${button} at ${x}, and only that`);
    }
    // The weapon wheel has its buttons in the same places every time.
    for (const [button, x, y] of [['Y', 142, 690], ['X', 59, 690], ['RB', 640, 46]]) {
      target = null;
      until(3);
      target = { button, x, y };
      const wheel = () => scan({}, { width: 1920, height: 1080, prompts: true, wheel: true, down: ['LB'] }, () => {}).marks.map((mark) => [mark.button, mark.x, mark.y]);
      assert.deepEqual(wheel(), [[button, x, y]], `${button} of the wheel, in the first picture that has it`);
      assert.deepEqual(wheel(), [[button, x, y]], 'and once');
    }
    // No button of the game is on the small map. Its roads, lawns and icons can look like one.
    target = null;
    until(3);
    street = corner({ map: true });
    target = { button: 'LEFT', x: 136, y: 664 };
    const { map, marks: none } = until(9);
    assert.deepEqual([map, none], [true, []], 'on the small map');
    target.x = 300;
    assert.equal(until(9).marks.length, 1, 'next to it');
    street = target = null;
    until(3);
    target = { button: 'RB', x: 632, y: 690, pale: true };
    assert.deepEqual(until(3).marks, [], 'not what the player holds');
    target.button = 'LT';
    assert.deepEqual(look(['RT', 'LT']).marks.map(({ button, x }) => [button, x]), [['LT', 632]], 'hold LT to aim, while aiming');
    assert.equal(until(9).marks.length, 1);
    // The tutorial draws its LT as down with nobody holding it. That takes a look with time to spare, and lasts.
    target = null;
    until(3);
    target = { button: 'LT', x: 632, y: 690, pale: true };
    assert.deepEqual(until(3).marks, []);
    scan({}, { width: 1920, height: 1080, prompts: true, everywhere: true }, () => {});
    assert.equal(until(9).marks.length, 1);
    for (const [x, y] of [[1030, 600], [1036, 600], [1044, 600], [1050, 600], [1100, 470], [1100, 484], [1100, 490]]) {
      target = { x, y };
      assert.deepEqual(until(6).marks.map((mark) => [mark.x, mark.y, mark.ring]), [[x, y, true]], `with all that is around it, at ${x}, ${y}`);
    }
    // Between looks far apart there is time to look everywhere.
    for (const y of [100, 300, 460, 640]) {
      target = null;
      until(3);
      target = { x: 500, y };
      const rare = () => scan({}, { width: 1920, height: 1080, prompts: true, everywhere: true }, () => {});
      rare();
      assert.equal(rare().marks.length, 1, `at the second look, at ${y}`);
    }
    // Another reader goes through the picture for new ones. One it found has its label in the next picture that has it there.
    target = null;
    until(3);
    const sweeper = createScan(PARTS, matcher), swept = () => sweeper({}, { width: 1920, height: 1080, sweep: true }).hits;
    const told = (found) => scan({}, { width: 1920, height: 1080, prompts: true, found }, () => {}).marks.map(({ x, y }) => [Math.round(x), Math.round(y)]);
    target = { x: 500, y: 300 };
    const found = [swept(), swept(), swept(), swept()].flat();
    assert.deepEqual(found.map(({ x, y }) => [x, y]), [[500, 300]], 'four parts are the whole picture');
    assert.deepEqual([told([]), told([]), told([]), told([]), told([])].flat(), [], 'it is not looked for twice');
    target = { x: 520, y: 310 };
    assert.deepEqual(told(found), [[520, 310]], 'where it is by now');
    assert.deepEqual(told(found), [[520, 310]], 'and once');
    target = { x: 640, y: 310 };
    assert.deepEqual(told([{ button: 'Y', size: 18, wide: 18, x: 630, y: 310 }]), [[640, 310]], 'one that was lost for a moment does not get a second label');
    target = null;
    until(3);
    assert.deepEqual(told(found), [], 'what is gone again gets no label');
    target = { x: 1244, y: 691 };
    assert.deepEqual(told([{ button: 'Y', size: 18, wide: 18, x: 1244, y: 691 }]), [[1244, 691]], 'one of the corner is there once');
    // The page with the controls always has View here. The heading over the controller says what they are for.
    target = { x: 664, y: 176, button: 'VIEW' };
    for (const [wide, about] of [[188, 'drive'], [67, undefined], [64, 'drive'], [76, 'fly'], [55, 'aim'], [80, undefined]]) {
      heading = wide;
      assert.equal(until(6).about, about, `a heading of ${wide}`);
    }
  } finally { globalThis.OffscreenCanvas = saved; }
});
