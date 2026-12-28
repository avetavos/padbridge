'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitize } = require('../src/config');

const layersOf = (p) => [p.foot, p.drive, p.fly].filter(Boolean);

test('every profile binds every control, with no input used twice', () => {
  for (const [id, p] of Object.entries(sanitize().profiles)) {
    for (const layer of layersOf(p)) {
      for (const [action, codes] of Object.entries(layer)) assert.ok(codes.length, `${id} ${action}`);
      const codes = [...Object.values(layer), ...Object.values(p.app)].flat();
      const dupes = codes.filter((c, i) => codes.indexOf(c) !== i);
      assert.deepEqual(dupes, [], id);
    }
  }
});
test('presets survive sanitizing unchanged', () => {
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(sanitize()))), sanitize());
  assert.deepEqual(sanitize().profiles.gta5.foot.RIGHT, ['ArrowRight', 'KeyE']);
  assert.deepEqual(sanitize().profiles.gta5.foot.SPECIAL, ['CapsLock']);
});
test('garbage falls back to defaults', () => {
  for (const bad of [null, 5, 'x', [], { profiles: 3 }, { profiles: { cod: { foot: 1, mouse: 'no', app: [] } }, active: 'toString' }]) {
    assert.deepEqual(sanitize(bad), sanitize());
  }
});
test('duplicates, reserved and invalid codes are dropped', () => {
  const { foot } = sanitize({ profiles: { cod: { foot: { A: ['KeyN', 'Escape', '<b>', 7, 'F8'], B: ['KeyN', 'KeyX'] } } } }).profiles.cod;
  assert.deepEqual(foot.A, ['KeyN']);
  assert.deepEqual(foot.B, ['KeyX']);
});
test('a control can be left unbound, but the toggle cannot', () => {
  const p = sanitize({ profiles: { cod: { foot: { A: [] }, app: { TOGGLE: [] } } } }).profiles.cod;
  assert.deepEqual(p.foot.A, []);
  assert.deepEqual(p.app.TOGGLE, ['F8', 'Backslash']);
});
test('mouse values are clamped', () => {
  const { mouse } = sanitize({ profiles: { cod: { mouse: { cm360: 999, smoothing: -1, dpi: NaN } } } }).profiles.cod;
  assert.equal(mouse.cm360, 100);
  assert.equal(mouse.smoothing, 0);
  assert.equal(mouse.dpi, 800);
});
test('a version 1 file becomes the general profile', () => {
  const c = sanitize({ version: 1, bindings: { A: ['KeyN'], TOGGLE: ['F6'] }, mouse: { invertY: true } });
  assert.deepEqual(c.profiles.general.foot.A, ['KeyN']);
  assert.deepEqual(c.profiles.general.app.TOGGLE, ['F6']);
  assert.equal(c.profiles.general.mouse.invertY, true);
});
test('new shortcuts never steal a key the user already bound', () => {
  const p = sanitize({ profiles: { cod: { foot: { A: ['KeyN'] } } } }).profiles.cod;
  assert.deepEqual(p.foot.A, ['KeyN']);
  assert.deepEqual(p.app.POINTER, []);
});
test('an older GTA V preset is replaced but its calibration is kept', () => {
  const old = { profiles: { gta5: { foot: { Y: ['KeyF'] }, mouse: { maxTurn: 321, calibrated: true } } } };
  const { gta5 } = sanitize(old).profiles;
  assert.deepEqual(gta5.foot.VEHICLE, ['KeyF']);
  assert.equal(gta5.mouse.maxTurn, 321);
});
test('GTA VI numbers tuned by eye against the old engine are dropped, a calibration is kept', () => {
  const mouse = { dpi: 1600, cm360: 30, vertical: 1.8, adsScale: 1.35, smoothing: 0.4, maxTurn: 240, curve: 1.5 };
  const fresh = sanitize({ profiles: { gta6: { mouse } } }).profiles.gta6.mouse;
  assert.equal(fresh.dpi, 1600);
  assert.deepEqual([fresh.vertical, fresh.smoothing, fresh.maxTurn, fresh.curve, fresh.fps], [1, 0, 218, 3, 30]);
  assert.equal(sanitize({ profiles: { gta6: { mouse: { ...mouse, calibrated: true } } } }).profiles.gta6.mouse.maxTurn, 240);
});
