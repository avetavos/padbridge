'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { codeOf, short, rules } = require('../src/subtitle-text');

// The database as the server uses it: three questions, told apart by what they ask for. The words of the
// questions themselves are tried against a real database when the server runs (docs/design.md).
function database() {
  const rows = [];
  let n = 0;
  return {
    rows,
    prepare: (sql) => ({
      bind: (...given) => ({
        first: async () => { const [code, name] = given, row = rows.find((one) => one.code === code && one.rules === name); return row ? { thai: row.thai } : null; },
        all: async () => { const [after, name, most] = given; return { results: rows.filter((one) => one.n > after && one.rules === name).slice(0, most) }; },
        run: async () => {
          assert.match(sql, /^INSERT OR REPLACE/);
          const [code, thai, name] = given, at = rows.findIndex((one) => one.code === code);
          if (at >= 0) rows.splice(at, 1);
          rows.push({ n: ++n, code, thai, rules: name });
        },
      }),
    }),
  };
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
  const name = short(`openai/gpt-6-luna${rules('a made-up state')}`);

  // A new line: the model's Thai as it comes, then all of it. The model gets the rules, the line alone, and the key.
  assert.deepEqual(await ask("Let's go, Jason."), [200, '~ไป\n~ไปกันเถอะ\n=ไปกันเถอะ\n']);
  assert.deepEqual(asked.map((one) => [one.address, one.key, one.model, one.stream, one.messages.map((said) => said.content)]),
    [['https://openrouter.ai/api/v1/chat/completions', 'Bearer the-key', 'openai/gpt-6-luna', true, [rules('a made-up state'), "<line>Let's go, Jason.</line>"]]]);
  // Kept under the code of the line, with no English. The same line read another way is not asked again.
  assert.deepEqual(DB.rows, [{ n: 1, code: codeOf("Let's go, Jason."), thai: 'ไปกันเถอะ', rules: name }]);
  assert.deepEqual(await ask('Let’s go, Jason'), [200, '=ไปกันเถอะ\n']);
  assert.equal(asked.length, 1);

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
  assert.equal(DB.rows.length, 1);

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
