'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { options, replay, jpeg } = require('../scripts/cloud-replay');
const { WIDTH, HEIGHT } = require('../src/cloud-vision');

function fixture(t, entries) {
  const root = fs.mkdtempSync(join(tmpdir(), 'padbridge-replay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, contents] of Object.entries(entries)) {
    fs.mkdirSync(join(root, dirname(file)), { recursive: true });
    fs.writeFileSync(join(root, file), contents);
  }
  return root;
}

test('replay accepts only explicit providers and bounded request counts', () => {
  assert.deepEqual(options([]), { limit: 50, provider: undefined, skip: 0 });
  assert.deepEqual(options(['--provider=jev', '--limit', '3']), { limit: 3, provider: 'jev', skip: 0 });
  assert.deepEqual(options(['--limit', '2', '--provider=openai', '--skip', '40']), { limit: 2, provider: 'openai', skip: 40 });
  for (const provider of ['clef', 'clef-flash', 'clef-2', 'clef-omni', 'gemini-decision-1', 'gemini-decision-2']) {
    assert.deepEqual(options(['--provider=' + provider]), { limit: 50, provider, skip: 0 });
  }
  for (const args of [['--provider=other'], ['--skip', '-1'], ['--skip', '0', '--skip', '1'], ['--limit'], ['--limit', '0'], ['--limit', '1.5'],
    ['--limit', '9007199254740992'], ['--limit', '2', '--limit', '3'], ['../other']]) {
    assert.throws(() => options(args), /Usage/);
  }
});

test('resume skips successful unique images without consuming the new request budget', async (t) => {
  const root = fixture(t, { 'foot/1.jpg': 'a', 'foot/2.jpg': 'a', 'foot/3.jpg': 'b', 'foot/4.jpg': 'c' });
  const calls = [];
  const client = { model: 'mock', async classify(image) {
    calls.push(image.toString());
    if (calls.length === 2) throw new Error('rate limited');
    return { prediction: 'foot' };
  } };
  const first = await replay(root, client, fs.readFileSync, 2);
  assert.match(first.text, /--skip 1 --limit 1/);
  const last = await replay(root, client, fs.readFileSync, 1, undefined, 1);
  assert.match(last.text, /requests 1\/1, successful 1/);
  assert.deepEqual(calls, ['a', 'b', 'b']);
});

test('replay sends unique image bytes sequentially and scores only labeled successes', async (t) => {
  const root = fixture(t, {
    'foot/secret-B.jpg': 'foot', 'foot/secret-A.jpg': 'driver', 'driver/B.png': 'unknown',
    'driver/A.webp': 'driver', 'unlabeled/private.JPEG': 'menu', 'foot/secret-C.jpg': 'ignored',
    'foot/nested/screenshot.jpg': 'ignored', 'other/extra.jpg': 'ignored', 'foot/0.txt': 'ignored',
  });
  let clock = 0, busy = false;
  const calls = [];
  const client = { model: 'mock', async classify(...args) {
    assert.equal(busy, false);
    busy = true;
    assert.equal(args.length, 1);
    assert.ok(Buffer.isBuffer(args[0]));
    await Promise.resolve();
    clock += [900, 25, 10, 40][calls.length];
    const prediction = args[0].toString();
    calls.push(prediction);
    busy = false;
    return { prediction, confidence: 0.9 };
  } };
  const { text, errors } = await replay(root, client, (file) => {
    clock += 500;
    return fs.readFileSync(file);
  }, 4, () => clock);
  assert.equal(errors, 0);
  assert.deepEqual(calls, ['driver', 'menu', 'foot', 'unknown']);
  assert.match(text, /requests 4\/4, successful 4, duplicates 1, errors 0/);
  assert.match(text, /Labeled matches 1\/3/);
  assert.match(text, /Uncertain \(predicted unknown\) 1/);
  assert.match(text, /foot +1\/2 matches/);
  assert.match(text, /driver +0\/1 matches/);
  assert.match(text, /unlabeled +1 unscored/);
  assert.match(text, /p50 25\.0 ms, p95 40\.0 ms/);
  assert.doesNotMatch(text, /secret|private/);
});

test('a bad image is skipped and a cloud error ends the batch', async (t) => {
  const root = fixture(t, { 'foot/1.jpg': '', 'foot/2.jpg': 'a', 'foot/3.jpg': 'b' });
  let calls = 0;
  const client = { model: 'mock', async classify() {
    calls++;
    throw Object.assign(new Error('quota exceeded'), { status: 429 });
  } };
  const { text, errors } = await replay(root, client, fs.readFileSync, 50);
  assert.equal(calls, 1);
  assert.equal(errors, 2);
  assert.match(text, /conversion errors 1/);
  assert.match(text, /Stopped.*quota exceeded/);
  assert.match(text, /unavailable/);
});

test('replay ignores symlinks at every level', { skip: process.platform === 'win32' }, async (t) => {
  const root = fixture(t, { 'private/file.png': 'private', 'foot/ignore.txt': '' });
  fs.symlinkSync(join(root, 'private/file.png'), join(root, 'foot/link.png'));
  fs.symlinkSync(join(root, 'private'), join(root, 'menu'));
  fs.symlinkSync(root, join(root, 'alias'));
  for (const dir of [root, join(root, 'alias')]) {
    const { text, errors } = await replay(dir, { model: 'mock', classify: assert.fail }, assert.fail, 2);
    assert.equal(errors, 0);
    assert.match(text, /requests 0\/2/);
  }
});

test('FFmpeg produces a JPEG of the requested size from a synthetic PNG', (t) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const root = fixture(t, { 'example.png': png });
  let bytes;
  try { bytes = jpeg(join(root, 'example.png')); }
  catch (error) {
    if (error.code === 'ENOENT') return t.skip('FFmpeg unavailable');
    throw error;
  }
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const sof = bytes.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(sof > 0);
  assert.equal(bytes.readUInt16BE(sof + 5), HEIGHT);
  assert.equal(bytes.readUInt16BE(sof + 7), WIDTH);
});
