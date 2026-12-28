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
      const world = await makeWorld('gta6', { ...model, dpi: 800, cm360: 30, fps });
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
  const world = await makeWorld('gta6', { ...model, dpi: 800, cm360: 30, fps: 60 });
  const { camera } = turn(world, { fps: 60, ms: 100, speed: 2000, model });
  assert.ok(camera > 70 && camera < 95, `turned ${camera}`);
});

test('GTA VI: any vehicle that brings up its card switches the keys, and getting out switches back', async () => {
  const world = await makeWorld('gta6');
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
test('GTA VI: without a card, the map coming up just after F will do', async () => {
  const world = await makeWorld('gta6');
  world.tap('KeyF');
  show(world, NOTHING, 3000);
  show(world, MAP, 800);
  assert.equal(drives(world), true);
});
test('GTA VI: a map on foot is not a vehicle', async () => {
  const world = await makeWorld('gta6');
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
test('GTA VI: getting in and out on the way to a destination, with the map always up', async () => {
  const world = await makeWorld('gta6');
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
test('GTA VI: the cinematic camera hides the map for minutes, and pausing meanwhile is fine', async () => {
  const world = await makeWorld('gta6');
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
test('GTA VI: one look without the map is not enough', async () => {
  const world = await makeWorld('gta6');
  show(world, { ...MAP, card: true }, 1000);
  for (let i = 0; i < 20; i++) { show(world, MAP, 400); show(world, NOTHING, 200); }
  assert.equal(drives(world), true);
});
test('GTA VI: getting out during a mission, where the map stays', async () => {
  const world = await makeWorld('gta6');
  show(world, MAP, 2000);
  show(world, { ...MAP, card: true }, 1000);
  show(world, MAP, 3000);
  assert.equal(drives(world), true);
  world.tap('KeyF');
  show(world, MAP, 2200);
  assert.equal(drives(world), false);
});
test('GTA VI: a menu over the map changes nothing, being thrown out does', async () => {
  const world = await makeWorld('gta6');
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

test('GTA VI: arrested, and only then pausing the game', async () => {
  const world = await makeWorld('gta6');
  show(world, { ...MAP, card: true }, 1000);
  show(world, MAP, 3000);
  show(world, NOTHING, 1000);
  world.tap('KeyP');
  show(world, NOTHING, 2500);
  assert.equal(drives(world), false);
});

test('other games: the pedals work right after pressing Y in a vehicle', async () => {
  for (const [game, key] of [['battlefield', 'Digit1'], ['gta5', 'KeyY']]) {
    const world = await makeWorld(game);
    world.tap('KeyZ');
    world.tap(key);
    world.wait(300);
    assert.equal(drives(world), true, game);
  }
});

test('steering rolls over quickly on wheels, and at once on foot', async () => {
  const world = await makeWorld('gta6');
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
  const world = await makeWorld('gta6');
  world.down('KeyT');
  world.pad();
  world.fire('pointerrawupdate', { movementX: 0, movementY: 400 });
  world.wait(500);
  assert.deepEqual(world.pad().axes.slice(2).map(Math.round), [0, 1]);
  world.up('KeyT');
  world.wait(200);
  assert.equal(Math.hypot(...world.pad().axes.slice(2)), 0);
});
test('M opens the map through the pause menu', async () => {
  const world = await makeWorld('gta6');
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
function corner({ map, clock, card, district, icons = 1, x = 32, y = 204, size = 1, noise = 30, night = false } = {}) {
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
    const up = y - (district ? 48 : 0) * size;
    fill(x, up - 121 * size, w, 73 * size, (i) => 45 - (i - x) * 0.06);
    text(x + 60 * size, up - 100 * size, 180 * size, 20 * size);
    fill(x, up - 48 * size, w, 39 * size, (i) => 68 - (i - x) * 0.06);
  }
  if (district) {
    fill(x, y - 50 * size, w, 40 * size, () => 38);
    text(x + 100 * size, y - 40 * size, 100 * size, 20 * size);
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
      assert.deepEqual(look({ night, map: true, card: true, x: 90, y: 170 }, known), { ...MAP, card: true }, 'moved');
      assert.deepEqual(look({ night, map: true, size: 1.2, y: 180 }, known), MAP, 'larger');
    }
    assert.deepEqual(look({ night, map: true, icons: 9 }, usual), MAP, 'icons along one side');
  }
});
