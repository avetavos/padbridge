'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitize } = require('../src/config');
const { makeWorld } = require('./world');

test('vehicle look multipliers default to neutral and survive import within limits', () => {
  const config = sanitize();
  const { mouse } = config.profiles.gta6;
  const scales = () => {
    const { driveScale, flyScale } = sanitize(config).profiles.gta6.mouse;
    return [driveScale, flyScale];
  };
  delete mouse.driveScale;
  delete mouse.flyScale;
  assert.deepEqual(scales(), [1, 1]);
  Object.assign(mouse, { driveScale: 1.35, flyScale: 0.85 });
  assert.deepEqual(scales(), [1.35, 0.85]);
  Object.assign(mouse, { driveScale: -1, flyScale: 40 });
  assert.deepEqual(scales(), [0.25, 3]);
});

const settings = {
  dpi: 254, cm360: 10, vertical: 1.5, maxTurn: 360, adsTurn: 360, curve: 1,
  adsScale: 0.75, driveScale: 0.5, flyScale: 2,
};
const move = (w, movementX, movementY = 0) => w.fire('pointerrawupdate', { movementX, movementY });

for (const lowLatency of [false, true]) {
  test(`look sensitivity follows the current layer and leaves calibration alone (low latency ${lowLatency})`, async () => {
    const w = await makeWorld({ ...settings, lowLatency });
    function check(scale, measuring = false) {
      w.wait(100);
      if (measuring) w.api.move(4, -2);
      else move(w, 4, -2);
      w.advance(16);
      const [, , x, y] = w.pad().axes;
      // 100 counts/cm, 10 cm per turn, 30 frames/s and one turn/s at full stick.
      assert.ok(Math.abs(x - 0.12 * scale) < 1e-6, `x ${x} at scale ${scale}`);
      assert.ok(Math.abs(y + 0.09 * scale) < 1e-6, `y ${y} at scale ${scale}`);
    }
    check(1);
    w.fire('mousedown', { button: 2 });
    check(settings.adsScale);
    w.fire('mouseup', { button: 2 });
    w.tap('KeyZ');
    check(settings.driveScale);
    w.tap('KeyF');
    check(1);
    w.tap('KeyB');
    check(settings.flyScale);
    w.tap('F7');
    assert.equal(w.api.measuring(), true);
    check(1, true);
  });

  test(`look multipliers do not change lock or menu travel (low latency ${lowLatency})`, async () => {
    const w = await makeWorld({ ...settings, lowLatency });
    for (const code of ['KeyZ', 'KeyB']) {
      w.tap(code);
      w.down('KeyT');
      move(w, 7);
      assert.equal(w.pad().axes[2], 0);
      move(w, 2);
      assert.equal(w.pad().axes[2], 1);
      w.up('KeyT');
      w.tap('F3');
      move(w, 39);
      assert.deepEqual(w.using(), []);
      move(w, 1);
      assert.deepEqual(w.using(), ['RIGHT']);
      w.tap('F3');
    }
  });
}
