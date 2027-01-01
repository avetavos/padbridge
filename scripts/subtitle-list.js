'use strict';

// Makes the list of the whole game's Thai that the app opens, from the file of subtitles and the Thai that
// subtitle-all.js has made so far: dist/subs-all/subtitles-all.gz. To use it, put it in the app's data folder.
//
//   npm run subs:list -- <translated.csv>
//
// A row that has no new Thai yet goes in with the file's own draft, unless the draft says กู, มึง or ข้า: that is
// another voice than the rest. Such a line goes in without Thai, and the live model does it.

const fs = require('node:fs');
const path = require('node:path');
const { keyOf } = require('../src/subtitle-text');
const { packList } = require('../src/subtitle-list');
const { readCsv } = require('./subtitle-all');

// The words alone: not กู้, สกู๊ตเตอร์ or กูรู, and not เข้า, ข้าง, ข้าม or ข้าว.
const OTHER_VOICE = /(?<!ส)กู(?![่้๊๋]|รู|เกิล)|มึง|(?<!เ)ข้า(?!ง|ม|ว|ศ|ร)|(?<!เ)เอ็ง/;

/** [English, Thai] for each screen: new Thai before drafts, a row of one screen before a part of a longer one, and then what is said most. */
function screens(rows, done) {
  const found = new Map(), made = new Map(rows.filter((row) => done.has(row.id)).map((row) => [keyOf(row.english), done.get(row.id)]));
  for (const row of rows) {
    const fresh = made.get(keyOf(row.english)), from = row.english.split(' | '), to = (fresh ?? row.thai).split(' | ');
    if (from.length !== to.length) continue;
    from.forEach((english, i) => {
      const key = keyOf(english), thai = to[i].trim();
      if (key.length < 2) return;
      if (!found.has(key)) found.set(key, { english, votes: new Map() });
      if (!thai || (!fresh && OTHER_VOICE.test(thai))) return;
      const votes = found.get(key).votes;
      votes.set(thai, (votes.get(thai) ?? 0) + (fresh ? 1e6 : 1) * (from.length === 1 ? 1000 : 1));
    });
  }
  return [...found.values()].map(({ english, votes }) => [english, [...votes].reduce((best, one) => (one[1] > best[1] ? one : best), ['', 0])[0]]);
}

if (require.main === module) {
  const folder = path.join(__dirname, '..', 'dist', 'subs-all'), rows = readCsv(fs.readFileSync(process.argv[2], 'utf8'));
  const done = new Map(fs.readFileSync(path.join(folder, 'done.tsv'), 'utf8').split('\n').filter(Boolean).map((line) => line.split('\t')));
  const pairs = screens(rows, done), packed = packList(pairs);
  fs.writeFileSync(path.join(folder, 'subtitles-all.gz'), packed);
  console.log(`${pairs.length} screens, ${pairs.filter(([, thai]) => thai).length} of them with Thai, ${done.size} rows with new Thai: ${(packed.length / 1e6).toFixed(1)} MB`);
}
module.exports = { screens };
