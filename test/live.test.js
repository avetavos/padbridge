'use strict';
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { build } = require('../scripts/live');

test('the copy for tests in the real game still fits the app', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'padbridge-'));
  t.after(() => rmSync(home, { recursive: true }));
  build(path.join(home, 'app'));
  for (const name of ['main', 'preload', 'screen']) execFileSync(process.execPath, ['--check', path.join(home, 'app/src', `${name}.js`)]);
});

test('the steps look for the set of keys where the app writes it', () => {
  // The steps know the line by its place in the window. It moved once, and `need` found nothing from then on.
  const read = (file) => readFileSync(path.join(__dirname, '..', file), 'utf8');
  const [, top, left] = read('scripts/live.js').match(/style\.top === '([^']+)' && style\.left === '([^']+)'/) ?? [];
  assert.ok(read('src/preload.js').includes(`statsBox.style.cssText = 'position:fixed;top:${top};left:${left};`));
});
