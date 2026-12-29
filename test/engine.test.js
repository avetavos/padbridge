'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld, load } = require('./world');

const NOTHING = { map: false, clock: false, card: false };
const MAP = { map: true, clock: false, card: false };
/** Show the same picture for a while; the watcher looks five times a second. */
const show = (world, seen, ms) => { for (let t = 0; t < ms; t += 200) { world.wait(200); world.api.saw(seen); } };
const drives = (world) => { world.down('KeyW'); const on = world.using(); world.up('KeyW'); world.wait(200); return on.includes('RT'); };

/** Play a game that reads the stick once per frame; returns how far the camera turned. */
function turn(world, { fps, ms, speed, model: { deadzone, maxTurn, curve } }) {
  let camera = 0, frame = world.now + 7, event = world.now, left = 0;
  const perCount = (360 * 2.54) / (30 * 800);
  const steps = [];
  const end = world.now + ms;
  world.wait(ms + 400, 4, (now) => {
    while (event <= now && event < end) { left += (speed * 8) / 1000 / perCount; const count = Math.trunc(left); left -= count; if (count) world.fire('pointerrawupdate', { movementX: count, movementY: 0, timeStamp: event }); event += 8; }
    if (now < frame) return;
    const stick = world.pad().axes[2];
    const step = (Math.sign(stick) * maxTurn * Math.max(0, (Math.abs(stick) - deadzone) / (1 - deadzone)) ** curve) / fps;
    camera += step;
    steps.push(step);
    frame += 1000 / fps;
  });
  return { camera, steps };
}

for (const fps of [30, 60]) {
  for (const speed of [4, 40, 160]) {
    test(`the camera turns as far as the mouse says, evenly: ${speed} deg/s at ${fps} fps`, async () => {
      const model = { deadzone: 0.1, maxTurn: 220, curve: 3 };
      const world = await makeWorld({ ...model, dpi: 800, cm360: 30, fps });
      const { camera, steps } = turn(world, { fps, ms: 1500, speed, model });
      assert.ok(Math.abs(camera / (speed * 1.5) - 1) < 0.03, `turned ${camera}`);
      const middle = steps.slice(5, Math.floor(1.4 * fps));
      const mean = middle.reduce((a, b) => a + b) / middle.length;
      const spread = Math.sqrt(middle.reduce((a, b) => a + (b - mean) ** 2, 0) / middle.length);
      assert.ok(spread / mean < 0.3, `uneven: ${spread / mean}`);
    });
  }
}
test('movement the game cannot follow is finished, but not for long', async () => {
  const model = { deadzone: 0, maxTurn: 200, curve: 2 };
  const world = await makeWorld({ ...model, dpi: 800, cm360: 30, fps: 60 });
  const { camera } = turn(world, { fps: 60, ms: 100, speed: 2000, model });
  assert.ok(camera > 70 && camera < 95, `turned ${camera}`);
});

test('any vehicle that brings up its card switches the keys, and getting out switches back', async () => {
  const world = await makeWorld();
  assert.equal(drives(world), false);
  world.tap('KeyF');
  assert.equal(drives(world), false, 'the door may be locked');
  show(world, NOTHING, 9000);
  show(world, { ...MAP, card: true }, 400);
  assert.equal(drives(world), true);
  show(world, MAP, 5000);
  world.tap('KeyF');
  world.down('KeyW');
  assert.deepEqual(world.using(), ['LY'], 'walks away, though the picture has not changed yet');
  world.up('KeyW');
  show(world, NOTHING, 200);
  assert.equal(drives(world), false);
});
test('without a card, the map coming up just after F will do', async () => {
  const world = await makeWorld();
  world.tap('KeyF');
  show(world, NOTHING, 3000);
  show(world, MAP, 800);
  assert.equal(drives(world), true);
});
test('a map on foot is not a vehicle', async () => {
  const world = await makeWorld();
  show(world, NOTHING, 1000);
  world.tap('ArrowDown');
  show(world, { ...MAP, clock: true }, 5000);
  show(world, NOTHING, 1000);
  show(world, MAP, 5000);                       // a mission
  assert.equal(drives(world), false);
  show(world, NOTHING, 1000);
  world.tap('KeyE');                            // robs a shop, and is wanted for it
  show(world, MAP, 5000);
  assert.equal(drives(world), false);
});

test('a single vehicle-like panel, a duplicate, or two unrelated glimpses cannot turn W into RT', async () => {
  const w = await makeWorld();
  const panel = { ...MAP, card: true };
  w.down('KeyW');
  show(w, MAP, 1200);
  const sampled = w.now;
  w.api.saw({ ...panel, sampled });
  w.wait(180);
  w.api.saw({ ...panel, sampled });
  assert.deepEqual(w.using(), ['LY']);
  show(w, MAP, 200);
  show(w, panel, 200);
  w.wait(2000);
  show(w, panel, 200);
  assert.deepEqual(w.using(), ['LY']);
  w.wait(180);
  w.api.saw({ ...panel, newStream: true });
  assert.deepEqual(w.using(), ['LY']);
  show(w, panel, 400);
  assert.deepEqual(w.using(), ['RT'], 'sustained card evidence still works on a mission');
});

test('only a fresh map appearing after the vehicle request can stand in for a missing card', async () => {
  for (const reason of ['already visible', 'old frame', 'clock', 'menu', 'break in', 'late']) {
    const w = await makeWorld({ autoBreakIn: true });
    show(w, NOTHING, 1000);
    const sampled = w.now;
    if (reason === 'already visible') show(w, MAP, 200);
    w.advance(10);
    w.tap('KeyF');
    if (reason === 'old frame') w.api.saw({ ...MAP, sampled: sampled + 5 });
    if (reason === 'clock') show(w, { ...MAP, clock: true }, 200);
    if (reason === 'menu') w.tap('ArrowDown');
    if (reason === 'break in') show(w, { ...MAP, breakIn: true }, 600);
    if (reason === 'late') show(w, NOTHING, 6000);
    show(w, MAP, 1200);
    assert.equal(drives(w), false, reason);
  }
});

test('explicit foot, drive and fly choices survive contradictory HUD until the next vehicle command', async () => {
  const w = await makeWorld();
  show(w, NOTHING, 6000);
  w.down('KeyW');
  for (const key of ['KeyZ', 'KeyB']) {
    w.tap(key);
    show(w, NOTHING, 5000);
    assert.deepEqual(w.using(), ['RT'], key);
    w.tap('F5');
    show(w, { ...MAP, card: true }, 600);
    show(w, NOTHING, 400);
    show(w, { ...MAP, card: true }, 600);
    assert.deepEqual(w.using(), ['LY'], 'F5');
  }
  show(w, NOTHING, 1000);
  w.tap('KeyF');
  show(w, MAP, 800);
  assert.deepEqual(w.using(), ['RT']);
  w.tap('KeyF');
  show(w, NOTHING, 500);
  assert.deepEqual(w.using(), ['LY']);
});

test('a fading map, a stalled scan, or an unrelated map much later cannot reverse the controls', async () => {
  const w = await makeWorld();
  show(w, { ...MAP, card: true }, 600);
  w.down('KeyW');
  show(w, NOTHING, 3200);
  assert.deepEqual(w.using(), ['RT'], 'keep driving through a short HUD outage under throttle');
  show(w, MAP, 1000);
  w.up('KeyW');
  show(w, NOTHING, 400);
  w.advance(4000);
  show(w, NOTHING, 200);
  assert.equal(drives(w), true, 'time without samples is not proof of leaving');
  show(w, NOTHING, 9000);
  assert.equal(drives(w), false);
  show(w, MAP, 1500);
  assert.equal(drives(w), false, 'no blind 20-second return to the last vehicle');
});
test('getting in and out on the way to a destination, with the map always up', async () => {
  const world = await makeWorld();
  show(world, MAP, 3000);
  world.tap('KeyF');
  show(world, MAP, 3000);
  assert.equal(drives(world), false);
  show(world, { ...MAP, card: true }, 1000);
  assert.equal(drives(world), true);
  world.tap('KeyF');                            // straight out again
  show(world, { ...MAP, card: true }, 2000);
  show(world, MAP, 200);
  assert.equal(drives(world), false);
});
test('the cinematic camera hides the map for minutes, and pausing meanwhile is fine', async () => {
  const world = await makeWorld();
  show(world, { ...MAP, card: true }, 1000);
  show(world, MAP, 3000);
  world.down('AltLeft');
  world.wait(400);
  world.tap('KeyP');
  world.up('AltLeft');
  show(world, NOTHING, 60000);
  world.tap('KeyP');
  show(world, NOTHING, 5000);
  assert.equal(drives(world), true);
  world.tap('KeyF');                            // gets out without seeing the map again
  show(world, NOTHING, 2000);
  assert.equal(drives(world), false);
});
test('one look without the map is not enough', async () => {
  const world = await makeWorld();
  show(world, { ...MAP, card: true }, 1000);
  for (let i = 0; i < 20; i++) { show(world, MAP, 400); show(world, NOTHING, 200); }
  assert.equal(drives(world), true);
});
test('getting out during a mission, where the map stays', async () => {
  const world = await makeWorld();
  show(world, MAP, 2000);
  show(world, { ...MAP, card: true }, 1000);
  show(world, MAP, 3000);
  assert.equal(drives(world), true);
  world.tap('KeyF');
  show(world, MAP, 2200);
  assert.equal(drives(world), false);
});

test('W walks immediately on exit and a flickering old card cannot turn it back into throttle', async () => {
  const w = await makeWorld();
  const card = { ...MAP, card: true };
  show(w, card, 600);
  w.down('KeyW');
  assert.deepEqual(w.using(), ['RT']);
  w.down('KeyF');
  assert.equal(w.pad().axes[1], -1, 'skip vehicle steering ramp while getting out');
  w.wait(60);
  w.up('KeyF');
  show(w, card, 1600);
  show(w, MAP, 200);
  show(w, card, 400);
  assert.deepEqual(w.using(), ['LY']);
  show(w, MAP, 4000);
  assert.deepEqual(w.using(), ['LY']);
});
test('a menu over the map changes nothing, being thrown out does', async () => {
  const world = await makeWorld();
  show(world, { ...MAP, card: true }, 1000);
  world.tap('KeyP');
  show(world, NOTHING, 10000);
  show(world, MAP, 1000);
  assert.equal(drives(world), true);
  show(world, MAP, 3000);
  show(world, NOTHING, 3200);
  assert.equal(drives(world), false);
  show(world, MAP, 1000);                       // it was only a scene
  assert.equal(drives(world), true);
});

test('arrested, and only then pausing the game', async () => {
  const world = await makeWorld();
  show(world, { ...MAP, card: true }, 1000);
  show(world, MAP, 3000);
  show(world, NOTHING, 1000);
  world.tap('KeyP');
  show(world, NOTHING, 2500);
  assert.equal(drives(world), false);
});

test('steering rolls over quickly on wheels, and at once on foot', async () => {
  const world = await makeWorld();
  world.down('KeyD');
  assert.equal(world.pad().axes[0], 1);
  world.up('KeyD');
  world.tap('KeyZ');
  world.wait(100);
  world.down('KeyD');
  world.wait(8);
  const first = world.pad().axes[0];
  assert.ok(first >= 0.25 && first < 0.4, `${first}`);
  world.wait(160);
  assert.equal(world.pad().axes[0], 1);
});
test('holding T keeps the right stick where the mouse pushed it', async () => {
  const world = await makeWorld();
  world.down('KeyT');
  world.pad();
  world.fire('pointerrawupdate', { movementX: 0, movementY: 400 });
  world.wait(500);
  assert.deepEqual(world.pad().axes.slice(2).map(Math.round), [0, 1]);
  world.up('KeyT');
  world.wait(200);
  assert.equal(Math.hypot(...world.pad().axes.slice(2)), 0);
});

const RING = { ...NOTHING, breakIn: true };
const CLEAR = { ...NOTHING, breakIn: false };
const drag = (w) => w.fire('pointerrawupdate', { movementX: 50, movementY: 0 });
const angle = (w) => w.pad().axes.slice(2);

for (const lowLatency of [false, true]) {
  test(`Break In requires fresh evidence and keeps movement independent (low latency ${lowLatency})`, async () => {
    const w = await makeWorld({ autoBreakIn: true, lowLatency });
    w.down('KeyW');
    show(w, RING, 200);
    drag(w);
    w.wait(400);
    assert.deepEqual(angle(w), [0, 0], 'one glimpse cannot latch the camera');
    show(w, CLEAR, 200);
    show(w, RING, 400);
    assert.deepEqual(w.using(), ['LY'], 'detection alone never sends input');
    drag(w);
    show(w, CLEAR, 200);
    assert.deepEqual(w.pad().axes, [0, -1, 1, 0], 'tolerate a single miss');
    show(w, RING, 200);
    w.down('ArrowRight');
    w.wait(160);
    w.up('ArrowRight');
    const [, y] = angle(w);
    assert.ok(y > 0);
    w.fire('wheel', { deltaY: 1 });
    assert.ok(angle(w)[1] > y);
    assert.deepEqual(w.using(), ['LY', 'RX', 'RY'], 'no D-pad or weapon macro');
    show(w, CLEAR, 400);
    assert.deepEqual(w.using(), ['LY']);
    drag(w);
    w.wait(400);
    assert.deepEqual(w.using(), ['LY'], 'camera returns to neutral');
  });
}

test('Break In expires on a stalled stream and manual holds survive automatic transitions', async () => {
  const w = await makeWorld({ autoBreakIn: true });
  show(w, RING, 400);
  drag(w);
  assert.deepEqual(angle(w), [1, 0]);
  w.advance(700);
  assert.deepEqual(angle(w), [0, 0]);
  show(w, RING, 400);
  drag(w);
  w.pad();
  w.down('KeyT');
  w.advance(700);
  assert.deepEqual(angle(w), [1, 0]);
  show(w, RING, 400);
  w.up('KeyT');
  assert.deepEqual(angle(w), [1, 0]);
  w.api.saw({ ...RING, newStream: true });
  assert.deepEqual(angle(w), [0, 0], 'a replacement stream must confirm independently');
});

test('F5 rejects the current ring until it disappears, and aiming wins immediately', async () => {
  const w = await makeWorld({ autoBreakIn: true });
  show(w, RING, 400);
  w.tap('F5');
  show(w, RING, 600);
  drag(w);
  w.wait(240);
  assert.deepEqual(angle(w), [0, 0]);
  show(w, CLEAR, 400);
  show(w, RING, 400);
  drag(w);
  w.wait(250);
  assert.deepEqual(angle(w), [1, 0]);
  w.fire('mousedown', { button: 2 });
  show(w, RING, 600);
  assert.deepEqual(w.using(), ['LT']);
});

test('Break In is opt-in and a vehicle card takes priority over a similar ring', async () => {
  const off = await makeWorld();
  show(off, RING, 400);
  drag(off);
  off.wait(250);
  assert.deepEqual(angle(off), [0, 0]);
  const w = await makeWorld({ autoBreakIn: true });
  w.tap('KeyF');
  w.down('KeyW');
  show(w, { ...MAP, breakIn: true }, 600);
  drag(w);
  assert.deepEqual(w.using(), ['LY', 'RX']);
  show(w, { ...MAP, breakIn: true, card: true }, 600);
  assert.deepEqual(w.using(), ['RT']);
  drag(w);
  w.wait(250);
  assert.deepEqual(w.using(), ['RT']);
  w.tap('F5');
  show(w, { ...MAP, breakIn: true, card: true }, 600);
  drag(w);
  w.wait(250);
  assert.deepEqual(w.using(), ['LY'], 'a hotwire ring cannot undo F5 or latch the camera');
});

test('M opens the map through the pause menu', async () => {
  const world = await makeWorld();
  world.tap('KeyM');
  const seen = [];
  world.wait(1300, 4, () => { const on = world.using().join(); if (on !== seen.at(-1)) seen.push(on); });
  assert.deepEqual(seen.filter(Boolean), ['MENU', 'A']);
});

test('the stick model is recovered from measured speeds', () => {
  const fitStick = new Function(`return (${load('fitStick')})`)();
  const speed = (stick) => 218 * ((stick - 0.08) / 0.92) ** 2.6;
  const fit = fitStick([0.15, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9].map((stick) => [stick, speed(stick)]));
  assert.ok(Math.abs(fit.maxTurn - 218) < 2 && Math.abs(fit.curve - 2.6) < 0.05 && Math.abs(fit.deadzone - 0.08) < 0.01, JSON.stringify(fit));
});

/** A noisy corner of a picture, with the game's small map drawn on it if asked. */
function corner({ map, clock, card, district, gps, icons = 1, x = 32, y = 204, size = 1, noise = 30, night = false } = {}) {
  const W = 640, grey = new Uint8Array(W * 400);
  let seed = 3;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < grey.length; i++) grey[i] = (night ? 25 : 90) + random() * noise;
  const fill = (x0, y0, w, h, value) => {
    for (let j = Math.round(y0); j < y0 + h; j++) for (let i = Math.round(x0); i < x0 + w; i++) if (i >= 0 && i < W && j >= 0 && j < 400) grey[j * W + i] = value(i, j);
  };
  const w = 301 * size, h = 167 * size, round = 14 * size;
  if (map) {
    const inside = night ? 55 : 185;
    fill(x, y, w, h, () => inside);
    fill(x + 100 * size, y, 60 * size, h, () => inside - 15);
    for (const at of [y, y + h - 2]) fill(x + round, at, w - 2 * round, 2, () => inside + 20);
    for (const at of [x, x + w - 2]) fill(at, y + round, 2, h - 2 * round, () => inside + 20);
    for (let k = 0; k < icons; k++) fill(x + 20 + k * 30 * size, y + h - 12, 26, 24, () => 60);
  }
  const text = (x0, y0, w0, h0) => fill(x0, y0, w0, h0, (i, j) => (i % 6 < 2 ? 245 : grey[j * W + i]));
  if (clock) {
    fill(x + 182 * size, y + 8 * size, 112 * size, 30 * size, () => 80);
    text(x + 194 * size, y + 14 * size, 88 * size, 18 * size);
  }
  if (card) {
    const up = y - (gps ? 68 : district ? 48 : 0) * size;
    fill(x, up - 121 * size, w, 73 * size, (i) => 45 - (i - x) * 0.06);
    text(x + 60 * size, up - 100 * size, 180 * size, 20 * size);
    fill(x, up - 48 * size, w, 39 * size, (i) => 68 - (i - x) * 0.06);
  }
  if (district) {
    fill(x, y - 50 * size, w, 40 * size, () => 38);
    text(x + 100 * size, y - 40 * size, 100 * size, 20 * size);
  }
  if (gps) {
    fill(x, y - 68 * size, w, 60 * size, () => 37);
    text(x + 12 * size, y - 57 * size, 108 * size, 35 * size);
    fill(x + 235 * size, y - 68 * size, 66 * size, 60 * size, () => 172);
  }
  return grey;
}
test('the map, its clock and the vehicle card are found, and nothing else is', () => {
  const findHud = new Function(`return (${load('findHud')})`)();
  const usual = { x: 33, y: 204, w: 300, h: 167 };
  const look = (options, known) => { const { at, ...seen } = findHud(corner(options), known); return seen; };
  for (const night of [false, true]) {
    for (const known of [usual, undefined]) {
      assert.deepEqual(look({ night }, known), NOTHING);
      assert.deepEqual(look({ night, map: true }, known), MAP);
      assert.deepEqual(look({ night, map: true, clock: true }, known), { ...MAP, clock: true });
      assert.deepEqual(look({ night, map: true, card: true }, known), { ...MAP, card: true });
      assert.deepEqual(look({ night, map: true, district: true }, known), MAP, 'the name of a district');
      assert.deepEqual(look({ night, map: true, card: true, district: true }, known), { ...MAP, card: true }, 'both');
      assert.deepEqual(look({ night, map: true, gps: true }, known), MAP, 'directions alone');
      assert.deepEqual(look({ night, map: true, card: true, gps: true }, known), { ...MAP, card: true }, 'card above directions');
      assert.deepEqual(look({ night, map: true, card: true, x: 90, y: 170 }, known), { ...MAP, card: true }, 'moved');
      assert.deepEqual(look({ night, map: true, size: 1.2, y: 180 }, known), MAP, 'larger');
    }
    assert.deepEqual(look({ night, map: true, icons: 9 }, usual), MAP, 'icons along one side');
  }
});

test('faded map edges need the player marker, and a single bright icon is not a clock', () => {
  const findHud = new Function(`return (${load('findHud')})`)();
  const known = { x: 33, y: 204, w: 300, h: 167 };
  const grey = corner({ map: true });
  const fill = (x, y, w, h, level) => {
    for (let j = y; j < y + h; j++) grey.fill(level, 640 * j + x, 640 * j + x + w);
  };
  for (const x of [32, 333]) fill(x - 10, 270, 20, 94, 185);
  assert.equal(findHud(grey, known).map, false);
  fill(174, 325, 18, 18, 36);
  fill(181, 332, 4, 4, 232);
  fill(215, 212, 112, 30, 64);
  fill(286, 217, 20, 20, 250);
  const seen = findHud(grey, known);
  assert.equal(seen.map, true);
  assert.equal(seen.clock, false);
});

test('a weak vehicle card edge must have a uniform icon strip', () => {
  const findHud = new Function(`return (${load('findHud')})`)();
  const known = { x: 33, y: 204, w: 300, h: 167 };
  const grey = corner({ map: true, card: true });
  for (let y = 150; y < 156; y++) for (let x = 110; x < 250; x++) grey[y * 640 + x] = grey[160 * 640 + x];
  assert.equal(findHud(grey, known).card, true);
  for (let y = 160; y < 192; y++) for (let x = 54; x < 314; x += 10) grey[y * 640 + x] += 16;
  assert.equal(findHud(grey, known).card, false);
});
