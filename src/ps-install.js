'use strict';
// Puts the two programs that talk to a PlayStation (see ps.js) in their folder, for Windows: the ready-made ones of a
// release of ours, which .github/workflows/ps-bridge-windows.yml builds, tries and attaches there with their source.
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { setTimeout: wait } = require('node:timers/promises');
const { promisify } = require('node:util');

// The release it was first attached to. It stays there for as long as an app asks for it.
const BRIDGE = {
  url: 'https://github.com/avetavos/padbridge/releases/download/v3.0.0/PlayStation-connector-win-x64.zip',
  size: 99407417,
  sha256: '593e47c6a3fbf3183ee88b68150746a8d2aacdba26882fdae32d34ae5e445123',
};
// The one of Windows itself, which reads zip. Git brings another one that does not.
const TAR = process.platform === 'win32' ? `${process.env.SystemRoot}\\System32\\tar.exe` : 'tar';

/** Fetches it into `dir`, and tells how much has come, in percent. When it throws, what was in `dir` is still there. */
async function installBridge(fetch, dir, tell, { url, size, sha256 } = BRIDGE) {
  const home = path.dirname(dir), fresh = `${path.basename(dir)}-new`, zip = `${fresh}.zip`;
  const clear = () => Promise.all([fresh, zip].map((name) => fs.promises.rm(path.join(home, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
  await clear();
  fs.mkdirSync(path.join(home, fresh), { recursive: true });
  try {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
    const hash = crypto.createHash('sha256');
    let come = 0, told = -1;
    await pipeline(answer.body, async function* (pieces) {
      for await (const piece of pieces) {
        hash.update(piece);
        come += piece.length;
        const percent = Math.min(100, Math.floor((come / size) * 100));
        if (percent > told) tell(told = percent);
        yield piece;
      }
    }, fs.createWriteStream(path.join(home, zip)));
    if (hash.digest('hex') !== sha256) throw new Error('not the file of the release, by its SHA-256');
    // By names without a folder: a folder in Thai letters does not get through to tar on every Windows.
    await promisify(execFile)(TAR, ['-xf', zip, '-C', fresh], { cwd: home, windowsHide: true });
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    // Windows looks for viruses in files that are new, and nothing can be renamed while it does.
    for (let left = 40; ; left--) {
      try { fs.renameSync(path.join(home, fresh), dir); break; } catch (err) { if (!left) throw err; await wait(250); }
    }
  } finally { await clear(); }
}

module.exports = { installBridge, BRIDGE, TAR };
