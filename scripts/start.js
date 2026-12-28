'use strict';
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// A terminal server can outlive the macOS desktop session. Electron launched
// directly from that background session can draw windows but cannot take focus.
if (process.platform === 'darwin' &&
    execFileSync('/bin/launchctl', ['managername'], { encoding: 'utf8' }).trim() === 'Background') {
  const bundle = path.resolve(require('electron'), '../../..');
  execFileSync('/usr/bin/open', ['-n', bundle, '--args', path.resolve(process.argv[2]), ...process.argv.slice(3)]);
} else {
  require('electron/cli.js');
}
