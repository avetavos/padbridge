'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld } = require('./world');
const { startGame } = require('./game');

const MAP = { map: true }, CAR = { map: true, card: true, panel: true };

/** Shows the same picture for some milliseconds, and tells what the app makes of it. */
function show(w, cues, ms) {
  for (let t = 0; t < ms; t += 60) {
    w.advance(60);
    w.api.saw({ ui: null, map: false, clock: false, card: false, panel: false, air: false, bars: false, blank: false, ...cues });
  }
  return w.api.gameState();
}

test('F6 follows the player through the doors of a car, and says what that rests on', async () => {
  const world = await makeWorld();
  assert.deepEqual([world.api.gameState().state, world.api.gameState().reason], ['UNKNOWN', 'stale']);
  const game = startGame(world);
  const now = () => { const { state, confidence, reason, layer } = world.api.gameState(); return [state, confidence, reason, layer]; };
  game.wait(2500);
  assert.deepEqual(now(), ['ON_FOOT', 'high', 'noMap', 'foot']);
  game.tap('KeyF');
  assert.deepEqual(now(), ['ENTERING_VEHICLE', 'pending', 'door', 'foot']);
  game.wait(9000);
  assert.deepEqual(now(), ['IN_VEHICLE', 'high', 'card', 'drive']);
  game.tap('KeyF');
  assert.deepEqual(now(), ['EXITING_VEHICLE', 'pending', 'door', 'foot'], 'W walks already');
  game.wait(800);
  assert.deepEqual(now(), ['ON_FOOT', 'high', 'exit', 'foot']);
  game.wait(4000);
  assert.deepEqual(now(), ['ON_FOOT', 'high', 'noMap', 'foot']);
  world.escape();
  game.wait(1500);
  assert.equal(now()[0], 'MENU');
});

test('door input and rumble alone never turn walking into throttle', async () => {
  const w = await makeWorld();
  assert.equal(show(w, {}, 1800).state, 'ON_FOOT');
  w.down('KeyW');
  w.tap('KeyF');
  const motor = w.pad().vibrationActuator;
  for (const opts of [{ duration: 200, weakMagnitude: 1 }, { duration: 0, strongMagnitude: 1 }, { duration: 20 }, undefined]) {
    assert.equal(await motor.playEffect('dual-rumble', opts), 'complete');
  }
  const state = show(w, {}, 5400);
  assert.equal(state.state, 'ON_FOOT');
  assert.equal(state.rumbleCount, 1);
  assert.deepEqual(w.using(), ['LY']);
  w.tap('F8');
  assert.equal(w.api.gameState().rumbleCount, 0);
});

test('a mission map returning from a fade cannot confirm entry', async () => {
  const w = await makeWorld();
  w.down('KeyW');
  show(w, MAP, 720);
  show(w, { blank: true }, 720);
  w.tap('KeyF');
  show(w, {}, 60);                               // one missed map as the picture comes back
  show(w, MAP, 900);
  assert.ok(!w.using().includes('RT'));
});

test('a place picked by hand stands against the picture until F, or until Z asks the game', async () => {
  const w = await makeWorld();
  show(w, {}, 1800);
  w.down('KeyW');
  for (const key of ['F1', 'F2']) {
    w.tap(key);
    show(w, {}, 5400);
    assert.deepEqual(w.using(), ['RT'], `${key}, and no map anywhere`);
    w.tap('F1');
    if (key === 'F2') assert.equal(w.api.gameState().layer, 'foot');
    show(w, CAR, 1080);
    show(w, {}, 540);
    assert.equal(show(w, CAR, 1080).confidence, 'manual');
    assert.deepEqual(w.using(), ['LY'], `${key} and back, whatever looks like a card`);
  }
  w.tap('KeyZ');
  assert.equal(show(w, CAR, 540).reason, 'card', 'Z');
  assert.deepEqual(w.using(), ['RT']);
  w.tap('F1');
  w.tap('KeyF');
  assert.equal(show(w, CAR, 540).reason, 'card', 'F');
  assert.deepEqual(w.using(), ['RT']);
});

test('a place picked by hand does not hand its certainty on', async () => {
  const w = await makeWorld();
  show(w, CAR, 540);
  w.tap('F1');
  assert.equal(w.api.gameState().confidence, 'manual');
  w.tap('KeyF');
  const failed = show(w, MAP, 5400);
  assert.equal(failed.layer, 'foot');
  assert.equal(failed.reason, 'noCard', 'the game was asked');
});

test('a long freeze, blank frames or a lost focus cannot return W to throttle on the way out', async () => {
  for (const interruption of ['stall', 'blank', 'blur']) {
    const w = await makeWorld();
    assert.equal(show(w, CAR, 540).state, 'IN_VEHICLE');
    w.down('KeyW');
    assert.deepEqual(w.using(), ['RT']);
    w.tap('KeyF');
    if (interruption === 'blank') show(w, { blank: true }, 5400); else w.advance(5200);
    assert.equal(w.api.gameState().state, 'UNKNOWN');
    assert.deepEqual(w.using(), ['LY'], interruption);
    if (interruption === 'blur') {
      w.fire('blur');
      assert.deepEqual(w.using(), []);
      w.fire('focus');
      w.down('KeyW');
    }
    show(w, CAR, 60);
    assert.deepEqual(w.using(), ['LY'], `the first picture after ${interruption} can be an old one`);
    assert.equal(show(w, {}, 720).state, 'ON_FOOT');
    assert.deepEqual(w.using(), ['LY']);
  }
});

test('if getting out failed, fresh pictures of the card give W its throttle back', async () => {
  const w = await makeWorld();
  show(w, CAR, 540);
  w.down('KeyW');
  w.tap('KeyF');
  w.advance(5000);
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(show(w, CAR, 60).state, 'UNKNOWN');
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(show(w, CAR, 540).reason, 'card');
  assert.deepEqual(w.using(), ['RT']);
  assert.equal(w.pad().axes[1], 0);
});

// ── The ring of a lock ──
const RING = { breakIn: true }, CLEAR = { breakIn: false };
const drag = (w) => w.fire('pointerrawupdate', { movementX: 50, movementY: 0 });
const angle = (w) => w.pad().axes.slice(2);

for (const lowLatency of [false, true]) {
  test(`the ring of a lock takes the mouse once it stays, and leaves the rest alone (low latency ${lowLatency})`, async () => {
    const w = await makeWorld({ autoBreakIn: true, lowLatency });
    w.down('KeyW');
    show(w, RING, 60);
    drag(w);
    w.wait(400);
    assert.deepEqual(angle(w), [0, 0], 'one glimpse cannot latch the camera');
    show(w, CLEAR, 240);
    assert.equal(show(w, RING, 240).state, 'BREAK_IN');
    assert.deepEqual(w.using(), ['LY'], 'seeing it never sends anything');
    drag(w);
    show(w, CLEAR, 60);
    assert.deepEqual(w.pad().axes, [0.005, -1, 1, 0], 'one miss is nothing');
    show(w, RING, 60);
    w.down('ArrowRight');
    w.wait(160);
    w.up('ArrowRight');
    const [, y] = angle(w);
    assert.ok(y > 0);
    w.fire('wheel', { deltaY: 120 });
    assert.ok(angle(w)[1] > y);
    assert.deepEqual(w.using(), ['LY', 'RX', 'RY'], 'no D-pad and no weapon');
    show(w, CLEAR, 240);
    assert.deepEqual(w.using(), ['LY']);
    drag(w);
    w.wait(400);
    assert.deepEqual(w.using(), ['LY'], 'the camera comes to rest');
  });
}

test('the ring is over when the pictures stop, and T goes on by itself', async () => {
  const w = await makeWorld({ autoBreakIn: true });
  show(w, RING, 240);
  drag(w);
  assert.deepEqual(angle(w), [1, 0]);
  w.advance(700);
  assert.deepEqual(angle(w), [0, 0]);
  show(w, RING, 240);
  drag(w);
  w.pad();
  w.down('KeyT');
  w.advance(700);
  assert.deepEqual(angle(w), [1, 0]);
  show(w, RING, 240);
  w.up('KeyT');
  assert.deepEqual(angle(w), [1, 0]);
});

test('F1 turns down the ring on screen until it is gone, and aiming or a menu ends it at once', async () => {
  const w = await makeWorld({ autoBreakIn: true });
  show(w, RING, 240);
  w.tap('F1');
  assert.equal(show(w, RING, 360).layer, 'foot', 'and does not switch to a vehicle');
  drag(w);
  w.wait(240);
  assert.deepEqual(angle(w), [0, 0]);
  show(w, CLEAR, 240);
  show(w, RING, 240);
  drag(w);
  w.wait(100);
  assert.deepEqual(angle(w), [1, 0]);
  w.fire('mousedown', { button: 2 });
  assert.equal(show(w, RING, 360).state, 'AIMING');
  assert.deepEqual(w.using(), ['LT']);
  w.fire('mouseup', { button: 2 });
  show(w, { ui: 'list' }, 60);
  assert.notEqual(show(w, RING, 60).state, 'BREAK_IN', 'it has to stay again');
});

test('the ring can be turned off, and the card of a vehicle wins', async () => {
  const off = await makeWorld({ autoBreakIn: false });
  show(off, RING, 240);
  drag(off);
  off.wait(250);
  assert.deepEqual(angle(off), [0, 0]);
  const w = await makeWorld({ autoBreakIn: true });
  show(w, {}, 1800);
  w.tap('KeyF');
  w.down('KeyW');
  show(w, { ...CAR, ...RING }, 360);
  assert.deepEqual(w.using(), ['RT']);
  drag(w);
  w.wait(250);
  assert.deepEqual(w.using(), ['RT']);
  w.tap('F1');
  show(w, { ...CAR, ...RING }, 360);
  drag(w);
  w.wait(250);
  assert.deepEqual(w.using(), ['LY'], 'nor can the ring of a car without a key undo F1, or latch the camera');
});

test('the middle of the picture is searched for a ring only on foot, with nothing open', async () => {
  assert.equal((await makeWorld({ autoBreakIn: false })).api.looksFor().ring, false);
  const w = await makeWorld();
  for (const [key, ring] of [['F4', true], ['F4', true], ['F3', false], ['KeyW', true], ['F1', false], ['F1', true], ['F2', false], ['F1', true], ['F8', false]]) {
    w.tap(key);
    assert.equal(w.api.looksFor().ring, ring, key);
  }
});
