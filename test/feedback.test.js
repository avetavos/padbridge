'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { sendFeedback } = require('../src/feedback');

// What the app sends goes to the server's own code, over a real database made from the server's own table.
async function server() {
  const { default: worker } = await import('../server/subtitles.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../server/schema.sql'), 'utf8'));
  const asked = [];
  const env = {
    room: true,
    DB: { prepare: (sql) => ({ bind: (...given) => ({ run: async () => { db.prepare(sql).run(...given); } }) }) },
    FEEDBACK: { limit: async ({ key }) => { asked.push(key); return { success: env.room }; } },
  };
  const fetch = (url, how) => worker.fetch(new Request(url, { ...how, headers: { ...how.headers, 'cf-connecting-ip': '203.0.113.7' } }), env, {});
  return { env, asked, fetch, rows: () => db.prepare('SELECT * FROM feedback ORDER BY n').all().map((row) => ({ ...row })) };
}
const about = { version: '2.5.2', system: 'win32 10.0.19045 x64' };

test('what a player writes reaches the database with the version and the system, and nothing of who wrote it', async () => {
  const { fetch, rows, asked } = await server(), before = Date.now();
  assert.equal(await sendFeedback(fetch, 'https://server', { kind: 'problem', text: '  ป้ายปุ่มหายตอนขับเรือ\nกด F8 แล้วกลับมา ', ...about }), true);
  assert.equal(await sendFeedback(fetch, 'https://server', { kind: 'idea', text: 'อยากได้ธีมสว่าง', ...about }), true);
  const kept = rows();
  for (const row of kept) { assert.ok(row.at >= before && row.at <= Date.now()); delete row.at; }
  assert.deepEqual(kept, [
    { n: 1, kind: 'problem', text: 'ป้ายปุ่มหายตอนขับเรือ\nกด F8 แล้วกลับมา', ...about },
    { n: 2, kind: 'idea', text: 'อยากได้ธีมสว่าง', ...about },
  ]);
  assert.deepEqual(asked, ['203.0.113.7', '203.0.113.7'], 'each sender has a share of their own');
});

test('the longest text the page takes arrives whole, and what the page never sends is not kept', async () => {
  const { env, fetch, rows } = await server();
  const post = (body, more) => fetch('https://server/feedback', { method: 'POST', body, ...more }).then((res) => res.status);
  const long = 'ก'.repeat(2000);
  assert.equal(await sendFeedback(fetch, 'https://server', { kind: 'problem', text: long, ...about }), true);
  assert.deepEqual(rows().map((row) => row.text), [long]);
  for (const odd of ['', 'not JSON', 'null', '[]', '{}', JSON.stringify({ kind: 'problem', text: '   ', ...about }), JSON.stringify({ kind: 'other', text: 'x', ...about }), JSON.stringify({ kind: 'problem', text: 7, ...about })]) assert.equal(await post(odd), 400, odd);
  assert.equal(await post(JSON.stringify({ kind: 'problem', text: 'x'.repeat(20000), ...about })), 413);
  assert.equal(await fetch('https://server/feedback', { method: 'GET' }).then((res) => res.status), 404, 'nobody reads it from outside');
  // A sender who writes too often waits, and is told that it did not arrive.
  env.room = false;
  assert.equal(await sendFeedback(fetch, 'https://server', { kind: 'problem', text: 'อีกครั้ง', ...about }), false);
  assert.equal(rows().length, 1);
});

test('without the internet the page is told that it did not arrive', async () => {
  assert.equal(await sendFeedback(async () => { throw new Error('offline'); }, 'https://server', { kind: 'problem', text: 'x', ...about }), false);
});
