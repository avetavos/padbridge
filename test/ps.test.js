'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const { toChiaki, mediamtxConfig, findBridge, hostNames, parseConsole, findConsoles, pickConsole, PORTS } = require('../src/ps');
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

test('a name that would be read as an option of chiaki-ng is not offered', () => {
  assert.deepEqual(hostNames('Host: --passcode=1 \nHost: PS5-123 \n'), ['PS5-123']);
});

// What a console answers to a search on the local network.
const answer = (status, fields) => `HTTP/1.1 ${status}\n${Object.entries(fields).map(([key, value]) => `${key}:${value}`).join('\n')}\n`;
const PS5 = { 'host-id': '0123456789AB', 'host-type': 'PS5', 'host-name': "Somebody's PS5", 'host-request-port': 997 };

test('a console says who it is and whether it is awake, and nothing else on the network counts as one', () => {
  assert.deepEqual(parseConsole(answer('200 Ok', PS5), '192.168.1.20'), { host: '192.168.1.20', name: "Somebody's PS5", type: 'PS5', awake: true });
  assert.equal(parseConsole(answer('620 Server Standby', { ...PS5, 'host-type': 'PS4' }), '192.168.1.20').awake, false);
  for (const junk of [answer('404 Not Found', PS5), answer('200 Ok', { ...PS5, 'host-type': 'TV' }), answer('200 Ok', { 'host-type': 'PS5' }),
    answer('200 Ok', { ...PS5, 'host-name': 'x'.repeat(65) }), answer('200 Ok', { ...PS5, 'host-name': '--passcode=1' }), 'hello', '']) {
    assert.equal(parseConsole(junk, '192.168.1.20'), null, junk);
  }
});

test('the consoles on the network are found without an address', async (t) => {
  // A console of our own on this computer, asleep.
  const fake = dgram.createSocket('udp4');
  t.after(() => { try { fake.close(); } catch { /* closed below */ } });
  await new Promise((done) => { fake.bind(0, '127.0.0.1', done); });
  fake.on('message', (text, from) => {
    if (String(text) === 'SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n') fake.send(answer('620 Server Standby', PS5), from.port, from.address);
  });
  const to = [['127.0.0.1', fake.address().port, '00030010']];
  const from = Date.now();
  assert.deepEqual(await findConsoles({ to, wanted: "Somebody's PS5", ms: 3000 }), [{ host: '127.0.0.1', name: "Somebody's PS5", type: 'PS5', awake: false }]);
  assert.ok(Date.now() - from < 1500, 'no more waiting once the wanted one has answered');
  await new Promise((done) => { fake.close(done); });
  assert.deepEqual(await findConsoles({ to, ms: 150 }), [], 'nobody there');
});

test('the console to play on is the registered one, at the address the network gives', () => {
  const awake = { host: '192.168.1.20', name: 'PS5-123', type: 'PS5', awake: true };
  assert.deepEqual(pickConsole({ host: '', name: '' }, ['PS5-123'], [awake]), { name: 'PS5-123', host: '192.168.1.20', seen: true, why: '' });
  assert.equal(pickConsole({ host: '10.0.0.7', name: '' }, ['PS5-123'], [awake]).host, '192.168.1.20', 'an address typed in long ago may be out of date');
  // On another network nothing answers: then the address that was typed in counts.
  assert.deepEqual(pickConsole({ host: '10.0.0.7', name: 'PS5-123' }, [], []), { name: 'PS5-123', host: '10.0.0.7', seen: false, why: '' });
  assert.match(pickConsole({ host: '', name: '' }, ['PS5-123'], []).why, /ไม่พบ PS5-123/);
  assert.match(pickConsole({ host: '', name: '' }, ['PS5-123'], [{ ...awake, awake: false }]).why, /พักอยู่/);
  assert.match(pickConsole({ host: '', name: '' }, [], [awake]).why, /พบ PS5-123 .*ยังไม่ได้ลงทะเบียน/);
  assert.match(pickConsole({ host: '', name: '' }, [], []).why, /ยังไม่ได้ลงทะเบียน/);
  assert.match(pickConsole({ host: '', name: '' }, ['PS5-123', 'PS5-456'], [awake]).why, /หลายเครื่อง/);
  assert.equal(pickConsole({ host: '', name: 'PS5-123' }, ['PS5-123', 'PS5-456'], [awake]).why, '');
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
