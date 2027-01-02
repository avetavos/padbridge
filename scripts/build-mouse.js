'use strict';
const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, rmSync } = require('node:fs');
const path = require('node:path');

const native = path.resolve(__dirname, '../src/native');
const platform = process.argv[2] ?? process.platform;
if (platform !== process.platform) {
  // An installer for Windows that is made on a Mac takes what GitHub built, see .github/workflows/keys.yml.
  if (!existsSync(path.join(native, `keys-${platform}.node`))) throw new Error(`No keys-${platform}.node. Get it with: gh run download --name keys-${platform} --dir src/native`);
} else if (platform === 'darwin') {
  const include = path.resolve(process.execPath, '../../include/node');
  if (!existsSync(path.join(include, 'node_api.h'))) throw new Error('Node.js headers not found under ' + include);
  function build(name, ...flags) {
    execFileSync('/usr/bin/xcrun', [
      'clang', '-arch', 'arm64', '-mmacosx-version-min=12.0', '-O2',
      '-bundle', '-undefined', 'dynamic_lookup', '-I', include, ...flags,
      '-o', path.join(native, name + '.node'), path.join(native, name + '.m'),
    ], { stdio: 'inherit' });
  }
  build('mouse', '-framework', 'AppKit');
  build('ocr', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'CoreGraphics', '-framework', 'Vision');
  build('keys-darwin', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'IOKit');
} else if (platform === 'win32') {
  // node-gyp comes with electron-builder. It finds the compiler of Visual Studio and gets the headers.
  execFileSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild', '--arch=x64', '--directory', native], { stdio: 'inherit' });
  copyFileSync(path.join(native, 'build/Release/keys-win32.node'), path.join(native, 'keys-win32.node'));
  rmSync(path.join(native, 'build'), { recursive: true });
}
