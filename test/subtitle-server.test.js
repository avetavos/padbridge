'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { codeOf, rules, second } = require('../src/subtitle-text');
const { fill } = require('../scripts/subtitle-look');

// The database as the server uses it, over a real one made from the server's own table: the questions are run as written.
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../server/schema.sql'), 'utf8'));
  const prepare = (sql) => ({
    bind: (...given) => ({
      first: async () => { const row = db.prepare(sql).get(...given); return row ? { ...row } : null; },
      all: async () => ({ results: db.prepare(sql).all(...given).map((row) => ({ ...row })) }),
      run: async () => { db.prepare(sql).run(...given); },
    }),
  });
  return { prepare, batch: async (list) => { for (const one of list) await one.run(); }, rows: () => db.prepare('SELECT n, code, thai, rules, english, better FROM lines ORDER BY n').all().map((row) => ({ ...row })) };
}

// The model's answer as OpenRouter sends it: pieces of Thai in rows, cut where the network cuts them.
const answer = (...pieces) => new Response(new ReadableStream({
  start(to) {
    const rows = pieces.map((piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    const bytes = new TextEncoder().encode(`${rows.join('')}data: [DONE]\n\n`), cut = new TextEncoder().encode(rows[0]).length + 10;
    to.enqueue(bytes.subarray(0, cut)); to.enqueue(bytes.subarray(cut)); to.close();
  },
}));

test('the central server asks the model once for a line, keeps its Thai under a code, and gives the kept lines to every app', async (t) => {
  const server = (await import('../server/subtitles.mjs')).default;
  const DB = database(), asked = [], later = [], ctx = { waitUntil: (work) => later.push(work) };
  let model = () => answer('ไป', 'กัน', 'เถอะ'), room = true;
  t.mock.method(globalThis, 'fetch', async (address, how) => { asked.push({ address, key: how.headers.authorization, ...JSON.parse(how.body) }); return model(); });
  const env = { DB, SUB_KEY: 'the-key', GAME: 'a made-up state', LIMIT: { limit: async () => ({ success: room }) } };
  const ask = async (line) => { const res = await server.fetch(new Request('https://server/', { method: 'POST', body: line }), env, ctx); const said = await res.text(); await Promise.all(later.splice(0)); return [res.status, said]; };
  const name = 'kept-2';

  // A new line: the model's Thai as it comes, then all of it. The model gets the rules, the line alone, and the key.
  assert.deepEqual(await ask("Let's go, Jason."), [200, '~ไป\n~ไปกันเถอะ\n=ไปกันเถอะ\n']);
  assert.deepEqual(asked.map((one) => [one.address, one.key, one.model, one.stream, one.messages.map((said) => said.content)]),
    [['https://openrouter.ai/api/v1/chat/completions', 'Bearer the-key', 'openai/gpt-6-luna', true, [rules('a made-up state'), "<line>Let's go, Jason.</line>"]]]);
  // Through the quick channel of the model's maker first, and its ordinary one when that is down.
  assert.deepEqual(asked[0].provider, { order: ['openai/fast', 'openai'] });
  // Kept under the code of the line, with its English for the second look. The same line read another way is not asked again.
  assert.deepEqual(DB.rows(), [{ n: 1, code: codeOf("Let's go, Jason."), thai: 'ไปกันเถอะ', rules: name, english: "Let's go, Jason.", better: 0 }]);
  assert.deepEqual(await ask('Let’s go, Jason'), [200, '=ไปกันเถอะ\n']);
  assert.equal(asked.length, 1);
  // New rules keep the kept lines: the line is not paid for again, and no app has to start its list anew.
  env.GAME = 'another made-up state';
  assert.deepEqual(await ask("Let's go, Jason."), [200, '=ไปกันเถอะ\n']);
  assert.equal(asked.length, 1);
  env.GAME = 'a made-up state';

  // A player who asks too many new lines waits. Kept lines cost nothing, and are still given.
  room = false;
  assert.deepEqual(await ask('Get in the truck.'), [429, '']);
  assert.deepEqual(await ask("Let's go, Jason."), [200, '=ไปกันเถอะ\n']);
  room = true;

  // An answer that is not Thai is passed on without its last row, and is not kept. Nor is one the model refuses.
  model = () => answer('那是县住房办公室的事。');
  assert.deepEqual(await ask("That's a matter for the county housing office."), [200, '']);
  model = () => new Response('no credit', { status: 402 });
  assert.deepEqual(await ask('Get in the truck.'), [502, '']);
  assert.equal(DB.rows().length, 1);

  // The list for an app that starts: all lines for one with other rules, only the new ones for one that has read so far.
  const list = async (query) => (await server.fetch(new Request(`https://server/memory${query}`), env, ctx)).json();
  assert.deepEqual(await list('?rules=&after=0'), { rules: name, upTo: 1, more: false, lines: [[codeOf("Let's go, Jason."), 'ไปกันเถอะ']] });
  assert.deepEqual(await list(`?rules=other&after=1`), { rules: name, upTo: 1, more: false, lines: [[codeOf("Let's go, Jason."), 'ไปกันเถอะ']] });
  assert.deepEqual(await list(`?rules=${name}&after=1`), { rules: name, upTo: 1, more: false, lines: [] });

  // Not a line: nothing is asked.
  for (const [how, status] of [[{ method: 'POST', body: '?!' }, 400], [{ method: 'POST', body: 'x'.repeat(3000), headers: { 'content-length': '3000' } }, 413], [{}, 404]]) {
    assert.equal((await server.fetch(new Request('https://server/', how), env, ctx)).status, status);
  }
  assert.equal(asked.length, 3);                               // the first line, the answer in Chinese, the refusal
});

test('the second look reads the lines of a scene together once the scene is over, and writes better Thai over the quick Thai', async (t) => {
  const server = (await import('../server/subtitles.mjs')).default;
  const DB = database(), asked = [], later = [], ctx = { waitUntil: (work) => later.push(work) };
  t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
  const quick = { 'Is Maria here?': 'Maria อยู่ไหม', "Maria's fine.": 'Maria สบายดี', 'Get in the truck.': 'ขึ้นรถกระบะ', 'And hurry.': 'แล้วก็รีบ', 'Now run.': 'วิ่ง' };
  let better = () => Response.json({ choices: [{ message: { content: '{"lines":[[2,"เรียก Maria ก็ได้"],[3,"那是"],[9,"ไม่มีบรรทัดนี้"],"not a row"]}' } }] });
  t.mock.method(globalThis, 'fetch', async (address, how) => {
    const body = JSON.parse(how.body);
    asked.push({ model: body.model, key: how.headers.authorization, said: body.messages.map((one) => one.content) });
    return body.stream ? answer(quick[body.messages[1].content.replace(/<\/?line>/g, '')]) : better();
  });
  const env = { DB, SUB_KEY: 'the-key', GAME: 'a made-up state' };
  const ask = async (line) => { await (await server.fetch(new Request('https://server/', { method: 'POST', body: line }), env, ctx)).text(); await Promise.all(later.splice(0)); t.mock.timers.tick(1500); };
  const list = async (after) => (await (await server.fetch(new Request(`https://server/memory?rules=kept-2&after=${after}`), env, ctx)).json()).lines;
  const seconds = () => asked.filter((one) => one.model === 'anthropic/claude-sonnet-5.6');
  for (const line of ['Is Maria here?', "Maria's fine.", 'Get in the truck.']) await ask(line);
  // A line the owner wrote by hand, as docs/design.md says to: it has no English, and the second look never takes it.
  await DB.prepare('INSERT OR REPLACE INTO lines (code, thai, rules) VALUES (?, ?, ?)').bind('by-hand', 'เขียนเอง', 'kept-2').run();

  // The scene may still go on: nothing is asked.
  t.mock.timers.tick(60000);
  assert.equal(await server.scheduled({}, env), 0);
  assert.equal(seconds().length, 0);

  // The second look has a key of its own, so it cannot use up what the players' lines need. Without it the lines wait.
  t.mock.timers.tick(120000);
  assert.equal(await server.scheduled({}, env), 0);
  assert.equal(seconds().length, 0);
  env.LOOK_KEY = 'the-second-key';

  // Two minutes after its last line the scene goes to the stronger model, in the order it was said, with the quick Thai.
  assert.equal(await server.scheduled({}, env), 1);
  assert.deepEqual([...new Set(asked.map((one) => `${one.model} ${one.key}`))], ['openai/gpt-6-luna Bearer the-key', 'anthropic/claude-sonnet-5.6 Bearer the-second-key']);
  assert.deepEqual(seconds().map((one) => one.said), [[second('a made-up state'), "1\tIs Maria here?\tMaria อยู่ไหม\n2\tMaria's fine.\tMaria สบายดี\n3\tGet in the truck.\tขึ้นรถกระบะ"]]);
  // The changed line is written anew: a new n, so an app that had read to 3 takes it. An answer that is not Thai changes nothing.
  assert.deepEqual(DB.rows().map((row) => [row.n, row.english, row.thai, row.better]), [[1, 'Is Maria here?', 'Maria อยู่ไหม', 1], [3, 'Get in the truck.', 'ขึ้นรถกระบะ', 1], [4, '', 'เขียนเอง', 0], [5, "Maria's fine.", 'เรียก Maria ก็ได้', 1]]);
  assert.deepEqual(await list(4), [[codeOf("Maria's fine."), 'เรียก Maria ก็ได้']]);
  // An app that asks for the line gets the better Thai, and the quick model is not asked again.
  assert.equal(await (await server.fetch(new Request('https://server/', { method: 'POST', body: "Maria's fine." }), env, ctx)).text(), '=เรียก Maria ก็ได้\n');

  // Every line is looked at once: with nothing new, nothing is asked.
  t.mock.timers.tick(600000);
  assert.equal(await server.scheduled({}, env), 0);
  assert.equal(seconds().length, 1);

  // A later line goes with the lines before it to read, in the order they were said and with the Thai they have now.
  await ask('And hurry.');
  t.mock.timers.tick(130000);
  better = () => new Response('no credit', { status: 402 });
  assert.equal(await server.scheduled({}, env), 0);
  assert.equal(seconds()[1].said[1], "-\tIs Maria here?\tMaria อยู่ไหม\n-\tMaria's fine.\tเรียก Maria ก็ได้\n-\tGet in the truck.\tขึ้นรถกระบะ\n1\tAnd hurry.\tแล้วก็รีบ");
  // The model could not be reached: the line waits and goes again. An answer that cannot be read ends the wait and changes nothing.
  assert.equal(DB.rows().at(-1).better, 0);
  better = () => Response.json({ choices: [{ message: { content: 'Sorry, I cannot.' } }] });
  assert.equal(await server.scheduled({}, env), 0);
  assert.equal(seconds().length, 3);
  assert.deepEqual([DB.rows().at(-1).thai, DB.rows().at(-1).better], ['แล้วก็รีบ', 1]);

  // The owner's computer can be the reader, with no key at the server. It gets the rules and the scene. No answer: the line waits.
  delete env.LOOK_KEY;
  await ask('Now run.');
  t.mock.timers.tick(130000);
  const read = [];
  assert.equal(await server.look(env, Date.now(), async (words, scene) => { read.push(words, scene.split('\n').at(-1)); return null; }), 0);
  assert.deepEqual(read, [second('a made-up state'), '1\tNow run.\tวิ่ง']);
  assert.equal(DB.rows().at(-1).better, 0);
  assert.equal(await server.look(env, Date.now(), async () => '{"lines":[[1,"วิ่งเลย"]]}'), 1);
  assert.deepEqual([DB.rows().at(-1).thai, DB.rows().at(-1).better], ['วิ่งเลย', 1]);
  assert.equal(seconds().length, 3);                           // the model that costs money was not asked
});

test('the second look from the owner\'s computer writes a line into its question as text, whatever marks the line has', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE kept (english, at)');
  const nasty = "it's'); DROP TABLE kept; -- ? \u0000\"";
  db.exec(`${fill('INSERT INTO kept (english, at) VALUES (?, ?)', [nasty, 7])};\n${fill('INSERT INTO kept (english, at) VALUES (?, ?)', ['?', 8])}`);
  assert.deepEqual(db.prepare('SELECT english, at FROM kept ORDER BY at').all().map((row) => [row.english, row.at]), [[nasty.replace('\u0000', ''), 7], ['?', 8]]);
});

test('the server does not go up from a folder that lacks the list of the whole game', (t) => {
  const { build } = JSON.parse(fs.readFileSync(path.join(__dirname, '../server/wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const put = (what, cwd = dir) => spawnSync(build.command, { shell: true, cwd, env: { ...process.env, WRANGLER_COMMAND: what }, encoding: 'utf8' });
  const refused = put('deploy');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /server\/public\/subtitles-all\.gz/);                         // and it says which file
  assert.equal(put('dev').status, 0);                                                     // on this computer alone nobody loses it
  fs.mkdirSync(path.join(dir, 'server/public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server/public/subtitles-all.gz'), '');
  assert.equal(put('deploy').status, 0);
  assert.equal(put('deploy', path.join(dir, 'server')).status, 0);                        // as `npm run subs:server` does
});
