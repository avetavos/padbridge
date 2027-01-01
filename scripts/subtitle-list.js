'use strict';

// Makes the list of the whole game's Thai that the app opens, from the file of subtitles and the Thai that
// subtitle-all.js has made so far. It goes up with the server, and every app takes it at its next start.
//
//   npm run subs:list -- <translated.csv>
//   cd server && npx wrangler@4 deploy
//
// A line that has no new Thai yet goes in with the Thai of the shared store, or else with the file's own draft, unless
// the draft says กู, มึง or ข้า: that is another voice than the rest. Such a line goes in without Thai, and the live
// model does it.

const fs = require('node:fs');
const path = require('node:path');
const { codeOf, keyOf } = require('../src/subtitle-text');
const { packList } = require('../src/subtitle-list');
const { SERVER } = require('../src/subtitles');
const { readCsv } = require('./subtitle-all');

// The words alone: not กู้, สกู๊ตเตอร์ or กูรู, and not เข้า, ข้าง, ข้าม or ข้าว.
const OTHER_VOICE = /(?<!ส)กู(?![่้๊๋]|รู|เกิล)|มึง|(?<!เ)ข้า(?!ง|ม|ว|ศ|ร)|(?<!เ)เอ็ง/;

/** [English, Thai] for each screen: new Thai before drafts, a row of one screen before a part of a longer one, and then what is said most. `stored` is the Thai of the shared store, by code. */
function screens(rows, done, stored = new Map()) {
  const found = new Map(), made = new Map(rows.filter((row) => done.has(row.id)).map((row) => [keyOf(row.english), done.get(row.id)]));
  for (const row of rows) {
    const fresh = made.get(keyOf(row.english)), from = row.english.split(' | '), to = (fresh ?? row.thai).split(' | ');
    if (from.length !== to.length) continue;
    from.forEach((english, i) => {
      const key = keyOf(english), kept = !fresh && stored.get(codeOf(english)), thai = kept || to[i].trim();
      if (key.length < 2) return;
      if (!found.has(key)) found.set(key, { english, votes: new Map() });
      if (!/[\p{L}\p{N}]/u.test(thai) || (!fresh && !kept && OTHER_VOICE.test(thai))) return;        // a dash alone is no Thai
      const votes = found.get(key).votes;
      votes.set(thai, (votes.get(thai) ?? 0) + (fresh ? 1e6 : 1) * (from.length === 1 ? 1000 : 1));
    });
  }
  return [...found.values()].map(({ english, votes }) => [english, [...votes].reduce((best, one) => (one[1] > best[1] ? one : best), ['', 0])[0]]);
}

/** The Thai of the shared store, by the codes of its lines, asked for as the app does. */
async function inStore() {
  const codes = new Map();
  for (let rules = '', after = 0, more = true; more;) {
    const got = await (await fetch(`${SERVER}/memory?rules=${encodeURIComponent(rules)}&after=${after}`)).json();
    for (const [code, thai] of got.lines) codes.set(code, thai);
    more = got.more && got.lines.length > 0;
    rules = got.rules;
    after = got.upTo;
  }
  return codes;
}

async function main() {
  const folder = path.join(__dirname, '..', 'dist', 'subs-all'), rows = readCsv(fs.readFileSync(process.argv[2], 'utf8'));
  const done = new Map(fs.readFileSync(path.join(folder, 'done.tsv'), 'utf8').split('\n').filter(Boolean).map((line) => line.split('\t')));
  const stored = await inStore(), pairs = screens(rows, done, stored), packed = packList(pairs);
  fs.writeFileSync(path.join(__dirname, '../server/public/subtitles-all.gz'), packed);
  console.log(`${pairs.length} screens, ${pairs.filter(([, thai]) => thai).length} of them with Thai, ${done.size} rows with new Thai, ${stored.size} lines in the shared store: ${(packed.length / 1e6).toFixed(1)} MB`);
}
if (require.main === module) main();
module.exports = { screens };
