'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const run = (...args) => spawnSync(process.execPath, [require.resolve('../scripts/shadow-report'), ...args],
  { encoding: 'utf8' });

function report(t, lines) {
  const dir = mkdtempSync(join(tmpdir(), 'padbridge-shadow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'samples.jsonl');
  writeFileSync(path, lines.join('\r\n'));
  const { status, stdout, stderr } = run(path);
  assert.equal(status, 0, stderr);
  return stdout;
}

test('shadow report counts sampled disagreements and uses nearest-rank round trips', (t) => {
  const sample = (ms, extra = {}) => JSON.stringify({ ms, state: 'UNKNOWN', layer: 'drive',
    reason: 'noMap', wHeld: false, prediction: 'unknown', confidence: 0.7, ...extra });
  const output = report(t, [
    sample(20, { prediction: 'driver', layer: 'foot', reason: 'initial' }),
    sample(19, { prediction: 'foot', wHeld: true }),
    sample(18, { prediction: 'foot' }),
    sample(17, { prediction: 'passenger', state: 'EXITING_VEHICLE', reason: 'door', wHeld: true }),
    sample(16, { prediction: 'transition', wHeld: true }),
    ...Array.from({ length: 15 }, (_, i) => sample(i + 1)),
    '', sample(-1), sample(500, { prediction: 'toString' }), sample(600, { confidence: 2 }),
    sample(700, { wHeld: 1 }), 'null', '{"state":',
  ]);
  assert.match(output, /Samples 20, W held 3, skipped 6/);
  assert.match(output, /p50 10\.0 ms, p95 19\.0 ms/);
  assert.match(output, /foot 2, driver 1, passenger 1, transition 1, menu 0, unknown 15/);
  assert.match(output, /drive vs foot \(UNKNOWN, noMap\)  2, W held 1/);
  assert.match(output, /drive vs passenger \(EXITING_VEHICLE, door\)  1, W held 1/);
  assert.match(output, /foot vs driver \(UNKNOWN, initial\)  1, W held 0/);
  assert.doesNotMatch(output, /vs (unknown|transition)/);
});

test('shadow report handles an incomplete first sample and missing paths', (t) => {
  assert.equal(report(t, ['{']).trim(), 'Samples 0, W held 0, skipped 1');
  assert.equal(run().status, 1);
  assert.equal(run(join(__filename, 'missing.jsonl')).status, 1);
});

test('video timings separate the history window from encoding and inference', (t) => {
  const output = report(t, [JSON.stringify({ ms: 750, historyMs: 1115, state: 'ENTERING_VEHICLE',
    layer: 'foot', reason: 'door', wHeld: true, prediction: 'transition', confidence: 0.7 })]);
  assert.match(output, /Last sample.*p50 750\.0 ms/);
  assert.match(output, /First video sample.*p50 1865\.0 ms/);
});
