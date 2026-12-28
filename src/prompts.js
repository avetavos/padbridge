'use strict';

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

// Both detectors use one frame. Reuse each crop's buffers and skip unneeded reads.
const crop = 240;
function createScan(findHud) {
  function context(width, height) {
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) :
      Object.assign(document.createElement('canvas'), { width, height });
    return canvas.getContext('2d', { willReadFrequently: true });
  }

  let hud, grey, icons;
  return (frame, { width, height, known, prompts }) => {
    let seen, hits;
    if (known) {
      hud ??= context(640, 400);
      grey ??= new Uint8Array(640 * 400);
      const unit = height / 1080;
      hud.drawImage(frame, 0, 680 * unit, 640 * unit, 400 * unit, 0, 0, 640, 400);
      const { data } = hud.getImageData(0, 0, 640, 400);
      for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
      seen = findHud(grey, known);
    }
    if (prompts) {
      icons ??= context(crop, crop);
      // Normalize a small lower-right crop to 720p, independent of window DPI.
      const size = crop * height / 720;
      icons.drawImage(frame, width - size, height - size, size, size, 0, 0, crop, crop);
      hits = matchPrompts(icons.getImageData(0, 0, crop, crop).data, crop, crop);
    }
    return { seen, hits };
  };
}

// The sandboxed preload cannot import a local worker file from the Xbox origin.
// Bundle just our detector functions and constants. No page code or user data.
function createWorker(findHud) {
  const source = `
    'use strict';
    const crop = ${crop}, masks = ${JSON.stringify(masks)}, ring = ${JSON.stringify(ring)};
    ${matchPrompts}
    const scan = (${createScan})(${findHud});
    self.onmessage = ({ data: { frame, job } }) => {
      try { self.postMessage(scan(frame, job)); }
      finally { frame.close(); }
    };
  `;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try { return new Worker(url); }
  finally { URL.revokeObjectURL(url); }
}

function createReader(findHud) {
  if (typeof VideoFrame !== 'function' || typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
    return createScan(findHud);
  }
  let worker, fallback, retried = false;
  return async (video, job) => {
    if (fallback) return fallback(video, job);
    let timer, frame, timedOut = false;
    try {
      worker ??= createWorker(findHud);
      frame = new VideoFrame(video);
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(); }, 1000);
        worker.onerror = worker.onmessageerror = reject;
        worker.onmessage = ({ data }) => resolve(data);
        worker.postMessage({ frame, job }, [frame]);
      });
    } catch {
      frame?.close();
      worker?.terminate();
      worker = null;
      // A suspended tab can miss the deadline once. Recreate a stalled worker
      // once, but never keep retrying blocked workers or unsupported transfers.
      if (timedOut && !retried) {
        retried = true;
        return;
      }
      fallback = createScan(findHud);
    } finally {
      clearTimeout(timer);
    }
  };
}

// Separate sandboxed preload, in the same isolated world as preload.js. Only the
// binding labels cross the bridge. Video pixels stay here, outside the page.
function createOverlay() {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;color:white;' +
    'font:600 14px/1.3 system-ui,sans-serif;text-align:center;overflow:hidden';
  let previous = '';

  function mount() {
    const parent = document.fullscreenElement || document.body;
    if (parent && box.parentNode !== parent) parent.appendChild(box);
  }

  function legend(labels) {
    const text = Object.entries(labels).map(([button, name]) => button + '  ' + name).join('     ');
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
    for (const { x, y, size, button } of hits) {
      if (!labels[button]) continue;
      const d = Math.max(17, Math.round((size + 4) * sy * h / 720));
      const left = Math.round(right - (crop - x - 0.5) * sx * h / 720 - d / 2);
      const top = Math.round(bottom - (crop - y - 0.5) * sy * h / 720 - d / 2);
      keys.push({ left, top, d, name: labels[button] });
    }
    const id = innerWidth + JSON.stringify(keys);
    if (previous === id) return;
    previous = id;
    box.replaceChildren(...keys.map(({ left, top, d, name }) => {
      const key = document.createElement('kbd');
      key.style.cssText = 'position:absolute;box-sizing:border-box;border-radius:4px;padding:0 3px;white-space:nowrap;transform-origin:left;' +
        'background:#f4f4f1;color:#141619;box-shadow:0 2px 0 #818181,0 1px 4px #0009;' +
        `left:${left}px;top:${top}px;min-width:${d}px;height:${d}px;font:700 ${Math.round(d * 0.58)}px/${d}px system-ui,sans-serif`;
      key.textContent = name;
      return key;
    }));
    // Keep the left edge off the action text even at the very edge of the screen.
    const widths = [...box.children].map((key) => key.offsetWidth);
    keys.forEach(({ left }, i) => {
      const room = Math.max(1, innerWidth - left - 1);
      if (room < widths[i]) box.children[i].style.transform = `scaleX(${room / widths[i]})`;
    });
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

function startPadScanner(pad, findHud, playingVideo) {
  const read = createReader(findHud);
  const render = createOverlay();
  let known = { x: 33, y: 204, w: 300, h: 167 }; // default map
  let state, timer, busy = false;

  async function tick() {
    const current = state;
    const hud = pad.watching();
    const prompts = current.mode === 'auto';
    if (!hud && !prompts) return;
    const video = !document.hidden && playingVideo();
    if (!video || video.readyState < 2) {
      if (prompts) render(current.keys);
      timer = setTimeout(tick, document.hidden ? 1000 : 250);
      return;
    }

    busy = true;
    const sampled = performance.now();
    const { videoWidth: width, videoHeight: height, srcObject, currentSrc } = video;
    let delay = 180;
    try {
      const result = await read(video, { width, height, known: hud ? known : null, prompts });
      // A lock, layer, binding or stream can change during a scan.
      if (current !== state) return;
      if (!result || performance.now() - sampled > 250 || document.hidden || video !== playingVideo() ||
          video.srcObject !== srcObject || video.currentSrc !== currentSrc ||
          video.videoWidth !== width || video.videoHeight !== height) {
        if (prompts) render(null);
        delay = 0;
        return;
      }
      if (prompts) render(current.keys, video, result.hits);
      if (hud && pad.watching()) {
        const { at, ...seen } = result.seen;
        if (at) known = at;
        pad.saw(seen);
      }
    } catch {
      // A protected stream can also disallow canvas readback.
      if (current === state && prompts) render(current.keys);
      delay = 1000;
    } finally {
      busy = false;
      timer = setTimeout(tick, current === state ? delay : 0);
    }
  }

  return (mode, keys) => {
    state = { mode, keys };
    clearTimeout(timer);
    render(mode === 'legend' ? keys : null);
    if (!busy) timer = setTimeout(tick, 0);
  };
}

if (typeof process !== 'undefined' && process.type === 'renderer') {
  globalThis.startPadScanner = startPadScanner;
} else {
  module.exports = matchPrompts;
}
