'use strict';

// Thai subtitles over the game's own, the part that runs in the page of the game. It sends the band where the
// game writes what is said to the main process, follows the lines that come back, and covers each with its
// Thai. All positions are those in a 1080p picture; the band is 1440 by 120 from (240, 885).
const BAND = { x: 240, y: 885, width: 1440, height: 120 };

/**
 * Keeps what is as white as the letters of a subtitle, as dark letters on white in `grey`, and tells how white
 * the letters are, 0 to 255: 0 when nothing in the band is white enough to be letters, and there is nothing to read.
 * `second` tells that the lower half was kept as the grey row of a second speaker, see below.
 *
 * The white of the letters is not the same in every stream: 248 to 253 in recorded play, 228 to 240 in a live
 * stream of 1440p. With 250 fixed the lines of a dark scene of the live game were not read at all (1 Jan 2027).
 * So it is measured in each picture:
 * the level that the 150 brightest pixels reach. 5 below it is a letter and 65 below it is background, which is
 * 250 and 190 on the 1080p pictures of recorded play. One hard cut made the letters too thin: an m was read as rn.
 *
 * When two speak at once the game writes the second one's row in grey under the white row of the first: 139 under
 * 235 in a live stream, 150 to 160 under 245 to 253 in recorded play, 0.6 of the white. So when nothing in the
 * lower half is as white as the letters, what is that grey is kept there, and darker and lighter both go: the
 * background can be either. On 37 such pictures of the game the row was read right in 29 and never missed.
 */
function soften(rgba, grey) {
  const levels = new Uint32Array(256);
  for (let i = 0, j = 0; j < grey.length; i += 4, j++) {
    const light = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    grey[j] = light;
    levels[light] += 1;
  }
  let white = 255;
  for (let above = levels[255]; above < 150 && white > 0;) above += levels[--white];
  if (white < 170) return { white: 0, second: false };      // 228 was the least in the live stream; this leaves room for a darker one
  const low = white - 65, high = white - 5, half = grey.length >> 1;
  let under = 0;                             // pixels of the lower half that are as white as the letters
  for (let j = half; j < grey.length && under < 150; j++) if (grey[j] > low) under += 1;
  const second = under < 150, end = second ? half : grey.length, mid = white * 0.61;
  for (let j = 0; j < end; j++) {
    const light = grey[j];
    grey[j] = light <= low ? 255 : light >= high ? 0 : 255 - (((light - low) * 255 / 60) | 0);
  }
  for (let j = end; j < grey.length; j++) {
    const off = Math.abs(grey[j] - mid);
    grey[j] = off <= 14 ? 0 : off >= 34 ? 255 : ((off - 14) * 255 / 20) | 0;
  }
  return { white, second };
}

/** How much of a box of the picture that `soften` made is as white as letters, 0 to 1; 1 for a box with nothing in it. */
function whiteIn(grey, left, right, up, down) {
  const from = Math.max(0, Math.round(left)), to = Math.min(BAND.width, Math.round(right)), top = Math.max(0, Math.round(up)), bottom = Math.min(BAND.height, Math.round(down));
  if (to <= from || bottom <= top) return 1;
  let white = 0;
  for (let y = top; y < bottom; y++) for (let j = y * BAND.width + from, end = y * BAND.width + to; j < end; j++) if (grey[j] < 128) white += 1;
  return white / ((to - from) * (bottom - top));
}

/**
 * The rows that stand where `soften` left white letters. The Mac reader is given the picture of the game as it
 * is, and reads a sign or a shirt of the scene too: nothing of those is as white as a line of the game (0 on all
 * 49 readings of one sign), and 0.06 or more of the place of a line is (1,981 readings of two recordings).
 */
const lettered = (rows, grey) => rows.filter((row) => whiteIn(grey, row.x, row.x + row.w, row.y, row.y + row.h) >= 0.03);

/**
 * How much of the place where the rest of a row would be, were it a row of the game read in part, is as white as
 * letters: 0 to 1, in the picture that `soften` made. The game centres its rows, so a row that is off the middle
 * by some pixels has twice that many more on its short side. A row read in part has its other letters there, or
 * the white thing that hid them: 0.09 to 0.42 on 202 of 203 such readings of two recordings, with both readers
 * (0.003 on one). Words that are all there and not in the middle are not a subtitle: a notice of the console
 * sits 40 pixels off on its own dark plate, 0 on all 17 readings of one.
 */
function restOf(row, grey) {
  const off = row.x + row.w / 2 - BAND.width / 2;                // with no room to look at it may be a piece: 1
  return whiteIn(grey, off > 0 ? BAND.width - row.x - row.w : row.x + row.w, off > 0 ? row.x : BAND.width - row.x, row.y, row.y + row.h);
}

/**
 * Follows the lines of the game from one reading of the band to the next. `see(rows, now)` takes the rows of
 * text of a picture, and gives the lines to translate now and those that are over; `heard` takes the Thai of
 * a line; `shown(now)` gives the Thai to draw, and where. Times are in ms.
 *
 * A line counts once two readings have it: one blurred picture reads as anything. But anything is no line of the
 * game: so `see` also gives the words that were read for the first time (`fresh`), and when their Thai is kept,
 * `met` makes them a line at once. Rows that come in the same
 * picture are one line, wrapped. A row that joins an older one is the next speaker: the game stacks the two.
 * A row with `second` is the grey one of a second speaker: a line of its own, whenever it comes.
 *
 * The game centres every row, and both readers put a row that they read whole within 4 pixels of the middle
 * (4,580 of 4,799 readings of two recordings; 12 off with a stray mark read at one end). A row more than 16 off
 * the middle is a piece: over a bright or restless picture a reader loses some of the words. In the first play through the central server (1 Jan 2027)
 * each piece was a line of its own: the Thai of a line gave way to the Thai of three of its words, and came back.
 * So a piece of a row that is there says only that the row is still there. A piece of nothing known waits 0.6 s
 * for a reading of the whole row, and is a line after that: some rows are never read whole. `rest` of a row is
 * what `restOf` gives: with nothing white where the rest would be, a row off the middle is no subtitle.
 */
function createTracker() {
  const letters = (text) => text.toLowerCase().replace(/[^a-z]/g, '');
  const pairsOf = (text) => { const s = letters(text); return new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))); };
  /** How much two readings are the same row, 0 to 1. A short one has too few pairs of letters to compare: then all of it counts. */
  const alike = (a, b) => {
    if (a.pairs.size < 4 || b.pairs.size < 4) return letters(a.text) === letters(b.text) ? 1 : 0;
    let shared = 0;
    for (const pair of a.pairs) if (b.pairs.has(pair)) shared += 1;
    return shared / (a.pairs.size + b.pairs.size - shared);
  };
  /** The place of some rows. The game centres its lines, so a row that was read only in part still reaches as far to the other side. */
  const boxOf = (rows) => {
    const y = Math.min(...rows.map((row) => row.y)), middle = BAND.width / 2;
    const half = Math.max(...rows.map((row) => Math.max(middle - row.x, row.x + row.w - middle)));
    return { x: middle - half, y, w: 2 * half, h: Math.max(...rows.map((row) => row.y + row.h)) - y };
  };
  const over = (a, b) => a.y < b.y + b.h && b.y < a.y + a.h;      // in the same row of the screen
  const part = (row) => Math.abs(row.x + row.w / 2 - BAND.width / 2) > 16;
  /** How much of a reading is in another, 0 to 1: a piece of a row has its pairs of letters, and few others. */
  const within = (a, b) => { let shared = 0; for (const pair of a.pairs) if (b.pairs.has(pair)) shared += 1; return a.pairs.size ? shared / a.pairs.size : 0; };
  /** A line that went before its Thai was read through stays this long. 45 ms a letter: slow reading. */
  const need = (thai) => Math.min(1800, Math.max(800, thai.length * 45));
  // Fewer letters than this wait for a second reading: POLICE on a car that goes by is a line of the game as well.
  // 10% of the lines met in play are that short, and nearly all words of signs that are lines of the game.
  const SHORT = 8;
  let rows = [], lines = [], count = 0;

  /** These rows, with those of the line that they belong to: a row that was missed in the first picture of its line comes one picture late. */
  function whole(some, second) {
    const early = lines.find((line) => line.gone === null && line.second === second && line.rows.some((row) => rows.includes(row)) && some.every((row) => Math.abs(row.first - line.first) <= 150));
    return { early, its: [...(early ? early.rows : []), ...some].sort((a, b) => a.y - b.y) };
  }
  /** A line of these rows. The line that was made of some of them before starts again, whole. */
  function begin({ early, its }, now) {
    if (early) lines = lines.filter((line) => line !== early);
    const line = { id: ++count, rows: its, second: its[0].second, first: Math.min(...its.map((row) => row.first)), made: now, text: null, thai: null, from: 'none', at: null, swap: null, gone: null, until: null, box: boxOf(its), place: null, moved: false };
    for (const row of its) row.line = line;
    lines.push(line);
    return line;
  }
  /** A line with none of its rows there is over, since the last of them was read. */
  const leave = () => { for (const line of lines) if (!line.rows.some((row) => rows.includes(row))) line.gone ??= Math.max(...line.rows.map((row) => row.last)); };

  function see(read, now) {
    const free = new Set(rows), born = [], back = [];
    for (const one of read) {
      const text = String(one.text || '').trim();
      // Letters of a subtitle are 26 to 44 pixels high with their tails. Smaller or bigger is a sign in the world.
      if (letters(text).length < 2 || one.h < 20 || one.h > 56) continue;
      const piece = part(one);
      if (piece && one.rest < 0.03) continue;             // all there and not in the middle: not a subtitle
      const next = { text, pairs: pairsOf(text) };
      // Rows of the lines that are still followed, which the reader has lost for now: with their words read again
      // in their place, the line goes on.
      const lost = () => lines.flatMap((line) => line.rows.filter((old) => !rows.includes(old) && !back.includes(old) && over(one, line.place ?? line.box)));
      const again = (old) => { back.push(old); if (old.line.gone !== null) Object.assign(old.line, { gone: null, hid: false }); };
      // A piece of a row that was read whole tells that the row is still there, and that is all it tells. One picture can
      // hold two pieces of the same row, with the word between them lost.
      const inside = (old) => !old.part && over(one, old) && within(next, old) >= 0.6;
      const home = piece && (rows.find(inside) || lost().find(inside));
      if (home) { if (!rows.includes(home)) again(home); home.last = now; free.delete(home); continue; }
      let row = null, best = 0.5;
      for (const old of free) { const like = alike(old, next); if (like >= best) { row = old; best = like; } }
      // The whole of a piece that still waits to be a line is that piece's row.
      if (!row && !piece) row = [...free].find((old) => old.part && !old.line && over(one, old) && within(old, next) >= 0.6) ?? null;
      if (!row) {
        for (const old of lost()) { const like = alike(old, next); if (like >= best) { row = old; best = like; } }
        if (row) again(row);
      }
      if (!row) { born.push({ ...next, x: one.x, y: one.y, w: one.w, h: one.h, second: !!one.second, part: piece, first: now, last: now, seen: 1, same: 1, latest: text, votes: new Map([[text, 1]]), line: null }); continue; }
      free.delete(row);
      // The first whole reading of a row that was known by a piece of it: its words are these, not the piece's.
      if (!piece && row.part) { if (!row.line) Object.assign(row, next, { votes: new Map(), same: 0, latest: '' }); row.part = false; }
      // A row that went up to make room for the next speaker, 57 pixels, takes the place of its line along.
      if (row.line && Math.abs(one.y - row.y) > 30) row.line.moved = true;
      Object.assign(row, { x: one.x, y: one.y, w: one.w, h: one.h, last: now, seen: row.seen + 1, same: text === row.latest ? row.same + 1 : 1, latest: text });
      // The reading seen most often is the text: one blurred picture must not decide it.
      const votes = (row.votes.get(text) || 0) + 1;
      row.votes.set(text, votes);
      if (votes > row.votes.get(row.text)) Object.assign(row, next);
    }
    // A line lives through a few blurred pictures. But with other words read twice in its place it is gone at once:
    // its Thai must not sit in the old place while the next line is wider or has a row more. One reading is not
    // enough: a blurred picture gives other words too, and the line would be asked for again as a new one.
    const there = rows.filter((row) => !free.has(row) && row.seen >= 2 && !row.part);
    rows = [...rows.filter((row) => now - row.last <= 300 && !(free.has(row) && there.some((one) => one.first > row.first && over(one, row)))), ...back, ...born];

    // A line fades in over a few pictures, and is read wrong while it does. Two readings the same, letter for letter,
    // are the line. Over a restless background that may never happen: then the fifth reading has to do.
    // Rows that came together are one line. It waits for the row that is still read differently in each picture:
    // asked for in two pieces, the second waits behind the first and its Thai comes a second late.
    // Each speaker apart: grey letters are read with more trouble, and the first speaker's line must not wait for them.
    const ready = (row) => (row.same >= 2 || row.seen >= 5) && (!row.part || now - row.first >= 600);
    const ask = [], ended = [], peek = [], fresh = [];
    for (const second of [false, true]) {
      const open = rows.filter((row) => !row.line && row.second === second);
      const sure = open.filter((row) => ready(row) && !open.some((other) => !ready(other) && other.last === now && Math.abs(other.first - row.first) <= 150));
      if (sure.length) begin(whole(sure, second), now);
      // The rest of what this picture has: with a piece among it the line is not read whole, and no words are looked up.
      const rest = open.filter((row) => !row.line && row.last === now);
      if (!rest.length || rest.some((row) => row.part)) continue;
      const one = whole(rest, second), text = one.its.map((row) => row.latest).join(' ');
      if (letters(text).length >= SHORT) fresh.push({ ...one, text });
    }
    leave();
    for (const line of lines) {
      const left = line.rows.filter((row) => rows.includes(row));
      // The place of a line grows and never shrinks: a row that one picture lost, or read narrower, is still there.
      // In the first play through the central server the Thai went up a row and down again each time that happened.
      if (left.length) line.box = line.moved ? boxOf(left) : boxOf([line.box, ...left]);
      if (line.moved) Object.assign(line, { moved: false, place: null });
      if (line.text === null) { line.text = line.rows.map((row) => row.text).join(' '); line.tried = new Set([line.text]); ask.push({ id: line.id, text: line.text }); }
      // A line is asked for as it was read while it faded in, and a wrong letter then hides a line that is kept. Read
      // with other letters afterwards, those words are looked up too: of 64 lines the reader of Windows had 13 so.
      // A reading that lost words is not: the Thai of a piece must not take the place of the Thai of the line.
      const latest = line.rows.map((row) => row.latest || row.text).join(' ');
      if (left.length && line.from !== 'memory' && !line.tried.has(latest)) {
        line.tried.add(latest);
        if (letters(latest).length >= letters(line.text).length - 2) peek.push({ id: line.id, text: latest });
      }
      if (line.gone !== null && now - line.gone > 2600) ended.push({ text: line.text, thai: line.thai, from: line.from, second: line.second, sure: line.made - line.first, swap: line.swap === null ? 0 : line.swap - line.first, ms: line.at === null ? 0 : line.at - line.first, life: line.gone - line.first,
        // What the reader was asked to do: how long the Thai was there, and how many letters it has (marks over and under a letter are not counted).
        there: line.at === null || line.until === null ? 0 : Math.max(0, line.until - line.at), letters: (line.thai || '').replace(/[\s\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '').length });
    }
    lines = lines.filter((line) => line.gone === null || now - line.gone <= 2600);
    return { ask, ended, peek, fresh };
  }

  /** The Thai of one of the `fresh`, known from what one picture had: a line from now on, and what was in its place is over. */
  function met(one, thai, from, now) {
    const line = Object.assign(begin(one, now), { text: one.text, tried: new Set([one.text]) }), last = Math.max(...one.its.map((row) => row.last));
    rows = rows.filter((row) => row.last === last || !one.its.some((its) => over(its, row)));
    leave();
    heard(line.id, thai, from, now);
  }

  /** The Thai of a line, all of it. */
  function heard(id, thai, from, now) {
    const line = lines.find((one) => one.id === id);
    if (!line || !thai) return;
    if (line.thai !== null) {
      // Better Thai for a line that has Thai: it takes its place while the line is there. Over a line that
      // went, the eye is on the next one, and a change would only be a flicker.
      // Kept Thai is the best there is: what comes later is the answer for the words as they were first read.
      // So is the Thai of the line that a wrong reading must be (`near`), until the line is read right.
      if (line.gone !== null || line.from === 'memory' || (line.from === 'near' && from !== 'memory')) return;
      if (thai === line.thai) { if (from === 'memory') line.from = from; return; }
      line.swap = now;
    }
    Object.assign(line, { thai, from, at: line.at ?? now });
  }

  /**
   * Where the Thai of a line goes: over all that is to be covered, and once it is there it stays. It grows when
   * something comes out from under it by more than 6 pixels (the plate reaches 8 past the rows above and below,
   * and 75 at the sides), and it does not shrink back: Thai that moves while it is read is hard to read. With the
   * place taken new from every reading, the Thai of 19 of 33 lines of a recording moved, 130 times in all.
   */
  function placeOf(line, cover) {
    const want = boxOf([line.box, ...cover]), has = line.place;
    const fits = has && want.x >= has.x - 6 && want.y >= has.y - 6 && want.x + want.w <= has.x + has.w + 6 && want.y + want.h <= has.y + has.h + 6;
    return line.place = fits ? has : boxOf(has ? [has, want] : [want]);
  }

  function shown(now) {
    const live = lines.filter((line) => line.gone === null), out = [];
    // Other words in the place of a line are covered from their first picture, before they are read for certain.
    const fresh = rows.filter((row) => !row.line && row.last >= now - 100);
    for (const line of lines) {
      if (!line.thai) continue;
      if (line.gone === null) { line.until = now; out.push({ id: line.id, thai: line.thai, box: placeOf(line, fresh.filter((row) => over(row, line.box))), second: line.second }); continue; }
      if (line.hid || line.gone - line.first < 250 || line.at - line.gone > 1500) continue;      // went from the screen, read by mistake, or too late to matter
      const next = live.filter((other) => over(other.box, line.box));
      // Thai that came late stays long enough to read. While the next line waits for its own, it stays over that
      // one, all of it covered: Thai a line behind reads better than English and Thai in turns. Once it went it
      // stays away: in the live game it came back over a line that started 0.4 s later, as if it were that line's.
      line.hid = next.some((other) => other.thai) || !(now - line.at < need(line.thai) || (next.length && now - line.gone < 2500));
      if (!line.hid) { line.until = now; out.push({ id: line.id, thai: line.thai, box: placeOf(line, [...next.map((other) => other.box), ...fresh]), second: line.second }); }
    }
    return out;
  }

  /** Whether all that was read is known, letter for letter: then there is nothing to read again until the letters change. */
  const settled = () => rows.every((row) => row.line?.from === 'memory');

  /**
   * The words of a quick reading that no line on the screen has, one text a speaker. None when they are few, or
   * when a row was read in part: then only a careful reading can tell.
   */
  function news(read) {
    const other = read.filter((one) => !rows.some((row) => row.line && letters(row.text) === letters(one.text))).sort((a, b) => a.y - b.y);
    const texts = [false, true].map((second) => other.filter((one) => !!one.second === second).map((one) => one.text).join(' ')).filter(Boolean);
    return read.some(part) || texts.some((text) => letters(text).length < SHORT) ? [] : texts;
  }

  return { see, met, heard, shown, settled, news };
}

/** Whether two pictures that soften() made have the same letters. 150 pixels are less than a word of two letters, and a line that stands still changes by fewer in most pictures. */
function sameLetters(a, b) {
  let other = 0;
  for (let j = 0; j < a.length; j++) if (a[j] < 128 !== b[j] < 128 && ++other > 150) return false;
  return true;
}

/**
 * Cuts the band out of a picture of the video on the graphics card, so that only the band has to be fetched: 4.3 ms on
 * a GTX 1050, where a canvas of the processor took 10.8 and held the page up for as long. Null without a card.
 */
function byCard() {
  const gl = typeof OffscreenCanvas === 'function' && new OffscreenCanvas(BAND.width, BAND.height).getContext('webgl2', { antialias: false, depth: false });
  const name = gl && gl.getExtension('WEBGL_debug_renderer_info');         // the processor can play a card, and is slower at it: see byCard() in screen.js
  if (!gl || /SwiftShader|llvmpipe|softpipe|Basic Render/i.test(name ? gl.getParameter(name.UNMASKED_RENDERER_WEBGL) : '')) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, `#version 300 es
    out vec2 at;
    void main() {
      vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
      at = (vec2(${BAND.x}, ${BAND.y}) + p * vec2(${BAND.width}, ${BAND.height})) / vec2(1920, 1080);
      gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
    }`], [gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    uniform sampler2D picture; in vec2 at; out vec4 color;
    void main() { color = texture(picture, at); }`]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
  const out = new Uint8Array(BAND.width * BAND.height * 4);
  return (video) => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, BAND.width, BAND.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return gl.isContextLost() || gl.getError() ? null : out;              // the driver can restart, and take it all with it
  };
}
function byCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = BAND.width;
  canvas.height = BAND.height;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  return (video) => {
    const u = video.videoWidth / 1920, v = video.videoHeight / 1080;
    paint.drawImage(video, BAND.x * u, BAND.y * v, BAND.width * u, BAND.height * v, 0, 0, BAND.width, BAND.height);
    return paint.getImageData(0, 0, BAND.width, BAND.height).data;
  };
}

/** Reads the band of the pictures of the game's video, and draws the Thai over the lines. `ipc` is Electron's ipcRenderer. */
function watchSubtitles(ipc) {
  const tracker = createTracker();
  const grey = new Uint8Array(BAND.width * BAND.height), before = new Uint8Array(grey.length);      // the letters now, and those that were read last
  let cut = null, was = [];                                                                         // `was`: the rows of that reading
  // The reader of Windows needs the picture that soften() makes. The careful reader of macOS reads the game's own
  // picture better: over a lamp or the sky soften() leaves a dark patch behind the letters (see docs/experiments.md).
  const colour = process.platform === 'darwin';
  const layer = document.createElement('div');
  layer.style.cssText = 'position:fixed;inset:0;z-index:2147483645;pointer-events:none';
  const drawn = new Map();                                        // id of a line -> what is on the screen for it
  let on = !!ipc.sendSync('profile:get')?.mouse?.thaiSubs;
  let video = null, busy = false, last = 0, warm = false, none = false;      // none: this computer has no reader
  let seen = { looks: 0, reads: 0, found: 0, second: 0, low: 255, high: 0 }, told = 0;      // what the reading did, for the log

  function wipe() {
    for (const { node } of drawn.values()) node.remove();
    drawn.clear();
  }
  // Thai letters as tall as the game's: its tall letters are 23 px and its small ones 16 to 17 in a 1080p picture, and
  // its rows are 47 px apart (84 rows of two recordings). Fonts differ: for that height Leelawadee UI of Windows needs
  // 33 px and Thonburi of macOS 30 px, so the tall letter of the font this computer draws with is measured once.
  const FONT = '"Leelawadee UI","Noto Sans Thai",Thonburi,sans-serif';
  let letter = 0;
  function letterSize() {
    if (letter) return letter;
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `100px ${FONT}`;
    const tall = pen.measureText('ป').actualBoundingBoxAscent;
    return letter = tall > 40 && tall < 120 ? 2300 / tall : 33;         // a font with no Thai in it: the size for Windows
  }
  /** Thai where the English is: letters as big as the game's, on a blur that hides the line under it. */
  function put(id, thai, box, note, second) {
    const rect = video.getBoundingClientRect();
    let sx = rect.width / 1920, sy = rect.height / 1080;
    const fit = getComputedStyle(video).objectFit;
    if (fit === 'contain' || fit === 'cover') sx = sy = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    const left = rect.left + (rect.width - 1920 * sx) / 2 + (BAND.x + box.x) * sx;
    const top = rect.top + (rect.height - 1080 * sy) / 2 + (BAND.y + box.y) * sy;
    const where = [left + box.w * sx / 2, innerHeight - top - (box.h + 8) * sy, box.w * sx, box.h * sy, sy].map((v) => Math.round(v * 10) / 10).join(' ');
    let one = drawn.get(id);
    if (!one) {
      const node = document.createElement('div'), plate = document.createElement('div'), words = document.createElement('div');
      node.style.cssText = 'position:absolute;translate:-50% 0;display:flex;align-items:center;justify-content:center;box-sizing:border-box;' +
        `text-align:center;text-wrap:balance;color:#fff;font-family:${FONT};` +
        'text-shadow:0 0 3px #000,0 1px 2px #000,0 0 8px rgb(0 0 0/.6)';
      plate.style.cssText = 'position:absolute;inset:0';
      words.style.cssText = 'position:relative';
      if (second) node.style.color = '#b0b0b0';           // grey as the game has the second speaker, to tell the two apart
      node.append(plate, words);
      layer.append(node);
      one = { node, plate, words, where: '', thai: '' };
      drawn.set(id, one);
    }
    if (one.thai !== thai) {
      // Other words for the same line come in softly: a hard change in the middle of reading pulls the eye.
      if (one.thai) one.words.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
      one.thai = thai;
      one.words.textContent = thai;
    }
    if (one.where === where) return;
    one.where = where;
    const { style } = one.node;
    style.left = `${left + box.w * sx / 2}px`;
    style.bottom = `${innerHeight - top - (box.h + 8) * sy}px`;
    style.minWidth = `${(box.w + 150) * sx}px`;
    style.maxWidth = `${BAND.width * sx}px`;
    style.minHeight = `${(box.h + 16) * sy}px`;
    style.padding = `${4 * sy}px ${75 * sx}px`;
    style.fontSize = `${(note ? 26 : letterSize()) * sy}px`;
    style.lineHeight = `${(note ? 34 : 47) * sy}px`;
    one.plate.style.backdropFilter = `blur(${16 * sy}px) brightness(.5)`;
    // The edges fade out: a plate with a hard edge looks like a sticker on the game. The fade ends before the first letter of the line under it.
    one.plate.style.maskImage = `linear-gradient(90deg,transparent,#000 ${55 * sx}px,#000 calc(100% - ${55 * sx}px),transparent)`;
  }
  function draw() {
    const parent = document.fullscreenElement || document.body;
    if (parent && layer.parentNode !== parent) parent.appendChild(layer);
    const now = performance.now(), lines = video ? tracker.shown(now) : [];
    for (const [id, { node, until }] of drawn) {
      if (until ? now < until && video : lines.some((line) => line.id === id)) continue;
      node.remove();
      drawn.delete(id);
    }
    for (const { id, thai, box, second } of lines) put(id, thai, box, false, second);
  }
  /** Says once, where the subtitles are, why there will be no Thai. */
  function tell(text) {
    if (!video) return;
    put('note', text, { x: 420, y: 60, w: 600, h: 40 }, true);
    drawn.get('note').until = performance.now() + 9000;
  }

  const known = (text) => ipc.invoke('subs:known', text);
  const hear = (line) => (answer) => { if (answer?.thai) { tracker.heard(line.id, answer.thai, answer.from, performance.now()); draw(); } };

  /** The rows of text of the picture that `grey` was made of, or null when this computer has no reader. */
  async function read(picture, second) {
    const rowsOf = ({ rows }) => {
      for (const row of rows) Object.assign(row, { rest: restOf(row, grey), second: second && row.y + row.h / 2 >= BAND.height / 2 });
      return rows;
    };
    // A Mac reads it quickly first. What is new in that, and known, is enough to go on with. All else needs care,
    // and so does this picture again once the Thai is there: a row that was missed quickly may be read with care.
    if (colour && warm) {
      const rows = rowsOf(await ipc.invoke('subs:read', grey)), news = tracker.news(rows);
      if (news.length && (await Promise.all(news.map(known))).every((kept) => kept?.thai)) return rows;
    }
    const answer = await ipc.invoke('subs:read', colour ? new Uint8Array(picture.buffer) : grey);
    warm = true;
    if (answer === null) return null;
    if (colour) answer.rows = lettered(answer.rows, grey);
    before.set(grey);
    return was = rowsOf(answer);
  }

  async function look() {
    const now = performance.now(), of = video;
    if (busy || now - last < 25 || document.hidden) return;      // each picture of the game: it draws 30 a second
    busy = true;
    last = now;
    try {
      cut ??= byCard() ?? byCanvas();
      const picture = cut(of) ?? (cut = byCanvas())(of);
      const { white, second } = soften(picture, grey);
      // No white letters, no read: most of the game is not talk. The first read starts the reader. And nothing to
      // read while the letters stay and all of them are known: the reader is free when the next line comes.
      const still = tracker.settled() && sameLetters(grey, before);
      const rows = !white && warm ? [] : still ? was : await read(picture, second);
      if (rows === null) { none = true; tell('ซับไทย: เครื่องนี้ไม่มีตัวอ่านข้อความภาษาอังกฤษ'); return; }
      if (of !== video || !on) return;
      // Numbers only, twice a minute: why a line was not read cannot be seen from the lines that were.
      seen.looks += 1;
      if (white && !still) seen.reads += 1;
      if (rows.length) Object.assign(seen, { found: seen.found + 1, second: seen.second + rows.some((row) => row.second), low: Math.min(seen.low, white), high: Math.max(seen.high, white) });
      if (now - told > 30000 && seen.reads) {
        ipc.send('subs:seen', { ...seen, width: of.videoWidth, height: of.videoHeight });
        seen = { looks: 0, reads: 0, found: 0, second: 0, low: 255, high: 0 };
        told = now;
      }
      const { ask, ended, peek, fresh } = tracker.see(rows, now);
      for (const one of fresh) {
        const kept = await known(one.text);
        if (kept?.thai) { tracker.met(one, kept.thai, kept.from, performance.now()); draw(); }      // now, not with the next picture
      }
      for (const line of peek) known(line.text).then(hear(line)).catch(() => {});
      for (const line of ask) ipc.invoke('subs:translate', line.text, line.id).then(hear(line)).catch(() => {});
      for (const line of ended) ipc.send('subs:shown', line);
    } catch {
      last = now + 1000;          // a protected stream can disallow reading
    } finally {
      busy = false;
    }
  }
  function frame() {
    if (!video) return;
    const of = video;
    of.requestVideoFrameCallback(() => { if (of === video) frame(); });
    if (!on) return;
    if (!none) look();
    draw();
  }
  setInterval(() => {
    const next = [...document.querySelectorAll('video')].find((v) => v.videoWidth && !v.paused) ?? null;
    if (next !== video) { video = next; frame(); }
    if (!video || !on) wipe(); else draw();
  }, 500);
  ipc.on('profile:changed', (_e, profile) => { on = !!profile?.mouse?.thaiSubs; if (!on) wipe(); });
  ipc.on('subs:draft', (_e, id, thai) => hear({ id })({ thai: typeof thai === 'string' ? thai : '', from: 'google' }));
}

if (typeof process !== 'undefined' && process.type === 'renderer') {
  if (window.top === window) watchSubtitles(require('electron').ipcRenderer);
} else module.exports = { BAND, soften, sameLetters, restOf, lettered, createTracker };
