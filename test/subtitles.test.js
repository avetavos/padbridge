'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BAND, soften, sameLetters, restOf, lettered, createTracker } = require('../src/subtitles-page');
const { keyOf, thaiOnly, createReader, createMacReader, createTranslator, createList } = require('../src/subtitles');
const { packList, openList } = require('../src/subtitle-list');
const { codeOf } = require('../src/subtitle-text');
const { sanitize } = require('../src/config');

const row = (text, y = 70, x = 420, w = 600) => ({ text, x, y, w, h: 36 });

test('only what is as white as a subtitle is left for the reader, as dark letters, however white the stream has them', () => {
  // 400 pixels of letters, in both halves, then one each of background, the soft edge of a letter and something of another colour.
  const band = (letters, ...rest) => new Uint8ClampedArray([...Array(400).fill([letters, letters, letters]), ...rest].flatMap((rgb) => [...rgb, 255]));
  const grey = new Uint8Array(403);
  assert.equal(soften(band(255, [180, 180, 180], [220, 220, 220], [250, 250, 60]), grey).white, 255); // recorded play
  assert.deepEqual([...grey.subarray(398)], [0, 0, 255, 128, 94]);
  assert.equal(soften(band(225, [150, 150, 150], [190, 190, 190], [250, 250, 60]), grey).white, 225); // a stream with greyer letters
  assert.deepEqual([...grey.subarray(398)], [0, 0, 255, 128, 0]);
  assert.equal(soften(band(120, [90, 90, 90], [100, 100, 100], [250, 250, 60]), grey).white, 0);   // a dark scene with no line
});

test('the Mac reader reads the picture of the game with care, and the picture that soften() made quickly; words that are not white are no line', async () => {
  const calls = [], found = [{ text: 'Hold it right there.', x: 0.5, y: 0.6, w: 0.25, h: 0.3 }, { text: '12:40', x: 0.9, y: 0.5, w: 0.05, h: 0.2 }];
  const read = createMacReader({ recognize: async (...given) => { calls.push(given); return found; } }), picture = new Uint8Array(BAND.width * BAND.height * 4);
  assert.deepEqual((await read(picture)).rows, [{ x: 540, y: 54, w: 360, h: 36, text: 'Hold it right there.' }]);     // the clock is off the middle
  assert.deepEqual(calls.pop(), [picture, 1440, 120, false]);
  const soft = new Uint8Array(BAND.width * BAND.height).fill(255, 1);                    // one grey byte a pixel: one dark, the others white
  assert.equal((await read(soft)).rows.length, 1);
  const [wide, ...how] = calls.pop();
  assert.deepEqual([wide.length, [...wide.subarray(0, 8)], how], [picture.length, [0, 0, 0, 255, 255, 255, 255, 255], [1440, 120, true]]);
  assert.deepEqual((await read(new Uint8Array(1000))).rows, []);                         // no picture of the band
  assert.equal(calls.length, 0);
  // In that picture the reader sees a sign of the scene too. Where a line of the game is, soften() left its white letters.
  const grey = new Uint8Array(BAND.width * BAND.height).fill(255), line = row('I will not be long.'), sign = { text: 'MOTEL', x: 660, y: 2, w: 90, h: 22 };
  for (let y = line.y; y < line.y + line.h; y++) for (let x = line.x; x < line.x + line.w; x += 10) grey[y * BAND.width + x] = 0;
  assert.deepEqual(lettered([line, sign], grey), [line]);
});

test('the grey row of a second speaker, under the white row of the first, is left for the reader too', () => {
  const band = (...runs) => new Uint8ClampedArray(runs.flatMap(([n, light]) => Array(n).fill([light, light, light, 255]).flat()));
  const grey = new Uint8Array(400);
  // The upper half: the white row and dark background. The lower half: grey letters, 0.6 of the white, on dark and on bright background.
  assert.deepEqual(soften(band([150, 240], [50, 40], [100, 146], [50, 40], [50, 200]), grey), { white: 240, second: true });
  assert.deepEqual([grey[0], grey[199], grey[200], grey[299], grey[300], grey[399]], [0, 255, 0, 0, 255, 255]);
  // With white letters in the lower half too it is one speaker's line of two rows: grey there is background.
  assert.deepEqual(soften(band([150, 240], [50, 40], [150, 240], [50, 146]), grey), { white: 240, second: false });
  assert.deepEqual([grey[200], grey[399]], [0, 255]);
});

test('a second speaker\'s row is a line of its own, and the first speaker\'s line does not wait for it', () => {
  const lines = createTracker(), first = row('I will not be long.', 22), under = (text) => ({ ...row(text, 68), second: true });
  lines.see([first, under('But, Mlss')], 0);                       // grey letters over a moving background read differently at first
  assert.deepEqual(lines.see([first, under('But, Miss')], 30).ask, [{ id: 1, text: 'I will not be long.' }]);
  assert.deepEqual(lines.see([first, under('But, Miss')], 60).ask, [{ id: 2, text: 'But, Miss' }]);
  lines.heard(1, 'เดี๋ยวเดียว', 'google', 100);
  lines.heard(2, 'แต่คุณครับ', 'google', 120);
  assert.deepEqual(lines.shown(130).map(({ thai, box, second }) => [thai, box.y, second]), [['เดี๋ยวเดียว', 22, false], ['แต่คุณครับ', 68, true]]);
});

test('a line counts when two readings agree letter for letter, and is asked for once', () => {
  const lines = createTracker();
  assert.deepEqual(lines.see([row('Get in the car, we g@tta move')], 0).ask, []);       // fading in: read wrong
  assert.deepEqual(lines.see([row('Get in the car, we gotta move!')], 30).ask, []);
  assert.deepEqual(lines.see([row('Get in the car, we gotta move!')], 60).ask, [{ id: 1, text: 'Get in the car, we gotta move!' }]);
  assert.deepEqual(lines.see([row('Get in the car, we gotta rnove!')], 120).ask, []);   // one blurred picture later on
});

test('a line that is known is on the screen from its first reading, and the line before it goes at once', () => {
  const lines = createTracker(), first = row('Meet me by the old lighthouse at nine.'), next = row('And do not bring the dog this time.', 72, 460, 520);
  let { ask, fresh } = lines.see([first], 0);
  assert.deepEqual([ask, fresh.map((one) => one.text)], [[], ['Meet me by the old lighthouse at nine.']]);
  lines.met(fresh[0], 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', 'memory', 12);
  assert.deepEqual(lines.shown(12), [{ id: 1, thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', box: { x: 420, y: 70, w: 600, h: 36 }, second: false }]);
  for (const now of [33, 66, 1500]) { const told = lines.see([first], now); assert.deepEqual([told.ask, told.peek, told.fresh], [[], [], []]); }      // nobody is asked
  ({ fresh } = lines.see([next], 1533));
  lines.met(fresh[0], 'แล้วไม่ต้องพาหมามา', 'memory', 1545);
  assert.deepEqual(lines.shown(1545).map(({ id, thai }) => [id, thai]), [[2, 'แล้วไม่ต้องพาหมามา']]);      // not both, one over the other
  assert.deepEqual(lines.see([next], 4300).ended.map(({ text, sure, ms, life }) => [text, sure, ms, life]), [['Meet me by the old lighthouse at nine.', 12, 12, 1500]]);
  // A line that is not known goes on as ever: it waits for a second reading, and is asked for.
  assert.deepEqual(lines.see([row('Nobody has written this one down.')], 5000).ask, []);
  assert.deepEqual(lines.see([row('Nobody has written this one down.')], 5033).ask, [{ id: 3, text: 'Nobody has written this one down.' }]);
});

test('a known line is looked up whole, and a row that its first picture missed makes it start again', () => {
  const lines = createTracker(), upper = row('If the gate is shut when we get there,', 20), lower = row('we go round the back.', 70, 470, 500);
  const [half] = lines.see([lower], 0).fresh;
  assert.equal(half.text, 'we go round the back.');
  lines.met(half, 'เราอ้อมไปข้างหลัง', 'memory', 10);                          // the lower row alone is a line of the game too
  const { ask, fresh } = lines.see([upper, lower], 33);
  assert.deepEqual([ask, fresh.map((one) => one.text)], [[], ['If the gate is shut when we get there, we go round the back.']]);
  lines.met(fresh[0], 'ถ้าประตูปิด เราอ้อมไปข้างหลัง', 'memory', 45);
  assert.deepEqual(lines.shown(45).map(({ thai, box }) => [thai, box.y, box.h]), [['ถ้าประตูปิด เราอ้อมไปข้างหลัง', 20, 86]]);
  assert.deepEqual(lines.see([upper, lower], 66).ask, []);
  // The next speaker, later, under the rows that went up: looked up alone.
  const answer = row('Fine, but you are driving.', 72, 460, 520);
  assert.deepEqual(lines.see([{ ...upper, y: 0 }, { ...lower, y: 34 }, answer], 900).fresh.map((one) => one.text), ['Fine, but you are driving.']);
});

test('a few letters, or a row read in part, are not looked up at their first reading', () => {
  const sign = createTracker();
  assert.deepEqual(sign.see([row('POLICE')], 0).fresh, []);                     // a word of a sign that goes by can be a line of the game
  assert.deepEqual(sign.see([row('POLICE')], 33).ask, [{ id: 1, text: 'POLICE' }]);
  const piece = { ...row('we take the long road home.', 20, 700, 520), rest: 0.2 };
  assert.deepEqual(createTracker().see([piece, row('That is what we always did.', 70)], 0).fresh, []);      // the words that are missing belong to the line
});

test('there is nothing to read again while all that is on the screen is known, letter for letter', () => {
  const was = new Uint8Array(400).fill(255), now = was.slice().fill(120, 0, 150);
  assert.equal(sameLetters(now, was), true);                                     // specks of a picture that moves
  assert.equal(sameLetters(now.fill(0, 200, 201), was), false);                  // a word came
  const lines = createTracker(), known = row('Meet me by the old lighthouse at nine.', 20), other = row('Nobody has written this one down.', 72);
  assert.equal(lines.settled(), true);                                           // nothing there
  const { fresh } = lines.see([known], 0);
  assert.equal(lines.settled(), false);
  lines.met(fresh[0], 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', 'near', 10);           // the line that these letters must be
  assert.equal(lines.settled(), false);
  lines.heard(1, 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', 'memory', 50);              // read right
  assert.equal(lines.settled(), true);
  for (const now of [900, 933]) lines.see([known, other], now);
  lines.heard(2, 'ไม่มีใครจดไว้', 'relay', 1500);                                // better Thai can be kept for it under other letters
  assert.equal(lines.settled(), false);
});

test('a quick reading counts when it has words that no line on the screen has', () => {
  const lines = createTracker(), known = row('Meet me by the old lighthouse at nine.', 20), next = row('And do not bring the dog this time.', 72, 460, 520);
  assert.deepEqual(lines.news([known]), ['Meet me by the old lighthouse at nine.']);
  lines.met(lines.see([known], 0).fresh[0], 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', 'memory', 10);
  assert.deepEqual(lines.news([known]), []);                                     // nothing new
  assert.deepEqual(lines.news([known, next]), ['And do not bring the dog this time.']);
  assert.deepEqual(lines.news([known, { ...next, second: true }]), ['And do not bring the dog this time.']);
  assert.deepEqual(lines.news([known, { ...next, x: 640, rest: 0.2 }]), []);     // a piece of a row: the careful reading has to tell
});

test('the reader of Windows is sent the bytes of each picture as they are, and its answers belong to the pictures in order', { timeout: 10000, skip: process.platform === 'win32' && 'a stand-in for PowerShell is found by its name only elsewhere' }, async (t) => {
  // A stand-in for PowerShell: it answers with the first byte of each picture of 1440 by 120 as the words of a row.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-reader-')), before = process.env.PATH, size = BAND.width * BAND.height;
  fs.writeFileSync(path.join(folder, 'powershell.exe'), `#!${process.execPath}
    let got = Buffer.alloc(0);
    console.log('ready');
    process.stdin.on('data', (chunk) => { for (got = Buffer.concat([got, chunk]); got.length >= ${size}; got = got.subarray(${size})) console.log('5.5\t' + [420, 70, 600, 36, 'picture ' + got[0]].join('\u001f')); });
  `, { mode: 0o755 });
  process.env.PATH = `${folder}:${before}`;
  const read = createReader('the script');
  t.after(() => { read.stop(); process.env.PATH = before; fs.rmSync(folder, { recursive: true }); });
  const answers = await Promise.all([7, 8].map((n) => read(new Uint8Array(size).fill(n))));
  assert.deepEqual(answers, [7, 8].map((n) => ({ ms: 5.5, rows: [{ x: 420, y: 70, w: 600, h: 36, text: `picture ${n}` }] })));
});

test('over a restless background the fifth reading has to do, with the text read most often', () => {
  const lines = createTracker();
  const readings = ['Hold tight, okay?', 'Hold tight. okay?', 'Hold tight, okay?', 'Hold tlght, okay?'];
  readings.forEach((text, i) => assert.deepEqual(lines.see([row(text)], i * 30).ask, []));
  assert.deepEqual(lines.see([row('Hold tight, okay7')], 120).ask, [{ id: 1, text: 'Hold tight, okay?' }]);
});

test('a line asked for as it faded in is looked up again as it is read afterwards, and kept Thai stays', () => {
  const lines = createTracker();
  // Five pictures of a line that fades in, each read with another wrong letter: the fifth has to do.
  const blurred = ['Hold it rjght there.', 'Hold it right tnere.', 'Hold lt right there,', 'Hold it riqht there.', 'Hold it right thare.'];
  let told = null;
  blurred.forEach((text, i) => { told = lines.see([row(text)], i * 60); });
  assert.deepEqual(told.ask, [{ id: 1, text: 'Hold it rjght there.' }]);
  assert.deepEqual(told.peek, [{ id: 1, text: 'Hold it right thare.' }]);      // the reading of this picture is not the one asked for
  // Read right afterwards: those words are looked up, once. Words that were lost are not looked up.
  assert.deepEqual(lines.see([row('Hold it right there.')], 300).peek, [{ id: 1, text: 'Hold it right there.' }]);
  assert.deepEqual(lines.see([row('Hold it right there.')], 360).peek, []);
  assert.deepEqual(lines.see([row('Hold it there.')], 420).peek, []);
  lines.heard(1, 'หยุดอยู่ตรงนั้น', 'memory', 430);
  lines.heard(1, 'ถือไว้ตรงนั้น', 'relay', 900);           // the answer for the words as they were first read
  assert.equal(lines.shown(910)[0].thai, 'หยุดอยู่ตรงนั้น');
  assert.deepEqual(lines.see([row('Hold it right there!')], 960).peek, []);   // a line with kept Thai is looked up no more
});

test('rows that come together are one line, and the next speaker under it is another', () => {
  const lines = createTracker();
  const two = [row('Same old story, every single day.', 20), row('Say, that pump still giving you trouble?', 70)];
  lines.see(two, 0);
  assert.deepEqual(lines.see(two, 30).ask, [{ id: 1, text: 'Same old story, every single day. Say, that pump still giving you trouble?' }]);
  // The game moves the old rows up and writes the next speaker under them.
  const three = [row('Same old story, every single day.', 0), row('Say, that pump still giving you trouble?', 35), row('No rush, of course.', 78)];
  lines.see(three, 1000);
  assert.deepEqual(lines.see(three, 1030).ask, [{ id: 2, text: 'No rush, of course.' }]);
});

test('a row missed in the first picture of its line joins it a picture later', () => {
  const lines = createTracker();
  lines.see([row('If the rain keeps up like this,', 20)], 0);
  assert.equal(lines.see([row('If the rain keeps up like this,', 20)], 30).ask.length, 1);
  lines.see([row('If the rain keeps up like this,', 20), row('we will have to turn around,', 70)], 60);
  const { ask } = lines.see([row('If the rain keeps up like this,', 20), row('we will have to turn around,', 70)], 90);
  assert.deepEqual(ask, [{ id: 2, text: 'If the rain keeps up like this, we will have to turn around,' }]);
});

test('signs in the world, too big or too small for a subtitle, are not lines', () => {
  const lines = createTracker();
  for (const now of [0, 30, 60]) assert.deepEqual(lines.see([{ ...row('SEAHAWK'), h: 70 }, { ...row('Find the keys'), h: 14 }], now).ask, []);
});

test('how white the place of the rest of a row is tells a piece of a line from words that are all there', () => {
  const grey = new Uint8Array(BAND.width * BAND.height).fill(255);
  // A row read from 700 to 1100 is 180 off the middle: the rest of a centred row would be from 340 to 700.
  const piece = { x: 700, y: 70, w: 400, h: 30 };
  assert.equal(restOf(piece, grey), 0);
  for (let y = 75; y < 85; y++) grey.fill(0, y * BAND.width + 400, y * BAND.width + 600);      // letters that the reader lost
  assert.ok(Math.abs(restOf(piece, grey) - 200 * 10 / (360 * 30)) < 0.001);
  assert.equal(restOf({ x: 300, y: 10, w: 300, h: 30 }, grey), 0);        // off to the left: the rest would be from 600 to 1140
  assert.equal(restOf({ x: 0, y: 70, w: 1440, h: 30 }, grey), 1);         // nowhere to look: it may be a piece
});

test('words that are all there and not in the middle are not a subtitle: a notice of the console is never asked for', () => {
  const lines = createTracker();
  const notice = { ...row('Someone has started playing remotely.', 85, 540, 440), h: 25, rest: 0 };      // 40 off the middle, on its own plate
  for (let now = 0; now <= 3000; now += 60) assert.deepEqual(lines.see([notice], now).ask, []);
  assert.equal(lines.settled(), true);
});

test('a piece of a row that is there is not a line of its own: the line stays, and its Thai where it was', () => {
  const lines = createTracker();
  const whole = row('When the tide comes in we take the long road home.', 70, 220, 1000);
  for (const now of [0, 30, 60]) lines.see([whole], now);
  lines.heard(1, 'พอน้ำขึ้นเราอ้อมกลับบ้าน', 'relay', 700);
  // Over a bright picture the reader loses words: the end alone, or two pieces with the word between them lost.
  const end = [{ ...row('we take the long road home.', 70, 700, 520), rest: 0.2 }];
  const two = [{ ...row('When the tide', 70, 220, 260), rest: 0.2 }, { ...row('in we take the long road home.', 70, 640, 580), rest: 0.2 }];
  for (let now = 720; now <= 2400; now += 60) {
    assert.deepEqual(lines.see(now % 120 ? end : two, now).ask, []);
    assert.deepEqual(lines.shown(now), [{ id: 1, thai: 'พอน้ำขึ้นเราอ้อมกลับบ้าน', box: { x: 220, y: 70, w: 1000, h: 36 }, second: false }]);
  }
});

test('a piece of no row that is known waits 0.6 s for the whole row, and is a line after that', () => {
  const piece = { ...row('we take the long road home.', 70, 700, 520), rest: 0.2 };
  const never = createTracker();                               // some rows are never read whole
  for (let now = 0; now < 600; now += 60) assert.deepEqual(never.see([piece], now).ask, []);
  assert.deepEqual(never.see([piece], 600).ask, [{ id: 1, text: 'we take the long road home.' }]);

  const lines = createTracker();
  const whole = row('When the tide comes in we take the long road home.', 70, 220, 1000);
  for (const now of [0, 60, 120]) assert.deepEqual(lines.see([piece], now).ask, []);
  assert.deepEqual(lines.see([whole], 180).ask, []);
  assert.deepEqual(lines.see([whole], 240).ask, [{ id: 1, text: 'When the tide comes in we take the long road home.' }]);
  for (let now = 300; now <= 1200; now += 60) assert.deepEqual(lines.see(now % 120 ? [whole] : [piece], now).ask, []);      // the piece is never asked for
});

test('the place of the Thai does not follow every reading: it grows when it must, and moves when the line does', () => {
  const lines = createTracker();
  const upper = 'If the gate is shut when we get there,', lower = 'we go round the back.';
  for (const now of [0, 30, 60]) lines.see([row(upper, 14, 270, 900), row(lower, 71, 470, 500)], now);
  lines.heard(1, 'ถ้าประตูปิด เราอ้อมไปข้างหลัง', 'relay', 700);
  const place = { x: 270, y: 14, w: 900, h: 93 };
  assert.deepEqual(lines.shown(710)[0].box, place);
  // The lower row is lost for half a second, and the upper one is read a little narrower and lower.
  for (let now = 720; now <= 1260; now += 60) {
    assert.deepEqual(lines.see([row(upper, 16, 273, 894)], now).ask, []);
    assert.deepEqual(lines.shown(now)[0].box, place);
  }
  // The lower row is read again: it is the line's row, not a line to ask for. A few pixels wider is still the same place.
  for (let now = 1320; now <= 1500; now += 60) {
    assert.deepEqual(lines.see([row(upper, 13, 267, 906), row(lower, 71, 470, 500)], now).ask, []);
    assert.deepEqual(lines.shown(now), [{ id: 1, thai: 'ถ้าประตูปิด เราอ้อมไปข้างหลัง', box: place, second: false }]);
  }
  // A blurred picture gives a row much wider than it is: the Thai covers that, and stays so.
  lines.see([row(upper, 14, 220, 1000), row(lower, 71, 470, 500)], 1560);
  assert.deepEqual(lines.shown(1570)[0].box, { x: 220, y: 13, w: 1000, h: 94 });      // with the pixel that an earlier reading had above
  lines.see([row(upper, 14, 270, 900), row(lower, 71, 470, 500)], 1620);
  assert.deepEqual(lines.shown(1630)[0].box, { x: 220, y: 13, w: 1000, h: 94 });

  // A line that goes up a row for the next speaker takes its Thai along.
  const one = createTracker();
  for (const now of [0, 30, 60]) one.see([row('Nobody told me about the dog.')], now);
  one.heard(1, 'ไม่มีใครบอกเรื่องหมา', 'relay', 700);
  assert.deepEqual(one.shown(710)[0].box, { x: 420, y: 70, w: 600, h: 36 });
  one.see([row('Nobody told me about the dog.', 13), row('There is always a dog.', 70, 520, 400)], 760);
  assert.deepEqual(one.shown(770)[0].box, { x: 420, y: 13, w: 600, h: 36 });
});

test('a line that the reader lost for a moment goes on when its words are read again: it is not asked for twice', () => {
  const lines = createTracker();
  for (const now of [0, 30, 60]) lines.see([row('Keep the engine running.')], now);
  lines.heard(1, 'ติดเครื่องไว้', 'relay', 700);
  for (let now = 720; now <= 1320; now += 60) lines.see([], now);                 // half a second of pictures with nothing read
  for (let now = 1380; now <= 1620; now += 60) {
    assert.deepEqual(lines.see([row('Keep the engine running.')], now).ask, []);
    assert.deepEqual(lines.shown(now), [{ id: 1, thai: 'ติดเครื่องไว้', box: { x: 420, y: 70, w: 600, h: 36 }, second: false }]);
  }
});

test('the Thai covers the whole line, centred, even when only a part of the row was read', () => {
  const lines = createTracker();
  lines.see([row('You really made this old shop look good now.', 70, 300, 840)], 0);
  lines.see([row('You really made this old shop look good now.', 70, 300, 840)], 30);
  lines.heard(1, 'นายทำร้านเก่านี่ให้ดูดีขึ้นจริงๆ', 'relay', 900);
  lines.see([row('You really made this old shop look g', 70, 300, 640)], 930);                 // the end of the row went unread
  assert.deepEqual(lines.shown(940), [{ id: 1, thai: 'นายทำร้านเก่านี่ให้ดูดีขึ้นจริงๆ', box: { x: 300, y: 70, w: 840, h: 36 }, second: false }]);
});

test('Thai that comes after its line went stays to be read, over the next line until that one has its own', () => {
  const lines = createTracker();
  for (const now of [0, 30, 60, 300, 600]) lines.see([row('Is that box still back there?')], now);
  lines.see([], 1000);                                       // gone after 0.6 s
  for (const now of [1100, 1130, 1200]) lines.see([row('Fine, fine, just call me as soon as you are there, okay?', 70, 220, 1000)], now);
  lines.heard(1, 'กล่องยังอยู่ข้างหลังไหม', 'relay', 1250);
  // The late Thai covers all of the longer line that is there now.
  assert.deepEqual(lines.shown(1300), [{ id: 1, thai: 'กล่องยังอยู่ข้างหลังไหม', box: { x: 220, y: 70, w: 1000, h: 36 }, second: false }]);
  lines.see([row('Fine, fine, just call me as soon as you are there, okay?', 70, 220, 1000)], 2300);
  assert.equal(lines.shown(2300)[0].id, 1);                  // long read, but the next line still waits for its Thai
  lines.heard(2, 'โอเค จับได้แล้วบอกทันทีนะ', 'relay', 2400);
  assert.deepEqual(lines.shown(2410).map(({ id }) => id), [2]);
  const { ended } = lines.see([row('Fine, fine, just call me as soon as you are there, okay?', 70, 220, 1000)], 3700);
  assert.deepEqual(ended, [{ text: 'Is that box still back there?', thai: 'กล่องยังอยู่ข้างหลังไหม', from: 'relay', second: false, sure: 30, swap: 0, ms: 1250, life: 600, there: 1050, letters: 17 }]);
});

test('Thai that was read and went from the screen does not come back over a line that starts later', () => {
  const lines = createTracker();
  for (const now of [0, 30, 60, 300, 600]) lines.see([row('Is that box still back there?')], now);
  lines.heard(1, 'กล่องยังอยู่ข้างหลังไหม', 'relay', 100);
  lines.see([], 1000);
  assert.deepEqual(lines.shown(1500), []);                    // there long enough to read, and its line is gone
  for (const now of [1600, 1630, 1700]) lines.see([row('Fine, fine, just call me as soon as you are there, okay?', 70, 220, 1000)], now);
  assert.deepEqual(lines.shown(1710), []);                    // the new line waits for its own Thai, with nothing over it
});

test('a line read by mistake for a moment, or Thai that comes far too late, is not shown', () => {
  const lines = createTracker();
  lines.see([row('. you')], 0);
  lines.see([row('. you')], 30);
  lines.see([], 400);
  lines.heard(1, '...นาย', 'relay', 900);
  assert.deepEqual(lines.shown(950), []);
  for (const now of [2000, 2030, 2500]) lines.see([row('Tell me where you are now.')], now);
  lines.see([], 3000);
  lines.heard(2, 'ถึงไหนแล้วบอกด้วย', 'relay', 4600);         // 2.1 s after the line went
  assert.deepEqual(lines.shown(4650), []);
});

test('a line is gone when other words are in its place, and its Thai covers their rows from the first picture', () => {
  const lines = createTracker();
  for (const now of [0, 30, 60, 300, 600]) lines.see([row('Hold up, Marty.')], now);
  lines.heard(1, 'เดี๋ยวก่อน Marty', 'relay', 650);
  const next = [row('Same old story, every single day.', 28, 320, 800), row('Say, is that pump still giving you trouble?', 70, 220, 1000)];
  lines.see(next, 730);
  // Seen once, it can be a blurred picture of the same line: the Thai stays, over all of the row that is in its place.
  assert.deepEqual(lines.shown(740), [{ id: 1, thai: 'เดี๋ยวก่อน Marty', box: { x: 220, y: 70, w: 1000, h: 36 }, second: false }]);
  lines.see(next, 760);
  assert.deepEqual(lines.shown(770), [{ id: 1, thai: 'เดี๋ยวก่อน Marty', box: { x: 220, y: 28, w: 1000, h: 78 }, second: false }]);
  assert.equal(lines.see(next, 3400).ended[0].life, 600);     // gone when the other words came, not 300 ms later
});

test('two rows that came together are asked for once, when both are read for certain', () => {
  const lines = createTracker(), top = row('Same old story, every single day. Say, is that pump', 30), low = (text) => row(text, 72);
  lines.see([top, low('still giving you troub1e?')], 0);
  assert.deepEqual(lines.see([top, low('still giving you trouble?')], 30).ask, []);        // the top row is sure, the one under it is not yet
  assert.deepEqual(lines.see([top, low('still giving you trouble?')], 60).ask.map((one) => one.text), ['Same old story, every single day. Say, is that pump still giving you trouble?']);
});

test('a line tells how long all of its Thai was on the screen, and how many letters that was', () => {
  const lines = createTracker();
  for (const at of [0, 30, 300, 600, 900]) lines.see([row('Forget Marty. We do not need to do this.')], at);
  lines.heard(1, 'ช่างแม่ง Marty ไม่ต้องทำ', 'relay', 700);
  for (const at of [710, 900, 1200, 1500]) lines.shown(at);              // drawn in these pictures: the last while it stays to be read
  lines.see([], 1300);
  assert.deepEqual(lines.shown(1800), []);                               // long enough to read: it went
  assert.deepEqual(lines.see([], 3600).ended.map(({ there, letters }) => [there, letters]), [[800, 18]]);   // marks over the letters are not counted
});

test('Google\'s Thai is there first, and the model\'s takes its place only while the line is on the screen', () => {
  const lines = createTracker();
  lines.see([row('Forget Marty. We do not need to do this.')], 0);
  lines.see([row('Forget Marty. We do not need to do this.')], 30);
  lines.heard(1, 'ลืมมาร์ตี้ เราไม่จำเป็นต้องทำเช่นนี้', 'google', 180);
  assert.deepEqual(lines.shown(710).map(({ thai }) => thai), ['ลืมมาร์ตี้ เราไม่จำเป็นต้องทำเช่นนี้']);
  lines.see([row('Forget Marty. We do not need to do this.')], 1100);
  lines.heard(1, 'ช่างแม่ง Marty เราไม่ต้องทำแบบนี้', 'relay', 1150);
  assert.deepEqual(lines.shown(1160).map(({ thai }) => thai), ['ช่างแม่ง Marty เราไม่ต้องทำแบบนี้']);
  assert.deepEqual(lines.see([], 4200).ended.map(({ from, ms, swap }) => [from, ms, swap]), [['relay', 180, 1150]]);

  for (const now of [5000, 5030, 5300, 5500]) lines.see([row('Is that box still back there?')], now);
  lines.heard(2, 'กล่องนั้นยังอยู่ที่นั่นไหม', 'google', 5180);
  lines.see([], 5900);                                       // the line went before the model answered
  lines.heard(2, 'กล่องยังอยู่ข้างหลังไหม', 'relay', 6000);
  assert.deepEqual(lines.shown(6010).map(({ thai }) => thai), ['กล่องนั้นยังอยู่ที่นั่นไหม']);
});

test('a line is the same line however it was read, and an answer must be Thai', () => {
  assert.equal(keyOf("I don't have a chance, do l?"), keyOf('I don’t have a chance, do I?'));
  assert.equal(thaiOnly('กลับกันเถอะ แล้วอย่าไปยุ่งเรื่องนี้', "Let's just head back and stay out of this."), true);
  assert.equal(thaiOnly('Marty Kane', 'A Marty Kane.'), true);                           // a name alone
  assert.equal(thaiOnly('ແລ້ວຮີບໄປເລີຍນະ ເພື່ອນ', 'And hurry up, man, the cops are close.'), false);     // Lao
  assert.equal(thaiOnly('那是县住房办公室的事。', "That's a matter for the county housing office."), false);
  assert.equal(thaiOnly('But getting yourself back on your feet, แต่การกลับมายืนได้อีกครั้ง', 'But getting yourself back on your feet,'), false);
  assert.equal(thaiOnly('', 'Copy that.'), false);
  // The model went on talking after the Thai: words the line does not have, or a picture.
  assert.equal(thaiOnly('วันนี้วันของแกเลยนะพวก You failed. Please try again!', 'Hey man, today is your day.'), false);
  assert.equal(thaiOnly('รีบไปกันเถอะ 👿', 'Come on, we have to go now.'), false);
  assert.equal(thaiOnly('Marty ไปกันได้แล้ว', 'M arty, it is time to go now.'), true);                 // a name the reader broke in two
  assert.equal(thaiOnly('Iris โทรมาเรื่อง FBI', 'lris called about the FBI again.'), true);          // a name read with the wrong letter
  assert.equal(thaiOnly('พวกนั้นเป็น FBI รึไง เอาลง MV เลย', 'Are they the feds? Put it in my music video.'), true);      // short forms that Thai has too
  assert.equal(thaiOnly('ไปกันเถอะ HURRY UP', 'Come on, we have to go now.'), false);
  // An answer that ends in a letter of a script nobody asked for, or in signs that are no writing.
  assert.equal(thaiOnly('รู้ไหมว่ามาทำไม\u0AC7\u0AA3', 'Do you know why you came here today?'), false);      // Gujarati
  assert.equal(thaiOnly('พอดังขึ้นมาหน่อย\u2640\u2640', 'As soon as you get a little famous'), false);
  assert.equal(thaiOnly('ตะโกนใส่แก\u{8E641}', 'They all start yelling at you'), false);                  // a letter that does not exist
  assert.equal(thaiOnly('กาแฟ 2 แก้ว… 50% “ด่วน” — นะ!', 'Two coffees, half price, and quick!'), true);
  assert.equal(thaiOnly('René มาแล้ว', 'René is here now, boss.'), true);
});

test('Thai comes from what was translated before, or from the relay with Google asked at once, and only the relay is kept', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-subs-')), 'subtitles.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  let relayUp = true;
  const fetch = async (address, how) => {
    if (address.includes('/memory')) return { ok: false, status: 400 };     // the trial's server has no list of lines
    asked.push(address.startsWith('http://relay') ? `relay ${how.body}` : 'google');
    // The relay writes the Thai as the model says it, in pieces that need not end where a row ends.
    const rows = Buffer.from('~ช่าง\n~ช่างแม่ง\n=ช่างแม่ง Marty\n');
    // Google has answered before the model's first word.
    const slowly = async function* () { await new Promise((done) => setImmediate(done)); yield* [rows.subarray(0, 5), rows.subarray(5, 30), rows.subarray(30)]; };
    if (address.startsWith('http://relay')) return relayUp ? { ok: true, body: slowly() } : { ok: false, status: 502 };
    return { ok: true, json: async () => [[['ลืมมาร์ตี้', 'Forget Marty.']]] };
  };
  const translate = createTranslator({ file, relay: 'http://relay', fetch });
  const drafts = [];
  assert.deepEqual(await translate('Forget Marty.', (thai) => drafts.push(thai)), { thai: 'ช่างแม่ง Marty', from: 'relay' });
  // The model's Thai is given whole, not piece by piece. Google's line waited for it, and is not told at all.
  assert.deepEqual(drafts, []);
  assert.deepEqual(await translate('forget marty'), { thai: 'ช่างแม่ง Marty', from: 'memory' });
  assert.deepEqual(translate.known('FORGET, MARTY'), { thai: 'ช่างแม่ง Marty', from: 'memory' });     // kept Thai alone: nobody is asked
  assert.equal(translate.known('Never said before.'), null);
  relayUp = false;
  assert.deepEqual(await translate('Forget Marty, we are done here.'), { thai: 'ลืมมาร์ตี้', from: 'google' });
  assert.deepEqual(asked, ['google', 'relay Forget Marty.', 'google', 'relay Forget Marty, we are done here.']);
  t.mock.timers.tick(3000);
  let kept = null;
  for (const end = Date.now() + 5000; !kept && Date.now() < end;) {   // the disk takes its own time, however fast the loop turns
    await new Promise((done) => setImmediate(done));
    try { kept = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not yet */ }
  }
  // Kept under a short code of the line, not its words.
  assert.deepEqual(kept, { rules: '', upTo: 0, lines: { [codeOf('Forget Marty.')]: 'ช่างแม่ง Marty' } });
  // What was kept is there for the next time the app starts, with no relay at all.
  assert.deepEqual(await createTranslator({ file, relay: null, fetch })('Forget Marty.'), { thai: 'ช่างแม่ง Marty', from: 'memory' });
  // With nothing to ask, a line stays English: also one that is a word of JavaScript's own.
  assert.equal(await createTranslator({ file, relay: null, fetch: async () => { throw new Error('offline'); } })('constructor'), null);
});

test('Google\'s Thai waits for the model\'s first words, and goes on the screen only when they are late', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-subs-')), 'subtitles.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let say = null, started = false;
  const slow = async function* () { if (started) yield Buffer.from('~ช่าง\n'); await new Promise((done) => { say = done; }); yield Buffer.from('=ช่างแม่ง Marty\n'); };
  const fetch = async (address) => (address.includes('/memory') ? { ok: false, status: 400 } : address.startsWith('http://relay') ? { ok: true, body: slow() } : { ok: true, json: async () => [[['ลืมมาร์ตี้', 'Forget Marty.']]] });
  const turns = async () => { for (let turn = 0; turn < 5; turn++) await new Promise((done) => setImmediate(done)); };
  const drafts = [], translate = createTranslator({ file, relay: 'http://relay', fetch }), answer = translate('Forget Marty.', (thai) => drafts.push(thai));
  await turns();
  assert.deepEqual(drafts, []);                               // Google has answered, and the model may still be in time
  t.mock.timers.tick(900);
  await turns();
  assert.deepEqual(drafts, ['ลืมมาร์ตี้']);
  say();
  assert.deepEqual(await answer, { thai: 'ช่างแม่ง Marty', from: 'relay' });
  // A model that has said its first word is in time: Google's line stays away, and the whole Thai comes at once.
  started = true;
  const second = translate('Leave Marty be.', (thai) => drafts.push(thai));
  await turns();
  t.mock.timers.tick(900);
  await turns();
  assert.deepEqual(drafts, ['ลืมมาร์ตี้']);
  say();
  assert.deepEqual(await second, { thai: 'ช่างแม่ง Marty', from: 'relay' });
});

test('a line of the whole-game list is never asked for, also when it was read with a wrong letter', async () => {
  const list = openList(require('node:zlib').gunzipSync(packList([['Meet me by the old lighthouse at nine.', 'เจอกันที่ประภาคารเก่าตอนเก้าโมง']])));
  const fetch = async (address) => { if (!address.includes('/memory')) assert.fail('nobody is to be asked'); return { ok: false }; };
  const translate = createTranslator({ file: path.join(os.tmpdir(), 'padbridge-none', 'none.json'), relay: 'http://relay', fetch, list: () => list });
  assert.deepEqual(await translate('Meet me by the old lighthouse at nine.'), { thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', from: 'memory' });
  assert.deepEqual(await translate('Mcet me by thc old lighthouse at nine.'), { thai: 'เจอกันที่ประภาคารเก่าตอนเก้าโมง', from: 'near' });
  assert.equal(translate.known('Never said before.'), null);
  // On the screen: Thai found by a wrong reading gives way to the line read right, and to nothing else.
  const lines = createTracker();
  for (const now of [0, 30]) lines.see([row('Mcet me by thc old pier.')], now);
  lines.heard(1, 'เจอกันที่ท่าเรือ', 'near', 40); lines.heard(1, 'มาเจอฉัน', 'relay', 700);
  assert.equal(lines.shown(710)[0].thai, 'เจอกันที่ท่าเรือ');
  lines.heard(1, 'เจอกันที่ท่าเก่า', 'memory', 720);
  assert.equal(lines.shown(730)[0].thai, 'เจอกันที่ท่าเก่า');
});

test('the list of the whole game comes from the server when the app opens, and again only when there is a newer one', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-subs-')), 'subtitles-all.gz');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  const line = 'Meet me by the old lighthouse at nine.', made = (thai) => packList([[line, thai]]);
  let there = { tag: '"one"', body: made('เจอกันเก้าโมง') }, list = null;
  const knows = () => list()?.find(line).thai, kept = () => { try { return fs.readFileSync(`${file}.tag`, 'utf8'); } catch { return null; } };
  // One start of the app: what the server was asked with, and what the list knew by then; what the log says; what the list knows in the end.
  const start = async (relay = 'http://server/') => {
    const asked = [], said = [];
    const fetch = async (address, { headers }) => {
      asked.push([address, headers['if-none-match'], knows()]);
      if (!there) throw new Error('offline');
      return headers['if-none-match'] === there.tag ? new Response(null, { status: 304 }) : new Response(there.body, { headers: { etag: there.tag } });
    };
    list = createList({ file, relay, fetch, log: (text) => said.push(text.replace(/ in [\d.]+ s/, '')) });
    assert.equal(list(), null);
    // The tag is written last.
    const over = () => (relay ? asked.length && (kept() === there?.tag || /not fetched/.test(said.at(-1))) : said.length);
    for (let turn = 0; turn < 1000 && !over(); turn++) await new Promise((done) => setTimeout(done, 5));
    await new Promise((done) => setTimeout(done, 20));
    return { asked, said, knows: knows() };
  };
  const address = 'http://server/subtitles-all.gz';
  assert.deepEqual(await start(), { asked: [[address, undefined, undefined]], said: ['list of 1 lines, fetched'], knows: 'เจอกันเก้าโมง' });
  // The next start has it before anyone is asked, also with no server, and a server that has the same one sends nothing.
  there = null;
  assert.deepEqual(await start(), { asked: [[address, '"one"', 'เจอกันเก้าโมง']], said: ['list of 1 lines', 'list not fetched: offline'], knows: 'เจอกันเก้าโมง' });
  there = { tag: '"one"', body: 'not sent' };
  assert.deepEqual(await start(), { asked: [[address, '"one"', 'เจอกันเก้าโมง']], said: ['list of 1 lines'], knows: 'เจอกันเก้าโมง' });
  // A file that came broken takes nobody's place, here and at the next start.
  there = { tag: '"two"', body: made('เจอกันที่ประภาคาร').subarray(0, 60) };
  const broken = await start();
  assert.match(broken.said[1], /^list not fetched: /);
  assert.equal(broken.knows, 'เจอกันเก้าโมง');
  there = { tag: '"two"', body: made('เจอกันที่ประภาคาร') };
  assert.deepEqual(await start(), { asked: [[address, '"one"', 'เจอกันเก้าโมง']], said: ['list of 1 lines', 'list of 1 lines, fetched'], knows: 'เจอกันที่ประภาคาร' });
  assert.deepEqual(await start(null), { asked: [], said: ['list of 1 lines'], knows: 'เจอกันที่ประภาคาร' });
  // Cut off while it was written: what is left does not open, so all of it is asked for.
  fs.truncateSync(file, 60);
  there.tag = '"three"';
  const cut = await start();
  assert.match(cut.said[0], /^list not opened: /);
  assert.deepEqual([cut.asked, cut.knows], [[[address, undefined, undefined]], 'เจอกันที่ประภาคาร']);
});

test('lines other players got translated are read from the server at the start, and are not asked again', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-subs-')), 'subtitles.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  let pages = [];
  const fetch = async (address, how) => {
    asked.push(`${how.method || 'GET'} ${address}`);
    if (address.includes('/memory')) return { ok: true, json: async () => pages.shift() };
    if (address.startsWith('https://relay')) return { ok: true, body: (async function* () { yield Buffer.from('=ไปกันเถอะ\n'); })() };
    return { ok: true, json: async () => [[['ไป', 'Go.']]] };
  };
  const turns = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done)); };
  const written = async (name) => {
    t.mock.timers.tick(3000);
    for (const end = Date.now() + 5000; Date.now() < end;) {  // the disk takes its own time, however fast the loop turns
      await new Promise((done) => setImmediate(done));
      try { const kept = JSON.parse(fs.readFileSync(file, 'utf8')); if (kept.rules === name) return kept; } catch { /* not yet */ }
    }
    return null;
  };
  // The list comes in pages, each from where the one before ended.
  pages = [{ rules: 'r1', upTo: 2, more: true, lines: [[codeOf('Forget Marty.'), 'ช่างแม่ง Marty']] }, { rules: 'r1', upTo: 3, more: false, lines: [[codeOf('Copy that.'), 'รับทราบ']] }];
  let translate = createTranslator({ file, relay: 'https://relay/', fetch });
  await turns();
  assert.deepEqual(asked, ['GET https://relay/memory?rules=&after=0', 'GET https://relay/memory?rules=r1&after=2']);
  assert.deepEqual(await translate('forget marty'), { thai: 'ช่างแม่ง Marty', from: 'memory' });
  assert.deepEqual(await translate('Copy that.'), { thai: 'รับทราบ', from: 'memory' });
  assert.equal(asked.length, 2);                               // neither line was asked
  assert.deepEqual(await written('r1'), { rules: 'r1', upTo: 3, lines: { [codeOf('Forget Marty.')]: 'ช่างแม่ง Marty', [codeOf('Copy that.')]: 'รับทราบ' } });
  // The next start asks only for what is new. When the server's rules have changed, its Thai takes the place of all that was kept.
  asked.length = 0;
  pages = [{ rules: 'r2', upTo: 1, more: false, lines: [[codeOf('Copy that.'), 'ทราบ']] }];
  translate = createTranslator({ file, relay: 'https://relay/', fetch });
  await turns();
  assert.deepEqual(asked, ['GET https://relay/memory?rules=r1&after=3']);
  assert.deepEqual(await translate('Copy that.'), { thai: 'ทราบ', from: 'memory' });
  assert.deepEqual(await translate('Forget Marty.'), { thai: 'ไปกันเถอะ', from: 'relay' });
  assert.deepEqual(await written('r2'), { rules: 'r2', upTo: 1, lines: { [codeOf('Copy that.')]: 'ทราบ', [codeOf('Forget Marty.')]: 'ไปกันเถอะ' } });
});

test('Thai subtitles are off until the player turns them on', () => {
  assert.equal(sanitize().profiles.gta6.mouse.thaiSubs, false);
  for (const thaiSubs of [true, false, 1, 'true', null]) {
    assert.equal(sanitize({ profiles: { gta6: { rev: 3, mouse: { thaiSubs } } } }).profiles.gta6.mouse.thaiSubs, thaiSubs === true);
  }
});
