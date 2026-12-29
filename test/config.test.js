'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitize } = require('../src/config');

/** What the app makes of a saved GTA VI profile. */
const read = (profile) => sanitize({ profiles: { gta6: { rev: 3, ...profile } } }).profiles.gta6;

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
test('automatic Break In detection requires explicit opt-in and survives a saved profile', () => {
  assert.equal(sanitize().profiles.gta6.mouse.autoBreakIn, false);
  for (const autoBreakIn of [false, 'true', 1, null, {}]) {
    assert.equal(read({ mouse: { autoBreakIn } }).mouse.autoBreakIn, false);
  }
  const profile = read({ mouse: { autoBreakIn: true } });
  assert.equal(read(JSON.parse(JSON.stringify(profile))).mouse.autoBreakIn, true);
});
test('new shortcuts never steal a key the user already bound', () => {
  const p = read({ foot: { A: ['F3'] } });
  assert.deepEqual(p.foot.A, ['F3']);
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

test('revision 2 upgrades the old defaults, keeping custom bindings and mouse tuning', () => {
  const old = {
    rev: 2, app: { POINTER: ['KeyN'], STATS: ['F2'] },
    foot: { X: ['KeyR', 'KeyO', 'KeyX'], Y: ['KeyE', 'KeyY'], RIGHT: ['ArrowRight'], RB: [], B: ['KeyU'] },
    drive: { LS: ['KeyE', 'KeyG'], RIGHT: ['ArrowRight'] },
    fly: { X: ['KeyA'], B: ['KeyD', 'Backspace'], LS_LEFT: ['Numpad4', 'ArrowLeft'] },
    mouse: { dpi: 1600, cm360: 35, smoothing: 0.25, maxTurn: 271 },
  };
  const p = read(old);
  assert.deepEqual(p.app.POINTER, ['F3']);
  assert.deepEqual(p.app.STATS, ['F2']);
  assert.deepEqual(p.drive.LS, ['KeyN', 'KeyG']);
  assert.deepEqual(p.foot.RIGHT, ['KeyE', 'ArrowRight']);
  assert.deepEqual(p.foot.SHOULDER, ['KeyX']);
  assert.deepEqual(p.foot.RB, []);
  assert.deepEqual(p.foot.B, ['KeyU']);
  assert.deepEqual(p.fly.LS_LEFT, ['KeyA', 'Numpad4']);
  assert.deepEqual([p.mouse.dpi, p.mouse.cm360, p.mouse.smoothing, p.mouse.maxTurn], [1600, 35, 0.25, 271]);
  assert.deepEqual(old.app.POINTER, ['KeyN']);
  assert.deepEqual(read(p), p);
});
test('current custom shortcuts and mouse options survive export and import', () => {
  const p = read({ app: { POINTER: ['KeyN'] }, mouse: { lowLatency: true, uncoalesced: true } });
  assert.deepEqual(p.app.POINTER, ['KeyN']);
  assert.deepEqual(p.drive.LS, ['KeyG']);
  assert.equal(p.mouse.lowLatency, true);
  assert.equal(p.mouse.uncoalesced, true);
  assert.deepEqual(read(p), p);
  assert.equal(read({ mouse: { uncoalesced: 'true' } }).mouse.uncoalesced, false);
});
