'use strict';

// The Thai of the whole game in one file, so that a line is known before anyone has met it. The file holds no English:
// a line is found by codes of its letters. 388,839 screens are 14 MB packed and 43 MB open, and a line is found in 4 µs.

const zlib = require('node:zlib');
const { keyOf, short } = require('./subtitle-text');

const MARK = 0x50425331;               // "PBS1": a file of another make is not read
const END = 14;                        // letters at each end that have a code of their own, for lines read with a wrong letter
/** The code of a whole line as a number: all 64 bits of what codeOf() writes in letters. */
const full = (key) => { let code = 0n; for (const c of short(key)) code = code * 36n + BigInt(parseInt(c, 36)); return code; };
/** 32 bits for one end of a line (FNV-1a). */
function part(text) {
  let code = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) code = Math.imul(code ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return code;
}

/** The file for a list of [English, Thai], packed. Of two rows that are one line the first counts. A line with no Thai yet goes in too: it keeps others from being taken for it. */
function packList(pairs) {
  const rows = new Map();
  for (const [english, thai] of pairs) { const key = keyOf(english); if (key.length >= 2 && !rows.has(key)) rows.set(key, Buffer.from(thai)); }
  const all = [...rows].map(([key, thai]) => ({ key, thai, code: full(key) })).sort((a, b) => (a.code < b.code ? -1 : 1)), n = all.length;
  const codes = new BigUint64Array(n), first = new Uint32Array(n), last = new Uint32Array(n), bytes = new Uint16Array(n), letters = new Uint16Array(n);
  all.forEach(({ key, thai, code }, i) => { codes[i] = code; bytes[i] = thai.length; letters[i] = key.length; if (key.length >= END) { first[i] = part(key.slice(0, END)); last[i] = part(key.slice(-END)); } });
  return zlib.gzipSync(Buffer.concat([Buffer.from(new Uint32Array([MARK, n]).buffer), ...[codes, first, last, bytes, letters].map((one) => Buffer.from(one.buffer)), ...all.map((one) => one.thai)]), { level: 9 });
}

/**
 * Opens a list that packList() made, once it is unzipped. `find(text)` gives { thai, near }, or null. `near` tells that no line has just these letters,
 * and this is the only one of about the same length with the same 14 letters at its start or at its end: of 124 lines
 * that were read with wrong letters in the live game 80 were found so and none was taken for another (1 Jan 2027).
 */
function openList(raw) {
  const data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length), [mark, n] = new Uint32Array(data, 0, 2);
  if (mark !== MARK) throw new Error('not a list of subtitles');
  let at = 8;
  const take = (Kind) => { const one = new Kind(data, at, n); at += one.byteLength; return one; };
  const codes = take(BigUint64Array), first = take(Uint32Array), last = take(Uint32Array), bytes = take(Uint16Array), letters = take(Uint16Array), text = Buffer.from(data, at);
  const from = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) from[i + 1] = from[i] + bytes[i];
  const told = (i, near) => (bytes[i] ? { thai: text.toString('utf8', from[i], from[i + 1]), near } : null);
  // Each end's codes in order, with the row of each in the low bits: a number holds both.
  const sorted = (ends) => { const list = new Float64Array(n); for (let i = 0; i < n; i++) list[i] = ends[i] * 2 ** 20 + i; return list.sort(); };
  const starts = sorted(first), tails = sorted(last);
  const seek = (list, want) => { let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < want) lo = mid + 1; else hi = mid; } return lo; };
  function find(line) {
    const key = keyOf(line);
    if (key.length < 2) return null;
    const code = full(key), i = seek(codes, code);
    if (codes[i] === code) return told(i, false);
    if (key.length < END) return null;
    let only = -1;
    for (const [list, end] of [[starts, key.slice(0, END)], [tails, key.slice(-END)]]) {
      const want = part(end) * 2 ** 20;
      for (let j = seek(list, want); j < n && list[j] < want + 2 ** 20; j++) {
        const row = list[j] - want;
        if (row === only || Math.abs(letters[row] - key.length) > Math.max(2, key.length * 0.08)) continue;
        if (only >= 0) return null;                 // two lines begin or end so: which one it is cannot be told
        only = row;
      }
    }
    return only < 0 ? null : told(only, true);
  }
  return { size: n, find };
}

module.exports = { packList, openList };
