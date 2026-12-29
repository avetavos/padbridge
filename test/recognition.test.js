'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { layout, classify, createRecognizer } = require('../src/recognition');
const { makeWorld } = require('./world');

function line(region, text, y = 24, x = 120, confidence = 1) {
  const r = layout.regions[region];
  return { text, confidence, x: (r.x + x) / layout.width, y: (r.y + y) / layout.height };
}
const menu = (...words) => words.map((word, i) => line('menu', word, 30 + 28 * i));
const plane = classify([line('card', 'LAPWING'), line('card', "Kyle’s Mallard", 43)]);

test('only complete, confident words in the expected crop become context', () => {
  assert.deepEqual(classify([line('prompt', '• BREAK IN')]), { cue: 'interaction', action: 'BREAK IN' });
  for (const word of ['SLIM JIM', 'CLONE KEY', 'SMASH WINDOW']) {
    assert.equal(classify([line('prompt', word)]).action, word);
  }
  assert.equal(classify(menu('ACCESS', 'SECURITY', 'TRACKER', 'LOCKED')).cue, 'locked');
  assert.equal(classify(menu('CLOSE MENU O', 'ADD MARKER')).cue, 'map');
  assert.equal(classify([line('header', 'HELP'), line('header', 'BASICS')]).cue, 'menu');
  assert.equal(classify([line('hint', 'and hotwire the vehicle.')]).cue, 'hotwire');
  assert.equal(classify([line('prompt', 'BUSTED', 80, 360)]).cue, 'busted');
  assert.deepEqual(classify([
    line('prompt', 'Pick up a slim jim'), line('prompt', 'BREAK IN', 35, 150, 0.4),
    line('prompt', 'HELICOPTERS STOLEN'), line('prompt', 'WASTED', 80, 25),
    line('hint', 'BREAK IN'), line('menu', 'BACK'), line('menu', 'ACCESS'),
    line('menu', 'LOCKED'), line('header', 'My private name'),
  ]), {});
});

test('only an aligned, recognized make and model on a card can identify an aircraft', () => {
  assert.equal(plane.aircraft, true);
  assert.equal(classify([line('card', 'MAIBATSU'), line('card', "'97 PENUMBRA FF", 44)]).aircraft, false);
  for (const lines of [
    menu('LAPWING', 'MALLARD'), [line('card', 'MALLARD')],
    [line('card', 'VAPID'), line('card', 'MALLARD', 44)],
    [line('card', 'LAPWING'), line('card', 'MALLARD', 44, 180)],
    [line('card', 'LAPWING'), line('card', 'MALLARD', 44, 120, 0.5)],
    [line('card', 'LAPWING'), line('card', 'MALLARD', 44), ...menu('SET DESTINATION', 'CLOSE MENU')],
  ]) assert.equal(classify(lines).aircraft, undefined);
});

test('recognition accepts only a bounded packed crop and keeps no queue', async () => {
  const pixels = new Uint8ClampedArray(layout.width * layout.height * 4);
  let finish;
  const read = createRecognizer({ recognize(buffer, width, height) {
    assert.ok(Buffer.isBuffer(buffer));
    assert.equal(width * height * 4, pixels.length);
    return new Promise((resolve) => { finish = resolve; });
  } });
  assert.equal(await read(pixels.subarray(4)), null);
  const work = read(pixels);
  assert.equal(await read(pixels), null);
  finish([line('prompt', 'this should not be sent to the renderer')]);
  assert.deepEqual(await work, {});
});

const car = { map: true, card: true };
function show(w, evidence, count = 1) {
  for (let i = 0; i < count; i++) {
    w.advance(180);
    w.api.saw({ map: false, card: false, ...evidence });
  }
  return w.api.gameState();
}

test('an interaction prompt prevents a false entry without enabling stick rotation', async () => {
  const w = await makeWorld({ hudOCR: true, autoBreakIn: true });
  show(w, {}, 4);
  w.down('KeyW');
  w.tap('KeyF');
  const text = { cue: 'interaction', action: 'SLIM JIM', sampled: w.now };
  assert.equal(show(w, { map: true, text }, 4).state, 'INTERACTION');
  w.advance(300);
  assert.equal(w.api.gameState().text, null);
  show(w, { map: true }, 4);
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(show(w, car, 3).state, 'IN_VEHICLE');
});

test('HUD geometry remains required and two independent aircraft reads refine a vehicle layer', async () => {
  const w = await makeWorld({ hudOCR: true });
  w.down('KeyW');
  show(w, { text: { ...plane, sampled: w.now } }, 3);
  assert.deepEqual(w.using(), ['LY']);
  show(w, car, 3);
  assert.deepEqual(w.using(), ['RT']);
  const text = { ...plane, sampled: w.now };
  assert.equal(show(w, { ...car, text }, 4).layer, 'drive');
  assert.equal(show(w, { ...car, text: { ...plane, sampled: w.now } }).layer, 'fly');
  assert.deepEqual(w.using(), ['RT']);
  w.tap('F5');
  for (let i = 0; i < 4; i++) show(w, { ...car, text: { ...plane, sampled: w.now } });
  assert.deepEqual(w.using(), ['LY']);
  assert.equal(w.api.gameState().confidence, 'manual');
});

test('menu, car scan and death overlays suspend inference, stale OCR and presence cannot change bindings', async () => {
  const w = await makeWorld({ hudOCR: true });
  w.down('KeyW');
  w.api.presence('Vice City');
  for (const [cue, state] of [['map', 'MENU'], ['locked', 'VEHICLE_SCAN'], ['wasted', 'WASTED'], ['busted', 'BUSTED']]) {
    const s = show(w, { ...car, text: { cue, sampled: w.now } }, 4);
    assert.equal(s.state, state);
    assert.equal(s.region, 'Vice City');
    w.tap('KeyF');
    assert.deepEqual(w.using(), ['LY']);
  }
  w.advance(46000);
  assert.equal(w.api.gameState().region, null);
  assert.equal(show(w, { ...car, text: { cue: 'menu', sampled: w.now - 900 } }, 3).layer, 'drive');
  w.api.presence('GTA VI');
  assert.deepEqual(w.using(), ['RT']);
  w.fire('blur');
  assert.equal(w.api.gameState().region, null);
});

test('a map appearing just after a read gets a chance to reveal a door prompt before W changes', async () => {
  for (const reply of ['prompt', 'clear', 'missing']) {
    const w = await makeWorld({ hudOCR: true });
    show(w, {}, 4);
    const previous = w.now;
    w.down('KeyW');
    w.tap('KeyF');
    show(w, { map: true, text: { sampled: previous } }, 3);
    assert.deepEqual(w.using(), ['LY']);
    const text = { sampled: w.now };
    if (reply === 'prompt') text.cue = 'interaction';
    show(w, { map: true, text: reply === 'missing' ? undefined : text }, 4);
    assert.deepEqual(w.using(), reply === 'prompt' ? ['LY'] : ['RT'], reply);
  }
});

test('only an explicit boolean enables optional local OCR', () => {
  const { sanitize } = require('../src/config');
  assert.equal(sanitize().profiles.gta6.mouse.hudOCR, false);
  for (const hudOCR of [true, false, 1, 'true', null]) {
    const cfg = sanitize({ profiles: { gta6: { rev: 3, mouse: { hudOCR } } } });
    assert.equal(sanitize(cfg).profiles.gta6.mouse.hudOCR, hudOCR === true);
  }
});
