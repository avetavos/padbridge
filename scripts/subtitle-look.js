'use strict';
// The second look from this computer: the lines that wait on the central server are read a scene at a time by the
// Claude that Claude Code is signed in to here, and the better Thai is written back for every player. The server
// does the same by itself when it has a key for it (LOOK_KEY, server/subtitles.mjs). This way costs nothing at
// that key, and the model is the strongest one. It needs Claude Code and wrangler signed in on this computer.
// shortcut: macOS and Linux only, on Windows npx is started through a shell; quote the questions before that.
//
//   npm run subs:look
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '../server');
const MODEL = 'opus';

/** A question with its values in the place of its ? marks. A line can be anyone's words: a ' in it must not end the text. */
function fill(sql, given) {
  let i = 0;
  return sql.replace(/\?/g, () => { const value = given[i++]; return typeof value === 'number' ? String(value) : `'${String(value).replace(/\0/g, '').replace(/'/g, "''")}'`; });
}

const d1 = (sql) => JSON.parse(execFileSync('npx', ['--yes', 'wrangler@4', 'd1', 'execute', 'padbridge-subtitles', '--remote', '--yes', '--json', '--command', sql], { cwd: SERVER, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] }));
/** The server's database, as the server's code asks for it. */
const DB = {
  prepare: (sql) => ({ bind: (...given) => { const full = fill(sql, given); return { full, all: async () => ({ results: d1(full)[0].results }) }; } }),
  batch: async (list) => { d1(list.map((one) => one.full).join(';\n')); },
};

/**
 * Claude Code as a plain model: the rules as its own, no tools, none of this computer's settings, plugins or
 * notes, and nothing kept of the talk. A line can be anyone's words, and without tools words are all that can
 * come of them. An answer without the list that was asked for is no answer: the lines wait for the next run.
 */
const claude = (words, scene) => new Promise((resolve) => {
  const child = execFile('claude', ['-p', '--model', MODEL, '--system-prompt', words, '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'],
    { cwd: os.tmpdir(), timeout: 600000, maxBuffer: 1 << 24 }, (error, said) => {
      const list = String(said).slice(String(said).indexOf('{'), String(said).lastIndexOf('}') + 1);
      try { resolve(!error && Array.isArray(JSON.parse(list).lines) ? list : null); } catch { resolve(null); }
    });
  child.stdin.end(scene);
});

async function main() {
  const { default: server } = await import('../server/subtitles.mjs');
  // What the server tells its models of the game, from its own settings (JSON with rows of notes).
  const GAME = JSON.parse(fs.readFileSync(path.join(SERVER, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars.GAME;
  let scenes = 0, changed = 0;
  for (let asked = true; asked;) {
    const began = Date.now();
    let answered = true;
    asked = false;
    const better = await server.look({ DB, GAME }, Date.now(), async (words, scene) => { asked = true; const said = await claude(words, scene); answered = said !== null; return said; });
    if (!answered) { console.error('Claude gave no answer that can be read, and the lines wait. Is Claude Code signed in on this computer?'); process.exitCode = 1; return; }
    if (!asked) break;
    changed += better;
    console.log(`scene ${scenes += 1}: better Thai for ${better} lines, ${Math.round((Date.now() - began) / 1000)} s`);
  }
  console.log(scenes ? `${changed} lines have better Thai now, from ${scenes} scenes.` : 'No line waits for a second look.');
}

if (require.main === module) main();
module.exports = { fill };
