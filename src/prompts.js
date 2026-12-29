'use strict';

/** Finds the round A, B, X and Y buttons in the game's prompts. Self-contained: it also runs in a worker. */
function createMatcher() {
  // Generic letter strokes, sampled across the middle 44% of the disc.
  const letters = {
    A: ['...##...', '..####..', '..####..', '.##..##.', '.##..##.', '.######.', '##....##', '##....##'],
    B: ['.#####..', '.##..##.', '.##..##.', '.#####..', '.#####..', '.##..##.', '.##..##.', '.#####..'],
    X: ['##....##', '.##..##.', '..####..', '...##...', '...##...', '..####..', '.##..##.', '##....##'],
    Y: ['##....##', '.##..##.', '..####..', '...##...', '...##...', '...##...', '...##...', '...##...'],
  };
  const masks = Object.entries(letters).map(([button, rows]) => {
    const bits = [...rows.join('')].map((c) => Number(c === '#'));
    const mean = bits.reduce((a, b) => a + b) / bits.length;
    const norm = Math.sqrt(bits.length * mean * (1 - mean));
    return { button, weights: bits.map((v) => (mean - v) / norm) };
  });
  const ring = Array.from({ length: 16 }, (_, i) => [Math.cos(i * Math.PI / 8), Math.sin(i * Math.PI / 8)]);

  // Work on the small game HUD crop only. Green approximates luminance for gray buttons.
  function matchPrompts(rgba, width, height) {
    const matches = [];
    const gray = (x, y) => rgba[4 * (y * width + x) + 1];
    function sample(x, y) {
      const i = Math.floor(x), j = Math.floor(y);
      const u = x - i, v = y - j;
      return (1 - v) * ((1 - u) * gray(i, j) + u * gray(i + 1, j)) +
        v * ((1 - u) * gray(i, j + 1) + u * gray(i + 1, j + 1));
    }

    const grid = new Float32Array(64);
    function classify(x, y, size) {
      let sum = 0, squares = 0;
      for (let i = 0; i < grid.length; i++) {
        const value = sample(x + (i % 8 - 3.5) * size / 18, y + ((i >> 3) - 3.5) * size / 18);
        grid[i] = value;
        sum += value;
        squares += value * value;
      }
      const norm = Math.sqrt(Math.max(0, squares - sum * sum / grid.length));
      if (norm < 8 * 9) return;
      // Normalized correlation makes the match insensitive to brightness changes.
      let score = 0, button;
      for (const mask of masks) {
        let dot = 0;
        for (let i = 0; i < grid.length; i++) dot += grid[i] * mask.weights[i];
        if (dot / norm > score) {
          score = dot / norm;
          button = mask.button;
        }
      }
      // A narrow vertical mark can resemble a Y, so require a clearer match.
      if (score < (button === 'Y' ? 0.66 : 0.56)) return;
      const index = matches.findIndex((m) => Math.abs(m.x - x) < size / 2 && Math.abs(m.y - y) < size / 2);
      if (index >= 0 && matches[index].score >= score) return;
      matches[index < 0 ? matches.length : index] = { button, x, y, size, score };
    }

    function isDisc(x, y, size) {
      let lo = 255, hi = 0, dark = 0;
      for (const [dx, dy] of ring) {
        const value = gray(Math.round(x + dx * size * 0.39), Math.round(y + dy * size * 0.39));
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
        if (lo < 43 || hi - lo > hi * 0.42) return false;
        if (value - gray(Math.round(x + dx * size * 0.56), Math.round(y + dy * size * 0.56)) > 20) dark++;
      }
      return dark >= 12;
    }

    // Start at a left edge and reject unlikely diameters before testing the full ring.
    for (let y = 6; y < height - 6; y++) {
      for (let left = 2; left < width - 11; left++) {
        const base = 4 * (width * y + left);
        const light = rgba[base + 1];
        if (light < 50 || light - rgba[base - 7] < 25 ||
            Math.abs(rgba[base] - light) + Math.abs(rgba[base + 2] - light) > 40) continue;
        for (let size = 11; size <= 28 && left + size < width; size++) {
          const right = left + size - 2;
          if (Math.abs(gray(right, y) - light) > 30 || light - gray(right + 2, y) < 24) continue;
          const x = (left + right) / 2;
          const margin = Math.ceil(size * 0.56);
          if (x < margin || x >= width - margin || y < margin || y >= height - margin || !isDisc(x, y, size)) continue;
          classify(x, y, size);
          classify(x, y + 0.5, size);
          classify(x, y - 0.5, size);
        }
      }
    }
    return matches.map(({ button, x, y, size }) => ({ button, x, y, size }));
  }
  return matchPrompts;
}

/**
 * Writes the player's keys over those buttons. Only the labels cross the bridge from the page;
 * video pixels stay here, outside it.
 */
function createLabels() {
  const crop = 240;             // the corner that was searched, at 720p
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;color:white;' +
    'font:600 14px/1.3 system-ui,sans-serif;text-align:center;overflow:hidden';
  let previous = '';

  function mount() {
    const parent = document.fullscreenElement || document.body;
    if (parent && box.parentNode !== parent) parent.appendChild(box);
  }

  function legend(labels) {
    const text = ['A', 'B', 'X', 'Y'].filter((button) => labels[button]).map((button) => button + '  ' + labels[button]).join('     ');
    if (previous === text) return;
    const line = document.createElement('div');
    line.style.cssText = 'position:absolute;top:12px;left:12px;padding:6px 10px;border-radius:6px;' +
      'white-space:pre;background:#10151ee6';
    line.textContent = text;
    box.replaceChildren(line);
    previous = text;
  }

  function draw(video, hits, labels) {
    const { videoWidth: w, videoHeight: h } = video;
    const rect = video.getBoundingClientRect();
    let sx = rect.width / w, sy = rect.height / h;
    const fit = getComputedStyle(video).objectFit;
    if (fit === 'contain' || fit === 'cover') sx = sy = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    const right = rect.left + (rect.width + w * sx) / 2;
    const bottom = rect.top + (rect.height + h * sy) / 2;
    const keys = [];
    for (const [i, { x, y, size, button }] of hits.entries()) {
      // One key does whatever the game offers first; see `first` in config.js.
      const name = (i === 0 && labels.first) || labels[button];
      if (!name) continue;
      const d = Math.max(17, Math.round((size + 4) * sy * h / 720));
      const left = Math.round(right - (crop - x - 0.5) * sx * h / 720);
      const top = Math.round(bottom - (crop - y - 0.5) * sy * h / 720 - d / 2);
      keys.push({ left, top, d, name });
    }
    const id = innerWidth + JSON.stringify(keys);
    if (previous === id) return;
    previous = id;
    // There is a word on both sides of a button, so the key goes right over it and hardly any wider.
    box.replaceChildren(...keys.map(({ left, top, d, name }) => {
      const key = document.createElement('kbd');
      const font = Math.min(0.58, 2.3 / name.length) * d;
      key.style.cssText = 'position:absolute;box-sizing:border-box;border-radius:4px;padding:0 2px;white-space:nowrap;transform:translateX(-50%);' +
        'background:#f4f4f1;color:#141619;box-shadow:0 2px 0 #818181,0 1px 4px #0009;' +
        `left:${left}px;top:${top}px;min-width:${d}px;height:${d}px;font:700 ${font.toFixed(1)}px/${d}px system-ui,sans-serif`;
      key.textContent = name;
      return key;
    }));
  }

  return (labels, video, hits) => {
    if (!labels || hits?.length === 0) {
      if (!previous) return;
      previous = '';
      box.replaceChildren();
      box.remove();
      return;
    }
    mount();
    if (hits) draw(video, hits, labels);
    else legend(labels);
  };
}

if (typeof process !== 'undefined' && process.type === 'renderer') globalThis.padPrompts = { createMatcher, createLabels };
else module.exports = { matchPrompts: createMatcher(), createMatcher, createLabels };
