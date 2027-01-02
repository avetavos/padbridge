'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { installBridge, BRIDGE, TAR } = require('../src/ps-install');
const { findBridge } = require('../src/ps');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
// The tar of Windows and of macOS reads zip. That of Linux does not, and there is no bridge for Linux.
const skip = process.platform === 'linux' && 'no bridge for Linux';

/** A folder that goes away after the test, and in it a zip such as the one of a release. */
function place(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-install-'));
  t.after(() => fs.promises.rm(home, { recursive: true, maxRetries: 10, retryDelay: 100 }));
  const files = path.join(home, 'files');
  fs.mkdirSync(path.join(files, 'qml/QtQuick'), { recursive: true });
  for (const name of ['chiaki.exe', 'mediamtx.exe', 'qml/QtQuick/qmldir']) fs.writeFileSync(path.join(files, name), crypto.randomBytes(200000));
  execFileSync(TAR, ['-a', '-cf', 'bridge.zip', '-C', 'files', '.'], { cwd: home });
  const zip = fs.readFileSync(path.join(home, 'bridge.zip'));
  const bridge = { url: 'https://release/bridge.zip', size: zip.length, sha256: crypto.createHash('sha256').update(zip).digest('hex') };
  // The name of a player here is often in Thai letters, and the folder is in theirs.
  return { zip, bridge, dir: path.join(home, 'ผู้เล่น คนหนึ่ง', 'PadBridge', 'ps-bridge') };
}
/** GitHub, which gives the file in pieces. */
const gives = (bytes) => async () => new Response(new ReadableStream({
  start(out) { for (let at = 0; at < bytes.length; at += 65536) out.enqueue(new Uint8Array(bytes.subarray(at, at + 65536))); out.close(); },
}));

test('the bridge is fetched, checked and put in its folder', { skip }, async (t) => {
  const { zip, bridge, dir } = place(t), asked = [], heard = [];
  const fetch = (url) => { asked.push(url); return gives(zip)(); };
  await installBridge(fetch, dir, (percent) => heard.push(percent), bridge);
  assert.deepEqual(asked, [bridge.url]);
  assert.ok(findBridge(dir));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['chiaki.exe', 'mediamtx.exe', 'qml']);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['ps-bridge'], 'nothing is left beside it');
  assert.ok(heard.length > 3 && heard.at(-1) === 100 && heard.every((percent, n) => Number.isInteger(percent) && percent > (heard[n - 1] ?? -1)), heard.join());
});

test('what is not the file of the release is thrown away, and what was there stays', { skip }, async (t) => {
  const { zip, bridge, dir } = place(t);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mediamtx.exe'), 'old');
  const other = Buffer.from(zip);
  other[1000] ^= 1;
  for (const [fetch, reason] of [
    [gives(other), /SHA-256/],
    [gives(zip.subarray(0, 100000)), /SHA-256/],
    [async () => new Response('Not Found', { status: 404 }), /404/],
    [async () => { throw new TypeError('fetch failed'); }, /fetch failed/],
  ]) {
    await assert.rejects(installBridge(fetch, dir, () => {}, bridge), reason);
    assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['ps-bridge']);
    assert.equal(fs.readFileSync(path.join(dir, 'mediamtx.exe'), 'utf8'), 'old');
  }
  await installBridge(gives(zip), dir, () => {}, bridge);
  assert.ok(findBridge(dir), 'and the next try does it');
});

test('the app asks for the file that the recipe attaches to a release, and only its own page may ask for it', () => {
  const name = /^https:\/\/github\.com\/avetavos\/padbridge\/releases\/download\/v\d+\.\d+\.\d+\/([\w-]+\.zip)$/.exec(BRIDGE.url)?.[1];
  assert.ok(name && read('.github/workflows/ps-bridge-windows.yml').includes(`files/${name}`), BRIDGE.url);
  assert.match(BRIDGE.sha256, /^[0-9a-f]{64}$/);
  assert.ok(BRIDGE.size > 20e6 && BRIDGE.size < 200e6);
  // handle() in main.js refuses every page but the settings.
  assert.match(read('src/main.js'), /^handle\('ps:install', /m);
  assert.match(read('src/preload.js'), /installBridge: \(\) => ipcRenderer\.invoke\('ps:install'\)/);
});
