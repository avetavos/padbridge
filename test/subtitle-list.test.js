'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gunzipSync } = require('node:zlib');
const { packList, openList } = require('../src/subtitle-list');
const { codeOf } = require('../src/subtitle-text');
const { screens } = require('../scripts/subtitle-list');

const open = (pairs) => openList(gunzipSync(packList(pairs)));
const list = open([
  ['Meet me by the old lighthouse at nine.', 'เจอกันที่ประภาคารเก่าตอนเก้าโมง'],
  ['meet me by the OLD lighthouse, at nine', 'แถวซ้ำ'],
  ['The ferry leaves from the north pier.', 'เรือข้ามฟากออกจากท่าเหนือ'],
  ['The ferry leaves from the south pier.', 'เรือข้ามฟากออกจากท่าใต้'],
  ['Yep.', 'เออ'], ['...', 'ไม่ใช่บรรทัด'],
]);

test('a line of the list is found however it was read, and of two rows that are one line the first counts', () => {
  assert.equal(list.size, 4);
  assert.deepEqual(list.find('Meet me by the oId Iighthouse at nine'), { thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', near: false });
  assert.deepEqual(list.find('YEP'), { thai: 'เออ', near: false });
  assert.equal(list.find('...'), null);
});

test('a line read with wrong letters is found, when one line is clearly the one that is meant', () => {
  assert.deepEqual(list.find('Meet me by the old ligntnouse at nine.'), { thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', near: true });
  assert.deepEqual(list.find('Mcet me by thc old lighthouse at nine.'), { thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', near: true });
  assert.deepEqual(list.find('The ferry leaves from the narth pier.'), { thai: 'เรือข้ามฟากออกจากท่าเหนือ', near: true });
  assert.equal(list.find('The ferry leaves from the xxxxx pier.'), null);              // north or south: not told
  assert.equal(list.find('Everybody left the old lighthouse at nine.'), null);         // it only ends like one
  assert.equal(list.find('Meet me by the old'), null);                                 // a piece of a line is not the line
  assert.equal(list.find('Yap.'), null);                                               // too short to be sure
  assert.equal(list.find('Nobody said this one before.'), null);
});

test('a line that has no Thai yet is not given the Thai of a line that begins as it does', () => {
  const part = open([['The ferry leaves from the north pier.', 'เรือข้ามฟากออกจากท่าเหนือ'], ['The ferry leaves from the south pier.', '']]);
  assert.equal(part.find('The ferry leaves from the south pier.'), null);
  assert.equal(part.find('The ferry leaves from the soufh pier.'), null);
  assert.equal(part.find('The ferry leaves from the north pier.').near, false);
});

test('a file that is no list is not opened', () => {
  assert.throws(() => openList(Buffer.from('something else altogether')), /not a list/);
});

test('the list takes new Thai before drafts, and no draft in another voice', () => {
  const rows = [
    { id: 'm/1', english: 'Wait. | Get the boat.', thai: 'รอ | เอาเรือมา' }, { id: 'm/2', english: 'Get the boat.', thai: 'ไปเอาเรือ' }, { id: 'n/9', english: 'Get the boat.', thai: 'ไปเอาเรือ' },
    { id: 'm/3', english: 'Who are you?', thai: 'มึงเป็นใคร' }, { id: 'm/4', english: 'Behind you.', thai: 'ข้างหลัง' }, { id: 'm/5', english: 'I sold it.', thai: 'กูขายไปแล้ว' },
    { id: 'm/6', english: 'Come in, have some rice.', thai: 'เข้ามา กินข้าวก่อน' }, { id: 'm/7', english: 'A loan for a scooter.', thai: 'กู้ซื้อสกู๊ตเตอร์' },
  ];
  assert.deepEqual(screens(rows, new Map([['m/5', 'ขายไปแล้ว']])), [['Wait.', 'รอ'], ['Get the boat.', 'ไปเอาเรือ'], ['Who are you?', ''], ['Behind you.', 'ข้างหลัง'], ['I sold it.', 'ขายไปแล้ว'],
    ['Come in, have some rice.', 'เข้ามา กินข้าวก่อน'], ['A loan for a scooter.', 'กู้ซื้อสกู๊ตเตอร์']]);
  assert.deepEqual(screens(rows, new Map([['m/1', 'เดี๋ยว | เอาเรือมาเลย']])).slice(0, 2), [['Wait.', 'เดี๋ยว'], ['Get the boat.', 'เอาเรือมาเลย']]);
  // The Thai of the shared store comes before a draft, and after new Thai.
  const stored = new Map([['Who are you', 'แกใครวะ'], ['Behind you', 'อยู่ข้างหลัง'], ['I sold it', 'ขายทิ้งละ']].map(([english, thai]) => [codeOf(english), thai]));
  assert.deepEqual(screens(rows, new Map([['m/5', 'ขายไปแล้ว']]), stored).slice(2, 5), [['Who are you?', 'แกใครวะ'], ['Behind you.', 'อยู่ข้างหลัง'], ['I sold it.', 'ขายไปแล้ว']]);
});

test('a Thai with no letter in it is no Thai: a player would see only a dash where the line was', () => {
  assert.deepEqual(screens([{ id: 'm/1', english: 'Over there.', thai: 'ตรงนั้น' }, { id: 'm/2', english: 'Wait. | Now!', thai: 'รอ | ...' }], new Map([['m/1', '-']])), [['Over there.', ''], ['Wait.', 'รอ'], ['Now!', '']]);
});
