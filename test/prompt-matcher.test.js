'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { matchPrompts } = require('../src/prompts');

// Draw independent vector strokes at arbitrary scales, without storing game frames.
const strokes = {
  A: (x, y) => Math.abs(Math.abs(x) - (y + 4) * 0.4) < 0.9 || (Math.abs(y - 1.6) < 0.85 && Math.abs(x) < 2),
  B: (x, y) => Math.abs(x + 2.2) < 0.85 || Math.abs(Math.hypot(x - 0.45, Math.abs(y) - 1.65) - 1.8) < 0.9 ||
    (x < 0.5 && x >= -2.6 && Math.min(Math.abs(y), Math.abs(Math.abs(y) - 3.4)) < 0.9),
  X: (x, y) => Math.abs(Math.abs(x) - Math.abs(y) * 0.73) < 0.88,
  Y: (x, y) => (y > 0 ? Math.abs(x) : Math.abs(Math.abs(x) + y * 0.73)) < 0.88,
  O: (x, y) => Math.abs(Math.hypot(x, y) - 3.2) < 0.9,
  '+': (x, y) => Math.abs(x) < 0.85 || Math.abs(y) < 0.85,
  ' ': () => false,
};
function detect(symbols, size, light) {
  const width = 40, height = symbols.length * 40;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const stroke = strokes[symbols[Math.floor(y / 40)]];
    for (let x = 0; x < width; x++) {
      let bright = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
        const u = (x + dx - 20) * 18 / size, v = (y % 40 + dy - 20) * 18 / size;
        const ink = Math.abs(u) < 4 && Math.abs(v) < 4 && stroke(u, v);
        if (Math.hypot(u, v) < 9 && !ink) bright++;
      }
      const i = 4 * (y * width + x);
      rgba.fill(light * bright / 4, i, i + 3);
      rgba[i + 3] = 255;
    }
  }
  return matchPrompts(rgba, width, height);
}

test('locates each face button once at multiple sizes and brightness levels', () => {
  for (const [size, light] of [[12, 145], [18, 85], [26, 230]]) {
    const hits = detect('XABY', size, light);
    assert.deepEqual(hits.map((hit) => hit.button), ['X', 'A', 'B', 'Y']);
    for (const [i, hit] of hits.entries()) {
      assert.ok(Math.abs(hit.x - 20) <= 1 && Math.abs(hit.y - (20 + i * 40)) <= 1);
      assert.ok(Math.abs(hit.size - size) <= 2);
    }
  }
});
test('ignores unmarked discs, unrelated symbols and flat backgrounds', () => {
  assert.deepEqual(detect('O+ ', 18, 185), []);
  assert.deepEqual(matchPrompts(new Uint8ClampedArray(100 * 100 * 4).fill(90), 100, 100), []);
});
