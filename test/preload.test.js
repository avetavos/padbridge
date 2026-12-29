'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { setImmediate } = require('node:timers/promises');
const { sanitize } = require('../src/config');

const preload = readFileSync(require.resolve('../src/preload'), 'utf8');

// Drive the installed Gamepad API through browser events, with a manual clock.
function page({ lowLatency = false, tester = false, realPads = [], videos = [], Peer } = {}) {
  let now = 100;
  const window = new EventTarget();
  window.RTCPeerConnection = Peer;
  const document = new EventTarget();
  document.querySelectorAll = (name) => name === 'video' ? videos : [];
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
    executeInMainWorld({ func, args }) { func(...args); },
    exposeInMainWorld() {},
  };
  let onProfile;
  const initial = sanitize().profiles.gta6;
  initial.mouse.lowLatency = lowLatency;
  const ipcRenderer = {
    sendSync: (type) => type === 'profile:get' ? initial : { keys: require('../src/keynames') },
    send() {},
    on(type, fn) { if (type === 'profile:changed') onProfile = fn; },
  };
  let prompts;
  runInNewContext(preload, {
    updatePadPrompts(mode, labels, autoBreakIn, watchMenu) { prompts = { mode, labels, autoBreakIn, watchMenu }; },
    require: () => ({ contextBridge, ipcRenderer }),
    location: tester ? { protocol: 'file:' } : { protocol: 'https:', hostname: 'www.xbox.com' },
    window, document, navigator, Navigator, Gamepad: class {}, HTMLElement: class {},
    Event, CustomEvent, performance: { now: () => now }, setTimeout, clearTimeout,
  });
  const input = (type, props) => {
    const event = new Event(type);
    Object.defineProperty(event, 'timeStamp', { value: now });
    return window.dispatchEvent(Object.assign(event, props));
  };
  return {
    window, elements, input,
    setProfile(profile) { onProfile(null, profile); },
    down: (code) => input('keydown', { code }),
    up: (code) => input('keyup', { code }),
    poll(ms = 0) { now += ms; return navigator.getGamepads(); },
    get prompts() { return prompts; },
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
  assert.deepEqual([...released.axes], [0, -1, 0, 0]);
  assert.equal(released.timestamp - held.timestamp, 34);
  p.input('blur');
  assert.deepEqual([...p.poll()[1].axes], [0, 0, 0, 0]);
});

test('repeated polls keep held input private and remap it on a layer switch', () => {
  const p = page({ tester: true });
  p.capture();
  p.down('KeyW');
  p.down('ShiftLeft');
  const [pad] = p.poll();
  pad.axes[1] = 0;
  pad.buttons[10].pressed = false;
  const [held] = p.poll(50);
  assert.deepEqual([...held.axes], [0, -1, 0, 0]);
  assert.equal(held.buttons[10].pressed, true);
  p.up('ShiftLeft');
  p.down('KeyZ');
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
  assert.equal(stick(8), 0.24);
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
  assert.equal(p.poll(79)[0].buttons[12].pressed, true);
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
  p.down('Digit1');
  p.up('Digit1');
  assert.equal(p.poll()[0].buttons[4].pressed, true);
  assert.equal(p.window.hasPendingPadInput(), true);
  assert.deepEqual([...p.poll(349)[0].axes], [0, 0, 0, 0]);
  assert.deepEqual([...p.poll(1)[0].axes], [0, 0, 0, -1]);
  const [end] = p.poll(360);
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
  p.down('KeyT');
  p.input('mousemove', { movementX: 30, movementY: 0 }); // 0.95 mm at 800 DPI
  assert.deepEqual([...p.poll(4)[0].axes], [0, 0, 1, 0]);
  p.input('wheel', { deltaY: 100 });
  const [pad] = p.poll(200);
  assert.ok(pad.buttons.every((button) => !button.pressed));
  assert.ok(Math.abs(Math.atan2(pad.axes[3], pad.axes[2]) - Math.PI / 36) < 1e-9);
  p.input('wheel', { deltaY: -100 });
  assert.ok(Math.abs(p.poll(4)[0].axes[3]) < 1e-9);
  p.up('KeyT');
  assert.deepEqual([...p.poll()[0].axes], [0, 0, 0, 0]);
  p.input('wheel', { deltaY: 100 });
  assert.equal(p.poll()[0].buttons[6].pressed, true);
});

test('holding Alt and an arrow rotates the stick at a fixed speed and releasing the arrow holds the angle', () => {
  for (const ms of [4, 16]) {
    const p = page({ tester: true });
    p.capture();
    p.down('AltLeft');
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
    p.up('AltLeft');
    assert.deepEqual([...p.poll()[0].axes], [0, 0, 0, 0]);
    p.up('ArrowLeft');
    p.down('ArrowLeft');
    assert.equal(p.poll()[0].buttons[14].pressed, true);
  }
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

test('GTA VI desktop controls follow the Xbox Default layout and vehicle state', () => {
  const p = page({ tester: true });
  p.capture();
  function press(code, ...buttons) {
    p.down(code);
    const state = p.poll(50)[0];
    assert.deepEqual([...state.buttons].flatMap((b, i) => b.pressed ? [i] : []), buttons, code);
    p.up(code);
    return [...state.axes];
  }
  press('ShiftLeft', 10);
  press('Space', 0);
  press('ControlLeft', 1);
  press('KeyR', 2);
  press('KeyE', 15);
  press('KeyX', 0);
  p.input('mousedown', { button: 2 });
  press('KeyX', 6, 14);
  p.input('mouseup', { button: 2 });
  for (const [button, ids] of [[1, [11]], [3, [10, 11]], [4, [5]]]) {
    p.input('mousedown', { button });
    assert.deepEqual([...p.poll(50)[0].buttons].flatMap((b, i) => b.pressed ? [i] : []), ids);
    p.input('mouseup', { button });
  }
  p.down('AltLeft');
  p.input('mousemove', { movementX: -500, movementY: 0 });
  const [radial] = p.poll(50);
  assert.equal(radial.buttons.some((b) => b.pressed), false);
  assert.equal(radial.axes[2], -1);
  p.up('AltLeft');
  assert.equal(p.poll(10)[0].axes[2], 0);
  press('KeyF', 3);
  press('KeyZ'); // tester has no vehicle picture
  press('KeyW', 7);
  press('KeyS', 6);
  press('KeyN', 10);
  press('Space', 0);
  press('KeyH', 1);
  assert.ok(press('KeyA')[0] < 0);
  press('KeyB');
  assert.ok(press('ShiftRight')[1] < 0);
  assert.ok(press('ControlLeft')[1] > 0);
  press('KeyQ', 2);
  press('KeyE', 1);
  press('KeyG', 10);
  press('Space', 5);
  press('F5');
  assert.deepEqual(press('KeyW'), [0, -1, 0, 0]);
});

test('GTA VI shows the menu layer and resumes movement on the first WASD press', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page({ lowLatency: true });
  p.capture();
  for (const [code, x, y] of [['KeyW', 0, -1], ['KeyA', -1, 0], ['KeyS', 0, 1], ['KeyD', 1, 0]]) {
    p.down('F3');
    p.up('F3');
    assert.equal(p.elements.div.textContent, 'เมนู');
    p.down('ArrowUp');
    assert.equal(p.poll(50)[0].buttons[12].pressed, true);
    p.up('ArrowUp');
    p.input('mousedown', { button: 0 });
    p.down(code);
    const [pad] = p.poll();
    assert.deepEqual([...pad.axes], [x, y, 0, 0]);
    assert.ok(pad.buttons.every((button) => !button.pressed));
    assert.equal(p.elements.div.textContent, 'เดินเท้า');
    p.input('mouseup', { button: 0 });
    p.up(code);
    assert.deepEqual([...p.poll(60)[0].axes], [0, 0, 0, 0]);
  }
  p.down('KeyZ');
  p.down('F3');
  p.down('KeyW');
  assert.equal(p.poll()[0].buttons[7].pressed, true);
  assert.equal(p.elements.div.textContent, 'ยานพาหนะ');
  p.down('F5');
  assert.equal(p.poll()[0].axes[1], -1);
  assert.equal(p.poll()[0].buttons[7].pressed, false);
});

test('F6 distinguishes control bindings from estimated game state and the source of a decision', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  const box = p.elements.div;
  p.down('F6');
  assert.match(box.textContent, /UNKNOWN/);
  await p.poll()[0].vibrationActuator.playEffect('dual-rumble', { duration: 20, strongMagnitude: 0.5 });
  p.down('KeyF');
  assert.match(box.textContent, /เดินเท้า\nENTERING_VEHICLE · รอยืนยัน .*คำสั่งสั่น 1/);
  p.up('KeyF');
  p.down('KeyZ');
  assert.match(box.textContent, /IN_VEHICLE · เลือกเอง/);
  p.down('KeyF');
  assert.match(box.textContent, /กำลังลงรถ · เดิน\nEXITING_VEHICLE/);
  p.down('F5');
  assert.match(box.textContent, /ON_FOOT · เลือกเอง/);
  p.down('F6');
  assert.equal(box.hidden, true);
});

test('F4 hides labels while allowing a short menu check on pause', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  p.down('F4');
  p.down('F4');
  assert.equal(p.prompts.mode, null);
  assert.equal(p.prompts.watchMenu, false);
  p.down('KeyP');
  assert.equal(p.prompts.mode, null);
  assert.equal(p.prompts.watchMenu, true);
  p.input('blur');
  assert.equal(p.prompts.watchMenu, false);
});

test('PC labels follow in-game and menu assignments, rebinds and capture', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  assert.equal(p.prompts.mode, 'auto');
  assert.deepEqual({ ...p.prompts.labels }, { A: 'Enter', B: '⌫', X: 'R', Y: 'F' });
  p.down('F3');
  assert.equal(p.prompts.labels.X, 'Space');
  p.down('Space');
  assert.equal(p.poll(50)[0].buttons[2].pressed, true);
  p.up('Space');
  p.down('F3');
  p.down('F4');
  assert.equal(p.prompts.mode, 'legend');
  p.down('F4');
  assert.equal(p.prompts.mode, null);
  p.down('F4');
  const profile = sanitize().profiles.gta6;
  profile.foot.X = ['KeyU'];
  profile.foot.B = [];
  p.setProfile(profile);
  assert.equal(p.prompts.labels.X, 'U');
  assert.equal(p.prompts.labels.B, undefined);
  p.down('F8');
  assert.equal(p.prompts.mode, null);
});

test('the optional centre scan runs only on foot, independently of the prompt display', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  p.capture();
  assert.equal(p.prompts.autoBreakIn, false);
  const profile = sanitize().profiles.gta6;
  profile.mouse.autoBreakIn = true;
  p.setProfile(profile);
  assert.equal(p.prompts.autoBreakIn, true);
  for (const [code, expected] of [
    ['F4', true], ['F4', true], ['F3', false], ['KeyW', true],
    ['KeyZ', false], ['F5', true], ['KeyB', false], ['F5', true],
  ]) {
    p.down(code);
    p.up(code);
    assert.equal(p.prompts.autoBreakIn, expected, code);
  }
  p.input('blur');
  assert.equal(p.prompts.autoBreakIn, false);
  p.input('focus');
  assert.equal(p.prompts.autoBreakIn, true);
  p.down('F8');
  assert.equal(p.prompts.autoBreakIn, false);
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
