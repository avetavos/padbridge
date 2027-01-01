'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { matchPrompts, createMatcher, createLabels } = require('../src/prompts');
const { COMMANDS } = require('../src/config');
const names = require('../src/keynames');

// Draw independent vector strokes at arbitrary scales, without storing game frames.
const strokes = {
  A: (x, y) => Math.abs(Math.abs(x) - (y + 4) * 0.4) < 0.9 || (Math.abs(y - 1.6) < 0.85 && Math.abs(x) < 2),
  B: (x, y) => Math.abs(x + 2.2) < 0.75 ||
    (x > -2.9 && [[0.6, -1.45], [0.9, 1.75]].some(([right, middle]) => Math.abs(Math.hypot(Math.max(0, x - right), y - middle) - 1.6) < 0.8)),
  X: (x, y) => Math.abs(Math.abs(x) - Math.abs(y) * 0.73) < 0.88,
  Y: (x, y) => (y > 0 ? Math.abs(x) : Math.abs(Math.abs(x) + y * 0.73)) < 0.88,
  // Left of the middle, as in the help boxes of the tutorial.
  L: (x, y) => y < 3.85 && x > -2.3 && (x < -0.74 || (y > 2.3 && x < 2.85)),
  R: (x, y) => Math.abs(x + 2) < 0.95 || (x > -2 && x < 2.2 && (y < -2.8 || Math.abs(y - 0.4) < 0.8)) || (x > 1.2 && x < 3 && y < 0.6) || (y > 0 && Math.abs(x - y * 0.5 - 0.6) < 1),
  I: (x) => Math.abs(x + 1.5) < 0.8,
  '=': (x, y) => [-3.4, -0.3, 3].some((line) => Math.abs(y - line) < 0.6),
  O: (x, y) => Math.abs(Math.hypot(x, y) - 3.2) < 0.9,
  '+': (x, y) => Math.abs(x) < 0.85 || Math.abs(y) < 0.85,
  ' ': () => false,
};
/** `blue`: how much more of it there is than of red and green. `pink`: how much less green. `ink`: how bright the letter is. `behind(u, v)`: what is behind someone. */
function detect(symbols, size, light, blue = 0, ink = 0, behind = () => false, pink = 0) {
  const width = 40, height = symbols.length * 40;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const stroke = strokes[symbols[Math.floor(y / 40)]];
    for (let x = 0; x < width; x++) {
      let bright = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = (x + dx - 20) * 18 / size, v = (y % 40 + dy - 20) * 18 / size;
        const letter = Math.abs(u) < 4 && Math.abs(v) < 4 && stroke(u, v);
        if (Math.hypot(u, v) < 9) bright += (letter ? ink / light : 1) * (behind(u, v) ? 0.75 : 1);
      }
      const i = 4 * (y * width + x);
      rgba.fill(light * bright / 4, i, i + 3);
      rgba[i + 2] += blue * bright / 4;
      rgba[i + 1] -= pink * bright / 4;
      rgba[i + 3] = 255;
    }
  }
  return matchPrompts(rgba, width, height);
}

test('locates each face button once at the sizes of the game and at several brightness levels', () => {
  for (const [size, light] of [[17, 145], [18, 85], [21, 230]]) {
    const hits = detect('XABY', size, light);
    assert.deepEqual(hits.map((hit) => hit.button), ['X', 'A', 'B', 'Y']);
    for (const [i, hit] of hits.entries()) {
      assert.ok(Math.abs(hit.x - 20) <= 1 && Math.abs(hit.y - (20 + i * 40)) <= 1);
      assert.ok(Math.abs(hit.size - size) <= 2);
    }
  }
});
test('finds the L of the whole left stick, whose letter is not in the middle of the disc', () => {
  for (const size of [18, 19, 20]) assert.deepEqual(detect('L', size, 250).map(({ button, x }) => [button, Math.abs(x - 20) <= 1]), [['L', true]], `of ${size}`);
});
test('a letter is black: the wires of a fence that cross before a light wall are not a Y', () => {
  for (const size of [17, 18, 19]) for (const light of [170, 250]) {
    assert.deepEqual(detect('XABY', size, light, 0, light * 0.4).map((hit) => hit.button), ['X', 'A', 'B', 'Y'], `washed out by the stream, ${size} at ${light}`);
    assert.deepEqual(detect('XABY', size, light, 0, light * 0.68), [], `wires, ${size} at ${light}`);
  }
});
test('a button that is partly behind someone is drawn less bright there, and found all the same', () => {
  for (const size of [18, 19, 20]) for (let at = -8; at <= 8; at++) {
    for (const [side, behind] of Object.entries({ right: (u) => u > at, left: (u) => u < at, below: (u, v) => v > at, slanted: (u, v) => u + v > at })) {
      assert.deepEqual(detect('XAY', size, 250, 0, 45, behind).map((hit) => hit.button), ['X', 'A', 'Y'], `${side} of ${at}, ${size}`);
    }
    assert.deepEqual(detect('Y', size, 215, 28, 45, (u) => u > 2), [], 'a sign on the small map has a colour');
  }
});
test('a stick followed into a deeper pink is not one that cannot be used', () => {
  const W = 96, known = [{ button: 'R', x: 48, y: 48, size: 18, wide: 18 }];
  for (const [color, dim] of [[[253, 160, 207], false], [[253, 135, 184], false], [[105, 105, 105], true]]) {
    const rgba = new Uint8ClampedArray(W * W * 4).fill(30);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const u = x - 48, v = y - 48, inside = Math.min(1, Math.max(0, 9.5 - Math.hypot(u, v)));
      const letter = Math.abs(u) < 4 && Math.abs(v) < 4 && strokes.R(u, v);
      color.forEach((c, i) => { rgba[4 * (y * W + x) + i] = letter ? 10 : 25 + (c - 25) * inside; });
    }
    assert.deepEqual(matchPrompts(rgba, W, W, known).map((hit) => [hit.button, hit.dim]), [['R', dim]], `${color}`);
  }
});
test('the stick in the ring of a lock is pink at the right angle, and is found all the same', () => {
  for (const size of [18, 19, 20]) {
    for (const pink of [0, 28, 58]) assert.deepEqual(detect('R', size, 253, pink && 22 - pink, 60, undefined, pink).map((hit) => hit.button), ['R'], `of ${size}, ${pink} less green`);
  }
});
test('a violet lamp with lines across it is not the menu button, which has no colour', () => {
  for (const size of [17, 18, 19]) {
    assert.deepEqual(detect('=', size, 225).map((hit) => hit.button), ['MENU'], `of ${size}`);
    assert.deepEqual(detect('=', size, 225, 28), [], `a lamp of ${size}`);
  }
});
test('ignores unmarked discs, unrelated symbols and flat backgrounds', () => {
  assert.deepEqual(detect('O+ ', 18, 185), []);
  for (const size of [18, 19, 20]) assert.deepEqual(detect('I', size, 250), [], 'an upright line');
  assert.deepEqual(detect('A', 11, 250), [], 'the player on the small map');
  assert.deepEqual(matchPrompts(new Uint8ClampedArray(100 * 100 * 4).fill(90), 100, 100), []);
});

test('tells a button that cannot be used, which the game draws grey', () => {
  for (const [light, dim] of [[250, false], [103, true]]) {
    assert.deepEqual(detect('XABY', 18, light).map((hit) => hit.dim), Array(4).fill(dim), `a disc of ${light}`);
  }
  // On the land of the map, which is brighter than the button: only its thin outline is darker.
  for (const at of [0, 0.25, 0.5]) {
    const rgba = new Uint8ClampedArray(40 * 40 * 4).fill(255);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = x + dx - 20 - at, v = y + dy - 20 - at, r = Math.hypot(u, v);
        sum += r > 9.8 ? 182 : r > 8.5 || (Math.abs(v) < 4 && strokes.X(u, v)) ? 10 : 103;
      }
      rgba.fill(sum / 4, 4 * (y * 40 + x), 4 * (y * 40 + x) + 3);
    }
    assert.deepEqual(matchPrompts(rgba, 40, 40).map(({ button, dim }) => [button, dim]), [['X', true]], `on land, ${at} between pixels`);
  }
});

test('tells a button to hold from one to press', () => {
  const W = 120, H = 60, d = Math.hypot;
  /** An A at 80, 30, with what `ink(x, y)` gives around it. */
  const look = (ink) => {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = x - 80, v = y - 30;
      rgba.fill(d(u, v) < 9 ? (strokes.A(u, v) && Math.abs(v) < 4 ? 5 : 250) : ink(u, v) ?? 90, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    return matchPrompts(rgba, W, H)[0];
  };
  const see = (ink) => { const { button, ring, said } = look(ink); return [button, ring, said]; };
  assert.deepEqual(see(() => undefined), ['A', false, false]);
  /** A ring that is white up to `part` of a turn from the top. */
  const ring = (part) => (u, v) => (d(u, v) < 15 ? (Math.abs(d(u, v) - 12.6) < 1.3 ? ((Math.atan2(u, -v) / 2 / Math.PI + 1) % 1 < part ? 250 : 115) : 20) : undefined);
  assert.deepEqual(see(ring(0)), ['A', true, false], 'a ring');
  for (const part of [0, 0.2, 0.5, 0.9, 1]) {
    const { ring: still, held } = look(ring(part));
    assert.ok(still && Math.abs(held - part) < 0.03, `${part} full, read as ${held}`);
  }
  // The end of a word: how tall its last two letters are.
  const word = (...tall) => (u, v) => ([[-18, -16], [-29, -27]].some(([from, to], i) => u >= from && u < to && v >= (tall[i] ? -7 : -3) && v < 6) ? 240 : undefined);
  assert.deepEqual(see(word(true, true)), ['A', false, true], 'hold');
  assert.deepEqual(see(word(false, false)), ['A', false, false], 'press');
});

test('a disc that is down, small and pale, is still told where it was', () => {
  const W = 80, H = 60;
  /** A disc of 14.4 around 40, 30, with letters of 165 on 252. */
  const picture = (letter, behind, known) => {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = (x + dx - 40) * 18 / 14.4, v = (y + dy - 30) * 18 / 14.4;
        sum += letter && Math.hypot(u, v) < 9 ? (Math.abs(u) < 4 && Math.abs(v) < 4 && strokes[letter](u, v) ? 165 : 252) : behind(x, y);
      }
      rgba.fill(sum / 4, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    return matchPrompts(rgba, W, H, known).map(({ button, x, y }) => [button, Math.hypot(x - 40, y - 30) <= 1.5]);
  };
  for (const behind of [() => 60, () => 245, (x) => (x > 40 ? 250 : 90)]) {
    for (const button of ['A', 'B', 'X', 'Y']) {
      const known = [{ button, x: 46, y: 25, size: 18, wide: 18 }];
      assert.deepEqual(picture(button, behind, known), [[button, true]], `${button} on ${behind}`);
      assert.deepEqual(picture(undefined, behind, known), [], 'gone');
    }
    assert.deepEqual(picture('O', behind, [{ button: 'A', x: 46, y: 25, size: 18, wide: 18 }]), [], 'something else');
  }
  // The stream can wash the letter out. While the player holds that button, a disc right there is enough.
  const here = { button: 'B', x: 40, y: 30, size: 18, wide: 18 }, dark = () => 20;
  assert.deepEqual(picture('O', dark, [here]), []);
  assert.deepEqual(picture('O', dark, [{ ...here, pressed: true }]), [['B', true]], 'no letter to read');
  assert.deepEqual(picture('O', dark, [{ ...here, x: 46, pressed: true }]), [], 'a disc beside it');
  assert.deepEqual(picture(undefined, () => 250, [{ ...here, pressed: true }]), [], 'a white wall');
});

test('finds the arrow that is meant, and the triggers', () => {
  const W = 100, H = 60;
  /** `ink(x, y)`: brightness around the middle, or undefined for what is behind. */
  const picture = (ink, behind, known) => {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.fill(ink(x - 50, y - 30) ?? behind, 4 * (y * W + x), 4 * (y * W + x) + 3);
    return matchPrompts(rgba, W, H, known);
  };
  const inside = (x, y, r) => (Math.abs(x) <= 2 + r && Math.abs(y) <= 8 + r) || (Math.abs(y) <= 2 + r && Math.abs(x) <= 8 + r);
  const lit = { UP: (x, y) => y < -2, DOWN: (x, y) => y > 2, LEFT: (x) => x < -2, RIGHT: (x) => x > 2, UD: (x, y) => Math.abs(y) > 2, LR: (x) => Math.abs(x) > 2 };
  // LT: a block with its bottom right corner cut round, and letters with stems of two pixels.
  const block = (x, y, r) => Math.abs(x + 0.5) <= 7.5 + r && Math.abs(y) <= 8 + r && !(x > 2 && y > 2 && Math.hypot(x - 2, y - 2) > 6.5 + r);
  const letters = (x, y) => ((x === -5 || x === -4) && y >= -4 && y <= 3) || (y === 3 && x >= -5 && x <= -2) || (y === -4 && x >= 0 && x <= 5) || ((x === 2 || x === 3) && y >= -4 && y <= 3);
  for (const behind of [40, 90, 170]) {
    for (const [name, on] of Object.entries(lit)) {
      const hits = picture((x, y) => (inside(x, y, 0) ? (on(x, y) ? 250 : 103) : inside(x, y, 1) ? 8 : undefined), behind);
      assert.deepEqual(hits.map(({ button }) => button), [name], `${name} on ${behind}`);
      assert.ok(Math.hypot(hits[0].x - 50, hits[0].y - 30) <= 1.5, `${name} at ${hits[0].x}, ${hits[0].y}`);
    }
    assert.deepEqual(picture((x, y) => (inside(x, y, 0) ? 103 : inside(x, y, 1) ? 8 : undefined), behind), [], 'no arrow is lit');
    const dot = (x, y) => { const r = Math.min(Math.hypot(x + 6.2, y), Math.hypot(x - 6.2, y)); return r < 3.4 ? 176 : r < 4.2 ? 0 : behind; };
    const dots = (x, y) => [-0.33, 0, 0.33].flatMap((u) => [-0.33, 0, 0.33].map((v) => dot(x + u, y + v))).reduce((a, b) => a + b) / 9;
    assert.deepEqual(picture(dots, behind), [], `two of the dots that count the pages of a panel, on ${behind}`);
    // A thin outline takes on some of what is behind it, and the sea of the map is brighter than a grey button.
    for (const [name, on] of Object.entries(lit)) {
      const [hit] = picture((x, y) => (inside(x, y, 0) ? (on(x, y) ? 250 : 103) : inside(x, y, 1) ? 72 : undefined), 145);
      assert.equal(hit?.button, name, `${name} on the sea`);
      // On the land, brighter still, between two rows.
      const between = (x, y) => [-0.25, 0.25].flatMap((u) => [0.25, 0.75].map((v) => [x + u, y + v]))
        .reduce((sum, [u, v]) => sum + (inside(u, v, 0.5) ? (on(u, v) ? 250 : 103) : inside(u, v, 1.5) ? 8 : 160) / 4, 0);
      const [there] = picture(between, 160);
      assert.equal(there?.button, name, `${name} on the land`);
      // The outline is a pixel and a half in a 1080p picture. On its way to 720p the light street behind can be left of one side.
      const [thin] = picture((x, y) => (inside(x, y, 0) ? (on(x, y) ? 250 : 103) : inside(x, y, 1) && x < 9 ? (Math.abs(x) > 3 && Math.abs(y) === 3 ? 142 : 5) : undefined), 191);
      if (!on(-8, 0)) assert.equal(thin?.button, name, `${name} on a light street`);     // not where the left one is lit: see docs/plan.md
    }
    const hits = picture((x, y) => (block(x, y, 0) ? (letters(x, y) ? 5 : 250) : block(x, y, 1) ? 5 : undefined), behind);
    assert.deepEqual(hits.map(({ button }) => button), ['LT'], `LT on ${behind}`);
    assert.deepEqual(picture((x, y) => (block(x, y, 0) ? 250 : block(x, y, 1) ? 5 : undefined), behind), [], 'a white block');
    // While it is down the game draws it at 86%, without the outline, with pale letters, and an arrow all white.
    const small = (ink, by = 0.86) => (x, y) => [-0.25, 0.25].flatMap((u) => [-0.25, 0.25].map((v) => ink(Math.round((x + u) / by), Math.round((y + v) / by)) ?? behind)).reduce((a, b) => a + b) / 4;
    for (const [button, ink] of [['LT', (x, y) => (block(x, y, 0) ? (letters(x, y) ? 165 : 250) : undefined)], ['UP', (x, y) => (inside(x, y, 0) ? 250 : undefined)], ['UD', (x, y) => (inside(x, y, 0) ? 250 : undefined)]]) {
      const known = [{ button, x: 47, y: 34, size: 17, wide: 17 }];
      assert.deepEqual(picture(small(ink), behind), [], 'too little to go by');
      const [hit, ...more] = picture(small(ink), behind, known);
      assert.deepEqual([hit?.button, hit?.down, hit?.size, more.length], [button, true, 17, 0], `${button} was here, on ${behind}`);
      assert.ok(Math.hypot(hit.x - 50, hit.y - 30) <= 1.5, `${button} at ${hit.x}, ${hit.y}`);
      assert.deepEqual(picture(() => undefined, behind, known), [], 'gone');
      assert.deepEqual(picture((x) => (x > 0 ? 250 : undefined), behind, known), [], 'something else that is bright');
      // In a line of text it can be anywhere, and is a little larger.
      const line = [{ ...known[0], x: 75, y: 30, along: 200 }];
      const [there, ...others] = picture(small(ink, 0.92), behind, line);
      assert.deepEqual([there?.button, there?.down, others.length], [button, true, 0], `${button} in a line, on ${behind}`);
      assert.ok(Math.hypot(there.x - 50, there.y - 30) <= 1.5, `${button} in a line, at ${there.x}, ${there.y}`);
      assert.deepEqual(picture(() => undefined, behind, line), [], 'a line without');
      assert.deepEqual(picture((x, y) => (Math.abs(y) < 7 && (x + 50) % 9 < 3 ? 250 : undefined), behind, line), [], 'letters');
    }
  }
});

test('the leg of a 4 in the money is not an arrow, whatever is behind it', () => {
  // As the game writes it, in white with a dark outline. On a wall as grey as the arms that are not lit, the leg is like the one that is.
  const four = (x, y) => y >= 0 && y < 14 && x >= 0 && x < 10 && !(x >= 4 && x < 5 && y < 6) && (y < 8.5 || x >= 5);
  const W = 100, H = 60, found = [];
  for (let behind = 40; behind <= 140; behind += 5) for (const part of [0, 0.25, 0.5, 0.75]) {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    const at = (u, v) => {
      const on = (a, b) => four(a - 40, b - 20) || four(a - 51, b - 20);
      return on(u, v) ? 250 : [-1, 0, 1].some((a) => [-1, 0, 1].some((b) => on(u + a, v + b))) ? 20 : behind;
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const light = [0.25, 0.75].flatMap((u) => [0.25, 0.75].map((v) => at(x + u + part, y + v + part))).reduce((a, b) => a + b) / 4;
      rgba.fill(light, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    for (const { button } of matchPrompts(rgba, W, H)) found.push(`${button} on ${behind}, ${part}`);
  }
  assert.deepEqual(found, []);
});

test('a white dot between the houses of the map is not an arrow: buttons have no colour', () => {
  const W = 100, H = 60;
  const picture = (dot, house, path) => {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    const put = (x, y, colour) => rgba.set(colour, 4 * (y * W + x));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = Math.abs(x - 50), v = Math.abs(y - 30), inside = (r) => (u <= 2 + r && v <= 8 + r) || (v <= 2 + r && u <= 8 + r);
      put(x, y, inside(0) ? (x < 48 ? dot : u <= 2 && v <= 2 ? path : house) : inside(1) ? [5, 8, 12] : [40, 40, 40]);
    }
    return matchPrompts(rgba, W, H).map(({ button }) => button);
  };
  const white = [205, 214, 231];
  assert.deepEqual(picture(white, [78, 92, 133], [85, 92, 111]), []);
  assert.deepEqual(picture(white, [109, 112, 131], [109, 112, 128]), [], 'on a street');
  assert.deepEqual(picture([247, 250, 254], [98, 100, 108], [98, 100, 114]), ['LEFT'], 'as the stream colours a real one');
});

test('the bars before a window are not an arrow, which has sharper edges when it is that dark', () => {
  // A post, three bars and a rail across them, with the light of day above and below the rail.
  for (const rail of [5, 8, 12]) for (const [dark, day] of [[60, 150], [68, 150], [68, 200]]) {
    const width = 160, height = 96, rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const u = x % 34 - 6, i = 4 * (y * width + x);
      rgba.fill(u < 0 ? dark : u % 7 < 2 ? 18 : Math.abs(y - 48) < rail ? dark - 6 : day, i, i + 3);
    }
    assert.deepEqual(matchPrompts(rgba, width, height).map(({ button }) => button), [], `a rail of ${rail}, ${dark} before ${day}`);
  }
});
test('finds a stick with arrows above and below in a corner of the screen and in a help box', () => {
  const r = (u, v) => (Math.abs(v) < 4 && u > -2.6 && u < -1) || (v > -4 && v < -2.9 && u > -2 && u < 2) || (Math.abs(v) < 0.7 && u > -2 && u < 2) ||
    (v > -3.6 && v < 0 && u > 1.5 && u < 3) || (v > 0 && v < 4 && Math.abs(u - v * 0.6 - 0.4) < 0.9);
  const arrow = (u, v) => v > 5.4 && v < 8 && Math.abs(u) < (8 - v) * 0.95;
  const draw = (size, ink) => {
    const rgba = new Uint8ClampedArray(60 * 60 * 4).fill(255);
    for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) {
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = (x + dx - 30) * 18.7 / size, v = (y + dy - 30) * 18.7 / size;
        sum += Math.hypot(u, v) > 9.35 || ink(u, v) ? 10 : 250;
      }
      rgba.fill(sum / 4, 4 * (y * 60 + x), 4 * (y * 60 + x) + 3);
    }
    return matchPrompts(rgba, 60, 60).map(({ button, x, y }) => [button, Math.hypot(x - 30, y - 30) <= 1]);
  };
  const l = (u, v) => (Math.abs(v) < 4 && u > -2.6 && u < -1) || (v > 2.6 && v < 4 && u > -2.6 && u < 2.4);
  for (const size of [18.7, 20]) {
    assert.deepEqual(draw(size, (u, v) => l(u, v) || arrow(u, v) || arrow(u, -v)), [['LY', true]], `the left one, of ${size}`);
    assert.ok(draw(size, l).every(([button]) => button !== 'LY'), `the whole left one, of ${size}`);
    assert.deepEqual(draw(size, (u, v) => r(u, v) || arrow(u, v) || arrow(u, -v)), [['RY', true]], `of ${size}`);
    assert.ok(draw(size, r).every(([button]) => button !== 'RY'), `the whole stick, of ${size}`);
  }
});

test('tells the left stick pushed down or up, an L with an arrow under or over it, from the whole stick', () => {
  const W = 100, H = 60;
  /** A white disc of 20 at `cx`, 30 with a dark edge around it. `ink(u, v)`: where it is black, from its middle. */
  const picture = (ink, behind, known, cx = 50) => {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = x + dx - cx, v = y + dy - 30, far = Math.hypot(u, v);
        sum += far < 9.9 ? (ink(u, v) ? 5 : 252) : far < 11.5 ? 20 : behind;
      }
      rgba.fill(sum / 4, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    return matchPrompts(rgba, W, H, known).map(({ button, x, y }) => [button, Math.hypot(x - cx, y - 30) <= 1.5]);
  };
  const letter = (u, v) => (Math.abs(u + 1.6) < 0.8 && v > -4.3 && v < 4.6) || (u > -2.4 && u < 3.1 && v > 3.3 && v < 4.6);
  const arrow = (u, v) => v > 5.7 && v < 8.9 && Math.abs(u - 0.45) < (8.9 - v) * 0.8;
  for (const behind of [30, 90, 170]) {
    assert.deepEqual(picture((u, v) => letter(u, v) || arrow(u, v), behind), [['LS_DOWN', true]], `on ${behind}`);
    for (const [what, ink] of [['no arrow', letter], ['an arrow up', (u, v) => letter(u, v) || arrow(u, -v)], ['nothing', () => false]]) {
      assert.ok(picture(ink, behind).every(([button]) => button !== 'LS_DOWN'), `${what}, on ${behind}`);
    }
    // To hit the ball at mini golf, as measured in the game.
    const low = (u, v) => (u > -3 && u < -1.3 && Math.abs(v) < 4.1) || (u > -3 && u < 2.5 && v > 2.7 && v < 4.1);
    const up = (u, v) => v < -5.5 && v > -8.4 && Math.abs(u + 0.6) < (v + 8.4) * 0.8;
    assert.deepEqual(picture((u, v) => low(u, v) || up(u, v), behind), [['LS_UP', true]], `up, on ${behind}`);
    for (const [what, ink] of [['no arrow', low], ['an arrow down', (u, v) => letter(u, v) || arrow(u, v)], ['two arrows', (u, v) => letter(u, v) || arrow(u, v) || arrow(u, -v)], ['nothing', () => false]]) {
      assert.ok(picture(ink, behind).every(([button]) => button !== 'LS_UP'), `not up: ${what}, on ${behind}`);
    }
    // It has not been seen down. And where it just was, the little that is asked of a button that is down would
    // make it of the next button that comes up close by.
    const known = [{ button: 'LS_DOWN', x: 50, y: 30, size: 21, wide: 22 }];
    assert.deepEqual(picture((u, v) => letter(u, v) || arrow(u, v), behind, known), [['LS_DOWN', true]], `still there, on ${behind}`);
    assert.deepEqual(picture((u, v) => Math.abs(u) < 4.4 && Math.abs(v) < 4.4 && strokes.B(u / 1.1, v / 1.1), behind, known, 63), [['B', true]], `B next to where it was, on ${behind}`);
  }
});

test('tells the right stick to pull back, as it is in a car without its key, from the whole stick and from slots in a post', () => {
  // As measured in the game: the R a little above the middle of a disc of 19, and the arrow under it.
  const r = (u, v) => (u > -2.7 && u < -1 && v > -4.3 && v < 4.3) || (v > -4.3 && v < -3 && u > -2 && u < 2.2) || (v > -0.7 && v < 0.6 && u > -2 && u < 2) ||
    (u > 1.5 && u < 3.2 && v > -3.8 && v < 0.2) || (v > 0 && v < 4.3 && Math.abs(u - v * 0.55 - 0.4) < 0.95);
  const arrow = (u, v) => v > 5.6 && v < 8.4 && Math.abs(u - 0.2) < (8.4 - v) * 0.95;
  const slot = (u, v) => Math.hypot(u, v + 3) < 2.6 || (Math.abs(u) < 1.4 && v > -3 && v < 4.5) || Math.hypot(u, v - 13.5) < 2.6 || Math.hypot(u, v + 19.5) < 2.6;
  const draw = (behind, ink, post) => {
    const W = 80, H = 60, rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = x + dx - 40, v = y + dy - 30, far = post ? Math.abs(u) : Math.hypot(u, v);
        sum += far < 9.2 ? (ink(u, v) ? 22 : 254) : far < 10.6 ? 40 : behind;
      }
      rgba.fill(sum / 4, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    return matchPrompts(rgba, W, H).filter(({ button }) => button === 'RS_DOWN').map(({ x, y }) => Math.hypot(x - 40, y - 30) <= 1.5);
  };
  for (const behind of [40, 120, 217]) {
    assert.deepEqual(draw(behind, (u, v) => r(u, v) || arrow(u, v)), [true], `on ${behind}`);
    assert.deepEqual(draw(behind, r), [], `the whole stick, on ${behind}`);
    assert.deepEqual(draw(behind, slot, true), [], `a post with slots, on ${behind}`);
  }
});

/** Only what the labels need of a page: what is in the box, and where. The video is 1280 wide in it, or `wide`. */
function labelPage(t, wide = 1280) {
  const page = { made: 0, box: null };
  const createElement = (tag) => {
    page.made += tag === 'kbd';
    const node = { style: {}, children: [], append(child) { node.children.push(child); child.parent = node; }, replaceChildren() { node.children = []; } };
    node.remove = () => { if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node); };
    return node;
  };
  const place = ({ style }) => style.translate.match(/\d+/g).map(Number);
  const inOrder = () => [...page.box.children].sort((a, b) => place(a)[1] - place(b)[1] || place(a)[0] - place(b)[0]);
  const world = { document: { createElement, body: { appendChild(node) { page.box = node; } } }, getComputedStyle: () => ({ objectFit: 'contain' }), innerWidth: wide };
  Object.assign(globalThis, world);
  t.after(() => { for (const name of Object.keys(world)) delete globalThis[name]; });
  return Object.assign(page, {
    label: createLabels(), inOrder,
    video: { videoWidth: 1920, videoHeight: 1080, getBoundingClientRect: () => ({ left: 0, top: 0, width: wide, height: wide * 9 / 16 }) },
    at: (button, x, y, more) => ({ button, x, y, size: 18, wide: 18, ...more }),
    texts: () => inOrder().map(({ children: [cap] }) => cap.textContent),
    /** Of each label: the key, how wide and high its white cap is, and the edge around that. */
    caps: () => inOrder().map(({ style, children: [cap] }) => [cap.textContent, parseFloat(style.width) - 2 * parseFloat(style.padding), parseFloat(style.height) - 2 * parseFloat(style.padding), parseFloat(style.padding)]),
  });
}

test('every key is as big as any other, whatever the button under it', (t) => {
  const { label, video, at, caps } = labelPage(t);
  const keys = { A: 'Space', X: 'E', LB: 'Q', LT: 'M2', LS_DOWN: 'Ctrl', Y: 'F' };
  const hits = [at('LS_DOWN', 300, 300, { size: 21, wide: 22 }), at('LB', 700, 400, { size: 11, wide: 21 }), at('LT', 700, 440, { size: 17, wide: 18 }),
    at('A', 1244, 611, { size: 19, wide: 19 }), at('X', 1244, 645, { size: 17, wide: 17 })];
  label(keys, video, hits);
  assert.deepEqual(caps(), [['Ctrl', 24, 24, 0], ['Q', 24, 24, 0], ['M2', 24, 24, 0], ['Space', 24, 24, 0], ['E', 24, 24, 0]], 'a long name, a flat button, a small one');
  label(keys, video, [at('Y', 1244, 611, { ring: true, held: 0.5 }), at('X', 1244, 660)]);
  assert.deepEqual(caps(), [['F', 24, 24, 3], ['E', 24, 24, 0]], 'one to hold has the ring of the game around it, and is no bigger inside');
  const big = labelPage(t, 1920);
  big.label(keys, big.video, hits);
  assert.deepEqual(big.caps().map(([, ...size]) => size.join()), Array(5).fill('36,36,0'), 'in a bigger window all of them are bigger');
});

test('the keys of buttons to press together stay apart: they get smaller, each as much as the other', (t) => {
  const { label, video, at, caps, inOrder } = labelPage(t);
  const keys = { LS: 'Shift', RS: 'C', A: 'Space', X: 'E', LT: 'M2', RT: 'M1' };
  const gaps = () => inOrder().map(({ style }) => [parseFloat(style.translate), parseFloat(style.width)]).map(([left, wide], i, all) => (all[i + 1] ? all[i + 1][0] - left - wide : null)).slice(0, -1);
  // "Focus [L][R] to locate the package": 24 apart in a 720p picture, as wide as a key.
  label(keys, video, [at('LS', 101, 208), at('RS', 125, 208), at('A', 1244, 691)]);
  assert.deepEqual(caps(), [['Shift', 21, 21, 0], ['C', 21, 21, 0], ['Space', 24, 24, 0]], 'and one that is alone stays as it was');
  assert.equal(gaps()[0], 3);
  label(keys, video, [at('LS', 101, 208), at('RS', 125, 208), at('X', 151, 208)]);
  assert.deepEqual(caps().map(([, side]) => side), [21, 21, 21], 'a third beside them, though it has room for more');
  assert.deepEqual(gaps(), [3, 5]);
  label(keys, video, [at('A', 1244, 657), at('X', 1244, 679)]);
  assert.deepEqual(caps().map(([, side]) => side), [19, 19], 'one above the other');
  label(keys, video, [at('LT', 500, 300, { ring: true }), at('RT', 530, 300, { ring: true })]);
  assert.deepEqual(caps(), [['M2', 21, 21, 3], ['M1', 21, 21, 3]], 'the edges of two to hold stay apart as well');
  assert.equal(gaps()[0], 3);
  label(keys, video, [at('LS', 101, 208), at('RS', 105, 208)]);
  assert.deepEqual(caps().map(([, side]) => side), [14, 14], 'no smaller than can be read');
  // One key that presses both goes over the two of them, 24 wide and as far on as they are apart.
  const one = { ...keys, chord: { 'LS+RS': 'Caps' } };
  label(one, video, [at('LS', 101, 208), at('RS', 125, 208)]);
  assert.deepEqual(caps(), [['Caps', 48, 24, 0]]);
  assert.equal(parseFloat(inOrder()[0].style.translate), 89, 'in the middle of them');
  label(one, video, [at('LS', 101, 208), at('RS', 1244, 691)]);
  assert.deepEqual(caps().map(([name]) => name), ['Shift', 'C'], 'not when they are apart');
  label(keys, video, [at('A', 1244, 657), at('X', 1244, 691)]);
  assert.deepEqual(caps().map(([, side]) => side), [24, 24], 'the lines of the game are far enough apart');
});

test('in a page of the pause menu the text gets the keys of the game, and the rest those of the menu', (t) => {
  const page = labelPage(t), { label, video, at, texts, inOrder } = page;
  const labels = { A: '↵', B: '⌫', LB: 'Q', RB: 'E', game: { foot: { A: 'Space', LB: 'Tab' }, drive: { A: 'Space', LB: 'Tab', RB: 'N', tap: { LB: 'R' } } } };
  const hits = [at('LB', 32, 62), at('RB', 680, 62), at('A', 900, 300), at('LB', 900, 340), at('RB', 900, 380), at('A', 1150, 691), at('B', 1244, 691)];
  label(labels, video, hits);
  assert.deepEqual(texts(), ['Q', 'E', 'Space', 'Tab', '↵', '⌫'], 'and nothing where the game has no key for it');
  label(labels, video, [...hits, at('LB', 900, 420, { ring: true, held: 0.25 }), at('LB', 900, 460, { said: true })], 'drive');
  assert.deepEqual(texts(), ['Q', 'E', 'Space', 'R', 'N', 'Tab', 'Tab', '↵', '⌫'], 'the keys of a car, and another one to hold than to press');
  assert.deepEqual(inOrder().map(({ style }) => /[\d.]+turn/.exec(style.background)?.[0]).filter(Boolean), ['0.25turn'], 'as full as the ring of the game');
  label({ ...labels, chord: {}, game: { foot: { LS: 'Shift', RS: 'C', chord: { 'LS+RS': 'Caps' } } } }, video, [...hits.slice(0, 2), at('LS', 900, 300), at('RS', 925, 300)]);
  assert.deepEqual(texts(), ['Q', 'E', 'Caps'], 'one key for two buttons to press together');
  label(labels, video, [...hits.slice(0, 2), at('A', 1248, 352), at('B', 1244, 691)]);
  assert.deepEqual(texts(), ['Q', 'E', '↵', '⌫'], 'a shop has tabs too, and its own buttons in the last column, where no text of the pause menu comes');
  label(labels, video, [...hits, at('LB', 900, 420, { ring: true, held: 0.25 }), at('LB', 900, 460, { said: true })], 'drive');
  label.press(['Tab', 'E']);
  assert.deepEqual(inOrder().filter(({ children: [cap] }) => cap.style.scale < 1).map(({ children: [cap] }) => cap.textContent), ['E', 'Tab', 'Tab'], 'the keys that are down');
  label.press([]);
  assert.ok(inOrder().every(({ children: [cap] }) => cap.style.scale === 1));
  const low = () => inOrder().filter(({ children: [cap] }) => cap.style.scale < 1).map(({ children: [cap] }) => cap.textContent);
  label(labels, video, hits.map((hit) => ({ ...hit, down: hit.y > 600 })));
  assert.deepEqual(low(), ['↵', '⌫'], 'the game shows how to press them');
  label.press(['⌫']);
  label.press([]);
  assert.deepEqual(low(), ['↵'], 'the picture of a press comes late, when the key is already up');
  label(labels, video, hits);
  const dimmed = () => inOrder().filter(({ style }) => style.filter?.startsWith('brightness')).map(({ children: [cap] }) => cap.textContent);
  assert.deepEqual(dimmed(), []);
  label(labels, video, hits.map((hit) => ({ ...hit, dim: hit.button === 'LB' && hit.y > 90 })));
  assert.deepEqual(dimmed(), ['Tab'], 'grey like the button of the game');
  label(labels, video, hits);
  assert.deepEqual(dimmed(), [], 'and white again when it can be used');
  label(labels, video, hits.slice(2));
  assert.deepEqual(texts(), ['↵', 'Q', 'E', '↵', '⌫'], 'not in a menu without tabs');
  const before = page.made;
  label(labels, video, hits.slice(2).map((hit) => ({ ...hit, x: hit.x - 30 })));
  assert.equal(page.made, before, 'a label that moves is the same one');
  assert.equal(texts().length, 5);
  const first = (keys, more) => { label(keys, video, [at('A', 1244, 691, { first: true, ...more })]); return texts().join(); };
  assert.equal(first({ A: 'Space', first: 'E' }), 'E', 'one key for whatever the game offers first');
  assert.equal(first({ A: 'Space', first: 'E' }, { ring: true }), 'Space', 'but SKIP is not offered until A is down, and E is not A before that');
  assert.equal(first({ first: 'E' }, { ring: true }), 'E', 'unless A has no key');
  label(null);
  assert.equal(page.box.children.length, 0);
  assert.equal(label.key('Shift ซ้าย').textContent, 'Shift ซ้าย', 'a key for the key map');
  assert.equal(page.box.children.length, 0, 'is not a label');
});

test('there is a picture for every key that a command has', () => {
  const file = readFileSync(require.resolve('../src/keys.svg'), 'utf8');
  const pictures = new Set(Array.from(file.matchAll(/<svg id="([^"]+)" x="\d+" y="\d+" width="\d+" height="28"/g), ([, id]) => id));
  const codes = Object.values(COMMANDS).flatMap(({ groups }) => Object.values(groups).flat().flatMap(({ keys }) => keys));
  assert.ok(codes.length > 100);
  for (const code of codes) {
    const name = names.pictures[code] ?? names.full[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
    assert.ok(pictures.has(name), `${code}: ${name}`);
  }
  for (const name of ['WASD', '↑←↓→', 'เมาส์', 'เมาส์↕', 'เมาส์↓', 'ล้อ↕', 'Esc', 'ShiftCtrl']) assert.ok(pictures.has(name), name);
});

test('the labels say what is printed on the keys of this computer: a Mac has its own, Windows and Linux are the same', () => {
  const file = readFileSync(require.resolve('../src/keys.svg'), 'utf8');
  // As createLabels() reads them: of two with the same name the last one counts.
  const drawn = (platform) => new Map(Array.from(names.forComputer(platform, file).file.matchAll(/<svg id="([^"]+)"[^>]*>(.*?)<\/svg>/g), ([, id, inside]) => [id, inside.replace(/<[^>]+>/g, ' ').trim()]));
  const mac = drawn('darwin'), windows = drawn('win32');
  assert.deepEqual(['Ctrl', 'Alt', '↵', '⌫', 'Shift', 'E'].map((name) => mac.get(name)), ['control', 'option', 'return', 'delete', 'Shift', 'E']);
  assert.deepEqual(['Ctrl', 'Alt', '↵', '⌫', 'Shift', 'E'].map((name) => windows.get(name)), ['Ctrl', 'Alt', '', '', 'Shift', 'E']);
  assert.deepEqual(names.forComputer('linux', file), names.forComputer('win32', file));
  const { full, pictures } = names.forComputer('darwin', file).keys;
  assert.deepEqual([full.ControlLeft, full.AltRight, full.ShiftLeft], ['control ซ้าย', 'option ขวา', 'Shift ซ้าย'], 'in the key map');
  assert.deepEqual([names.full.ControlLeft, pictures], ['Ctrl ซ้าย', names.pictures], 'what a key is called inside the app stays');
});

test('the arrow that opens the list is found on bright land of the map, where its outline falls between two pixels', () => {
  const W = 80, H = 60;
  // In 1080p: a cross of 28 with arms of 8, an outline of 1, and the right arm lit.
  const arm = (x, y, r = 0) => (Math.abs(x) < 14 + r && Math.abs(y) < 4 + r) || (Math.abs(y) < 14 + r && Math.abs(x) < 4 + r);
  const ink = (x, y) => (arm(x, y) ? (x > 4 ? 252 : 101) : arm(x, y, 1) ? 3 : 180);
  // The game draws it in the same column every time.
  for (const down of [0, 0.25, 0.5, 0.75, 1, 1.25]) {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const u of [0.25, 0.75]) for (const v of [0.25, 0.75]) sum += ink((x - 40 + u) * 1.5 + 1, (y - 30 + v) * 1.5 + down);
      rgba.fill(sum / 4, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    assert.deepEqual(matchPrompts(rgba, W, H).map(({ button }) => button), ['RIGHT'], `${down}`);
    // The same in the browns of a shaded wall with white squares.
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] += 15; rgba[i + 2] -= 15; }
    assert.deepEqual(matchPrompts(rgba, W, H), [], `${down}, brown`);
  }
});

test('the arrow to both sides is found on sand, as beside FILTER in the camera of the phone', () => {
  const W = 80, H = 60, part = [1, 3, 5, 7, 9, 11].map((n) => n / 12);
  // In 1080p: a cross of 28 with arms of 8, an outline of 1.5, and the arms at the sides lit.
  const arm = (x, y, r = 0) => (Math.abs(x) < 14 + r && Math.abs(y) < 4 + r) || (Math.abs(y) < 14 + r && Math.abs(x) < 4 + r);
  const ink = (x, y) => (arm(x, y) ? (Math.abs(x) > 4 ? 252 : 101) : arm(x, y, 1.5) ? 3 : undefined);
  for (const behind of [150, 170, 190]) for (const across of [-0.5, -0.25, 0, 0.25, 0.5, 0.75]) {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const u of part) for (const v of part) sum += ink((x - 40 + u) * 1.5 + across, (y - 30 + v) * 1.5) ?? behind;
      rgba.fill(sum / 36, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    assert.deepEqual(matchPrompts(rgba, W, H).map(({ button }) => button), ['LR'], `on ${behind}, ${across}`);
  }
});

test('the grey left stick on the sea and on a road of the map is found wherever it falls between the rows', () => {
  const W = 80, H = 60, within = (x, y, [a, b, c, d], r = 0) => x >= a - r && x < b + r && y >= c - r && y < d + r;
  // In 1080p: the wide top of the stick, what is under it, and the L.
  const parts = [[5, 30, 13, 18], [10, 26, 18, 32]], letter = [[15, 17, 16, 28], [15, 23, 26, 28]];
  const ink = (x, y, behind) => {
    const tip = y - 5;                                        // the small arrow above it
    if (tip >= 0 && tip < 5 && Math.abs(x - 18) < 5 - tip) return 104;
    if (letter.some((part) => within(x, y, part))) return 3;
    if (parts.some((part) => within(x, y, part))) return 105;
    return parts.some((part) => within(x, y, part, 2)) || (tip >= -2 && tip < 7 && Math.abs(x - 18) < 7 - tip) ? 5 : behind;
  };
  // Half a column to the left (`across` 0) it is still missed. The game always draws it in the same column.
  for (const behind of [114, 210]) for (const across of [0.5, 1]) for (const down of [0, 0.25, 0.5, 0.75, 1, 1.25]) {
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (const u of [0.25, 0.75]) for (const v of [0.25, 0.75]) sum += ink(Math.floor((x - 28) * 1.5 + across + u), Math.floor((y - 18) * 1.5 + down + v), behind);
      rgba.fill(sum / 4, 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
    assert.deepEqual(matchPrompts(rgba, W, H).map(({ button, dim }) => [button, dim]), [['LS', true]], `${behind}: ${across}, ${down}`);
  }
});

// ── A PlayStation draws its own buttons. They are told under the names of an Xbox: the cross is A. ──
const playstation = createMatcher(true);
/**
 * A picture of 110 by 70. `ink(x, y)` from its middle: a brightness, [how much of it, brightness] for what lets
 * through some of what is `behind`, or undefined for nothing.
 */
function onPlayStation(ink, behind = [36, 36, 36]) {
  const W = 110, H = 70, rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sum = [0, 0, 0];
    for (const u of [-1 / 3, 0, 1 / 3]) for (const v of [-1 / 3, 0, 1 / 3]) {
      const value = ink(x + u - 55, y + v - 35), [cover, grey] = Array.isArray(value) ? value : [value === undefined ? 0 : 1, value ?? 0];
      for (let c = 0; c < 3; c++) sum[c] += (cover * grey + (1 - cover) * behind[c]) / 9;
    }
    rgba.set(sum, 4 * (y * W + x));
  }
  return playstation(rgba, W, H);
}
const EDGE = [0.6, 0];                                           // the outline: what is behind, darker
// A menu, the violet of the help pages, and a grey wall. As large as in the corner, and as in the text of a help page.
const BEHIND = [[36, 36, 36], [140, 86, 135], [90, 90, 90]], SIZES = [1, 1.1];

test('a PlayStation has signs on its discs: the cross is A, the circle B, the square X and the triangle Y', () => {
  const far = (px, py, [ax, ay], [bx, by]) => { const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2))); return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay)); };
  // Thin lines that reach far out on a disc of 18: measured in a 1080p recording, but for the triangle.
  const signs = {
    A: (u, v) => Math.max(Math.abs(u), Math.abs(v)) < 4.7 && Math.abs(Math.abs(u) - Math.abs(v)) < 1,
    B: (u, v) => Math.abs(Math.hypot(u, v) - 5.3) < 0.8,
    X: (u, v) => Math.abs(Math.max(Math.abs(u), Math.abs(v)) - 4.5) < 0.85,
    Y: (u, v) => [[0, -6], [-5.2, 3], [5.2, 3]].some((a, i, all) => far(u, v, a, all[(i + 1) % 3]) < 0.75),
  };
  const disc = (sign, by) => (x, y) => { const u = x / by, v = y / by, r = Math.hypot(u, v); return r < 9 ? (sign(u, v) ? 20 : 250) : r < 10.1 ? EDGE : undefined; };
  for (const behind of BEHIND) for (const by of SIZES) {
    for (const [button, sign] of Object.entries(signs)) {
      const hits = onPlayStation(disc(sign, by), behind);
      assert.deepEqual(hits.map((hit) => hit.button), [button], `${button} of ${by} on ${behind}`);
      assert.ok(Math.hypot(hits[0].x - 55, hits[0].y - 35) <= 1, `${button} at ${hits[0].x}, ${hits[0].y}`);
      assert.equal(hits[0].dim, false);
    }
    assert.deepEqual(onPlayStation(disc(() => false, by), behind), [], 'a white disc with nothing on it');
    // The letters of an Xbox are not its signs, and the matcher of an Xbox does not know the signs.
    assert.deepEqual(onPlayStation(disc((u, v) => Math.abs(u) < 4 && Math.abs(v) < 4 && strokes.B(u, v), by), behind), [], 'the B of an Xbox');
  }
});

test('the arrows of a PlayStation: the white arm among three grey ones tells which way', () => {
  // One arm: `a` from the middle to its end at 9.5, `c` across. How far inside of the line around it, which comes to a point towards the middle.
  const arm = (a, c) => Math.min(9.5 - a, a > 4.6 ? 2.75 - Math.abs(c) : (2.75 * (a - 2.2) / 2.4 - Math.abs(c)) * 0.66);
  const arms = { UP: (u, v) => [-v, u], DOWN: (u, v) => [v, u], LEFT: (u, v) => [-u, v], RIGHT: (u, v) => [u, v] };
  // The grey arms let through half of what is behind them.
  const cross = (lit, by, white = 250, grey = [0.5, 120]) => (x, y) => {
    for (const [name, turn] of Object.entries(arms)) {
      const [a, c] = turn(x / by, y / by), deep = arm(a, c);
      if (a < 1 || deep < -0.6) continue;
      if (lit.split(' ').includes(name)) return deep > 0.45 ? white : undefined;
      return deep > 0.6 ? grey : EDGE;
    }
    return undefined;
  };
  for (const behind of BEHIND) for (const by of SIZES) {
    for (const name of Object.keys(arms)) {
      const hits = onPlayStation(cross(name, by), behind);
      assert.deepEqual(hits.map((hit) => hit.button), [name], `${name} of ${by} on ${behind}`);
      assert.ok(Math.hypot(hits[0].x - 55, hits[0].y - 35) <= 2, `${name} at ${hits[0].x}, ${hits[0].y}`);
      // The shelves of a gun shop: the same, half as bright.
      assert.deepEqual(onPlayStation(cross(name, by, 120, 50), behind), [], `a dim ${name}`);
      assert.deepEqual(onPlayStation((x, y) => (cross(name, by)(x, y) === 250 ? 250 : undefined), behind), [], 'the white arm without the grey ones');
    }
    assert.deepEqual(onPlayStation((x, y) => (Math.abs(y) < 7 && (x + 55) % 9 < 3 ? 250 : undefined), behind), [], 'letters');
  }
  // Up and down both white is ZOOM, seen in the corner only: the wheel zooms there, and that sign brings it up.
  // In binoculars all around it is black, and the grey arms were 110 there (720p): they let through less than half.
  for (const behind of [[0, 0, 0], ...BEHIND]) {
    const grey = behind[0] ? undefined : [1, 110];
    assert.deepEqual(onPlayStation(cross('UP DOWN', 1, 250, grey), behind).map((hit) => hit.button), ['UD'], `up and down on ${behind}`);
    assert.deepEqual(onPlayStation(cross('DOWN', 1, 250, grey), behind).map((hit) => hit.button), ['DOWN'], `down alone on ${behind}`);
    assert.deepEqual(onPlayStation(cross('LEFT RIGHT', 1, 250, grey), behind), [], 'left and right, which no sign of the game is');
  }
});

test('the pad to touch of a PlayStation is a white box with nothing on it, told by its size', () => {
  const box = (wide, tall, by = 1) => (x, y) => {
    const u = Math.abs(x / by), v = y / by, deep = Math.min(wide - (v > 2.5 ? 1 : 0) - (v < -3.5 ? 1 : 0) - u, tall - Math.abs(v));
    return deep > 0 ? 250 : deep > -1.1 ? EDGE : undefined;
  };
  for (const behind of BEHIND) {
    for (const by of SIZES) assert.deepEqual(onPlayStation(box(8.6, 4.6, by), behind).map(({ button, dim }) => [button, dim]), [['VIEW', false]], `of ${by} on ${behind}`);
    assert.deepEqual(onPlayStation(box(22, 4.6), behind), [], 'a white bar');
    assert.deepEqual(onPlayStation(box(6.5, 6.5), behind), [], 'a white square');
    assert.deepEqual(onPlayStation(box(8.6, 9), behind), [], 'a white box twice as high');
  }
});

test('Options of a PlayStation, which pauses, is a white bar that leans under three thin lines: it takes both', () => {
  // At 720p the stream blurs the lines into rows of grey, 150 and 185 by turns, as wide as the bar and a little to its right.
  const options = ({ lines = 185, bar = true } = {}, by = 1) => (x, y) => {
    const u = x / by / 1.08, v = y / by / 1.08;
    const inBar = Math.min(2.5 - Math.abs(u + (v - 4) * 0.24), 5 - Math.abs(v - 4));
    const inLines = Math.min(3 - Math.abs(u - 0.5), 3.2 - Math.abs(v + 5.3));
    if (bar && inBar > 0) return 250;
    if (lines && inLines > 0) return Math.round(v + 8.8) % 2 ? lines : lines - 35;
    return (bar && inBar > -1.1) || (lines && inLines > -1.1) ? EDGE : undefined;
  };
  for (const behind of BEHIND) {
    for (const by of SIZES) assert.deepEqual(onPlayStation(options({}, by), behind).map(({ button, dim }) => [button, dim]), [['MENU', false]], `of ${by} on ${behind}`);
    assert.deepEqual(onPlayStation(options({ lines: 0 }), behind), [], 'the bar alone');
    assert.deepEqual(onPlayStation(options({ bar: false }), behind), [], 'the lines alone');
    assert.deepEqual(onPlayStation(options({ lines: 250 }), behind), [], 'a white shape as large as both');
  }
});

test('in a fight the square to press lies on an arm in the light, where its thin outline is nearly lost: it is still told', () => {
  const square = (u, v) => Math.abs(Math.max(Math.abs(u), Math.abs(v)) - 4.5) < 0.85;
  const disc = (sign, by) => (x, y) => { const u = x / by, v = y / by, r = Math.hypot(u, v); return r < 9 ? (sign(u, v) ? 20 : 250) : r < 10.1 ? EDGE : undefined; };
  const skin = [205, 187, 183];                                  // as beside the button in a 1080p recording of a PS5 (1 Jan 2027)
  for (const by of SIZES) {
    assert.deepEqual(onPlayStation(disc(square, by), skin).map((hit) => hit.button), ['X'], `of ${by}`);
    assert.deepEqual(onPlayStation(disc(() => false, by), skin), [], 'the white disc that comes up before its sign');
  }
});

test('the left stick of a PlayStation pulled back, to take off: an arrow under its L, and the whole stick is not that', () => {
  // The L is thin: its stem is dark, its foot so thin that the stream leaves it grey. On a disc of 19, where the whole stick is one of 16.
  const letter = (u, v) => (Math.abs(u + 1.4) < 1.05 && v > -3.8 && v < 3 ? 20 : u > -1.4 && u < 3.3 && Math.abs(v - 3.4) < 0.75 ? 85 : undefined);
  const arrow = (u, v) => v > 5.2 && v < 7.8 && Math.abs(u) < (7.8 - v) * 0.85;
  const stick = ({ down = true, size = 9.2 } = {}, by = 1) => (x, y) => {
    const u = x / by, v = y / by, r = Math.hypot(u, v);
    if (r >= size) return r < size + 1.1 ? EDGE : undefined;
    return letter(u, v) ?? (down && arrow(u, v) ? 20 : 250);
  };
  for (const behind of BEHIND) for (const by of SIZES) {
    assert.deepEqual(onPlayStation(stick({}, by), behind).map(({ button, dim }) => [button, dim]), [['LS_DOWN', false]], `of ${by} on ${behind}`);
    assert.deepEqual(onPlayStation(stick({ down: false }, by), behind), [], 'the same without its arrow');
    assert.deepEqual(onPlayStation(stick({ down: false, size: 8 }, by), behind), [], 'the whole stick, which moves');
  }
});

test('every button of a PlayStation is told from every other: L1 from R1, L2 from R2, L3 from R3', () => {
  // Nobody draws those letters by formula. The points that the matcher itself keeps are painted here, in its order.
  const names = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'LS', 'RS', 'LS_DOWN', 'VIEW', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'UD', 'MENU'];
  const { fits, long, shapes, ps } = playstation.sieve;
  assert.equal(ps, true);
  assert.equal(shapes.length / 3, names.length);
  for (const [row, name] of names.entries()) {
    const points = Array.from({ length: shapes[3 * row] }, (_, i) => [...fits.subarray(4 * (row * long + i), 4 * (row * long + i) + 3)]);
    const levels = [...new Set(points.map(([, , level]) => level))].sort((a, b) => a - b);      // dark, grey if there is any, lit
    // What is neither: the grey arms of an arrow come to 103, the thin lines of Options to 163.
    const known = new Map(points.map(([x, y, level]) => [`${x} ${y}`, level === levels.at(-1) ? 250 : level === levels[0] ? 20 : Math.round(250 * (level - levels[0]) / (levels.at(-1) - levels[0]))]));
    // What is between two points is between them in brightness too: the soft edge of a letter.
    const at = (x, y) => {
      if (known.has(`${x} ${y}`)) return known.get(`${x} ${y}`);
      const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([u, v]) => known.get(`${x + u} ${y + v}`) ?? []);
      return beside.length > 1 ? beside.reduce((a, b) => a + b) / beside.length : undefined;
    };
    const middle = (side) => { const all = points.map((point) => point[side]); return (Math.min(...all) + Math.max(...all)) / 2; };
    for (const by of SIZES) {
      const hits = onPlayStation((x, y) => at(Math.round(x / by + middle(0)), Math.round(y / by + middle(1))));
      assert.deepEqual(hits.map((hit) => hit.button), [name], `${name} of ${by}`);
    }
  }
  assert.equal(matchPrompts.sieve.ps, false, 'an Xbox keeps its own');
});

