'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld, load } = require('./world');

const map = { map: true };
const car = { ...map, card: true };

function observe(w, cues, count = 1) {
  for (let i = 0; i < count; i++) {
    w.advance(180);
    w.api.saw({ map: false, clock: false, card: false, ...cues });
  }
  return w.api.gameState();
}

test('door input and rumble alone never turn walking into throttle', async () => {
  const w = await makeWorld();
  assert.equal(w.api.gameState().state, 'UNKNOWN');
  assert.equal(observe(w, {}, 3).state, 'ON_FOOT');
  w.down('KeyW');
  w.tap('KeyF');
  assert.equal(w.api.gameState().state, 'ENTERING_VEHICLE');
  const motor = w.pad().vibrationActuator;
  for (const opts of [{ duration: 200, weakMagnitude: 1 }, { duration: 0, strongMagnitude: 1 }, { duration: 20 }]) {
    assert.equal(await motor.playEffect('dual-rumble', opts), 'complete');
  }
  const state = observe(w, {}, 30);
  assert.equal(state.state, 'ON_FOOT');
  assert.equal(state.rumbleCount, 1);
  assert.deepEqual(w.using(), ['LY']);
  w.tap('F8');
  assert.equal(w.api.gameState().rumbleCount, 0);
});

test('a new map needs a baseline, while an observed vehicle card is stronger evidence', async () => {
  const w = await makeWorld();
  w.tap('KeyF');
  w.down('KeyW');
  observe(w, map, 6);
  assert.deepEqual(w.using(), ['LY'], 'unknown whether the mission map was already there');
  observe(w, {}, 4);
  w.tap('KeyF');
  assert.equal(observe(w, map, 3).reason, 'doorMap');
  assert.deepEqual(w.using(), ['RT']);
  w.tap('KeyF');
  assert.equal(w.api.gameState().state, 'EXITING_VEHICLE');
  assert.equal(observe(w, {}, 3).state, 'ON_FOOT');
  assert.equal(observe(w, car, 2).confidence, 'pending');
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(observe(w, car).confidence, 'high');
  assert.deepEqual(w.using(), ['RT']);
});

test('a mission map returning from a fade cannot confirm entry', async () => {
  const w = await makeWorld();
  w.down('KeyW');
  observe(w, map, 4);
  observe(w, { unusable: true }, 4);
  w.tap('KeyF');
  observe(w, {}); // one missed map during fade-in
  observe(w, map, 5);
  assert.deepEqual(w.using(), ['LY']);
});

test('a manually corrected layer cannot inherit confidence from the previous vehicle', async () => {
  const w = await makeWorld();
  observe(w, car, 3);
  w.tap('F5');
  assert.equal(w.api.gameState().confidence, 'manual');
  w.tap('KeyF');
  const failed = observe(w, map, 30);
  assert.equal(failed.layer, 'foot');
  assert.equal(failed.state, 'UNKNOWN');
  assert.notEqual(failed.reason, 'card');
});

test('a long freeze, blank frames or a replaced stream cannot return W to throttle on exit', async () => {
  for (const interruption of ['stall', 'blank', 'stream', 'blur']) {
    const w = await makeWorld();
    assert.equal(observe(w, car, 3).state, 'IN_VEHICLE');
    w.down('KeyW');
    assert.deepEqual(w.using(), ['RT']);
    w.tap('KeyF');
    if (interruption === 'blank') observe(w, { unusable: true }, 30);
    else w.advance(5200);
    assert.equal(w.api.gameState().state, 'UNKNOWN');
    assert.deepEqual(w.using(), ['LY'], interruption);
    if (interruption === 'blur') {
      w.fire('blur');
      assert.deepEqual(w.using(), []);
      w.fire('focus');
      w.down('KeyW');
    }
    observe(w, { ...car, newStream: interruption === 'stream' });
    assert.deepEqual(w.using(), ['LY'], 'a single frame after ' + interruption);
    assert.equal(observe(w, {}, 4).state, 'ON_FOOT');
    assert.deepEqual(w.using(), ['LY']);
  }
});

test('if exiting failed, consecutive fresh vehicle frames can restore held throttle', async () => {
  const w = await makeWorld();
  observe(w, car, 3);
  w.down('KeyW');
  w.tap('KeyF');
  w.advance(5000);
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(observe(w, car).state, 'UNKNOWN');
  const sample = w.now;
  observe(w, { ...car, sampled: sample }, 3);
  assert.deepEqual(w.using(), ['LY']);
  const restored = observe(w, car, 3);
  assert.equal(restored.reason, 'card');
  assert.deepEqual(w.using(), ['RT']);
  assert.equal(w.pad().axes[1], 0);
});

test('a menu concealing the HUD freezes the bindings until the button stack clears', async () => {
  for (const inVehicle of [true, false]) {
    const w = await makeWorld({ autoBreakIn: true });
    observe(w, inVehicle ? car : {}, 3);
    w.down('KeyW');
    const before = w.using();
    const obscured = { menu: true, breakIn: true, ...(inVehicle ? { unusable: true } : car) };
    assert.notEqual(observe(w, obscured).state, 'MENU');
    assert.equal(observe(w, obscured).state, 'MENU');
    w.tap('KeyF'); // Y in a menu is not a vehicle request
    observe(w, obscured, 40);
    assert.deepEqual(w.using(), before);
    const clear = { menu: false, ...(inVehicle ? map : {}) };
    assert.equal(observe(w, clear).state, 'MENU');
    assert.notEqual(observe(w, clear).state, 'MENU');
    observe(w, clear, 10);
    assert.deepEqual(w.using(), before);
  }
});

test('aim overrides panel detection and a menu breaks a sequence of lock ring hits', async () => {
  const w = await makeWorld({ autoBreakIn: true });
  w.down('KeyW');
  w.fire('mousedown', { button: 2 });
  assert.equal(observe(w, car, 8).state, 'AIMING');
  assert.deepEqual(w.using(), ['LT', 'LY']);
  w.fire('mouseup', { button: 2 });
  const ring = { breakIn: true };
  observe(w, ring);
  observe(w, { menu: true });
  assert.notEqual(observe(w, { ...ring, menu: false }).state, 'BREAK_IN');
  assert.equal(observe(w, ring).state, 'BREAK_IN');
  w.advance(800);
  assert.equal(w.api.gameState().state, 'UNKNOWN');
});

test('a nearly uniform HUD crop is unusable even when decoded frames keep arriving', () => {
  const findHud = new Function('return (' + load('findHud') + ')')();
  const grey = new Uint8Array(640 * 400);
  for (const value of [0, 64, 249]) {
    grey.fill(value);
    for (let i = 0; i < grey.length; i += 7) grey[i] += 5;
    assert.equal(findHud(grey).unusable, true);
  }
});
