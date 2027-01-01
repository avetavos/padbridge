'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readCsv, plan, ask, answer } = require('../scripts/subtitle-all');

const row = (id, english, who = '', thai = 'ร่าง') => ({ id, english, who, thai });

test('a file of subtitles is read with its quotes, commas and line ends', () => {
  assert.deepEqual(readCsv('\uFEFFenglish,thai,who,id\r\n"Well, ""now"" then.",เอาล่ะ,,a/1\r\nRun!,วิ่ง!,Mara,a/2\r\n'),
    [{ english: 'Well, "now" then.', thai: 'เอาล่ะ', who: '', id: 'a/1' }, { english: 'Run!', thai: 'วิ่ง!', who: 'Mara', id: 'a/2' }]);
});

test('each different row is asked for once, missions first and the street last, and rows with Thai not again', () => {
  const rows = [row('s/1', 'Nice shoes!', 'street voice'), row('p/1', 'I am Mara.', 'Mara'), row('m/1', 'Take the boat.'), row('m/2', 'take the boat'), row('m/3', 'Done before.'), row('m/4', '...')];
  assert.deepEqual(plan(rows, new Map([['m/3', 'เสร็จแล้ว']])).map((turn) => turn.map((one) => one.id)), [['m/1'], ['p/1'], ['s/1']]);
  assert.deepEqual(plan(Array.from({ length: 320 }, (_, i) => row(`m/${i}`, `Boat number ${i}.`)), new Map()).map((turn) => turn.length), [150, 150, 20]);
});

test('only slang that the rows say goes along, and rows of another mission stand apart', () => {
  const slang = new Map([['haul ass', { thai: 'รีบเผ่น' }], ['ass', { thai: 'ก้น' }], ['bass', { thai: 'เบส' }]]);
  assert.equal(ask([row('m/1', 'Haul ass, Mara!'), row('n/1', 'Hello.', 'Mara')], slang),
    '1\t-\tHaul ass, Mara!\tร่าง\n\n2\tMara\tHello.\tร่าง\n\nknown slang\nhaul ass\tรีบเผ่น\nass\tก้น');
  // And how the names are spelled of the people who are named or speak.
  assert.match(ask([row('m/1', 'Tell Tomás I left.', 'Mara')], slang, new Map([['Tomás', 'โทมัส'], ['Mara', 'มาร่า'], ['Tom', 'ทอม'], ['Left', 'เลฟต์']])), /\n\nnames\nTomás\tโทมัส\nMara\tมาร่า$/);
});

test('an answer counts row by row: as many screens as the English, in Thai; slang only when the rows say it', () => {
  const turn = [row('m/1', 'Sit tight. | I will be back.'), row('m/2', 'Go!'), row('m/3', 'Wait here for me, please.'), row('m/4', 'Over there.')];
  const { good, slang } = answer('1\tรอนี่ก่อน | เดี๋ยวมา\n2\tไป! | เร็ว!\n3\tWait here for me\n4\tตรงนั้น\n9\tเกิน\nslang\nSit tight\tstay and wait\tรอนี่ก่อน\nhold tight\twait\tรอแป๊บ\n', turn);
  assert.deepEqual([...good], [['m/1', 'รอนี่ก่อน | เดี๋ยวมา'], ['m/4', 'ตรงนั้น']]);
  assert.deepEqual(slang, [['sit tight', { meaning: 'stay and wait', thai: 'รอนี่ก่อน' }]]);
});

test('an answer that says back who speaks gives the Thai, not that cell', () => {
  const turn = [row('m/1', 'Sit tight. | I will be back.'), row('m/2', 'Go!', 'Mara'), row('m/3', 'Over there.', 'Mara')];
  const { good } = answer('1\t-\tรอนี่ก่อน | เดี๋ยวมา\n2\tMara\tไป!\n3\tตรงนั้น\tตรงโน้น', turn);
  assert.deepEqual([...good], [['m/1', 'รอนี่ก่อน | เดี๋ยวมา'], ['m/2', 'ไป!']]);          // two cells of Thai: nobody knows which, so the row is asked for again
});
