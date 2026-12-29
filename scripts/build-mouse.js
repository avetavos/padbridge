'use strict';
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

if (process.platform === 'darwin') {
  const native = path.resolve(__dirname, '../src/native');
  const include = path.resolve(process.execPath, '../../include/node');
  if (!existsSync(path.join(include, 'node_api.h'))) throw new Error('Node.js headers not found under ' + include);
  function build(name, ...flags) {
    execFileSync('/usr/bin/xcrun', [
      'clang', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0', '-O2',
      '-bundle', '-undefined', 'dynamic_lookup', '-I', include, ...flags,
      '-o', path.join(native, name + '.node'), path.join(native, name + '.m'),
    ], { stdio: 'inherit' });
  }
  build('mouse', '-framework', 'AppKit');
  build('ocr', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'CoreGraphics', '-framework', 'Vision');
}
