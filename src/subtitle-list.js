'use strict';

// The Thai of the whole game in one file, so that a line is known before anyone has met it. The file holds no English:
// a line is found by codes of its letters. 388,839 screens are 17 MB packed and 54 MB open, and a line is found in 2 µs.

const zlib = require('node:zlib');
const { keyOf, short } = require('./subtitle-text');

const MARK = 0x50425332;               // "PBS2": a file of another make is not read. On the server it needs another name: apps that are out take this one.
const END = 10;                        // letters at each end that have a code of their own, for lines read with a wrong letter
/** The code of a whole line as a number: all 64 bits of what codeOf() writes in letters. */
const full = (key) => { let code = 0n; for (const c of short(key)) code = code * 36n + BigInt(parseInt(c, 36)); return code; };
/** 32 bits for a piece of a line (FNV-1a). */
function part(text) {
  let code = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) code = Math.imul(code ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return code;
}

/**
 * 64 bits for the letters of a line, in two numbers. Each pair of letters turns one of them over, so what two lines share
 * cancels out: they differ in about as many bits as there are pairs that only one of them has, 4 for a wrong letter.
 */
function likeness(key) {
  const mark = [0, 0];
  for (let i = 1; i < key.length; i++) { const code = part(key.slice(i - 1, i + 1)); mark[code >>> 5 & 1] ^= 1 << (code & 31); }
  return mark;
}
/** How many bits two numbers do not share. */
function apart(a, b) { let count = 0; for (let other = a ^ b; other; other &= other - 1) count += 1; return count; }

/** The file for a list of [English, Thai], packed. Of two rows that are one line the first counts. A line with no Thai yet goes in too: it keeps others from being taken for it. */
function packList(pairs) {
  const rows = new Map();
  for (const [english, thai] of pairs) { const key = keyOf(english); if (key.length >= 2 && !rows.has(key)) rows.set(key, Buffer.from(thai)); }
  const all = [...rows].map(([key, thai]) => ({ key, thai, code: full(key) })).sort((a, b) => (a.code < b.code ? -1 : 1)), n = all.length;
  const codes = new BigUint64Array(n), first = new Uint32Array(n), last = new Uint32Array(n), marks = new Uint32Array(2 * n), bytes = new Uint16Array(n), letters = new Uint16Array(n);
  all.forEach(({ key, thai, code }, i) => { codes[i] = code; marks.set(likeness(key), 2 * i); bytes[i] = thai.length; letters[i] = key.length; if (key.length >= END) { first[i] = part(key.slice(0, END)); last[i] = part(key.slice(-END)); } });
  return zlib.gzipSync(Buffer.concat([Buffer.from(new Uint32Array([MARK, n]).buffer), ...[codes, first, last, marks, bytes, letters].map((one) => Buffer.from(one.buffer)), ...all.map((one) => one.thai)]), { level: 9 });
}

/**
 * Opens a list that packList() made, once it is unzipped. `find(text)` gives { thai, near }, or null. `near` tells that no line has just these letters,
 * and this is the line that they must be: it starts or ends with the same 10, is about as long, and the rest is alike
 * too, more than in any other line. Of 466 wrong readings of live play and recordings 384 were found so, and none was
 * taken for another line (1 Jan 2027).
 */
function openList(raw) {
  const data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length), [mark, n] = new Uint32Array(data, 0, 2);
  if (mark !== MARK) throw new Error('not a list of subtitles');
  let at = 8;
  const take = (Kind, count = n) => { const one = new Kind(data, at, count); at += one.byteLength; return one; };
  const codes = take(BigUint64Array), first = take(Uint32Array), last = take(Uint32Array), marks = take(Uint32Array, 2 * n), bytes = take(Uint16Array), letters = take(Uint16Array), text = Buffer.from(data, at);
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
    const [a, b] = likeness(key), tried = new Set();
    let best = -1, least = 65, next = 65;
    for (const [list, end] of [[starts, key.slice(0, END)], [tails, key.slice(-END)]]) {
      const want = part(end) * 2 ** 20;
      for (let j = seek(list, want); j < n && list[j] < want + 2 ** 20; j++) {
        const row = list[j] - want;
        if (tried.has(row) || Math.abs(letters[row] - key.length) > Math.max(2, key.length * 0.1)) continue;
        tried.add(row);
        const far = apart(marks[2 * row], a) + apart(marks[2 * row + 1], b);
        if (far < least) { next = least; least = far; best = row; } else if (far < next) next = far;
      }
    }
    return least <= Math.max(4, key.length * 0.3) && next - least >= 3 ? told(best, true) : null;      // alike, and no other line nearly as much
  }
  return { size: n, find };
}

module.exports = { packList, openList };
