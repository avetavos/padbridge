'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');
const { APP_ACTIONS, COMMANDS, commandsOf, sanitize } = require('../src/config');

const preload = readFileSync(require.resolve('../src/preload'), 'utf8');

// Drive the installed Gamepad API through browser events, with a manual clock.
function page({ lowLatency = false, tester = false, realPads = [], videos = [], Peer, ps } = {}) {
  let now = 100;
  const window = new EventTarget();
  window.RTCPeerConnection = Peer;
  const document = new EventTarget();
  document.querySelectorAll = (name) => name === 'video' ? videos : [];
  document.querySelector = (name) => document.querySelectorAll(name)[0] ?? null;
  document.documentElement = { dataset: {} };
  const elements = {};
  document.createElement = (tag) => Object.assign(new EventTarget(), { tag, style: {} });
  document.body = {
    appendChild(node) { elements[node.tag] = node; node.parentNode = this; },
    requestPointerLock() {
      document.pointerLockElement = this;
      document.dispatchEvent(new Event('pointerlockchange'));
    },
  };
  document.hasFocus = () => true;
  document.exitPointerLock = () => {
    document.pointerLockElement = null;
    document.dispatchEvent(new Event('pointerlockchange'));
  };
  class Navigator {
    userAgent = 'Mac';
    getGamepads() { return realPads; }
  }
  const navigator = new Navigator();
  const contextBridge = {
    executeInMainWorld: ({ func, args }) => func(...args),
    exposeInMainWorld() {},
  };
  let onProfile;
  const initial = sanitize().profiles.gta6;
  initial.mouse.lowLatency = lowLatency;
  const ipcRenderer = {
    sendSync: (type) => type === 'profile:get' ? initial : { keys: require('../src/keynames'), commands: COMMANDS, appActions: APP_ACTIONS, console: ps ? 'PlayStation' : 'Xbox' },
    invoke: async (type) => (type === 'ps:ping' ? ps.ping : undefined),
    send() {},
    on(type, fn) { if (type === 'profile:changed') onProfile = fn; },
  };
  let prompts, eyes, pressed = [];
  runInNewContext(preload, {
    watchScreen: (pad) => { eyes = pad; return Object.assign((mode, labels) => { prompts = { mode, labels }; }, { press: (names) => { pressed = names; }, key: (name) => `[${name}]` }); },
    require: () => ({ contextBridge, ipcRenderer }),
    location: ps ? { protocol: 'file:', pathname: '/app/src/playstation/index.html' } : tester ? { protocol: 'file:' } : { protocol: 'https:', hostname: 'www.xbox.com' },
    window, document, navigator, Navigator, Gamepad: class {}, HTMLElement: class {},
    Event, CustomEvent, performance: { now: () => now }, setTimeout, clearTimeout,
    CSSStyleSheet: class { replaceSync() {} }, requestAnimationFrame() {},
  });
  const input = (type, props) => {
    const event = new Event(type);
    Object.defineProperty(event, 'timeStamp', { value: now });
    return window.dispatchEvent(Object.assign(event, props));
  };
  return {
    window, document, elements, input,
    setProfile(profile) { onProfile(null, profile); },
    down: (code) => input('keydown', { code }),
    up: (code) => input('keyup', { code }),
    poll(ms = 0) { now += ms; return navigator.getGamepads(); },
    get prompts() { return prompts; },
    get pressed() { return [...pressed]; },
    look(more) { eyes.saw({ ui: null, map: true, clock: false, card: false, panel: false, air: false, bars: false, blank: false, ...more }); },
    capture() { input('keydown', { code: 'F8' }); },
  };
}

test('polls preserve real controller slots and return independent virtual snapshots', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const real = { id: 'USB controller' };
  const p = page({ realPads: [real, null] });
  p.capture();
  p.down('Space');
  p.down('KeyW');
  p.down('KeyD');
  const [first, held] = p.poll(16);
  p.up('Space');
  p.up('KeyD');
  const [, released] = p.poll(34);
  assert.equal(first, real);
  assert.equal(held.index, 1);
  assert.equal(held.buttons[0].value, 1);
  assert.deepEqual([...held.axes], [1 / Math.SQRT2, -1 / Math.SQRT2, 0, 0]);
  assert.equal(released.buttons[0].value, 0);
  assert.deepEqual([...released.axes], [0.005, -1, 0, 0]);     // never exactly 0 beside a pushed axis
  assert.equal(released.timestamp - held.timestamp, 34);
  p.input('blur');
  assert.deepEqual([...p.poll()[1].axes], [0, 0, 0, 0]);
});

test('repeated polls keep held input private and give it a new meaning in a vehicle', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  p.down('KeyW');
  p.down('ShiftLeft');
  const [pad] = p.poll();
  pad.axes[1] = 0;
  pad.buttons[10].pressed = false;
  const [held] = p.poll(50);
  assert.deepEqual([...held.axes], [0.005, -1, 0, 0]);
  assert.equal(held.buttons[10].pressed, true);
  p.up('ShiftLeft');
  p.down('F1');
  const [car] = p.poll(2);
  assert.deepEqual([...car.axes], [0, 0, 0, 0]);
  assert.equal(car.buttons[7].pressed, true);
  p.up('KeyW');
  assert.equal(p.poll()[0].buttons[7].pressed, false);
});

test('low latency responds within 2 ms of a poll and resets on aim and calibration changes', () => {
  const p = page({ tester: true });
  const profile = sanitize().profiles.gta6;
  Object.assign(profile.mouse, {
    lowLatency: true, dpi: 254, cm360: 10, fps: 60, deadzone: 0, smoothing: 0, curve: 1, maxTurn: 360, adsTurn: 90, adsScale: 0.5,
  });
  p.capture();
  p.setProfile(profile);
  const move = (movementX) => p.input('mousemove', { movementX, movementY: 0 });
  const stick = (ms) => +p.poll(ms)[0].axes[2].toFixed(6);
  move(4);
  assert.equal(stick(8), 0.24); // 0.36 degrees per count, 6 degrees at full stick per frame
  move(1);
  assert.equal(stick(2), 0.30);
  move(1);
  assert.equal(stick(2), 0.36);
  p.input('mousedown', { button: 2 });
  move(2);
  // While aiming the game follows a curve of its own: slower than the stick, but twice as steep past 60 %.
  const aimed = stick(8), t = (aimed - 0.6) / 0.4;
  assert.ok(Math.abs(0.5 * aimed ** 2.3 * (1 + t * t * (3 - 2 * t)) - 0.24) < 0.001, `aiming ${aimed}`);
  p.setProfile({ ...profile, mouse: { ...profile.mouse, dpi: 508 } });
  assert.equal(p.poll(1)[0].axes[2], 0);
  move(4);
  assert.equal(stick(7), 0.12);
});

test('a wheel tap temporarily overlays the held controls without sticking', () => {
  const p = page({ tester: true });
  p.capture();
  p.input('mousedown', { button: 2 });
  assert.equal(p.poll()[0].buttons[6].pressed, true);
  p.input('wheel', { deltaY: -1 });
  assert.equal(p.poll(149)[0].buttons[12].pressed, true);
  assert.equal(p.poll(1)[0].buttons[12].pressed, false);
  const [held] = p.poll(8);
  assert.equal(held.buttons[6].pressed, true);
  assert.equal(held.buttons[12].pressed, false);
});

test('tester keeps sampling timed taps and weapon selection until release', () => {
  const p = page({ tester: true });
  p.down('CapsLock');
  assert.equal(p.poll()[0].buttons[10].pressed, true);
  assert.equal(p.window.hasPendingPadInput(), true);
  assert.equal(p.poll(120)[0].buttons[10].pressed, false);
  assert.equal(p.window.hasPendingPadInput(), false);
  p.down('Digit6'); // the wheel opens, then the stick points at the top, then it closes
  p.up('Digit6');
  assert.equal(p.poll()[0].buttons[4].pressed, true);
  assert.equal(p.window.hasPendingPadInput(), true);
  assert.deepEqual([...p.poll(260)[0].axes], [0, 0, 0, 0]);
  assert.deepEqual([...p.poll(1)[0].axes], [0, 0, 0, -1]);
  const [end] = p.poll(451);
  assert.equal(end.buttons[4].pressed, false);
  assert.deepEqual([...end.axes], [0, 0, 0, 0]);
  assert.equal(p.window.hasPendingPadInput(), false);
});

test('radial input retains direction at the rim and clears on release', () => {
  const p = page({ tester: true });
  p.capture();
  p.down('Tab');
  p.input('mousemove', { movementX: 600, movementY: 800 });
  assert.deepEqual([...p.poll(50)[0].axes], [0, 0, 0.6, 0.8]);
  p.up('Tab');
  assert.deepEqual([...p.poll(16)[0].axes], [0, 0, 0, 0]);
  p.down('Tab');
  assert.deepEqual([...p.poll(16)[0].axes], [0, 0, 0, 0]);
});

test('GTA VI lock control accepts a short drag and wheel nudges without switching weapons', () => {
  const p = page({ tester: true, lowLatency: true });
  p.capture();
  p.down('F3');
  p.down('KeyJ');
  p.input('mousemove', { movementX: 30, movementY: 0 }); // 0.95 mm at 800 DPI
  assert.deepEqual([...p.poll(4)[0].axes], [0, 0, 1, 0]);
  p.input('wheel', { deltaY: 100 });
  const [pad] = p.poll(200);
  assert.ok(pad.buttons.every((button) => !button.pressed));
  assert.ok(Math.abs(Math.atan2(pad.axes[3], pad.axes[2]) - Math.PI / 36) < 1e-9);
  p.input('wheel', { deltaY: -100 });
  assert.ok(Math.abs(p.poll(4)[0].axes[3]) < 1e-9);
  p.up('KeyJ');
  assert.deepEqual([...p.poll()[0].axes], [0, 0, 0, 0]);
  p.input('wheel', { deltaY: 100 });
  assert.equal(p.poll()[0].buttons[13].pressed, true);
});

test('holding T and an arrow rotates the stick at a fixed speed and releasing the arrow holds the angle', () => {
  for (const ms of [4, 16]) {
    const p = page({ tester: true });
    p.capture();
    p.down('KeyJ');
    p.down('ArrowRight');
    for (let elapsed = 0; elapsed < 1200; elapsed += ms) {
      const [pad] = p.poll(ms);
      assert.ok(pad.buttons.every((button) => !button.pressed));
    }
    p.up('ArrowRight');
    const [held] = p.poll(1000);
    assert.ok(Math.abs(held.axes[2] - 1) < 1e-9 && Math.abs(held.axes[3]) < 1e-9);
    p.down('ArrowLeft');
    assert.ok(p.poll(20)[0].axes[3] < 0);
    p.up('KeyJ');
    assert.deepEqual([...p.poll()[0].axes], [0, 0, 0, 0]);
    p.up('ArrowLeft');
    p.down('ArrowLeft');
    assert.equal(p.poll()[0].buttons[14].pressed, true);
  }
});

test('the ping of a PlayStation is the one its bridge measured to the console, not that of the pair inside this computer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  class Peer extends EventTarget {
    connect() { this.connectionState = 'connected'; this.dispatchEvent(new Event('connectionstatechange')); }
    async getStats() {
      reads++;
      return new Map([
        ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }],
        ['selected', { type: 'candidate-pair', id: 'selected', currentRoundTripTime: 0.0002 }],
        ['stream', { type: 'inbound-rtp', kind: 'video', id: 'v1', framesPerSecond: 60, packetsLost: reads, packetsReceived: reads * 99 }],
      ]);
    }
  }
  const ps = { ping: null };
  const p = page({ Peer, ps });
  p.capture();
  new p.window.RTCPeerConnection().connect();
  await setImmediate();
  const box = p.elements.div;
  assert.equal(box.textContent, 'เดินเท้า   60 fps', 'not measured yet: no number, not a 0 that is not true');
  ps.ping = 10;
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(box.textContent, 'เดินเท้า   Ping 10 ms (ตอนเชื่อมต่อ)   60 fps', 'and no lost packets: those are counted inside this computer too');
});

test('stats follow the selected pair and pause when hidden or disconnected', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  class Peer extends EventTarget {
    connect() {
      this.connectionState = 'connected';
      this.dispatchEvent(new Event('connectionstatechange'));
    }
    close() { this.connectionState = 'closed'; }
    async getStats() {
      reads++;
      return new Map([
        ['other', { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.4 }],
        ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }],
        ['selected', { type: 'candidate-pair', id: 'selected', currentRoundTripTime: 0.023 }],
        ['stream', { type: 'inbound-rtp', kind: 'video', id: 'v1', framesPerSecond: 60,
          packetsLost: reads, packetsReceived: reads * 99 }],
      ]);
    }
  }
  const p = page({ Peer });
  p.capture();
  const peer = new p.window.RTCPeerConnection();
  peer.connect();
  await setImmediate();
  const box = p.elements.div;
  assert.equal(box.textContent, 'เดินเท้า   Ping 23 ms   60 fps');
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(box.textContent, 'เดินเท้า   Ping 23 ms   60 fps   แพ็กเก็ตหาย 1.0%');
  p.down('F6'); // details
  p.down('F6'); // hide
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(box.hidden, true);
  assert.equal(reads, 2);
  p.down('F6');
  await setImmediate();
  assert.equal(box.textContent, 'เดินเท้า   Ping 23 ms   60 fps');
  assert.equal(box.hidden, false);
  peer.close();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(reads, 3);
  assert.equal(box.textContent, 'เดินเท้า'); // Layer remains visible until capture ends.
  p.down('F8');
  assert.equal(box.hidden, true);
});

test('a stream that broke off lets go of the keyboard and says how to start again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  class Peer extends EventTarget {
    getStats() { return new Promise(() => {}); }
    turn(state) { this.connectionState = state; this.dispatchEvent(new Event('connectionstatechange')); }
  }
  const videos = [{}];
  const p = page({ Peer, videos });
  const text = () => p.elements.button.textContent;
  p.capture();
  const peer = new p.window.RTCPeerConnection();
  peer.turn('connected');
  peer.turn('disconnected');
  t.mock.timers.tick(4000);
  peer.turn('connected');                                         // a hiccup
  t.mock.timers.tick(9000);
  assert.ok(p.document.pointerLockElement);
  peer.turn('disconnected');
  peer.turn('failed');
  t.mock.timers.tick(5000);
  assert.equal(p.document.pointerLockElement, null);
  assert.match(text(), /ขาดการเชื่อมต่อ.*F5/);
  peer.turn('connected');
  assert.doesNotMatch(text(), /F5/);
  videos.pop();                                                   // back to the list of consoles
  peer.turn('closed');
  t.mock.timers.tick(9000);
  assert.doesNotMatch(text(), /F5/);
});

test('in front of the game the buttons of the app are faint, until the mouse is on them', () => {
  class Peer extends EventTarget {
    getStats() { return new Promise(() => {}); }
    turn(state) { this.connectionState = state; this.dispatchEvent(new Event('connectionstatechange')); }
  }
  const p = page({ Peer }), buttons = new Set(), { body } = p.document, add = body.appendChild;
  body.appendChild = function (node) { if (node.tag === 'button') buttons.add(node); add.call(this, node); };
  const clear = () => [...buttons].map(({ style }) => +style.opacity);
  p.window.dispatchEvent(new Event('load'));
  assert.deepEqual([...buttons].map(({ textContent }) => /F8|ผังปุ่ม/.exec(textContent)?.[0]), ['ผังปุ่ม', 'F8']);
  assert.deepEqual(clear(), [1, 1], 'where there is no game yet');
  const peer = new p.window.RTCPeerConnection();
  peer.turn('connected');
  assert.deepEqual(clear(), [0.3, 0.3]);
  for (const button of buttons) button.dispatchEvent(new Event('mouseenter'));
  assert.deepEqual(clear(), [1, 1]);
  for (const button of buttons) button.dispatchEvent(new Event('mouseleave'));
  assert.deepEqual(clear(), [0.3, 0.3]);
  p.capture();
  assert.equal(clear()[1], 1, 'what to press to stop');
  p.capture();
  assert.deepEqual(clear(), [0.3, 0.3], 'waiting again');
  peer.turn('closed');
  assert.deepEqual(clear(), [1, 1], 'back at the list of consoles');
});

test('the key map shows the keys as the labels over the game do', () => {
  const p = page(), { createElement } = p.document, rows = {};
  p.document.createElement = (tag) => {
    const node = Object.assign(createElement(tag), { children: [], append(...more) { node.children.push(...more); } });
    Object.defineProperty(node, 'childElementCount', { get: () => node.children.length });
    node.attachShadow = () => ({ replaceChildren({ children }) {
      for (const { tag: kind, children: list } of children) if (kind === 'ul') for (const { children: [keys, text] } of list) rows[text] = keys.children.join(' ');
    } });
    return node;
  };
  p.down('F10');
  assert.equal(rows['เดินหน้า'], '[W]');
  assert.equal(rows['เมนูของเกม หรือย้อนกลับ'], '[Esc]', 'which is no key of a command');
  assert.equal(rows['เลือก (A)'], undefined, 'keys of a menu, on foot');
  const profile = sanitize().profiles.gta6;
  profile.keys.foot.COVER = ['KeyQ', 'Mouse4'];
  profile.keys.foot.SPRINT = ['ShiftLeft', 'ShiftRight'];
  p.setProfile(profile);
  assert.equal(rows['เข้าที่กำบัง / ดำน้ำ'], '[Q] [M5]');
  assert.equal(rows['วิ่ง'], '[Shift]', 'the left and the right one do the same');
  profile.keys.foot.SPRINT = ['ShiftLeft'];
  p.setProfile(profile);
  assert.equal(rows['วิ่ง'], '[Shift ซ้าย]');
});

for (const [how, end] of [
  ['the console closing the message channel', (peer, channel) => channel.dispatchEvent(new Event('close'))],
  ['the page closing the connection', (peer) => peer.close()],
]) {
  test(`${how} counts as a broken stream, without a connectionstatechange`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    class Peer extends EventTarget {
      connectionState = 'connected';
      getStats() { return new Promise(() => {}); }
      createDataChannel() { return new EventTarget(); }
      close() {}
    }
    const p = page({ Peer, videos: [{}] });
    p.capture();
    const peer = new p.window.RTCPeerConnection();
    const channel = peer.createDataChannel('message');
    peer.dispatchEvent(new Event('connectionstatechange'));
    end(peer, channel);
    t.mock.timers.tick(4000);
    assert.ok(p.document.pointerLockElement);
    t.mock.timers.tick(1000);
    assert.equal(p.document.pointerLockElement, null);
    assert.match(p.elements.button.textContent, /ขาดการเชื่อมต่อ.*F5/);
  });
}

test('the console is asked for the picture the player chose, in place of the one the page of Xbox asks for', () => {
  const sent = [];
  class Peer extends EventTarget {
    createDataChannel(label) { return Object.assign(new EventTarget(), { label, readyState: 'open', send(data) { sent.push(data); } }); }
  }
  const p = page({ Peer });
  const peer = new p.window.RTCPeerConnection(), control = peer.createDataChannel('control', { protocol: 'controlV1' });
  const asks = (size) => JSON.stringify({ message: 'userRequestedResolutionUpdate', resolutionAlias: size });
  const choose = (xbox) => { const profile = sanitize().profiles.gta6; profile.picture.xbox = xbox; p.setProfile(profile); };
  const said = () => sent.splice(0);
  // Before the page has asked there is nothing to say: the console would not listen yet.
  choose('1080');
  assert.deepEqual(said(), []);
  control.send(asks('Auto'));
  assert.deepEqual(said(), [asks('1080')]);
  // A new choice counts at once, also in the middle of a play. The same one again says nothing.
  choose('720HQ');
  choose('720HQ');
  assert.deepEqual(said(), [asks('720HQ')]);
  // Without a choice of ours the page has its own word back.
  choose('auto');
  assert.deepEqual(said(), [asks('Auto')]);
  control.send(asks('1440'));
  assert.deepEqual(said(), [asks('1440')]);
  // Everything else on the channel goes as it is, and so do the other channels.
  const other = JSON.stringify({ message: 'videoKeyframeRequested', ifrRequested: true }), bytes = new Uint8Array([1, 2]);
  choose('720');
  assert.deepEqual(said(), [asks('720')]);
  control.send(other);
  control.send(bytes);
  peer.createDataChannel('message').send(asks('Auto'));
  assert.deepEqual(said(), [other, bytes, asks('Auto')]);
  // A stream that is over hears nothing any more.
  control.readyState = 'closed';
  choose('1440');
  assert.deepEqual(said(), []);
});

test('a late WebRTC read cannot overwrite a newer sample or restart polling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const report = (rtt) => new Map([['pair', {
    type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: rtt,
  }]]);
  let reads = 0;
  class Peer extends EventTarget {
    connectionState = 'connected';
    getStats() { return ++reads === 1 ? pending.promise : Promise.resolve(report(0.052)); }
  }
  const p = page({ Peer });
  p.capture();
  const peer = new p.window.RTCPeerConnection();
  peer.dispatchEvent(new Event('connectionstatechange'));
  t.mock.timers.tick(2000);
  assert.equal(reads, 1);
  p.down('F6');
  p.down('F6');
  p.down('F6');
  await setImmediate();
  pending.resolve(report(0.220));
  await setImmediate();
  assert.equal(p.elements.div.textContent, 'เดินเท้า   Ping 52 ms');
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(reads, 3);
});

test('every key presses the buttons its command says, in every situation', () => {
  const p = page({ tester: true });
  p.capture();
  const NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];
  const press = (type, code) => {
    if (/^Mouse/.test(code)) p.input(type === 'down' ? 'mousedown' : 'mouseup', { button: +code.at(-1) });
    else p[type](code);
  };
  const { keys } = sanitize().profiles.gta6;
  for (const layer of Object.keys(COMMANDS)) {
    p.window.setPadLayer(layer);
    for (const command of commandsOf(layer)) {
      for (const code of keys[layer][command.id]) {
        if (/^Wheel|CapsLock/.test(code) || !(command.hold ?? command.tap)) continue;
        press('down', code);
        const [{ axes, buttons }] = p.poll(60);
        const got = [...NAMES.filter((_, i) => buttons[i].pressed),
          ...[['LS_LEFT', -axes[0]], ['LS_RIGHT', axes[0]], ['LS_UP', -axes[1]], ['LS_DOWN', axes[1]],
            ['RS_LEFT', -axes[2]], ['RS_RIGHT', axes[2]], ['RS_UP', -axes[3]], ['RS_DOWN', axes[3]]].filter(([, v]) => v > 0.2).map(([id]) => id)];
        assert.deepEqual(got.sort(), [...(command.hold ?? command.tap)].sort(), `${layer} ${command.id} ${code}`);
        press('up', code);
        p.poll(600);
      }
    }
  }
});

test('F3 brings up the menu keys, and the first WASD press goes back to walking or driving', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page({ lowLatency: true });
  p.capture();
  for (const [code, x, y] of [['KeyW', 0, -1], ['KeyA', -1, 0], ['KeyS', 0, 1], ['KeyD', 1, 0]]) {
    p.down('F3');
    p.up('F3');
    assert.equal(p.elements.div.textContent, 'เมนู');
    p.input('wheel', { deltaY: -100 });
    assert.equal(p.poll(50)[0].buttons[12].pressed, true);
    p.input('mousedown', { button: 0 });
    p.down(code);
    const [pad] = p.poll(50);                    // a click just before is still passed on
    assert.deepEqual([...pad.axes], [x || 0.005, y || 0.005, 0, 0]);
    assert.ok(pad.buttons.every((button) => !button.pressed));
    assert.equal(p.elements.div.textContent, 'เดินเท้า');
    p.input('mouseup', { button: 0 });
    p.up(code);
    assert.deepEqual([...p.poll(60)[0].axes], [0, 0, 0, 0]);
  }
  p.down('F1');
  p.down('F3');
  p.down('KeyW');
  assert.equal(p.poll()[0].buttons[7].pressed, true);
  assert.equal(p.elements.div.textContent, 'รถและเรือ');
  p.down('F1');
  assert.equal(p.poll()[0].axes[1], -1);
  assert.equal(p.poll()[0].buttons[7].pressed, false);
});

test('holding Space skips a scene in a plane too, where it fires otherwise', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  p.down('F2');
  p.look();
  const held = () => { const { buttons } = p.poll(16)[0]; return ['A', 'RB'].filter((name, i) => buttons[[0, 5][i]].pressed).join(); };
  const space = () => { p.down('Space'); const now = [held(), p.prompts.labels.A]; p.up('Space'); p.poll(300); return now; };
  assert.deepEqual(space(), ['RB', '↵'], 'flying, Space fires and only Enter is A');
  p.look({ bars: true });
  p.look({ bars: true });
  assert.deepEqual(space(), ['A', 'Space'], 'in a scene Space is A, and the label of SKIP says so');
  p.look();
  p.look();
  assert.deepEqual(space(), ['RB', '↵'], 'and it fires again after the scene');
  p.down('F1');
  p.look({ bars: true });
  p.look({ bars: true });
  assert.deepEqual(space(), ['A', 'Space'], 'on foot Space was A all along');
});

test('flying with the mouse, the stick stays where the hand takes it, and is let go with the button', () => {
  const p = page();
  p.capture();
  p.down('F2');
  p.look();
  const cm = (x, y) => p.input('mousemove', { movementX: Math.round(x * 800 / 2.54), movementY: Math.round(y * 800 / 2.54) });
  const stick = (ms = 16) => Array.from(p.poll(ms)[0].axes.slice(0, 2), (value) => Number(value.toFixed(1)));
  cm(0, -1.5);
  assert.deepEqual(stick(), [0, 0], 'without the button the mouse looks around');
  p.input('mousedown', { button: 0 });
  cm(0, -1.5);
  assert.deepEqual(stick(), [0, -0.5], 'half way at once');
  assert.deepEqual(stick(3000), [0, -0.5], 'and it stays with the mouse at rest');
  cm(0, -9);
  assert.deepEqual(stick(), [0, -1]);
  cm(1.5, 3);
  assert.deepEqual(stick(), [0.5, 0], 'back from the edge at once, however far the hand went over it');
  p.input('mouseup', { button: 0 });
  assert.deepEqual(stick(), [0, 0]);
  p.input('mousedown', { button: 0 });
  assert.deepEqual(stick(), [0, 0], 'from the middle again');
});

test('the labels tell the keys for aiming while aiming, and on the page of controls about it', () => {
  const p = page();
  p.capture();
  p.look();
  assert.equal(p.prompts.labels.LEFT, '←', 'the radio');
  assert.deepEqual([p.prompts.labels.tap.RIGHT, p.prompts.labels.RIGHT], ['G', 'Alt'], 'DETONATE and PARTNER MENU, by the hand that is there');
  p.input('mousedown', { button: 2 });
  p.look();
  assert.deepEqual([p.prompts.labels.LEFT, p.prompts.labels.UP, p.prompts.labels.DOWN], ['X', 'ล้อ↑', 'ล้อ↓']);
  assert.deepEqual([p.prompts.labels.tap.RIGHT, p.prompts.labels.RIGHT], ['→', 'Alt'], 'G throws then');
  assert.deepEqual([p.prompts.labels.tap.RB, p.prompts.labels.RB], ['Q', 'G'], 'COVER, and QUICK THROW when held');
  p.input('mouseup', { button: 2 });
  p.look({ ui: 'menu', map: false });
  const { aim, foot } = p.prompts.labels.game;
  assert.deepEqual([aim.LEFT, aim.UP, aim.DOWN, aim.RT, aim.MENU], ['X', 'ล้อ↑', 'ล้อ↓', foot.RT, 'Esc']);
  assert.deepEqual([aim.tap.RB, aim.RB, foot.tap.RB, foot.RB], ['Q', 'G', undefined, 'Q']);
  assert.equal(foot.LEFT, '←');
});

test('any key or click answers the page when it asks whether somebody is still there', () => {
  const p = page();
  const buttons = [];
  let through = 0;
  p.window.addEventListener('click', () => { through += 1; });
  const button = () => ({ clicks: 0, click() { const before = through; p.input('click'); this.clicks += through - before; } });
  const { querySelectorAll } = p.document;
  p.document.querySelectorAll = (name) => (name === '[role="dialog"] button' ? buttons : querySelectorAll(name));
  const pressed = () => p.poll(16)[0].buttons.some((b) => b.pressed);
  p.capture();
  p.look();
  const [stay, leave] = [button(), button()];
  buttons.push(stay);
  p.down('Space');
  assert.equal(stay.clicks, 1);
  assert.equal(pressed(), false, 'the game does not get that key');
  p.up('Space');
  p.input('mousedown', { button: 0 });
  assert.equal(stay.clicks, 2);
  assert.equal(pressed(), false);
  p.input('mouseup', { button: 0 });
  buttons.push(leave);
  p.down('Space');
  assert.deepEqual([stay.clicks, leave.clicks], [2, 0], 'a question with a choice is for the player');
  assert.equal(pressed(), true);
  p.up('Space');
  buttons.length = 0;
  p.poll(500);
  p.down('Space');
  assert.equal(pressed(), true);
});

test('PC labels follow the situation, rebinds and capture', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  assert.equal(p.prompts.mode, 'auto');
  const shown = (...buttons) => Object.fromEntries(buttons.map((button) => [button, p.prompts.labels[button]]));
  assert.deepEqual(shown('A', 'B', 'X', 'Y', 'first'), { A: 'Space', B: 'Ctrl', X: 'R', Y: 'F', first: 'E' });
  assert.deepEqual({ ...p.prompts.labels.chord }, { 'LS+RS': 'Caps' }, 'Focus');
  assert.deepEqual(shown('LT', 'RT', 'LB', 'RB', 'LS', 'RS', 'L', 'R'), { LT: 'M2', RT: 'M1', LB: 'Tab', RB: 'Q', LS: 'Shift', RS: 'C', L: 'WASD', R: 'เมาส์' });
  assert.deepEqual(shown('UP', 'DOWN', 'LEFT', 'MENU', 'VIEW'), { UP: 'T', DOWN: 'Z', LEFT: '←', MENU: 'Esc', VIEW: 'V' });
  assert.equal(p.prompts.labels.UD, 'ล้อ↕', 'up and down, which is zoom, before the keys for it are up');
  assert.equal(p.prompts.labels.RY, 'เมาส์↕');
  assert.equal(p.prompts.labels.LY, 'WS');
  p.down('KeyT');
  p.up('KeyT');
  p.poll(300);
  p.look({ ui: 'list' });
  assert.deepEqual(shown('RY', 'B'), { RY: '↑↓', B: '⌫' }, 'SCROLL in the messages of the phone');
  assert.equal(p.prompts.labels.LR, '←→', 'left and right on one button: which of the engines, in the repair shop');
  p.poll(4000);
  p.look();
  p.down('F3');
  assert.deepEqual(shown('A', 'B', 'X', 'Y', 'LB', 'LT', 'L', 'R', 'first'), { A: '↵', B: '⌫', X: 'Space', Y: 'F', LB: 'Q', LT: 'PgDn', L: undefined, R: undefined, first: undefined });
  const { foot, drive, fly } = p.prompts.labels.game;
  assert.deepEqual([foot.MENU, drive.MENU, fly.MENU], ['Esc', 'Esc', 'Esc'], 'PAUSE');
  assert.equal(drive.LB, 'Tab', 'opens the weapon wheel in a vehicle too');
  assert.equal(drive.tap.LB, undefined, 'the text "Hold LB" cannot be told from "Press LB", and Tab does both');
  assert.equal(drive.tap.B, 'H', 'a short press of X would not be one: it ducks');
  assert.deepEqual([foot.A, foot.DOWN, foot.R, foot.L], ['Space', 'Z', 'เมาส์', 'WASD'], 'for the pages that tell how to play');
  assert.deepEqual([drive.RT, drive.LT, drive.RB, drive.L, fly.X, fly.L], ['W', 'S', 'M1', 'AD', 'A', '↑←↓→']);
  assert.deepEqual([foot.LS_DOWN, drive.LS_DOWN, fly.LS_DOWN], ['S', 'Ctrl', '↓'], 'one way of the stick has a key of its own, also one with a long name');
  assert.deepEqual([drive.B, drive.tap.B, drive.LEFT, drive.tap.LEFT, drive.RIGHT, drive.tap.RIGHT, foot.RIGHT, foot.tap.RIGHT, foot.LEFT], ['X', 'H', 'Q', '←', 'Alt', '→', 'Alt', 'G', '←'], 'holding and pressing are two commands, or one key does both');
  p.down('F3');
  p.down('F1');
  assert.deepEqual([p.prompts.labels.B, p.prompts.labels.tap.B], ['X', 'H']);
  p.down('AltLeft');
  p.poll(300);
  p.look();
  assert.deepEqual([p.prompts.labels.Y, p.prompts.labels.B, p.prompts.labels.tap.B, p.prompts.labels.RT], ['F', 'X', undefined, 'W'], 'what is open decides first');
  p.up('AltLeft');
  p.poll(300);
  p.look();
  assert.equal(p.prompts.labels.tap.B, 'H');
  p.down('F1');
  p.down('F4');
  assert.equal(p.prompts.mode, 'legend');
  p.down('F4');
  assert.equal(p.prompts.mode, null);
  p.down('F4');
  const profile = sanitize().profiles.gta6;
  profile.keys.foot.RELOAD = ['KeyL'];
  profile.keys.foot.CROUCH = profile.keys.foot.CANCEL = [];
  profile.keys.fly.PITCH_UP = ['ControlLeft', 'Numpad5'];
  p.setProfile(profile);
  assert.equal(p.prompts.labels.X, 'L');
  assert.equal(p.prompts.labels.B, undefined);
  p.down('F3');
  assert.deepEqual([p.prompts.labels.game.fly.LS_DOWN, p.prompts.labels.game.fly.L], ['Ctrl', '↑←→'], 'to take off: the key is on the stick with the arrow down, and stays out of the label of the whole stick');
  p.down('F3');
  p.down('F8');
  assert.equal(p.prompts.mode, null);
});

test('low latency keeps flicks visible for one game frame with no backlog or reversal delay', () => {
  const p = page({ tester: true, lowLatency: true });
  p.capture();
  const move = (movementX) => p.input('mousemove', { movementX, movementY: 0 });
  move(2000);
  assert.equal(p.poll(4)[0].axes[2], 1);
  assert.equal(p.poll()[0].axes[2], 1);
  assert.equal(p.poll(16)[0].axes[2], 1);
  assert.equal(p.poll(18)[0].axes[2], 0);
  move(2000);
  assert.equal(p.poll(16)[0].axes[2], 1);
  move(-10);
  assert.ok(p.poll(1)[0].axes[2] < 0);
  assert.equal(p.poll(34)[0].axes[2], 0);
  const profile = sanitize().profiles.gta6;
  profile.mouse.lowLatency = false;
  p.setProfile(profile);
  p.poll(16);
  move(2000);
  assert.ok(p.poll(16)[0].axes[2] > 0);
  assert.ok(p.poll(16)[0].axes[2] > 0);
});

test('250 Hz reads cannot erase a 125 Hz turn or double-count compatibility mouse events', () => {
  const p = page({ tester: true, lowLatency: true });
  p.capture();
  const move = (movementX) => {
    p.input('pointerrawupdate', { movementX, movementY: 0 });
    p.input('mousemove', { movementX, movementY: 0 });
  };
  let total = 0;
  for (let i = 0; i < 100; i++) {
    if (i % 2 === 0) move(6);
    const turn = p.poll(4)[0].axes[2];
    assert.ok(turn > 0);
    if (i >= 10) total += 218 * turn ** 3 * 0.004;
  }
  const expected = 45 * 6 * 360 * 2.54 / 800 / 20;
  assert.ok(Math.abs(total - expected) < expected * 0.01);
  assert.equal(p.poll(8)[0].axes[2], 0); // 12 ms since the last non-empty read
  move(1);
  assert.ok(p.poll(1)[0].axes[2] > 0);
  p.input('blur');
  assert.equal(p.poll(1)[0].axes[2], 0);
  p.capture();
  p.capture();
  p.input('mousemove', { movementX: -2, movementY: 0 });
  assert.ok(p.poll(1)[0].axes[2] < 0);
});

test('brief taps survive one poll interval and clearing a modifier invalidates the cached stick', () => {
  const p = page({ tester: true });
  p.capture();
  p.down('Space');
  p.up('Space');
  assert.equal(p.poll(49)[0].buttons[0].pressed, true);
  assert.equal(p.poll(1)[0].buttons[0].pressed, false);
  p.down('KeyW');
  assert.equal(p.poll(16)[0].axes[1], -1);
  p.input('keyup', { code: 'MetaLeft', key: 'Meta' });
  assert.equal(p.poll()[0].axes[1], 0);
});

test('while the keys are taken the page below gets none of them, those without a command too', () => {
  const p = page(), reached = [];
  for (const type of ['keydown', 'keyup']) p.window.addEventListener(type, ({ code }) => reached.push(`${type} ${code}`));
  const press = (...codes) => { for (const code of codes) { p.down(code); p.up(code); } return reached.splice(0); };
  assert.equal(press('ArrowDown', 'Enter').length, 4, 'before that the page is an ordinary one');
  p.capture();
  reached.splice(0);
  assert.deepEqual(press('KeyW', 'CapsLock', 'ArrowDown', 'Enter', 'NumLock', 'PageDown'), []);
});

test('low latency tunes only paired audio and video and reports separate input and decode times', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const audio = { track: { kind: 'audio' }, jitterBufferTarget: 30 };
  const chat = { track: { kind: 'audio' }, jitterBufferTarget: 40 };
  const video = { track: { kind: 'video' }, jitterBufferTarget: null };
  let reads = 0;
  class Peer extends EventTarget {
    connectionState = 'connected';
    getReceivers() { return [audio, chat, video, { track: { kind: 'video' } }]; }
    async getStats() {
      reads++;
      return new Map([
        ['pair', { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.008 }],
        ['codec', { mimeType: 'video/H264' }],
        ['vid', { type: 'inbound-rtp', kind: 'video', id: 'v', codecId: 'codec', frameHeight: 1080,
          framesDropped: reads, timestamp: reads * 1000, totalProcessingDelay: reads * 0.8, framesDecoded: reads * 50,
          jitterBufferEmittedCount: reads * 50, jitterBufferDelay: reads * 0.7 }],
      ]);
    }
    close() {}
  }
  let frame;
  const player = {
    videoWidth: 1920,
    requestVideoFrameCallback(callback) { frame = callback; return 123; },
    cancelVideoFrameCallback(id) { assert.equal(id, 123); frame = null; },
  };
  const p = page({ lowLatency: true, Peer, videos: [player] });
  p.capture();
  p.down('F6');
  const peer = new p.window.RTCPeerConnection();
  peer.dispatchEvent(new Event('connectionstatechange'));
  await setImmediate();
  assert.equal(video.jitterBufferTarget, 0);
  assert.equal(audio.jitterBufferTarget, 30);
  const streams = [{ getVideoTracks: () => [video.track], getAudioTracks: () => [audio.track] }];
  peer.dispatchEvent(Object.assign(new Event('track'), { streams }));
  assert.equal(audio.jitterBufferTarget, 0);
  assert.equal(chat.jitterBufferTarget, 40);
  for (const timeStamp of [100, 102]) {
    const event = new Event('pointerrawupdate');
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    p.window.dispatchEvent(Object.assign(event, { movementX: 4, movementY: 0 }));
  }
  p.poll(6);
  frame(140, { receiveTime: 118, expectedDisplayTime: 144 });
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.match(p.elements.div.textContent, /Ping 8 ms.*รอในบัฟเฟอร์ 14 ms/s);
  assert.match(p.elements.div.textContent, /H264 1080p ตก 1 เฟรม/);
  assert.match(p.elements.div.textContent, /รับถึงถอดรหัสเสร็จ 16 ms/);
  assert.match(p.elements.div.textContent, /แพ็กเก็ตสุดท้ายถึงเวลาฉายโดยประมาณ 26 ms/);
  assert.match(p.elements.div.textContent, /เมาส์ถึงอ่านจอย เฉลี่ย 6.0 ms/);
  assert.doesNotMatch(p.elements.div.textContent, /NaN|Infinity/);
  p.setProfile(sanitize().profiles.gta6);
  assert.equal(video.jitterBufferTarget, null);
  assert.equal(audio.jitterBufferTarget, 30);
  assert.equal(chat.jitterBufferTarget, 40);
  peer.close();
  assert.equal(frame, null);
});

test('the labels hear which keys are down, by the names that they have', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  p.down('KeyW'); p.down('ShiftLeft');
  assert.deepEqual(p.pressed, ['W', 'Shift']);
  p.input('mousedown', { button: 0 });
  p.up('KeyW');
  assert.deepEqual(p.pressed, ['Shift', 'M1']);
  p.input('wheel', { deltaY: 100 });
  assert.deepEqual(p.pressed, ['Shift', 'M1', 'ล้อ↓']);
  t.mock.timers.tick(80);
  assert.deepEqual(p.pressed, ['Shift', 'M1'], 'a notch of the wheel is soon over');
  p.window.dispatchEvent(new Event('blur'));
  assert.deepEqual(p.pressed, []);
});

test('F6 tells the keys in use from what the app makes of the game, and what that rests on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  const box = p.elements.div;
  const press = (code) => { p.down(code); p.up(code); p.look(); return box.textContent; };
  assert.match(press('F6'), /UNKNOWN/);
  await p.poll()[0].vibrationActuator.playEffect('dual-rumble', { duration: 20, strongMagnitude: 0.5 });
  assert.match(press('KeyF'), /^เดินเท้า\nENTERING_VEHICLE · รอยืนยัน .*คำสั่งสั่น 1$/);
  assert.match(press('F1'), /^รถและเรือ\nIN_VEHICLE · เลือกเอง/);
  assert.match(press('KeyF'), /^เดินเท้า\nEXITING_VEHICLE/);
  press('F2');
  assert.match(press('F1'), /^เดินเท้า\nON_FOOT · เลือกเอง/);
  press('F6');
  assert.equal(box.hidden, true);
});

test('while playing the corner tells the keys in use for a moment only: the money of the game is there', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  const box = p.elements.div;
  const after = (ms) => { p.poll(ms); t.mock.timers.tick(ms); return box.hidden; };
  assert.deepEqual([box.textContent, box.hidden], ['เดินเท้า', false]);
  assert.equal(after(3100), true);
  p.down('F1');
  assert.deepEqual([box.textContent, box.hidden], ['รถและเรือ', false], 'other keys');
  p.look({ ui: 'list' });
  assert.deepEqual([box.textContent, box.hidden], ['เมนู', true], 'a menu shows what it is, and has text of its own there');
  for (let i = 0; i < 3; i++) { p.poll(400); p.look(); }
  assert.deepEqual([box.textContent, box.hidden], ['รถและเรือ', true], 'the same keys as before the menu');
  p.down('F6');
  assert.equal(after(5000), false, 'with details it stays');
});

test('the button that the page keeps in the corner is not over the health of the game while playing', () => {
  const p = page(), corner = { style: { visibility: '' } };
  p.document.elementFromPoint = (x, y) => (x < 40 && y < 40 ? { closest: (what) => (what === 'button' ? corner : null) } : null);
  p.capture();
  assert.equal(corner.style.visibility, 'hidden');
  p.down('F8');
  assert.equal(corner.style.visibility, '');
});
