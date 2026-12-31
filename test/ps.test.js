'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toChiaki, mediamtxConfig, findBridge, hostNames, PORTS } = require('../src/ps');
const { sanitize, changes } = require('../src/config');

// The order of the W3C standard gamepad, as installVirtualPad() in src/preload.js builds it.
const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

/** What chiaki-ng is told when these buttons of the virtual pad are down. */
const sent = (on = [], axes = [0, 0, 0, 0], values = {}) => JSON.parse(toChiaki(axes, BUTTONS.map((id) => values[id] ?? +on.includes(id))));

test('every button of the pad reaches the PlayStation button at the same place', () => {
  // ChiakiControllerButton of chiaki-ng: cross, circle, square, triangle, left, right, up, down, L1, R1, L3, R3, options, create, touchpad, PS.
  const bits = { A: 0, B: 1, X: 2, Y: 3, LEFT: 4, RIGHT: 5, UP: 6, DOWN: 7, LB: 8, RB: 9, LS: 10, RS: 11, MENU: 12, VIEW: 14, GUIDE: 15 };
  for (const id of BUTTONS) {
    if (id === 'LT' || id === 'RT') continue;
    assert.equal(sent([id]).buttons, 1 << bits[id], id);
  }
  assert.equal(sent(['A', 'RB', 'UP']).buttons, 1 | 1 << 9 | 1 << 6);
  assert.deepEqual(sent(), { v: 1, buttons: 0, l2: 0, r2: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
});
test('triggers go as pressure and sticks as far as they are pushed', () => {
  assert.deepEqual(sent(['LT']), { v: 1, buttons: 0, l2: 255, r2: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
  assert.equal(sent([], undefined, { RT: 0.5 }).r2, 128);
  const { lx, ly, rx, ry } = sent([], [-1, 1, 0.5, -0.25]);
  assert.deepEqual([lx, ly, rx, ry], [-32767, 32767, 16384, -8192]);
});
test('whatever the page sends, chiaki-ng gets numbers in range', () => {
  assert.deepEqual(JSON.parse(toChiaki([9, -9, NaN, 'x'], [5, -1, null, 'on', {}, undefined, 7, -3])),
    { v: 1, buttons: 1, l2: 255, r2: 0, lx: 32767, ly: -32767, rx: 0, ry: 0 });
  assert.deepEqual(JSON.parse(toChiaki()), sent());
  assert.deepEqual(JSON.parse(toChiaki('ab', { 0: 1 })), sent());
});

test('the console to play on is kept, and the keys are the same for both', () => {
  const ps = sanitize({ platform: 'ps', ps: { host: '192.168.1.20', name: 'PS5-123' } });
  assert.equal(ps.platform, 'ps');
  assert.deepEqual(ps.ps, { host: '192.168.1.20', name: 'PS5-123' });
  assert.deepEqual(ps.profiles, sanitize().profiles);
  assert.deepEqual(changes(ps).ps, ps.ps);
  assert.equal(changes(ps).platform, 'ps');
  assert.equal(sanitize().platform, 'xbox');
  assert.equal(sanitize({ platform: 'switch' }).platform, 'xbox');
});
test('an address or a name that is not one is dropped: they become arguments of a program', () => {
  for (const host of ['ps5.local', '192.168.1', '1.2.3.4; rm', '--help', '999.1.1.1', 5]) assert.equal(sanitize({ ps: { host } }).ps.host, '', String(host));
  for (const name of ['--passcode=1', '-x', 'a\nb', 'x'.repeat(65), 7]) assert.equal(sanitize({ ps: { name } }).ps.name, '', String(name));
  assert.equal(sanitize({ ps: { host: ' 10.0.0.7 ', name: ' ห้องนั่งเล่น PS5 ' } }).ps.host, '10.0.0.7');
  assert.equal(sanitize({ ps: { name: ' ห้องนั่งเล่น PS5 ' } }).ps.name, 'ห้องนั่งเล่น PS5');
});

test('the media server listens on this computer only, and nobody reads or sends without the password', () => {
  const text = mediamtxConfig();
  const addresses = text.split('\n').filter((line) => /Address:/.test(line));
  assert.equal(addresses.length, 3);
  for (const line of addresses) assert.match(line, /: 127\.0\.0\.1:\d+$/, line);
  for (const port of [PORTS.rtsp, PORTS.whep, PORTS.media]) assert.ok(text.includes(`127.0.0.1:${port}`), String(port));
  for (const off of ['api', 'rtmp', 'hls', 'srt', 'moq', 'playback', 'metrics', 'pprof']) assert.match(text, new RegExp(`^${off}: false$`, 'm'), off);
  assert.doesNotMatch(text, /user: any/);
  assert.match(text, /webrtcAllowOrigins: \[\]/);
});

test('the registered consoles are read from what chiaki-ng lists', () => {
  assert.deepEqual(hostNames('Host: PS5-123 \nHost: ห้องนั่งเล่น PS5 \n'), ['PS5-123', 'ห้องนั่งเล่น PS5']);
  assert.deepEqual(hostNames(''), []);
  assert.deepEqual(hostNames('qt.qpa.plugin: something\nHost:  \n'), []);
  assert.deepEqual(hostNames(undefined), []);
});

test('the bridge is found where the build script leaves it, and not when a part is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-ps-'));
  try {
    assert.equal(findBridge(dir), null);
    const chiaki = path.join(dir, 'playgta/vendor/chiaki-ng/build/gui/chiaki.app/Contents/MacOS/chiaki');
    const mediamtx = path.join(dir, 'playgta/vendor/mediamtx/mediamtx');
    fs.mkdirSync(path.dirname(chiaki), { recursive: true });
    fs.writeFileSync(chiaki, '');
    assert.equal(findBridge(dir), null, 'without MediaMTX');
    fs.mkdirSync(path.dirname(mediamtx), { recursive: true });
    fs.writeFileSync(mediamtx, '');
    assert.deepEqual(findBridge(dir), { chiaki, mediamtx });
  } finally { fs.rmSync(dir, { recursive: true }); }
});
