'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findUpdate } = require('../src/update');

const HOME = 'https://github.com/avetavos/padbridge/releases';
const release = (version, more) => ({
  tag_name: `v${version}`, html_url: `${HOME}/tag/v${version}`,
  assets: ['mac-arm64.dmg', 'win-x64.exe', 'linux-x86_64.AppImage'].map((end) => ({ browser_download_url: `${HOME}/download/v${version}/PadBridge-${version}-${end}` })), ...more,
});
const ask = (answer, current = '2.9.0', platform = 'win32', arch = 'x64') => findUpdate(async () => ({ ok: true, json: async () => answer }), current, platform, arch);

test('a newer release is told, with the file for this computer', async () => {
  for (const [platform, arch, end] of [['win32', 'x64', 'win-x64.exe'], ['darwin', 'arm64', 'mac-arm64.dmg'], ['linux', 'x64', 'linux-x86_64.AppImage']]) {
    assert.deepEqual(await ask(release('2.10.0'), '2.9.0', platform, arch), { version: '2.10.0', url: `${HOME}/download/v2.10.0/PadBridge-2.10.0-${end}` });
  }
  assert.equal((await ask(release('3.0.0', { assets: [] }))).url, `${HOME}/tag/v3.0.0`, 'without a file for it, the page');
  assert.equal((await ask(release('3.0.0'), '2.9.0', 'linux', 'arm64')).url, `${HOME}/tag/v3.0.0`);
  assert.equal((await ask(release('3.0.0'), '2.9.0', 'darwin', 'x64')).url, `${HOME}/tag/v3.0.0`, 'no installer for a Mac with an Intel chip: the page says why');
});
test('nothing is said about the same or an older one, or when it cannot be asked', async () => {
  for (const version of ['2.9.0', '2.8.9', '1.10.0']) assert.equal(await ask(release(version)), null, version);
  for (const odd of [{}, null, release('next'), release('3.0.0', { html_url: 'https://example.com/', assets: [] })]) assert.equal(await ask(odd), null);
  assert.equal(await findUpdate(async () => ({ ok: false }), '1.0.0', 'win32', 'x64'), null);
  assert.equal(await findUpdate(async () => { throw new Error('offline'); }, '1.0.0', 'win32', 'x64'), null);
});
