'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitize } = require('../src/config');

/** What the app makes of a saved GTA VI profile. */
const read = (profile) => sanitize({ profiles: { gta6: { rev: 2, ...profile } } }).profiles.gta6;

test('every control has a key, and no key is used twice', () => {
  const p = sanitize().profiles.gta6;
  for (const layer of [p.foot, p.drive, p.fly]) {
    for (const [action, codes] of Object.entries(layer)) assert.ok(codes.length, action);
    const codes = [...Object.values(layer), ...Object.values(p.app)].flat();
    assert.deepEqual(codes.filter((c, i) => codes.indexOf(c) !== i), []);
  }
});
test('the preset survives sanitizing unchanged', () => {
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(sanitize()))), sanitize());
});
test('garbage falls back to defaults', () => {
  for (const bad of [null, 5, 'x', [], { profiles: 3 }, { profiles: { gta6: { foot: 1, mouse: 'no', app: [] } }, active: 'toString' }]) {
    assert.deepEqual(sanitize(bad), sanitize());
  }
});
test('duplicates, reserved and invalid codes are dropped', () => {
  const { foot } = read({ foot: { A: ['Digit0', 'Escape', '<b>', 7, 'F8'], B: ['Digit0', 'KeyX'] } });
  assert.deepEqual(foot.A, ['Digit0']);
  assert.deepEqual(foot.B, ['KeyX']);
});
test('a control can be left unbound, but the toggle cannot', () => {
  const p = read({ foot: { A: [] }, app: { TOGGLE: [] } });
  assert.deepEqual(p.foot.A, []);
  assert.deepEqual(p.app.TOGGLE, ['F8', 'Backslash']);
});
test('mouse values are clamped', () => {
  const { mouse } = read({ mouse: { cm360: 999, smoothing: -1, dpi: NaN } });
  assert.deepEqual([mouse.cm360, mouse.smoothing, mouse.dpi], [100, 0, 800]);
});
test('new shortcuts never steal a key the user already bound', () => {
  const p = read({ foot: { A: ['KeyN'] } });
  assert.deepEqual(p.foot.A, ['KeyN']);
  assert.deepEqual(p.app.POINTER, []);
});
test('a file from 1.3.0 loses the other games and keeps GTA VI', () => {
  const config = sanitize({ active: 'cod', profiles: { cod: { foot: { A: ['KeyN'] } }, gta6: { rev: 2, foot: { A: ['KeyU'] } } } });
  assert.equal(config.active, 'gta6');
  assert.deepEqual(Object.keys(config.profiles), ['gta6']);
  assert.deepEqual(config.profiles.gta6.foot.A, ['KeyU']);
});
test('keys and numbers for the old engine are replaced, a calibration is kept', () => {
  const mouse = { dpi: 1600, cm360: 30, vertical: 1.8, adsScale: 1.35, smoothing: 0.4, maxTurn: 240, curve: 1.5 };
  const fresh = read({ rev: 1, foot: { Y: ['KeyF'] }, mouse });
  assert.deepEqual(fresh.foot.VEHICLE, ['KeyF']);
  assert.deepEqual([fresh.mouse.dpi, fresh.mouse.vertical, fresh.mouse.smoothing, fresh.mouse.maxTurn, fresh.mouse.curve], [1600, 1, 0, 218, 3]);
  assert.equal(read({ rev: 1, mouse: { ...mouse, calibrated: true } }).mouse.maxTurn, 240);
});
