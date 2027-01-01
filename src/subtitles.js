'use strict';

// Thai subtitles over the game's own, the part in the main process. The page sends the band of the picture
// where the game writes what is said (see subtitles-page.js). Here the band is read with the text reader of
// Windows, and each line is translated. Why it is done this way is in docs/design.md.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const { keyOf, codeOf, soFar, thaiOnly } = require('./subtitle-text');
const { openList } = require('./subtitle-list');

const SERVER = 'https://padbridge-subtitles.avetavos.workers.dev';       // server/subtitles.mjs, on the owner's account
const BAND = 1440 * 120;                // pixels of the band, one grey byte each
const GOOGLE = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=th&dt=t&q=';

/**
 * The reader of Windows, started when first asked. `read(grey)` gives `{ ms, rows }`, a row being
 * `{ x, y, w, h, text }` in pixels of the band, or null when this computer has no reader of English.
 * It is sent the bytes of a picture and nothing else, and answers in order. As a line of base64 a picture took
 * 14.5 ms there and back on an i5-7300HQ, as its bytes 9.1, of which the reading is 5.6.
 */
function createReader(script, log = () => {}) {
  let child = null, dead = false, buffer = '', waiting = [];
  const stop = (why) => {
    if (dead) return;
    dead = true;
    log(why);
    for (const done of waiting) done(null);
    waiting = [];
  };
  function start() {
    // The script is inside the app's archive, where PowerShell cannot open it: it goes as the command itself.
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const answers = buffer.split(/\r?\n/);
      buffer = answers.pop();
      for (const answer of answers) {
        if (answer === 'ready') { log('reader ready'); continue; }
        if (answer === 'none') { stop('Windows has no reader of English text'); continue; }
        const [ms, text = ''] = answer.split('\t');
        const rows = text ? text.split('\u001e').map((row) => {
          const [x, y, w, h, words = ''] = row.split('\u001f');
          return { x: +x, y: +y, w: +w, h: +h, text: words };
        }) : [];
        waiting.shift()?.({ ms: +ms, rows });
      }
    });
    child.on('error', () => stop('the reader did not start'));
    child.on('close', () => stop('the reader stopped'));
    child.stdin.on('error', () => {});
  }
  const read = (grey) => {
    if (dead) return null;
    if (!(grey instanceof Uint8Array) || grey.length !== BAND || waiting.length > 2) return { ms: 0, rows: [] };
    if (!child) start();
    return new Promise((done) => {
      waiting.push(done);
      child.stdin.write(grey);
    });
  };
  read.stop = () => child?.kill();
  return read;
}

/**
 * Gives the Thai of a line: from what was translated before, or else from Google and the relay at once.
 * Only the relay's lines are kept in `file`, under a short code of the line: Google's are word by word too often
 * to keep for good. A relay that keeps the lines of all players is asked for its list at the start.
 * `draft` is told Google's line when the model has said nothing after `hold` ms. The model's Thai is not told
 * piece by piece: it grew from the left and then moved to the middle, and the Thai of the line before went when
 * the first word came. Whole at once, a line could be read for 0.25 s longer.
 * `list` gives the Thai of the whole game when this computer has it, or null: it is asked first, and then nobody else.
 */
function createTranslator({ file, relay, fetch = globalThis.fetch, hold = 900, list = () => null }) {
  const known = new Map(), once = new Map(), asking = new Map();
  // `rules` names the rules the kept Thai was made with, `upTo` how far the relay's list has been read.
  let rules = '', upTo = 0, writing = null;
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof kept.rules === 'string') rules = kept.rules;
    upTo = +kept.upTo || 0;
    for (const [code, thai] of Object.entries(kept.lines)) if (typeof thai === 'string') known.set(code, thai);
  } catch { /* nothing translated yet */ }
  const save = () => { writing ||= setTimeout(() => { writing = null; fs.writeFile(file, JSON.stringify({ rules, upTo, lines: Object.fromEntries(known) }), () => {}); }, 3000); };
  const keep = (key, thai) => { known.set(key, thai); save(); };
  // What every player got translated: known lines then need no question, and are on the screen in 0.11 s (0.64 s asked).
  async function pull() {
    try {
      for (let more = true; more;) {
        const res = await fetch(`${relay.replace(/\/+$/, '')}/memory?rules=${encodeURIComponent(rules)}&after=${upTo}`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return;
        const got = await res.json();
        if (typeof got?.rules !== 'string' || !Array.isArray(got.lines)) return;
        // Other rules: the relay sends its list from the start, and Thai from the old rules is not given again.
        if (got.rules !== rules) { known.clear(); rules = got.rules; }
        for (const [code, thai] of got.lines) if (typeof code === 'string' && typeof thai === 'string') known.set(code, thai);
        upTo = +got.upTo || 0;
        more = got.more === true && got.lines.length > 0;
        save();
      }
    } catch { /* the trial's relay has no list: the lines of this computer are all there is */ }
  }
  if (relay) pull();
  /** Google's Thai of a line, or null. It answers in 0.15 s, and translates slang word by word. */
  async function quick(text, key) {
    try {
      const res = await fetch(GOOGLE + encodeURIComponent(text), { signal: AbortSignal.timeout(2000) });
      if (!res.ok) throw new Error(String(res.status));
      const thai = (await res.json())[0].map((piece) => piece[0]).join('').trim();
      if (thaiOnly(thai, text)) { once.set(key, thai); return thai; }
    } catch { /* the relay's Thai then, or the line stays English */ }
    return null;
  }
  async function ask(text, key, draft) {
    // Both are asked at once. Google answers in 0.15 s, word by word and long; a quick model's first word comes
    // after 0.67 s (9 in 10 within 0.78 s). Google's line waits for the model a little longer than that: shown
    // first, it changed under the player's eyes on 31 of 33 lines, and a line is not there long enough to read twice.
    const first = quick(text, key);
    if (relay) {
      let thai = null, rest = '', told = false, over = false;
      const held = new Promise((done) => setTimeout(done, hold));
      Promise.all([first, held]).then(([thai]) => { if (thai && !over && !told) draft?.(thai); });
      try {
        // No hurry to give up: an answer that is too late for the screen is still kept for the next time.
        const res = await fetch(relay, { method: 'POST', body: text, signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(String(res.status));
        const decoder = new TextDecoder();
        // Each row of the answer is the Thai so far after a ~, or all of it after an =.
        for await (const chunk of res.body) {
          rest += decoder.decode(chunk, { stream: true });
          const rows = rest.split('\n');
          rest = rows.pop();
          for (const row of rows) {
            if (row[0] === '=') thai = row.slice(1).trim();
            if (row[0] === '~' && soFar(row)) told = true;      // the model is answering: Google's line stays away
          }
        }
        if (thaiOnly(thai, text)) { keep(key, thai); return { thai, from: 'relay' }; }
      } catch { /* Google's, then */ } finally { over = true; }
    }
    const thai = await first;
    return thai ? { thai, from: 'google' } : null;
  }
  /** The kept Thai of a line, or null: nobody is asked. `near`: of the line of the game that it must be, read with a wrong letter. */
  function kept(text) {
    const found = list()?.find(text), key = codeOf(text), thai = found && !found.near ? found.thai : known.get(key) ?? once.get(key);
    return thai ? { thai, from: 'memory' } : found ? { thai: found.thai, from: 'near' } : null;
  }
  function translate(text, draft) {
    if (keyOf(text).length < 2) return null;
    const key = codeOf(text), has = kept(text);
    if (has) return has;
    if (!asking.has(key)) asking.set(key, ask(text, key, draft).finally(() => asking.delete(key)));
    return asking.get(key);
  }
  translate.known = kept;              // for the later readings of a line that was asked for already
  return translate;
}

/**
 * The Thai of the whole game: what this computer has is opened, and then the server is asked whether there is a newer one
 * (14 MB). The tag it came with is kept beside it, so the same one is not sent again. What does not open takes nobody's
 * place. It is got when it is first asked for. The list so far is given at once, or null.
 * It takes 50 MB once open. It is read and unzipped beside the game; what is left holds the app up for 0.06 s, once.
 */
function createList({ file, relay, fetch = globalThis.fetch, log = () => {} }) {
  let all = null, getting = null;
  const open = async (packed, how = '') => { all = openList(await promisify(zlib.gunzip)(packed)); log(`list of ${all.size} lines${how}`); };
  async function get() {
    let tag = '';
    try {
      await open(await fs.promises.readFile(file));
      tag = await fs.promises.readFile(`${file}.tag`, 'utf8');
    } catch (error) { if (error.code !== 'ENOENT') log(`list not opened: ${error.message}`); }
    if (!relay) return;
    try {
      const from = performance.now(), res = await fetch(`${relay.replace(/\/+$/, '')}/subtitles-all.gz`, { headers: tag ? { 'if-none-match': tag } : {} });
      if (res.status === 304) return;
      if (!res.ok) throw new Error(String(res.status));
      const packed = Buffer.from(await res.arrayBuffer());
      await open(packed, `, fetched in ${((performance.now() - from) / 1000).toFixed(1)} s`);
      await fs.promises.writeFile(file, packed);
      await fs.promises.writeFile(`${file}.tag`, res.headers.get('etag') || '');
    } catch (error) { log(`list not fetched: ${error.message}`); }
  }
  return () => { getting ||= get(); return all; };
}

/**
 * The reader of macOS: the helper that reads the HUD (Vision). Given the band as the game draws it, in colour, it
 * reads with care: 40 to 49 ms a picture on an M-series Mac. Given the picture that soften() makes, it reads
 * quickly: 7 ms, and that is not to be trusted alone: it read a letter wrong in 27 of 64 lines of two recordings,
 * the careful way in 5; over a bright scene it read the row right in 8 of 588 pictures, the careful way in 335
 * (1 Jan 2027). It answers as the reader of Windows does.
 */
function createMacReader(vision, log = () => {}) {
  let busy = 0, ready = false;
  const read = async (picture) => {
    if (!(picture instanceof Uint8Array) || ![BAND, BAND * 4].includes(picture.length) || busy > 2) return { ms: 0, rows: [] };
    busy += 1;
    const from = performance.now(), quick = picture.length === BAND, wide = new Uint32Array(quick ? BAND : 0);
    for (let i = 0; i < wide.length; i++) wide[i] = 0xff000000 | picture[i] * 0x10101;        // grey to RGBA
    try {
      const lines = await vision.recognize(quick ? new Uint8Array(wide.buffer) : picture, 1440, 120, quick);
      if (!ready) { ready = true; log('reader ready'); }
      // Subtitles are centred. Text off centre is the map clock or the HUD. Places come as parts of the picture, from the middle of a row.
      const rows = lines.filter((line) => Math.abs(line.x - 0.5) < 0.15).map((line) => ({
        x: Math.round((line.x - line.w / 2) * 1440), y: Math.round((line.y - line.h / 2) * 120), w: Math.round(line.w * 1440), h: Math.round(line.h * 120), text: line.text,
      }));
      return { ms: performance.now() - from, rows };
    } catch {
      return { ms: 0, rows: [] };
    } finally {
      busy -= 1;
    }
  };
  read.stop = () => {};
  return read;
}

/**
 * Answers the page of the game. `from(e)` tells whether a question comes from that page, `on()` whether the
 * player wants Thai, `folder` is where the translated lines are kept and `relay` the address that translates.
 * `vision` is the helper of macOS; without it the reader of Windows is started.
 */
function start({ ipcMain, from, on, folder, relay, log, vision }) {
  const say = (text) => log('subs', text);
  const read = vision ? createMacReader(vision, say) : createReader(fs.readFileSync(path.join(__dirname, 'native', 'subtitle-ocr.ps1'), 'utf8'), say);
  // The first read an app ever makes on a Mac has macOS prepare the reader: 7 s on an idle M-series Mac, 40 s beside
  // a playing video, once for each version of macOS. So it is made as the app starts, before there is a game to read.
  if (vision && on()) read(new Uint8Array(BAND * 4));
  const server = /^https?:\/\//.test(relay || '') ? relay : null, list = createList({ file: path.join(folder, 'subtitles-all.gz'), relay: server, log: say });
  // As the app opens, before there is a stream to share the line with. A player who wants no Thai gets no list.
  if (on()) list();
  const translate = createTranslator({ file: path.join(folder, 'subtitles.json'), relay: server, list });
  ipcMain.handle('subs:read', (e, grey) => (from(e) && on() ? read(grey) : { ms: 0, rows: [] }));
  ipcMain.handle('subs:translate', (e, text, id) => (from(e) && on() && typeof text === 'string'
    ? translate(text.slice(0, 300), (thai) => { if (!e.sender.isDestroyed()) e.sender.send('subs:draft', id, thai); }) : null));
  // No words of the game in the log: only how long the Thai took and where it came from.
  ipcMain.handle('subs:known', (e, text) => (from(e) && on() && typeof text === 'string' ? translate.known(text.slice(0, 300)) : null));
  ipcMain.on('subs:shown', (e, line) => {
    if (from(e) && ['memory', 'near', 'relay', 'google', 'none'].includes(line?.from)) log('subs', `${line.from}${line.second ? ', second speaker' : ''}: read for certain after ${Math.round(line.sure) || 0} ms, Thai after ${Math.round(line.ms) || 0}, the model's in its place ${Math.round(line.swap) || 0}, on screen ${Math.round(line.life) || 0}, the Thai there for ${Math.round(line.there) || 0}, ${Math.round(line.letters) || 0} letters`);
  });
  ipcMain.on('subs:seen', (e, seen) => {
    const n = (value) => Math.round(+value) || 0;
    if (from(e) && seen) log('subs', `reading: ${n(seen.looks)} pictures, ${n(seen.reads)} of them read, ${n(seen.found)} with text, ${n(seen.second)} with a second speaker's row, white of the letters ${n(seen.low)} to ${n(seen.high)}, video ${n(seen.width)}x${n(seen.height)}`);
  });
  return read;
}

module.exports = { SERVER, keyOf, thaiOnly, soFar, createReader, createMacReader, createTranslator, createList, start };
