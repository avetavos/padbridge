'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LINES, kept, lines } = require('../scripts/subtitle-poc');

test('readings of consecutive pictures become subtitle lines with a length', () => {
  const rows = [['1', '20', ''], ['2', '20', 'Get in the car, we gotta move!'], ['3', '30', 'Get in the car, we gotta rnove!'], ['4', '20', 'Get in the car, we gotta move!'],
    ['5', '20', 'Right now!'], ['6', '20', 'Right now!'], ['7', '20', ''], ['8', '20', 'One blurred picture alone']];
  assert.deepEqual(lines(rows, 10), [{ text: 'Get in the car, we gotta move!', seconds: 0.3, readMs: 20 }, { text: 'Right now!', seconds: 0.2, readMs: 20 }]);
});

test('the slang check tells a meaning from a word-by-word translation', () => {
  const whip = LINES.find(([, english]) => english.includes('whip'));
  assert.equal(kept('รถคันนี้ตำรวจตามอยู่ ต้องทิ้งแล้ว', whip), true);
  assert.equal(kept('แส้นี้ร้อน เราต้องทิ้งมัน', whip), false);
});
