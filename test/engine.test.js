'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld, load } = require('./world');
const { startGame } = require('./game');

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
test('at 4 cm for a turn the same hand turns the camera twice as far as at 8 cm, and no faster than the game can', async () => {
  const model = { deadzone: 0.1, maxTurn: 220, curve: 3 };
  const far = {};
  for (const cm360 of [8, 4]) {
    for (const speed of [20, 400]) {                              // what the hand would turn in a second at 30 cm
      const world = await makeWorld({ ...model, dpi: 800, cm360, fps: 30 });
      far[`${cm360} ${speed}`] = turn(world, { fps: 30, ms: 1500, speed, model }).camera;
    }
  }
  assert.ok(Math.abs(far['8 20'] / (20 * (30 / 8) * 1.5) - 1) < 0.03, `at 8 cm ${far['8 20']}`);
  assert.ok(Math.abs(far['4 20'] / far['8 20'] - 2) < 0.06, `at 4 cm ${far['4 20']}, at 8 cm ${far['8 20']}`);
  for (const cm360 of [8, 4]) assert.ok(Math.abs(far[`${cm360} 400`] / (220 * 1.5) - 1) < 0.06, `a fast hand at ${cm360} cm: ${far[`${cm360} 400`]}`);
});
test('movement the game cannot follow is dropped: the camera turns as long as the hand moves', async () => {
  const model = { deadzone: 0, maxTurn: 200, curve: 2 };
  const world = await makeWorld({ ...model, dpi: 800, cm360: 30, fps: 60 });
  const { camera } = turn(world, { fps: 60, ms: 100, speed: 2000, model });
  assert.ok(camera > 20 && camera < 27, `turned ${camera}`);      // 100 ms at 200 degrees a second, and until the stop is seen
});

// How the real game's camera follows the stick, as measured: degrees a second sideways, up and down being
// 0.65 of that, or 0.39 while aiming. The smaller part of a direction gets lost near level and upright.
const CAMERA = {
  hip: [[0, 0], [0.15, 0.61], [0.2, 1.6], [0.3, 5.5], [0.4, 13.3], [0.5, 26.2], [0.6, 46.9], [0.7, 73.9], [0.8, 111.3], [0.9, 159], [1, 218]],
  aim: [[0, 0], [0.12, 0.54], [0.2, 1.79], [0.25, 3.04], [0.3, 4.72], [0.35, 6.64], [0.4, 9.09], [0.5, 15.1], [0.6, 23], [0.75, 50.4], [0.8, 66.4], [0.9, 106.5], [1, 148.8]],
  sideways: [[0, 0], [6, 0], [7.1, 0.04], [9.5, 0.16], [12, 0.29], [14, 0.43], [18, 0.72], [24, 0.93], [30, 0.95], [45, 1], [90, 1]],
  upright: [[0, 0], [5, 0], [6, 0.1], [7.1, 0.2], [9.5, 0.56], [12, 0.8], [14, 0.9], [24, 0.92], [45, 1], [90, 1]],
};
const between = (table, x) => { const i = Math.max(1, table.findIndex(([at]) => at >= x)); const [[a, b], [c, d]] = [table[i - 1], table[i]]; return b + ((x - a) / (c - a)) * (d - b); };
for (const aim of [false, true]) {
  test(`the camera goes where the mouse goes ${aim ? 'while aiming' : 'from the hip'}`, async () => {
    for (const speed of [3, 12, 30]) {
      for (const angle of [0, 3, 8, 15, 30, 45, 60, 75, 82, 87, 90, 135, -170, -100, -20]) {
        const world = await makeWorld({ dpi: 1600, cm360: 20, adsScale: 1 });
        if (aim) world.fire('mousedown', { button: 2 });
        const radians = (angle * Math.PI) / 180, perCount = (360 * 2.54) / (20 * 1600);
        const path = [0, 0], sent = [0, 0], camera = [0, 0];
        let frame = world.now + 7, event = world.now;
        const end = world.now + 1500;
        world.wait(1900, 4, (now) => {
          while (event <= now && event < end) {
            path[0] += (speed * Math.cos(radians) * 0.008) / perCount; path[1] += (speed * Math.sin(radians) * 0.008) / perCount;
            const [x, y] = path.map((at, i) => Math.round(at) - sent[i]);
            sent[0] += x; sent[1] += y;
            if (x || y) world.fire('pointerrawupdate', { movementX: x, movementY: y, timeStamp: event });
            event += 8;
          }
          if (now < frame) return;
          frame += 1000 / 30;
          const [x, y] = world.pad().axes.slice(2), size = Math.min(1, Math.hypot(x, y)), tilt = (Math.atan2(Math.abs(y), Math.abs(x)) * 180) / Math.PI;
          if (!size) return;
          const top = between(CAMERA[aim ? 'aim' : 'hip'], size) / 30;
          camera[0] += top * (x / size) * between(CAMERA.sideways, 90 - tilt);
          camera[1] += top * (y / size) * between(CAMERA.upright, tilt) * (aim ? 0.39 : 0.65);
        });
        const label = `${speed} deg/s at ${angle}: ${camera.map((v) => v.toFixed(1))}`;
        const off = Math.abs(((Math.atan2(camera[1], camera[0]) * 180) / Math.PI - angle + 540) % 360 - 180);
        assert.ok(off < 4, `${label}, off by ${off.toFixed(1)}`);
        assert.ok(Math.abs(Math.hypot(...camera) / (speed * 1.5) - 1) < 0.15, label);
      }
    }
  });
}

/** A world with a game in it, a moment after the player pressed F8. */
async function play(options, mouse) {
  const world = await makeWorld(mouse);
  const game = startGame(world, options);
  game.wait(2500);
  return { world, game };
}

test('getting in and out of a vehicle switches the keys', async () => {
  const { world, game } = await play();
  assert.equal(game.keys(), 'foot');
  game.tap('KeyF');
  game.wait(2000);
  assert.equal(game.keys(), 'foot', 'still on the way in');
  assert.ok(game.until('vehicle') < 3600);
  game.wait(15000);
  assert.equal(game.keys(), 'vehicle');
  game.tap('KeyF');
  world.down('KeyW');
  game.wait(40);
  assert.deepEqual(world.using(), ['LY'], 'walks away, though the picture has not changed yet');
  world.up('KeyW');
  game.wait(5000);
  assert.equal(game.keys(), 'foot');
  assert.deepEqual(game.done, ['in car', 'out'], 'without having to ask');
});
test('the same on the way to a destination, with the map always up', async () => {
  const { game } = await play({ destination: true });
  assert.deepEqual(game.done, ['ask'], 'the map alone does not tell');
  game.wait(12000);
  assert.equal(game.keys(), 'foot');
  game.tap('KeyF');
  assert.ok(game.until('vehicle') < 5600);
  game.wait(12000);
  game.tap('KeyF');
  game.wait(3500);
  assert.equal(game.keys(), 'foot');
  game.wait(12000);
  assert.equal(game.keys(), 'foot');
  assert.deepEqual(game.done, ['ask', 'in car', 'out', 'ask']);
});
test('getting out while the car is still rolling, or straight after getting in', async () => {
  for (const destination of [false, true]) {
    const { game } = await play({ place: 'car', destination });
    game.wait(9000);
    game.braking = 2500;
    game.tap('KeyF');
    assert.equal(game.keys(), 'foot', 'at once');
    game.wait(9000);
    assert.equal(game.keys(), 'foot');
    game.braking = 0;
    game.tap('KeyF');
    assert.ok(game.until('vehicle') < 5600);
    game.wait(300);
    game.tap('KeyF');
    for (let i = 0; i < 14; i++) { assert.equal(game.keys(), 'foot'); game.wait(1000); }
  }
});
test('a menu that stays open while its key is held hides the map, which means nothing', async () => {
  const { world, game } = await play({ place: 'car' });
  game.wait(9000);
  world.down('KeyQ');
  game.scene = true;
  game.wait(300);
  world.api.saw({ ui: null, map: false, clock: false, card: false, air: false, bars: false, blank: false });
  game.wait(6000);
  game.scene = false;
  world.up('KeyQ');
  game.wait(600);
  assert.equal(game.keys(), 'vehicle');
});
test('a word like EXIT on what a held key shows does not let go of that key', async () => {
  for (const [key, button] of [['KeyZ', 'DOWN'], ['Tab', 'LB']]) {
    const { world, game } = await play();
    world.down(key);
    game.wait(500);
    for (let i = 0; i < 20; i++) { world.api.saw({ ui: 'list', map: false, clock: false, card: false, air: false, bars: false, blank: false }); world.advance(16); }
    assert.ok(world.using().includes(button), `${key}: ${world.using()}`);
    if (key === 'KeyZ') assert.deepEqual(['LB', 'X', 'VIEW', 'first'].map((id) => world.labels[id]), ['ล้อ↑', 'V', 'M', undefined], 'the keys of what it shows');
    // From the markers M leads to a list over the map, which has a real way out.
    for (let i = 0; i < 20; i++) { world.api.saw({ ui: 'list', map: false, clock: false, card: false, air: false, bars: false, blank: false, hits: [{ button: 'B', x: 1244, y: 691 }] }); world.advance(16); }
    assert.equal(world.labels.B, '⌫', 'a menu, though the key is still down');
    world.up(key);
  }
});
test('looking less often is not the small map going away: on foot the game is asked once', async () => {
  const { world, game } = await play({ destination: true });
  world.down('Tab'); game.wait(600); world.up('Tab');             // something that hid the map before
  let asks = 0, was = false, clock = -Infinity;
  for (let t = 0, look = 0; t < 60000; t += 16) {
    if (t >= look) {
      world.api.saw({ ui: null, map: true, clock: t - clock < 8000, card: false, air: false, bars: false, blank: false });
      look = t + (world.api.watching() ? 160 : 16);               // 90 ms between looks, and a slow computer
    }
    world.advance(16);
    const down = world.pad().buttons[13].pressed;
    if (down && !was) { asks += 1; clock = t; }
    was = down;
  }
  assert.ok(asks <= 1, `asked ${asks} times in a minute`);
});
test('F with nothing to get into changes nothing', async () => {
  for (const destination of [false, true]) {
    const { game } = await play({ vehicle: null, destination });
    game.tap('KeyF');
    for (let i = 0; i < 12; i++) { game.wait(1000); assert.equal(game.keys(), 'foot'); }
  }
});
test('F pressed at the wheel when the door does not open', async () => {
  const { game } = await play({ place: 'car' });
  assert.equal(game.keys(), 'vehicle', 'was driving before F8');
  game.wait(9000);
  game.tap('KeyF');
  game.arrive('car');                           // something in the way: stays in
  game.wait(6000);
  assert.equal(game.keys(), 'vehicle');
});
test('an aircraft has its own keys, and a parachute does not count as one', async () => {
  const { world, game } = await play({ vehicle: 'heli' });
  game.tap('KeyF');
  game.until('vehicle');
  world.down('KeyA');
  game.wait(60);
  assert.deepEqual(world.using(), ['X'], 'the tail, not the wheel');
  world.up('KeyA');
  game.tap('KeyF');                             // jumps
  game.wait(1000);
  assert.equal(game.keys(), 'foot');
  game.wait(2000);
  game.parachute = true;                        // brings up the map with the scale, but no card
  for (let i = 0; i < 10; i++) { game.wait(1000); assert.equal(game.keys(), 'foot'); }
});
test('after an aircraft, a boat or a car that a scene ends in has its own keys', async () => {
  for (const card of [true, false]) {
    const { world, game } = await play({ vehicle: 'heli' });
    const steer = () => { world.down('KeyA'); game.wait(60); const on = world.using().join(); world.up('KeyA'); game.wait(60); return on; };
    game.tap('KeyF');
    game.until('vehicle');
    assert.equal(steer(), 'X', 'the tail');
    game.scene = true;                          // a story scene, and then the player sits at a wheel
    game.wait(110000);
    game.vehicle = 'car';
    if (card) game.arrive('car'); else game.place = 'car';       // the name of the boat comes up, or nothing does
    game.scene = false;
    game.wait(card ? 1500 : 6000);
    assert.equal(steer(), 'LX', card ? 'its card comes without the scale' : 'no scale: the game is asked');
    for (let i = 0; i < 12; i++) { game.wait(1000); assert.equal(steer(), 'LX', `still a boat after ${i + 1} s`); }
  }
});
test('starting out with the camera that comes when nobody plays', async () => {
  for (const [place, keys] of [['foot', 'foot'], ['car', 'vehicle']]) {
    for (const destination of [false, true]) {
      const { game } = await play({ place, destination, idle: true });
      game.wait(4000);
      game.keys();                                                // goes at the first button
      game.wait(2500);
      for (let i = 0; i < 12; i++) { game.wait(500); assert.equal(game.keys(), keys, `${place} ${destination}`); }
    }
  }
});
test('starting out with the cinematic camera on', async () => {
  const { game } = await play({ place: 'car', scene: true });
  game.keys();
  game.wait(1600);
  assert.equal(game.keys(), 'vehicle');
  game.near = true;
  game.wait(5000);
  game.ask();
  for (let i = 0; i < 12; i++) { game.wait(1000); assert.equal(game.keys(), 'vehicle', 'the time without the card'); }
  game.scene = game.near = false;
  game.wait(3000);
  assert.equal(game.keys(), 'vehicle');
});
test('something that is not quite a card is not one, also while the time shows', async () => {
  const { world, game } = await play({ destination: true });
  const see = (ms, seen) => { for (let t = 0; t < ms; t += 50) { world.advance(50); world.api.saw({ ui: null, map: true, clock: false, card: false, panel: true, air: false, bars: false, blank: false, ...seen }); } };
  see(5000);
  assert.equal(game.keys(), 'foot', 'a lit window in the dark');
  // The app's own question brings up the time for four seconds. What is behind the map meanwhile proves nothing.
  see(600, { clock: true });
  assert.equal(game.keys(), 'foot', 'someone in the light of a barn, just as the time is up');
  see(600, { clock: true, panel: false });
  see(3000, { panel: false });
  assert.equal(game.keys(), 'foot');
});
test('N lets the car drive itself, also when its engine is not running yet', async () => {
  const { game, world } = await play({ place: 'car' });
  const done = () => game.done.filter((what) => /auto|pause/.test(what)).join();
  game.wait(3000);
  game.tap('KeyN');
  game.wait(5500);
  assert.equal(done(), 'auto drive on');
  game.wait(20000);
  game.tap('KeyN');                                               // the prompt is long gone
  game.wait(6500);
  assert.equal(done(), 'auto drive on,auto drive off');
  // The ring of ENABLE AUTO DRIVE is not always seen, and the label is the same without it.
  assert.deepEqual([world.labels.B, world.labels.tap.B], ['N', undefined], 'the key that does it');
  // "Press down to reveal the HUD": held, down is the way out of this camera.
  assert.deepEqual([world.labels.DOWN, world.labels.tap.DOWN], ['R', 'Z']);
});
test('thrown out of the car, or in the cinematic camera', async () => {
  const { game } = await play({ place: 'car' });
  game.scene = true;
  game.wait(60000);
  assert.equal(game.keys(), 'vehicle', 'black bars');
  game.scene = false;
  game.wait(2000);
  assert.equal(game.keys(), 'vehicle');
  game.arrive('foot');
  game.wait(3200);
  assert.equal(game.keys(), 'foot');
});
test('back on the road from a repair shop, where neither map nor card is seen for a while', async () => {
  // Straight out of the menu, and with a scene after it, as in the mission with the Ganado.
  for (const [name, after] of [['at once', []], ['after a scene', [[4000, {}], [6000, { bars: true }], [800, {}]]]]) {
    const { world, game } = await play({ place: 'car' });
    assert.equal(game.keys(), 'vehicle');
    let asked = 0;
    const see = (ms, seen) => {
      for (let t = 0; t < ms; t += 50) {
        world.advance(50);
        world.api.saw({ ui: null, map: false, clock: false, card: false, panel: false, air: false, bars: false, blank: false, ...seen });
        if (world.using().includes('DOWN')) asked += 1;
      }
    };
    for (const [ms, seen] of [[4000, {}], [6000, { ui: 'list' }], ...after]) see(ms, seen);
    asked = 0;
    see(3000, { map: true });
    assert.ok(asked, `the game is asked what this is, ${name}`);
    see(1000, { map: true, clock: true, card: true });
    world.down('KeyW');
    assert.deepEqual(world.using(), ['RT'], name);
    world.up('KeyW');
    see(12000, { map: true });
    asked = 0;
    see(12000, { map: true });
    assert.equal(asked, 0, 'and not again');
  }
});
test('where a route ends the game can take the player out of the car by itself: the keys follow', async () => {
  // As at the house: out 3.5 s after the distance left the map. And slower, when the first answer is still the car's.
  // With the compass on the distance is not there, and the pink dot goes once the player stands outside. Where the
  // distance is on the map, shops close to the house are as pink as that.
  for (const [compass, out, asks, limit] of [[false, 3500, 1, 3000], [false, 9000, 2, 6500], [true, 0, 1, 3500], [true, 9000, 2, 6500]]) {
    const { game } = await play({ place: 'car', destination: true });
    Object.assign(game, { compass, route: true, shops: !compass });
    game.wait(15000);
    if (compass) { game.route = 'pink'; game.wait(17000); }          // close by there is only the dot
    assert.equal(game.keys(), 'vehicle');
    if (compass) { game.route = false; game.wait(1200); game.route = 'pink'; game.wait(3000); }        // as in a recording
    game.done.length = 0;
    game.park(out);
    game.wait(out);
    assert.ok(game.until('foot') < limit, `standing beside the car after ${out} ms${compass ? ', with the compass' : ''}`);
    game.wait(20000);
    assert.equal(game.keys(), 'foot');
    assert.deepEqual(game.done, Array(asks).fill('ask'), 'F was never pressed');
  }
});
test('driving past shops, which are as pink on the map as a route, asks nothing', async () => {
  const { game } = await play({ place: 'car', destination: true });
  game.compass = true;
  game.wait(15000);
  game.done.length = 0;
  for (let i = 0; i < 6; i++) { game.shops = !game.shops; game.wait(8000); }
  assert.deepEqual(game.done, []);
  assert.equal(game.keys(), 'vehicle');
});
test('the end of a route asks the game twice at most, and only in a vehicle', async () => {
  const { world, game } = await play({ place: 'car', destination: true });
  game.route = true;
  game.wait(15000);
  game.done.length = 0;
  game.scene = true;                                               // the cinematic camera hides the map, the route goes on
  game.wait(12000);
  game.scene = false;
  game.wait(12000);
  assert.deepEqual(game.done, [], 'hidden is not ended');
  world.escape();                                                  // nor does the pause menu end it
  game.wait(12000);
  world.escape();
  game.wait(12000);
  assert.deepEqual(game.done, ['pause', 'back']);
  game.done.length = 0;
  game.route = false;                                              // there, and driving on
  world.down('KeyW');
  game.wait(40000, () => assert.ok(world.using().includes('RT'), 'the gas stays down'));
  world.up('KeyW');
  assert.deepEqual(game.done, ['ask', 'ask']);

  const later = await play({ place: 'car' });
  later.game.route = true;
  later.game.wait(15000);
  later.game.route = false;                                        // there: a scene, and after it on foot with no map
  later.game.wait(3000);
  later.game.scene = true;
  later.game.wait(9000);
  later.game.arrive('foot');
  later.game.scene = false;
  later.game.wait(60000);
  assert.equal(later.game.keys(), 'foot');
  later.game.done.length = 0;
  later.game.tap('KeyF');
  later.game.wait(30000);
  assert.deepEqual(later.game.done, ['in car'], 'a route that ended before is not about this car');

  const walk = await play({ destination: true });
  walk.game.wait(12000);
  walk.game.route = true;
  walk.game.wait(8000);
  walk.game.done.length = 0;
  walk.game.route = false;
  walk.game.wait(30000);
  assert.deepEqual(walk.game.done, [], 'on foot there is nothing to find out');
});

test('menus get menu keys the moment they show, and the game its own when they are gone', async () => {
  const { world, game } = await play({ place: 'car' });
  world.escape();
  assert.ok(game.until('menu') < 560);
  game.done.length = 0;
  world.fire('mousedown', { button: 0 }); game.wait(60); world.fire('mouseup', { button: 0 });
  game.wait(700);
  assert.deepEqual(game.done.slice(0, 1), ['map']);
  world.escape();
  game.wait(500);
  assert.equal(game.screen, 'pause');
  world.down('KeyW');                           // held while the menu closes: drives off
  game.wait(100);
  world.escape();
  game.wait(400);
  assert.deepEqual(world.using(), ['RT']);
  world.up('KeyW');
  assert.equal(game.keys(), 'vehicle');
  world.escape();
  game.wait(800);
  assert.equal(game.screen, 'pause');
});
test('Escape is the menu of the game however it arrives, and only F8 stops', async () => {
  const lost = ({ document, fire }) => { document.pointerLockElement = null; fire('pointerlockchange'); };
  const key = ({ fire }) => fire('keydown', { code: 'Escape' });
  for (const [how, arrives] of [['the browser took the mouse away', lost], ['as a key', key], ['both', (w) => { lost(w); key(w); }], ['the other way round', (w) => { key(w); lost(w); }]]) {
    const { world, game } = await play();
    arrives(world);
    game.wait(1000);
    assert.equal(game.screen, 'pause', how);
    assert.deepEqual(game.done, ['pause'], `${how}: once`);
    game.tap('KeyS');
    game.wait(300);
    assert.equal(game.done.at(-1), 'DOWN', `${how}: the keys still work`);
    assert.equal(world.reported.at(-1), world.document.pointerLockElement ? true : 'again', `${how}: the mouse comes back`);
  }
  const { world, game } = await play();
  game.tap('F8');
  world.down('KeyW');
  assert.equal(world.pad()?.buttons.some(({ pressed }) => pressed) ?? false, false, 'F8 stops');
});
test('while playing on the full screen the browser leaves Escape alone, which would end that', async () => {
  const { world, game } = await play();
  const { keyboard } = world.navigator;
  world.document.fullscreenElement = world.document.body;
  world.fire('fullscreenchange');
  assert.deepEqual(keyboard.keys, ['Escape']);
  game.tap('F8');
  assert.equal(keyboard.keys, null, 'not playing it leaves the full screen as anywhere');
  game.tap('F8');
  game.wait(100);
  assert.deepEqual(keyboard.keys, ['Escape']);
});
test('a key of the game while the keys are not taken makes the faint hint clear: it says why nothing happens', async () => {
  const world = await makeWorld();
  world.stream();
  world.down('F8');                                                // the keys are the player's own again
  const hint = world.hint();
  assert.equal(hint.style.opacity, 0.3, 'faint over the picture of a game, not to hide it');
  world.down('F2');
  assert.equal(hint.style.opacity, 0.3, 'a key that is nothing in the game');
  world.fire('keydown', { code: 'KeyW', key: 'w', metaKey: true });
  assert.equal(hint.style.opacity, 0.3, 'a shortcut of the system');
  for (const code of ['Escape', 'KeyW', 'Enter']) {
    hint.style.opacity = 0.3;
    world.down(code);
    assert.equal(hint.style.opacity, 1, code);
  }
  assert.equal(world.pad()?.buttons.some(({ pressed }) => pressed) ?? false, false, 'and it is still not a key of the game');
});
test('the log tells what became of every Escape, and why the keys were given back', async () => {
  const { world, game } = await play();
  const said = () => world.notes.splice(0).map((line) => line.replace('[PadBridge] ', ''));
  assert.deepEqual(said(), ['keys and mouse taken']);
  world.escape();
  game.wait(1000);
  assert.deepEqual(said(), ['Escape from the system: MENU']);
  world.escape();
  game.wait(1000);
  assert.deepEqual(said(), ['Escape from the system: B, menu is open']);
  world.document.pointerLockElement = null;
  world.fire('pointerlockchange');
  assert.deepEqual(said(), ['the mouse came back while playing, which is Escape: asking for it again', 'Escape from the browser: MENU']);
  world.down('F8');
  assert.deepEqual(said(), ['keys and mouse given back: the key that stops']);
  world.fire('keydown', { code: 'Escape' });
  world.fire('keydown', { code: 'Escape', repeat: true });
  assert.deepEqual(said(), ['Escape while the keys are not taken: nothing is sent']);
  world.down('F8');
  for (let i = 0; i < 5; i++) await null;
  world.document.focused = false;
  world.document.exitPointerLock();
  assert.deepEqual(said(), ['keys and mouse taken', 'keys and mouse given back: the window is not in front']);
});
test('losing the mouse with the window in the background is no Escape', async () => {
  const { world, game } = await play();
  world.document.focused = false;
  world.document.exitPointerLock();
  game.wait(1000);
  assert.equal(game.screen, null);
});
test('M closes the map that it opened, Backspace and Escape go back to the menu, and a stray click does nothing', async () => {
  const { world, game } = await play();
  game.tap('KeyM');
  game.wait(2500);
  world.fire('mousedown', { button: 2 }); game.wait(60); world.fire('mouseup', { button: 2 });
  game.tap('KeyP');
  game.wait(800);
  assert.equal(game.screen, 'map');
  assert.equal(world.labels.B, 'M', 'on the EXIT of the game: the key that opened the map closes it');
  game.tap('Backspace');
  game.wait(800);
  assert.equal(game.screen, 'pause', 'one step back');
  game.tap('Enter');                            // the map again, from the menu this time
  game.wait(1500);
  assert.equal(game.screen, 'map');
  assert.equal(world.labels.B, '⌫', 'a map that came from the menu goes back to it');
  world.escape();
  game.wait(500);
  assert.equal(game.screen, 'pause');
  world.escape();
  for (const gap of [0, 300, 700, 1500]) {
    game.wait(1000);
    game.tap('KeyM');
    game.wait(2500);
    if (gap) {
      game.go('list', 200);
      game.wait(600);
      assert.equal(game.screen, 'list');
      assert.equal(world.labels.B, 'M', 'on the CLOSE MENU of the game');
      game.tap('KeyM');
      game.wait(gap);
    }
    assert.equal(game.screen, 'map', `the list first, ${gap} ms`);
    game.tap('KeyM');
    game.wait(300);
    assert.equal(game.screen, null);
    assert.equal(game.keys(), 'foot', 'at once');
  }
  world.down('PageUp');
  assert.deepEqual(world.using(), [], 'the keys of the map are gone with it');
  world.up('PageUp');
});
test('Focus hides the small map of a vehicle for as long as it lasts, and W still drives', async () => {
  for (const vehicle of ['boat', 'heli']) {
    const { world, game } = await play({ place: vehicle });
    game.wait(9000);
    assert.equal(game.keys(), 'vehicle');
    const focus = () => { world.fire('mousedown', { button: 3 }); game.wait(100); world.fire('mouseup', { button: 3 }); };
    for (let i = 0; i < 2; i++) {
      focus();
      game.wait(12000);
      assert.equal(game.keys(), 'vehicle', 'in Focus');
      focus();
      game.wait(4000);
      assert.equal(game.keys(), 'vehicle', 'and after');
    }
    focus();
    game.wait(3000);
    game.focus = false;                          // it can end by itself
    game.wait(3000);
    game.arrive('foot');                         // thrown out
    game.wait(4000);
    assert.equal(game.keys(), 'foot');
  }
});
test('a punch is R with nothing in the hands too, and the left button the trigger: a fist fight changes no key', async () => {
  const { world, game } = await play({ destination: true });      // the small map is on screen, and nothing in the hands
  const click = () => { world.fire('mousedown', { button: 0 }); const on = world.using().join(); world.fire('mouseup', { button: 0 }); game.wait(120); return on; };
  const key = (code) => { world.down(code); const on = world.using().join(); world.up(code); game.wait(120); return on; };
  assert.equal(key('KeyR'), 'X', 'a punch');
  assert.equal(click(), 'RT', 'without a gun the game grabs with it');
  assert.deepEqual([world.labels.X, world.labels.RT], ['R', 'M1'], 'the label on what the game asks for names R');
});
test('the wheel zooms while the game offers it, whatever the keys were, and aiming', async () => {
  const { world, game } = await play();
  const notch = (deltaY) => world.fire('wheel', { deltaY });
  const zooms = (what) => {
    notch(-100);
    game.wait(120);
    assert.deepEqual(world.using(), ['UP'], `in, ${what}`);
    notch(100);
    assert.deepEqual(world.using(), ['DOWN'], `out at once, ${what}`);
    game.wait(200);
    assert.deepEqual(world.using(), [], `and stops, ${what}`);
  };
  world.down('F1');
  world.up('F1');
  game.wait(300);
  game.scope = true;                                          // binoculars, standing on a boat
  game.wait(300);
  zooms('binoculars');
  game.scope = false;
  game.wait(700);
  notch(100);
  game.wait(100);
  assert.deepEqual(world.using(), ['LEFT'], 'the radio again');
  game.wait(3000);
  world.down('F1');
  world.up('F1');
  world.fire('mousedown', { button: 2 });
  assert.deepEqual(world.using(), ['LT']);
  notch(-100);
  game.wait(120);
  assert.deepEqual(world.using().sort(), ['LT', 'UP'], 'a gun, also without the words');
});
test('in the camera of the phone a click takes the picture and the wheel zooms, and the label says so', async () => {
  const { world, game } = await play();
  const click = () => { world.fire('mousedown', { button: 0 }); const on = world.using().join(); world.fire('mouseup', { button: 0 }); game.wait(120); return on; };
  game.tap('KeyT');
  game.wait(1800);
  assert.equal(click(), 'A', 'picks an app');
  game.scope = true;                                          // ZOOM, beside TAKE PHOTO
  game.wait(300);
  assert.equal(click(), 'RT');
  assert.deepEqual([world.labels.RT, world.labels.B, world.labels.first], ['M1', '⌫', undefined]);
  world.fire('wheel', { deltaY: -100 });
  game.wait(60);
  assert.deepEqual(world.using(), ['UP']);
  game.scope = false;
  game.wait(1000);
  assert.equal(click(), 'A', 'an app again');
});
test('weights are lifted with Page Up and Page Down only, and the labels say so', async () => {
  const { world, game } = await play();
  const key = (code) => { world.down(code); const on = world.using().join(); game.wait(120); world.up(code); game.wait(120); return on; };
  const click = (button) => { world.fire('mousedown', { button }); const on = world.using().join(); game.wait(120); world.fire('mouseup', { button }); game.wait(120); return on; };
  assert.deepEqual([click(0), click(2), key('PageUp'), key('PageDown')], ['RT', 'LT', '', ''], 'walking');
  game.weights = true;
  game.wait(500);
  assert.deepEqual([world.labels.RT, world.labels.LT], ['PgUp', 'PgDn']);
  for (const weights of ['up', true, 'up']) {
    game.weights = weights;
    game.wait(600);
    assert.deepEqual([key('PageUp'), key('PageDown'), click(0), click(2)], ['RT', 'LT', '', ''], String(weights));
    assert.deepEqual([key('Backspace'), key('ControlLeft'), world.labels.B], ['B', 'B', '⌫'], 'put down');
  }
  world.escape();
  assert.deepEqual(world.using(), ['B'], 'Escape stops too');
  game.weights = false;
  game.wait(1000);
  assert.deepEqual([click(0), click(2), world.labels.RT], ['RT', 'LT', 'M1'], 'and walking again');
});
test('a machine that goes up and down with the left stick is no menu, though it has a way out', async () => {
  const { world, game } = await play();
  game.crane = true;                                              // RAISE / LOWER, and EXIT under it
  game.wait(600);
  assert.equal(world.labels.LY, 'WS');
  for (const [code, way] of [['KeyW', -1], ['KeyS', 1]]) {
    world.down(code);
    game.wait(1500);
    assert.deepEqual([world.using(), Math.sign(world.pad().axes[1])], [['LY'], way], code);
    world.up(code);
    game.wait(100);
  }
  world.escape();
  assert.deepEqual(world.using(), ['B'], 'Escape is the way out');
});
test('with the weapon wheel held open, the mouse wheel goes through the guns of the slot', async () => {
  const { world, game } = await play();
  const notch = (deltaY) => world.fire('wheel', { deltaY });
  const guns = () => game.done.filter((what) => what.endsWith('gun'));
  world.down('Tab');
  game.wait(400);
  assert.equal(game.wheel, true);
  notch(100);
  notch(100);
  game.wait(500);
  assert.deepEqual(guns(), ['next gun', 'next gun'], 'one gun for each notch, also for two in a row');
  notch(-100);
  game.wait(300);
  assert.deepEqual(guns(), ['next gun', 'next gun', 'previous gun']);
  world.up('Tab');
  game.wait(300);
  assert.equal(game.done.at(-1), 'weapon 2', 'the slot is still the one pointed at');
  assert.deepEqual(world.using(), [], 'and the wheel is closed');
});
test('in a page of a menu that scrolls with the right stick, the mouse wheel does that and the arrows move the list', async () => {
  const { world, game } = await play();
  world.escape();
  game.wait(1500);
  const notch = (deltaY) => { world.fire('wheel', { deltaY }); game.wait(60); const now = world.using(); game.wait(500); return now; };
  assert.deepEqual(notch(100), ['DOWN'], 'a list');
  game.scrolls = true;
  game.wait(300);
  assert.equal(world.labels.RY, 'ล้อ↕');
  assert.deepEqual([notch(100), game.axes[3]], [['RY'], 0]);
  world.fire('wheel', { deltaY: -100 });
  game.wait(60);
  assert.ok(game.axes[3] < -0.9, 'and up');
  game.wait(500);
  world.down('KeyS');
  game.wait(60);
  assert.deepEqual(world.using(), ['DOWN'], 'the list');
  world.up('KeyS');
  game.wait(300);
  for (const way of ['Up', 'Down', 'Left', 'Right']) {
    world.down(`Arrow${way}`);
    game.wait(60);
    assert.deepEqual(world.using(), [way.toUpperCase()], 'the arrows do it also');
    world.up(`Arrow${way}`);
    game.wait(300);
  }
});
test('in the Photo Studio W A S D and the mouse move the camera, also with its menu hidden', async () => {
  const { world, game } = await play();
  world.escape();
  game.wait(1500);
  game.studio = 'shown';
  game.wait(1000);
  assert.deepEqual([world.labels.L, world.labels.R, world.labels.RT, world.labels.LT, world.labels.A, world.labels.Y], ['WASD', 'เมาส์', 'ล้อ↑', 'ล้อ↓', '↵', 'F']);
  assert.equal(world.labels.game, undefined, 'its buttons are its own, not of a page that tells how to play');
  const moves = () => {
    world.down('KeyW');
    game.wait(100);
    const forward = game.axes[1] < -0.9;
    world.up('KeyW');
    game.wait(100);
    let turned = false;
    for (let i = 0; i < 10; i++) { world.fire('pointerrawupdate', { movementX: 40, movementY: 0, timeStamp: world.now }); game.wait(16, () => { turned ||= game.axes[2] > 0.1; }); }
    game.wait(300);
    return [forward, turned];
  };
  assert.deepEqual(moves(), [true, true]);
  world.down('ArrowDown');
  assert.deepEqual(world.using(), ['DOWN'], 'the list');
  world.up('ArrowDown');
  game.wait(200);
  world.down('KeyF');
  game.wait(100);
  world.up('KeyF');
  game.studio = 'hidden';
  game.wait(1500);
  assert.deepEqual(moves(), [true, true], 'nothing on the screen tells');
});
test('a lock is worked with the mouse alone, and the label says so: any way for a cloned key, down for a bar or the wires', async () => {
  const drag = (world, x, y) => { for (let i = 0; i < 10; i++) { world.fire('pointerrawupdate', { movementX: x, movementY: y, timeStamp: world.now }); world.wait(8); } };
  for (const [what, key, scene, name] of [['key', null, 'lock', 'เมาส์'], ['key, in the car', 'F1', 'lock', 'เมาส์'], ['bar', null, 'hotwire', 'เมาส์↓'], ['wires', 'F1', 'hotwire', 'เมาส์↓']]) {
    const { world, game } = await play();
    if (key) game.tap(key);
    game[scene] = true;
    game.wait(1000);
    assert.equal(world.labels.R, name, what);
    if (scene === 'hotwire') assert.equal(world.labels.RS_DOWN, name, what);
    drag(world, 0, 30);
    game.pulled = true;                       // without its arrow it looks like the other one
    game.wait(2000);
    assert.ok(game.axes[3] > 0.9, `${what}: it stays down with the mouse at rest`);
    assert.equal(world.labels.R, name, `${what}: while it is down`);
    game[scene] = false;
    game.wait(1000);
    assert.equal(Math.round(game.axes[3]), 0, `${what}: let go`);
    assert.equal(world.labels.R, 'เมาส์', `${what}: after it`);
  }
});
test('a stolen car starts with one key: S pulls the stick back while the game shows it, and brakes after', async () => {
  const { world, game } = await play({}, { autoBreakIn: false });
  game.tap('F1');
  assert.equal(world.labels.LY, 'ShiftCtrl', 'the arm of a tow truck');
  const mouse = world.labels.R;
  game.hotwire = true;
  game.wait(1000);
  assert.deepEqual([world.labels.RS_DOWN, world.labels.R], ['S', 'S'], 'the label, also in the help box');
  world.down('KeyS');
  game.wait(100);
  assert.ok(game.axes[3] > 0.9, 'all the way down');
  assert.ok(!world.using().includes('LT'), 'and no brake');
  game.hotwire = false;
  game.wait(1200);
  assert.deepEqual([Math.round(game.axes[3]), world.using()], [0, []], 'the key still held neither tilts the camera nor backs off');
  world.up('KeyS');
  game.wait(1000);
  assert.equal(world.labels.R, mouse);
  world.down('KeyS');
  game.wait(100);
  assert.deepEqual(world.using(), ['LT']);
  world.up('KeyS');
});
test('a locked car opens with one key: S pulls the stick back while the game shows it, and walks back after', async () => {
  const { world, game } = await play({}, { autoBreakIn: false });
  const mouse = world.labels.R;
  game.hotwire = true;
  game.wait(1000);
  assert.deepEqual([world.labels.RS_DOWN, world.labels.R], ['S', 'S']);
  world.down('KeyS');
  game.wait(100);
  assert.ok(game.axes[3] > 0.9, 'all the way down');
  assert.equal(Math.round(game.axes[1]), 0, 'and no step back');
  game.hotwire = false;
  game.wait(1200);
  assert.deepEqual(game.axes.map(Math.round), [0, 0, 0, 0], 'held on, it neither tilts the camera nor walks');
  world.up('KeyS');
  game.wait(1000);
  assert.equal(world.labels.R, mouse);
  world.down('KeyS');
  game.wait(100);
  assert.ok(game.axes[1] > 0.9, 'walks back');
  world.up('KeyS');
});
test('the phone goes by the arrows alone: the wheel does nothing there, not even change the weapon or the station', async () => {
  for (const key of [null, 'F1', 'F2']) {
    const { world, game } = await play();
    if (key) world.tap(key);
    game.tap('KeyT');
    game.wait(2000);
    assert.equal(game.screen, 'phone');
    game.done.length = 0;
    for (const deltaY of [100, -100]) { world.fire('wheel', { deltaY }); game.wait(1500); }
    assert.deepEqual(game.done, [], key ?? 'on foot');
    game.tap('ArrowDown');
    game.tap('ArrowUp');
    game.wait(300);
    assert.deepEqual(game.done, ['DOWN', 'UP']);
  }
});
test('the wheel stops soon after the last notch, and turns back at once', async () => {
  const { world, game } = await play();
  const notches = (n, deltaY, ms = 0) => { for (let i = 0; i < n; i++) { world.fire('wheel', { deltaY }); game.wait(ms); } };
  game.tap('KeyM');
  game.wait(2500);
  notches(12, -100, 20);
  assert.deepEqual(world.using(), ['RT'], 'zooms in');
  game.wait(450);
  assert.deepEqual(world.using(), [], 'for no more than three notches');
  notches(12, -100, 20);
  notches(1, 100);
  assert.deepEqual(world.using(), ['LT'], 'zooms out, and no longer in');
  world.escape();
  game.wait(1500);
  assert.equal(game.keys(), 'menu');
  game.done.length = 0;
  notches(12, 100);
  game.wait(1000);
  assert.deepEqual(game.done, ['DOWN', 'DOWN', 'DOWN']);
  game.done.length = 0;
  notches(3, 100);
  notches(1, -100);
  game.wait(1000);
  assert.deepEqual(game.done, ['DOWN', 'DOWN'], 'a notch back takes away one that still waits');
  game.done.length = 0;
  notches(12, 100);
  notches(5, -100);
  game.wait(1000);
  assert.deepEqual(game.done, ['UP', 'UP']);
});
test('a roll of a wheel that glides is three notches, however many events it sends', async () => {
  // One quick roll up and one straight back down, as an MX Master 4 sent them on macOS: [ms, pixels].
  const up = [[0, -6], [7, -132], [22, -111], [38, -152], [52, -262], [68, -182], [83, -101], [89, -30], [97, -61], [105, -20], [120, -21]];
  const back = [[0, 3], [9, 2], [32, 4], [47, 36], [62, 627], [77, 162], [91, 394], [99, 80], [115, 51], [121, 61]];
  const { world, game } = await play();
  const roll = (events) => {
    let was = 0;
    for (const [ms, deltaY] of events) { game.wait(ms - was); was = ms; world.fire('wheel', { deltaY, wheelDeltaY: -3 * deltaY }); }
  };
  game.tap('KeyM');
  game.wait(2500);
  roll(up);
  assert.deepEqual(world.using(), ['RT']);
  game.wait(350);
  assert.deepEqual(world.using(), [], 'three times 150 ms');
  roll(up);
  roll(back.slice(0, 1));
  assert.deepEqual(world.using(), ['LT'], 'turns back with the first event');
  world.escape();
  game.wait(1500);
  game.done.length = 0;
  roll(back);
  game.wait(1000);
  assert.deepEqual(game.done, ['DOWN', 'DOWN', 'DOWN']);
});
test('between the map and the pause menu the keys of the game do not come up', async () => {
  const { world, game } = await play();
  game.tap('KeyM');
  game.wait(2500);
  const select = [], note = () => { if (select.at(-1) !== world.labels.A) select.push(world.labels.A); };
  world.escape();
  game.wait(700, note);
  game.blank = true;                            // the menu comes up out of the dark
  game.wait(130, note);
  game.blank = false;
  game.wait(500, note);
  assert.deepEqual(select, ['M1', '↵'], 'what selects on the map, then in the menu');
});
test('nor when a list over the map closes', async () => {
  const { world, game } = await play();
  game.tap('KeyM');
  game.wait(2500);
  const select = [], note = () => { if (select.at(-1) !== world.labels.A) select.push(world.labels.A); };
  for (let i = 0; i < 2; i++) {                 // one soon after the other
    game.go('list', 200);
    game.wait(600, note);
    game.tap('Backspace');
    game.wait(700, note);
  }
  assert.deepEqual(select, ['M1', '↵', 'M1', '↵', 'M1']);
  world.escape();
  game.wait(1500);
  world.escape();
  game.wait(300);
  assert.equal(game.keys(), 'foot', 'at once when it is the game that comes back');
});
test('the map moves as far as the mouse, over short ways too', async () => {
  for (const [speed, ms] of [[100, 800], [400, 800], [800, 500], [347, 300], [700, 300]]) {
    const { world, game } = await play();
    game.tap('KeyM');
    game.wait(3000);
    let moved = 0, going = 0, left = 0, event = world.now;
    const end = world.now + ms;
    game.wait(ms + 900, (now) => {
      for (; event <= now && event < end; event += 8) {
        left += (speed * 0.008 * 315) / 420;                      // 420 pixels per centimetre at 800 dpi
        const count = Math.trunc(left);
        left -= count;
        if (count) world.fire('pointerrawupdate', { movementX: count, movementY: 0, timeStamp: event });
      }
      // As measured: nothing up to 0.2, and up to speed after 280 ms.
      const push = Math.max(0, (world.pad().axes[0] - 0.2) / 0.8);
      going = push ? Math.min(1, going + 4 / 280) : 0;
      moved += push * 1085 * going * 0.004;
    });
    const want = (speed * ms) / 1000;
    assert.ok(Math.abs(moved / want - 1) < 0.15, `${speed} px/s for ${ms} ms: ${moved.toFixed(0)} of ${want}`);
  }
});
test('Escape twice in a row leaves the map and the pause menu', async () => {
  const { world, game } = await play();
  game.tap('KeyM');
  game.wait(2500);
  assert.equal(game.screen, 'map');
  world.escape();
  game.wait(300);                               // the keys may change just as the second one goes out
  world.escape();
  game.wait(800);
  assert.equal(game.screen, null);
  assert.equal(game.keys(), 'foot');
});
test('a key tapped right after Backspace still counts when the shop stays open', async () => {
  const { world, game } = await play();
  game.go('counter', 300);
  game.until('menu');
  game.tap('Backspace');                        // too short for the ring
  game.tap('KeyW');
  const used = new Set();
  for (let i = 0; i < 30; i++) { game.wait(20); for (const button of world.using()) used.add(button); }
  assert.deepEqual([...used], ['UP']);
});
test('a menu closes while the key that moves through it is still down', async () => {
  for (const close of [({ world }) => world.escape(), ({ game }) => game.tap('Backspace')]) {
    const { world, game } = await play();
    world.escape();
    game.wait(1000);
    assert.equal(game.screen, 'pause');
    world.down('KeyW');
    game.wait(600);
    close({ world, game });
    game.wait(300);
    world.up('KeyW');
    game.wait(700);
    assert.equal(game.screen, null);
  }
});
test('a shop opens by itself, and pages can follow one another with a gap', async () => {
  const { game } = await play();
  game.go('shop', 300);
  assert.ok(game.until('menu') < 660);
  game.go(null);
  game.wait(150);
  game.go('page', 60);
  for (let i = 0; i < 10; i++) { game.wait(40); assert.equal(game.keys(), 'menu'); }
  game.go(null);
  assert.ok(game.until('foot') < 660);
});
test('a shop is left by holding its way out, which looks like another button meanwhile', async () => {
  for (const [name, hold, let_go] of [
    ['Backspace', (world) => world.down('Backspace'), (world) => world.up('Backspace')],
    ['the right button', (world) => world.fire('mousedown', { button: 2 }), (world) => world.fire('mouseup', { button: 2 })],
    ['Escape, pressed once', (world) => world.escape(), () => {}],
  ]) {
    const { world, game } = await play();
    game.go('counter', 300);
    game.wait(1000);
    hold(world);
    game.wait(700, () => assert.deepEqual(world.using(), ['B'], `${name} stays down`));
    game.wait(700);
    assert.equal(game.screen, null, name);
    let_go(world);
    game.wait(300);
    assert.equal(game.keys(), 'foot');
    assert.deepEqual(world.using(), []);
    assert.deepEqual(game.done.filter((what) => what !== 'ask'), ['left']);
  }
});
test('with the radio held open, A and D change the station, and a steering key that was down goes on', async () => {
  const { world, game } = await play({ place: 'car' });
  world.down('KeyW');
  world.down('KeyA');
  world.down('KeyQ');
  game.wait(300);
  assert.deepEqual(world.using(), ['RT', 'LEFT', 'LX']);
  assert.deepEqual([world.labels.LB, world.labels.RB], ['A', 'D']);
  world.up('KeyA');
  game.wait(200);
  for (const [key, button] of [['KeyD', 'RB'], ['KeyA', 'LB']]) {
    world.down(key);
    game.wait(40);
    assert.deepEqual(world.using(), [button, 'RT', 'LEFT'], `${key} changes the station and does not steer`);
    world.up(key);
    game.wait(200);
  }
  world.up('KeyQ');
  game.wait(300);
  world.down('KeyD');
  game.wait(200);
  assert.deepEqual(world.using(), ['RT', 'LX'], 'steers again');
});
test('with the radio held open, one move of the mouse pushes the stick once: held there the game goes on changing rows', async () => {
  const { world, game } = await play({ place: 'car' });
  world.down('KeyQ');
  game.wait(500);
  for (const way of [-1, 1, 1]) {
    for (let i = 0; i < 12; i += 1) { world.fire('pointerrawupdate', { movementX: 0, movementY: 40 * way }); game.wait(16); if (i === 5) assert.equal(world.pad().axes[3], way, 'pushed'); }
    assert.equal(world.pad().axes[3], 0, 'back in the middle while the hand still moves');
    game.wait(700);
    assert.equal(world.pad().axes[3], 0, 'and after it');
  }
});
test('RESET puts the car back on the road through a black picture: the keys stay those of the car', async () => {
  const { world, game } = await play({ place: 'car' });
  game.wait(12000);
  game.blank = true;
  game.wait(3000);
  game.focus = true;                            // the small map comes back a little after the picture
  for (let ms = 0; ms < 400; ms += 50) { game.wait(50); assert.equal(game.keys(), 'vehicle', `${ms} ms after the picture came back`); }
  game.focus = false;
  game.wait(5000);
  assert.equal(game.keys(), 'vehicle');
});
test('waking up on foot after a black picture has the keys for walking about a second later', async () => {
  const { world, game } = await play({ place: 'car' });
  game.wait(12000);
  game.blank = true;
  game.wait(3000);
  game.blank = false;
  game.arrive('foot');
  game.wait(1400);
  assert.equal(game.keys(), 'foot');
});
test('M opens the map, however long the pause menu takes, and W moves it', async () => {
  const { world, game } = await play();
  game.tap('KeyM');
  game.wait(1500);
  assert.equal(game.screen, 'map');
  assert.deepEqual(game.done, ['pause', 'map']);
  world.fire('pointerrawupdate', { movementX: 60, movementY: 0 });
  game.wait(24);
  assert.ok(world.pad().axes[0] > 0.3 && world.pad().axes[2] === 0, 'the mouse drags the map');
  game.wait(1200);
  world.down('KeyW');
  assert.deepEqual(world.using(), ['LY']);
  world.up('KeyW');
});
test('the phone leaves the player walking', async () => {
  const { world, game } = await play();
  game.tap('KeyT');
  game.wait(1800);
  assert.equal(game.screen, 'phone');
  assert.deepEqual([world.labels.first, world.labels.A, world.labels.B], [undefined, '↵', '⌫'], 'on every page the same key, whatever is first there');
  world.down('KeyW');
  game.wait(60);
  assert.deepEqual(world.using(), ['LY']);
  world.up('KeyW');
  game.tap('ArrowUp');
  game.wait(100);
  assert.equal(game.done.at(-1), 'UP', 'the arrows now work the phone');
  world.escape();
  game.wait(400);
  game.tap('KeyT');
  game.wait(200);
  assert.deepEqual(game.done.slice(-2), ['back', 'phone']);
});
test('what opens right after the phone was put away is not the phone', async () => {
  for (const [what, open] of [['Escape', (g) => g.world.escape()], ['a shop', (g) => { g.game.tap('KeyF'); g.game.go('shop', 300); }]]) {
    const g = await play(), { world, game } = g;
    game.tap('KeyT');
    game.wait(1800);
    world.escape();
    game.wait(1200);
    assert.equal(game.keys(), 'foot', 'the phone is away');
    open(g);
    game.wait(1000);
    assert.equal(game.keys(), 'menu', what);
  }
});
test('F3 is right when the picture is wrong', async () => {
  const { game } = await play();
  game.tap('F3');
  game.wait(3000);
  assert.equal(game.keys(), 'foot', 'W means the menu is gone');
  game.go('shop', 0);
  game.wait(500);
  game.tap('F3');
  game.wait(1000);
  assert.equal(game.keys(), 'foot');
  game.go(null);
  game.wait(500);
  game.go('shop', 0);
  game.wait(500);
  assert.equal(game.keys(), 'menu', 'the next one counts again');
});

test('number keys pick a weapon in one press, whatever was in hand', async () => {
  const { game } = await play();
  for (const [key, slot] of [['Digit6', 0], ['Digit2', 5], ['Digit5', 7], ['Digit1', 2], ['Digit0', 3]]) {
    game.done.length = 0;
    const from = game.now();
    game.tap(key);
    while (!game.done.length && game.now() - from < 3000) game.wait(20);
    assert.deepEqual(game.done, [`weapon ${slot}`]);
    assert.ok(game.now() - from < 900, `${game.now() - from} ms`);
    game.wait(300);
  }
});
test('what looks like a slot in a bright door before the wheel can be there does not end the choice', async () => {
  const { game } = await play();
  game.glare = 6;
  const from = game.now();
  game.tap('Digit3');
  while (game.on.includes('LB')) game.wait(10);
  assert.ok(game.now() - from >= 400, `LB was down for ${game.now() - from} ms: a tap takes out the last weapon instead`);
  assert.equal(game.done.at(-1), 'weapon 6');
});
test('the wheel of the mouse goes on by one from the weapon in hand, past empty places, bare hands and binoculars', async () => {
  const { world, game } = await play();
  const notch = (deltaY) => { world.fire('wheel', { deltaY }); game.wait(60); };
  notch(100);                                   // down is the next one, as in GTA V: 3 is the binoculars, 4 to 6 are empty
  game.wait(1500);
  assert.equal(game.weapon, 7);
  notch(100); notch(100);
  game.wait(1500);
  assert.equal(game.weapon, 1);
  notch(100);                                   // 2 is the bare hands
  game.wait(1500);
  assert.equal(game.weapon, 7);
  notch(-100);
  game.wait(1500);
  assert.equal(game.weapon, 1);
});
test('each notch is the next weapon, also when the last wheel was seen fading with the old one lit', async () => {
  const { world, game } = await play({ filled: 0b10111 });
  game.tap('Digit6');
  game.wait(1500);
  for (const weapon of [1, 4, 0, 1]) {
    world.fire('wheel', { deltaY: 100 });
    game.wait(1500);
    assert.equal(game.weapon, weapon);
  }
});
test('the first notch waits to see which places are empty, later ones do not', async () => {
  const { world, game } = await play({ filled: 0b100110 });
  game.slotsAt = 650;                           // as in the game: blurred first, the places a little later
  const notch = () => {
    const from = game.now();
    world.fire('wheel', { deltaY: 100 });
    game.wait(100);
    while (game.on.includes('LB')) game.wait(10);
    game.wait(300);
    return game.now() - from - 300;
  };
  notch();
  assert.equal(game.weapon, 5, '3 and 4 hold nothing to fight with');
  const took = notch();
  assert.equal(game.weapon, 1);
  assert.ok(took < 650, `${took} ms`);
});
test('from M until the map is there nothing else gets through, not even what was held before', async () => {
  const { world, game } = await play();
  world.down('KeyW');
  game.wait(300);
  assert.deepEqual(world.using(), ['LY']);
  game.tap('KeyM');
  const seen = new Set();
  const until = game.now() + 850;                // the menu, and the map loading
  while (game.now() < until) {
    for (const key of ['ArrowDown', 'Enter', 'KeyM', 'Space']) { world.down(key); game.wait(10); world.using().forEach((id) => seen.add(id)); world.up(key); }
    world.fire('mousedown', { button: 0 }); world.fire('mouseup', { button: 0 });
    world.fire('wheel', { deltaY: 100 });
    world.fire('pointerrawupdate', { movementX: 40, movementY: 40 });
    world.escape();
    game.wait(10);
    world.using().forEach((id) => seen.add(id));
  }
  world.up('KeyW');
  assert.deepEqual([...seen].sort(), ['A', 'MENU']);
  game.wait(1000);
  assert.deepEqual(game.done, ['pause', 'map']);
  assert.equal(game.screen, 'map');
  world.down('KeyW');
  assert.deepEqual(world.using(), ['LY'], 'and then the keys are back');
  world.up('KeyW');
});
test('when no map comes after M the keys come back by themselves', async () => {
  const { world, game } = await play();
  game.go = () => {};
  world.down('KeyM'); world.wait(60); world.up('KeyM');
  world.wait(4600);
  world.down('KeyW');
  assert.ok(world.using().includes('LY'));
  world.up('KeyW');
});
test('what the weapon wheel or the radio would take for a choice waits until that is gone, but moving goes on', async () => {
  const { world, game } = await play();
  game.tap('Digit3');
  game.wait(100);
  world.fire('mousedown', { button: 0 });
  world.down('KeyW');
  assert.deepEqual(world.using().filter((id) => id !== 'RX' && id !== 'RY').sort(), ['LB', 'LY'], 'walks, and does not go through the guns');
  while (game.on.includes('LB')) game.wait(10);
  game.wait(60);
  assert.ok(world.using().includes('RT'), 'then it shoots, as the button is still down');
  world.fire('mouseup', { button: 0 });
  world.up('KeyW');
  assert.ok(!game.done.some((what) => what.endsWith('gun')), `${game.done}`);

  const car = await play({ place: 'car' });
  car.game.wait(1500);
  car.world.fire('wheel', { deltaY: 100 });
  car.game.wait(100);
  car.world.down('KeyW'); car.world.down('KeyF');
  assert.deepEqual(car.world.using().sort(), ['LEFT', 'RT'], 'drives on, and gets out only after it');
  car.world.up('KeyF');
  while (car.game.on.includes('LEFT')) car.game.wait(10);
  car.game.wait(100);
  assert.ok(car.world.using().includes('Y'));
  car.world.up('KeyW');
});
test('B takes painkillers through the wheel', async () => {
  const { game } = await play();
  game.tap('KeyB');
  game.wait(1500);
  assert.deepEqual(game.done, ['wheel X', 'weapon 2']);
});

test('outside the game the keys are those for the Xbox itself', async () => {
  const { world, game } = await play({ place: 'car' });
  const front = (focused) => world.message({ focused, titleid: '7952987a' });
  front(false);
  assert.equal(world.api.watching(), null, 'no need to look at the picture');
  for (const [code, button] of [['ArrowUp', 'UP'], ['Enter', 'A'], ['Backspace', 'B'], ['Space', 'X'], ['KeyF', 'Y'], ['KeyQ', 'LB'], ['KeyE', 'RB'],
    ['PageUp', 'RT'], ['PageDown', 'LT'], ['KeyV', 'VIEW'], ['KeyM', 'MENU'], ['F9', 'GUIDE'], ['ShiftLeft', 'LS'], ['ControlLeft', 'RS'],
    ['KeyW', 'LY'], ['KeyA', 'LX'], ['KeyI', 'RY'], ['KeyL', 'RX']]) {
    world.down(code);
    game.wait(60);
    assert.deepEqual(world.using(), [button], code);
    world.up(code);
    game.wait(60);
  }
  world.fire('pointerrawupdate', { movementX: 0, movementY: 200 });
  assert.deepEqual(world.using(), ['DOWN'], 'the mouse moves the choice');
  game.wait(300);
  world.escape();
  assert.deepEqual(world.using(), ['B']);
  game.wait(300);
  front(true);
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle');
  assert.ok(game.done.includes('ask'), 'makes sure where the player is');
});

test('a PlayStation does not tell what is in front: F9 says its own pages are, and F9 again or a menu of the game that the game is', async () => {
  const world = await makeWorld({}, { ps: true });
  const game = startGame(world, {});
  game.wait(2500);
  const way = { ui: 'list', hits: [{ button: 'B', x: 1244, y: 691 }] };
  const sends = (code) => { world.down(code); world.wait(60); const using = world.using(); world.up(code); world.wait(60); return using; };
  assert.deepEqual(sends('Enter'), ['A'], 'before that, Enter confirms whatever the console asks');
  world.tap('F9');
  world.wait(300);
  assert.notEqual(world.api.watching(), null, 'the picture is all that tells when the game is back');
  for (const [code, button] of [['ArrowUp', 'UP'], ['Enter', 'A'], ['Backspace', 'B'], ['Space', 'X'], ['KeyF', 'Y'], ['KeyM', 'MENU'], ['KeyW', 'LY']]) assert.deepEqual(sends(code), [button], code);
  world.escape();
  assert.deepEqual(world.using(), ['B'], 'Escape goes back there, it does not ask for options');
  world.wait(300);
  world.api.saw({ ui: null, hits: [] });
  world.api.saw(way);
  assert.deepEqual(sends('ArrowUp'), ['UP'], 'seen once, it may be anything');
  world.api.saw(way);
  assert.deepEqual(sends('KeyW'), ['UP'], 'the menu of the game, with its own keys');
  world.tap('F9');
  world.wait(300);
  assert.deepEqual(sends('Enter'), ['A']);
  assert.deepEqual(sends('Space'), ['X'], 'from a menu of the game too');
  world.tap('F9');
  world.wait(300);
  assert.deepEqual(sends('KeyW'), ['LY'], 'by hand, when the game came back without a menu');
  assert.deepEqual(sends('Space'), ['A']);
});

test('on a PlayStation the pad to touch opens the map: M presses it, not through the menu, and V does not', async () => {
  const sends = (world, code) => { world.down(code); world.wait(60); const using = world.using(); world.up(code); world.wait(60); return using; };
  const ps = await makeWorld({}, { ps: true });
  startGame(ps, {}).wait(2500);
  assert.deepEqual(sends(ps, 'KeyM'), ['VIEW'], 'the pad to touch, which the bridge sends for View');
  ps.wait(2000);
  assert.deepEqual(ps.using(), [], 'and nothing after it: no steps through a menu');
  assert.deepEqual(sends(ps, 'KeyV'), [], 'the game has no button for the camera there');
  assert.equal(ps.labels.VIEW, 'M', 'the key on the pad to touch, where the game draws it');
  // An Xbox has no button for the map: View is the camera there.
  const { world } = await play();
  assert.deepEqual(sends(world, 'KeyV'), ['VIEW']);
  assert.deepEqual(sends(world, 'KeyM'), ['MENU'], 'the way through the menu');
  assert.equal(world.labels.VIEW, 'V');
});

test('on a PlayStation M closes the map that it opened right back into the game, and one from the menu goes back there', async () => {
  const world = await makeWorld({}, { ps: true });
  const game = startGame(world, {});
  game.touch = true;
  game.wait(2500);
  for (const close of ['KeyM', 'Backspace']) {
    game.tap('KeyM');
    game.wait(1500);
    assert.deepEqual([world.labels.A, world.labels.B], ['M1', 'M'], 'the keys of the map: the one that opened it closes it');
    game.done.length = 0;
    game.tap(close);
    game.wait(300);
    assert.deepEqual([game.screen, game.done], [null, ['back']]);
    assert.equal(world.labels.A, 'Space', 'the keys of the game, at once');
  }
  world.escape();
  game.wait(1000);
  for (const close of ['Backspace', 'KeyM']) {
    game.tap('Enter');
    game.wait(1500);
    assert.deepEqual([game.screen, world.labels.B], ['map', '⌫']);
    game.tap(close);
    game.wait(1000);
    assert.equal(game.screen, 'pause');
  }
});

test('on an Xbox the button of the console changes no keys: the console says itself what is in front', async () => {
  const { world, game } = await play();
  world.tap('F9');
  game.wait(300);
  assert.equal(game.keys(), 'foot');
});

test('coming back to the game counts, also when the console takes it back in the same breath', async () => {
  const { world, game } = await play({ place: 'car' });
  const front = (focused) => world.message({ focused, titleid: '7952987a' });
  front(false);
  game.wait(1000);
  front(true);
  front(false);                                                   // seen when a paused game was resumed from Home
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle');
  front(false);
  assert.equal(world.api.watching(), null, 'really gone this time');
});

test('a game other than GTA VI is played with the keys of the Xbox', async () => {
  const { world, game } = await play({ place: 'car' });
  const front = (titleid, focused = true) => world.message({ focused, titleid });
  front('6029bec2');                                              // started from the guide
  assert.equal(world.api.watching(), null, 'its picture is not read');
  world.down('Enter');
  game.wait(60);
  assert.deepEqual(world.using(), ['A']);
  world.up('Enter');
  game.wait(60);
  front('7952987A');                                              // GTA VI, whatever the case of the letters
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle');
  front('6029bec2', false);                                       // the guide over the other game
  front('6029bec2');
  game.wait(1500);
  assert.equal(game.keys(), 'foot', 'W is the left stick, as on Home');
  front(undefined);                                               // a console that does not say which game counts as before
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle');
});

test('F1 says that the game in front is GTA VI after all', async () => {
  const { world, game } = await play({ place: 'car' });
  const front = (focused) => world.message({ focused, titleid: 'abcd1234' });   // an edition with a number of its own
  front(true);
  game.wait(300);
  assert.equal(game.keys(), 'foot');
  game.tap('F1');
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle', 'the keys of the game, and the place stays');
  front(false);
  game.wait(300);
  front(true);
  game.wait(1500);
  assert.equal(game.keys(), 'vehicle', 'still so after the guide');
  game.tap('F1');
  game.wait(1500);
  assert.equal(game.keys(), 'foot', 'F1 is back to its own work');
});

test('steering rolls over quickly on wheels, and at once on foot', async () => {
  const world = await makeWorld();
  world.down('KeyD');
  assert.equal(world.pad().axes[0], 1);
  world.up('KeyD');
  world.tap('F1');
  world.wait(100);
  world.down('KeyD');
  world.wait(8);
  const first = world.pad().axes[0];
  assert.ok(first >= 0.25 && first < 0.4, `${first}`);
  world.wait(160);
  assert.equal(world.pad().axes[0], 1);
});
test('steering can go to full lock at once instead, and ] changes that while driving', async () => {
  const world = await makeWorld({ steerAtOnce: true });
  world.tap('F1');
  world.wait(100);
  world.down('KeyD');
  assert.equal(world.pad().axes[0], 1, 'full lock at the first read');
  world.wait(100);
  world.up('KeyD');
  assert.equal(world.pad().axes[0], 0, 'and straight again as soon as the key is up');
  world.tap('BracketRight');
  world.wait(100);
  world.down('KeyD');
  world.wait(8);
  const first = world.pad().axes[0];
  assert.ok(first >= 0.25 && first < 0.4, `rolls over again: ${first}`);
});
test('holding T keeps the right stick where the mouse pushed it', async () => {
  const world = await makeWorld();
  world.down('KeyJ');
  world.pad();
  world.fire('pointerrawupdate', { movementX: 0, movementY: 400 });
  world.wait(500);
  assert.deepEqual(world.pad().axes.slice(2).map(Math.round), [0, 1]);
  world.up('KeyJ');
  world.wait(200);
  assert.equal(Math.hypot(...world.pad().axes.slice(2)), 0);
});
test('the arrows turn a held stick on foot too', async () => {
  const world = await makeWorld();
  world.down('KeyJ');
  for (const [key, side] of [['ArrowRight', 1], ['ArrowLeft', -1]]) {
    for (let i = 0; i < 2; i++) { world.down(key); world.wait(400); world.up(key); }       // from the top, then back past it
    assert.ok(world.pad().axes[2] * side > (side > 0 ? 0.8 : -0.1), `${key} ${world.pad().axes}`);
  }
  world.up('KeyJ');
  world.down('ArrowRight');
  assert.deepEqual(world.using(), ['RIGHT'], 'and are the D-pad again');
});

test('the stick model is recovered from measured speeds', () => {
  const fitStick = new Function(`return (${load('fitStick')})`)();
  const speed = (stick) => 218 * ((stick - 0.08) / 0.92) ** 2.6;
  const fit = fitStick([0.15, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9].map((stick) => [stick, speed(stick)]));
  assert.ok(Math.abs(fit.maxTurn - 218) < 2 && Math.abs(fit.curve - 2.6) < 0.05 && Math.abs(fit.deadzone - 0.08) < 0.01, JSON.stringify(fit));
});

test('beside a pushed axis the left stick is not exactly 0, and let go it is', async () => {
  const world = await makeWorld();
  const left = () => [...world.pad().axes].slice(0, 2);
  assert.deepEqual(left(), [0, 0]);
  world.down('KeyW');
  let [x, y] = left();
  assert.equal(y, -1);
  assert.ok(x !== 0 && Math.abs(x) < 0.01, `beside forward ${x}`);
  world.up('KeyW');
  world.wait(100);
  world.down('KeyD');
  [x, y] = left();
  assert.equal(x, 1);
  assert.ok(y !== 0 && Math.abs(y) < 0.01, `beside right ${y}`);
  world.down('KeyS');
  [x, y] = left();
  assert.ok(Math.abs(x - Math.SQRT1_2) < 1e-9 && Math.abs(y - Math.SQRT1_2) < 1e-9, `two keys are left as they are: ${x}, ${y}`);
  world.up('KeyD');
  world.up('KeyS');
  world.wait(100);
  assert.deepEqual(left(), [0, 0], 'a stick let go is exactly in the middle');
});
test('while the stick key is held the triggers are pressed a little at a time, everywhere else at once', async () => {
  const world = await makeWorld();
  const rt = () => world.pad().buttons[7].value;
  world.fire('mousedown', { button: 0 });
  assert.equal(rt(), 1, 'a gun fires at once');
  world.fire('mouseup', { button: 0 });
  world.wait(100);
  assert.equal(rt(), 0);

  world.down('KeyJ');
  world.fire('mousedown', { button: 0 });
  world.wait(500);
  const half = rt();
  assert.ok(half > 0.3 && half < 0.5, `after half a second ${half}`);
  world.fire('mouseup', { button: 0 });
  world.wait(200);
  const less = rt();
  assert.ok(less > 0.2 && less < half, `eases off, not to nothing: ${less}`);
  world.fire('mousedown', { button: 0 });
  world.wait(100);
  world.up('KeyJ');
  assert.ok(rt() < 0.5, 'letting go of the stick key does not press the trigger to the end');
  world.fire('mouseup', { button: 0 });
  world.wait(100);
  assert.equal(rt(), 0);
  world.fire('mousedown', { button: 0 });
  assert.equal(rt(), 1, 'and a gun fires at once again');
});

test('after a fast sweep the camera stops, or turns back, with the hand', async () => {
  for (const cmPerSecond of [20, 40, 80]) for (const back of [0, -1]) {
    const world = await makeWorld({ fps: 30 });
    let late = 0;
    for (let t = 0; t < 800; t += 4) {
      world.advance(4);
      const way = t < 250 ? 1 : back;
      if (way && t % 8 === 0) world.fire('pointerrawupdate', { movementX: Math.round(way * cmPerSecond * 0.008 * 800 / 2.54), movementY: 0, timeStamp: world.now });
      if (world.pad().axes[2] > 0.02) late = t - 250;
    }
    assert.ok(late <= 100, `${cmPerSecond} cm/s, then ${back ? 'back' : 'still'}: went on for ${late} ms`);
  }
});
