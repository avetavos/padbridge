'use strict';
// Independent mouse, browser and game clocks. No network, decoder or display.
const { makeWorld } = require('../test/world');
const phases = 48;
const frameMs = 1000 / 30;

async function simulate(pollMs, phase) {
  const world = await makeWorld({ lowLatency: true, smoothing: 0, fps: 30 });
  const start = world.now;
  const samples = [];
  let axis = 0;
  let nextPoll = pollMs * (phase + 0.5) / phases;
  let nextFrame = frameMs * ((phase * 0.61803398875 + 0.15625) % 1);
  let nextMove = 100;
  let counts = 0;
  // A 125 Hz mouse turns at 40 degrees/s, reverses, stops, then moves one count.
  while (true) {
    const at = Math.min(nextMove, nextPoll, nextFrame);
    if (at >= 2300) break;
    world.advance(start + at - world.now);
    if (at === nextMove) {
      counts += (40 / 125) * (800 * 20) / (360 * 2.54);
      const dx = at === 2100 ? 1 : Math.floor(counts) * (at < 900 ? 1 : -1);
      counts %= 1;
      world.fire('pointerrawupdate', { movementX: dx, movementY: 0 });
      nextMove = at === 2100 ? Infinity : at === 1692 ? 2100 : at + 8;
    }
    if (at === nextPoll) {
      axis = world.pad().axes[2];
      nextPoll += pollMs;
    }
    if (at === nextFrame) {
      samples.push({ at, axis });
      nextFrame += frameMs;
    }
  }
  const last = samples.findLast((s) => s.at < 2100 && s.axis !== 0);
  return {
    reverse: (samples.find((s) => s.at >= 900 && s.axis < 0)?.at ?? Infinity) - 900,
    stop: (samples.find((s) => s.at > last?.at && s.axis === 0)?.at ?? Infinity) - 1692,
    missed: !samples.some((s) => s.at >= 2100 && s.axis > 0),
  };
}

async function main() {
  const results = [];
  for (const pollMs of [4, 1000 / 120, 16, 1000 / 60]) {
    const runs = [];
    for (let i = 0; i < phases; i++) runs.push(await simulate(pollMs, i));
    const p95 = (key) => runs.map((r) => r[key]).sort((a, b) => a - b)[Math.ceil(phases * 0.95) - 1].toFixed(1);
    results.push({ pollMs: pollMs.toFixed(2), reverseP95ms: p95('reverse'), stopP95ms: p95('stop'),
      missedImpulses: runs.filter((r) => r.missed).length, phases });
  }
  console.table(results);
}
main();
