'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');

const binary = path.join(__dirname, '../src/native/ocr.node');
const skip = process.platform !== 'darwin' ? 'Apple Vision requires macOS' :
  !existsSync(binary) && 'Run npm run build:mouse to build the native addons';

test('native OCR validates the crop before scheduling recognition', { skip }, () => {
  const { recognize } = require(binary);
  const pixel = Buffer.alloc(4);
  assert.throws(() => recognize(), TypeError);
  assert.throws(() => recognize({}, 1, 1), TypeError);
  assert.throws(() => recognize(new Uint32Array(1), 1, 1), TypeError);
  assert.throws(() => recognize(pixel, '1', 1), TypeError);
  for (const n of [0, -1, 0.5, NaN, Infinity, 2 ** 32 + 1]) {
    assert.throws(() => recognize(pixel, n, 1), RangeError);
    assert.throws(() => recognize(pixel, 1, n), RangeError);
  }
  assert.throws(() => recognize(pixel, 2, 1), RangeError);
  assert.throws(() => recognize(Buffer.alloc(5), 1, 1), RangeError);
  assert.throws(() => recognize(Buffer.alloc(4097 * 4), 4097, 1), RangeError);
  assert.throws(() => recognize(Buffer.alloc(1024 * 769 * 4), 1024, 769), RangeError);
});

test('native OCR copies the buffer and reports normalized top-left coordinates', { skip }, async () => {
  const { recognize } = require(binary);
  // Two synthetic labels in opposite corners of a packed crop.
  const glyphs = {
    M: [17, 27, 21, 17, 17, 17, 17], E: [31, 16, 16, 30, 16, 16, 31],
    N: [17, 17, 25, 21, 19, 17, 17], U: [17, 17, 17, 17, 17, 17, 14],
    X: [17, 17, 10, 4, 10, 17, 17], I: [31, 4, 4, 4, 4, 4, 31],
    T: [31, 4, 4, 4, 4, 4, 4],
  };
  const width = 512, height = 288, size = 6;
  const buffer = Buffer.alloc(width * height * 4, 255);
  const labels = [['MENU', 32, 40], ['EXIT', 290, 200]];
  for (const [word, left, top] of labels) {
    for (const [i, letter] of [...word].entries()) {
      for (let y = 0; y < 7 * size; y++) {
        const bits = glyphs[letter][Math.floor(y / size)];
        for (let x = 0; x < 5 * size; x++) {
          if (!(bits & (16 >> Math.floor(x / size)))) continue;
          const offset = 4 * ((top + y) * width + left + i * 6 * size + x);
          buffer.fill(0, offset, offset + 3);
        }
      }
    }
  }
  const pending = recognize(buffer, width, height);
  assert.ok(pending instanceof Promise);
  buffer.fill(255);
  const lines = await pending;
  for (const [word, left, top] of labels) {
    const line = lines.find(({ text }) => text.toUpperCase() === word);
    assert.ok(line, word);
    assert.ok(line.confidence >= 0 && line.confidence <= 1);
    assert.ok(Math.abs(line.x - (left + 11.5 * size) / width) < 0.05);
    assert.ok(Math.abs(line.y - (top + 3.5 * size) / height) < 0.05);
  }
  assert.deepEqual(await recognize(buffer, width, height), []);
});
