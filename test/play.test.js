'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld } = require('./world');
const { startGame } = require('./game');

test('the phone is on T, the partner on Alt and looking back on C, on foot, driving and flying', async () => {
  const world = await makeWorld();
  for (const place of ['on foot', 'F1', 'F2']) {
    if (place !== 'on foot') world.tap(place);
    world.down('KeyT');
    assert.deepEqual(world.using(), ['UP'], `the phone, ${place}`);
    world.up('KeyT');
    world.wait(700);
    world.down('AltLeft');
    assert.deepEqual(world.using(), ['RIGHT'], `the partner, ${place}`);
    world.up('AltLeft');
    world.wait(700);
    world.down('KeyC');
    assert.deepEqual(world.using(), ['RS'], `looking back, ${place}`);
    world.up('KeyC');
    world.wait(700);
  }
});

const lit = (world) => world.pad().buttons.flatMap(({ value }, i) => (value ? [[i, +value.toFixed(2)]] : []));
test('U and O hold a trigger half way, and the numbers above adjust it', async () => {
  const world = await makeWorld();
  world.down('KeyO');
  world.wait(100);
  assert.deepEqual(lit(world), [[7, 0.5]]);
  world.down('Digit0');
  world.wait(200);
  world.up('Digit0');
  const more = lit(world)[0][1];
  assert.ok(more > 0.7 && more < 0.8, `${more}`);
  world.wait(300);
  assert.deepEqual(lit(world), [[7, more]], 'stays there, and 0 picks no weapon');
  world.down('KeyU');
  world.down('Digit7');
  world.wait(200);
  assert.ok(lit(world)[0][1] < 0.3);
  world.up('KeyU'); world.up('Digit7'); world.up('KeyO');
  world.wait(50);
  assert.deepEqual(lit(world), []);
});

test('Ctrl dives in the water, where the game offers it, and crouches on land', async () => {
  const world = await makeWorld();
  const game = startGame(world);
  world.down('ControlLeft'); game.wait(100);
  assert.deepEqual(game.on, ['B']);
  world.up('ControlLeft');
  game.water = true;
  game.wait(600);
  world.down('ControlLeft'); game.wait(100);
  assert.deepEqual(game.on, ['RB']);
  world.up('ControlLeft');
});

test('Space is the handbrake in the cinematic camera also, where only N starts the automatic drive', async () => {
  const world = await makeWorld();
  const game = startGame(world, { place: 'car' });
  game.wait(1500);
  world.down('KeyW'); game.wait(300); world.up('KeyW');
  game.scene = true;
  game.wait(800);
  world.down('Space'); game.wait(100);
  assert.deepEqual(game.on, ['A']);
  world.up('Space');
  game.wait(2000);
  assert.ok(!game.done.includes('auto drive on'), `${game.done}`);
});

test('a fast sweep is all of the stick at once, and nothing as soon as the hand stops', async () => {
  for (const every of [1, 4, 8, 16]) for (const speed of [30, 80]) {       // cm a second
    const world = await makeWorld({ dpi: 1600 });
    const name = `every ${every} ms, ${speed} cm/s`;
    const push = () => Math.hypot(...world.pad().axes.slice(2));
    const count = Math.round((speed * every / 1000) * 1600 / 2.54);
    const sweep = (ms, way) => {
      let least = 1;
      for (let t = 0; t < ms; t++) {
        if (t % every === 0) world.fire('pointerrawupdate', { movementX: count * way, movementY: 0 });
        world.advance(1);
        if (t >= 2 * every + 10) least = Math.min(least, push());
      }
      return least;
    };
    assert.ok(sweep(300, 1) > 0.99, `${name}: full while the hand sweeps`);
    assert.ok(sweep(300, -1) > 0.99, `${name}: and at once the other way`);
    assert.ok(world.pad().axes[2] < 0, name);
    let ms = 0;
    while (push() && ms < 200) { world.advance(1); ms += 1; }
    assert.ok(ms <= every * 1.5 + 8, `${name}: out for ${ms} ms more`);
    world.advance(100);
    assert.equal(push(), 0, `${name}: and nothing comes after`);
  }
});

test('a hand that slows down takes the camera with it, without finishing the sweep first', async () => {
  const world = await makeWorld({ dpi: 1600 });
  const move = (ms, speed) => { for (let t = 0; t < ms; t += 4) { world.fire('pointerrawupdate', { movementX: Math.round(speed * 4 / 1000 * 1600 / 2.54), movementY: 0 }); world.advance(4); world.pad(); } };
  move(200, 80);
  move(44, 1);
  assert.ok(world.pad().axes[2] < 0.75, `${world.pad().axes[2]}`);
});

test('slow aim still goes the whole way: a stop costs a slow hand nothing', async () => {
  const world = await makeWorld({ dpi: 1600 });
  const { deadzone, curve, maxTurn } = { deadzone: 0, curve: 3.03, maxTurn: 218 };
  let turned = 0;
  for (let t = 0; t < 400; t++) {
    if (t < 200 && t % 8 === 0) world.fire('pointerrawupdate', { movementX: 8, movementY: 0 });          // 1.6 cm a second
    world.advance(1);
    turned += maxTurn * Math.max(0, (world.pad().axes[2] - deadzone) / (1 - deadzone)) ** curve / 1000;
  }
  const asked = 25 * 8 * 2.54 / 1600 / 20 * 360;
  assert.ok(Math.abs(turned / asked - 1) < 0.08, `${turned} of ${asked} degrees`);
});
