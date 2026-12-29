'use strict';
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { build } = require('../scripts/live');

test('the copy for tests in the real game still fits the app', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'padbridge-'));
  t.after(() => rmSync(home, { recursive: true }));
  build(path.join(home, 'app'));
  for (const name of ['main', 'preload', 'screen']) execFileSync(process.execPath, ['--check', path.join(home, 'app/src', `${name}.js`)]);
});
