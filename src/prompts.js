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

// A single stick marker moves inside a shaded progress arc. Normalize the
// screen centre to 96 x 96 at 900p. A crosshair or a button alone won't do.
function matchBreakIn(data) {
  const pixel = (x, y) => (Math.round(y) * 96 + Math.round(x)) * 4;
  // The ring is slightly offset from dead centre. Allow for HUD rounding.
  function arc(cx, cy) {
    let edges = 0;
    for (const [dx, dy] of ring) {
      const at = (radius) => pixel(cx + radius * dx, cy + radius * dy);
      const i = at(31);
      const green = data[i + 1];
      // The track is muted purple before filling pink, with a dark outline.
      if (green < 55 || data[i] < green + 6 || data[i + 2] < green - 6) continue;
      const edge = Math.min(data[at(36) + 1], data[at(37) + 1], data[at(38) + 1]);
      if (green - edge > 18 && ++edges >= 6) return true;
    }
    return false;
  }
  if (!arc(51.5, 51.5) && !arc(47.5, 47.5)) return false;

  // Look for a bright disc with dark lettering and a contrasting border.
  // The stick can be centred or anywhere along its circular travel.
  for (let y = 29; y <= 71; y += 2) {
    for (let x = 29; x <= 71; x += 2) {
      if (data[pixel(x, y - 9)] < 175 || data[pixel(x, y + 9)] < 175) continue;
      let bright = 0, border = 0, ink = 0;
      for (const [dx, dy] of ring) {
        const i = pixel(x + 9 * dx, y + 9 * dy);
        if (data[i] >= 175 && data[i + 1] >= 100 && data[i + 2] >= 135) {
          bright++;
          if (data[i] - data[pixel(x + 14 * dx, y + 14 * dy)] > 50) border++;
        }
        if (data[pixel(x + 4 * dx, y + 4 * dy)] < 110) ink++;
      }
      if (bright >= 13 && border >= 10 && ink >= 3) return true;
    }
  }
  return false;
}

const crop = 240;
// Reminders / Select / Exit form a narrow column in the lower right. Require
// all three discs at the same scale and spacing to reject unrelated actions.
function hasMenuStack(hits) {
  if (hits.length < 3) return false;
  const column = hits.filter(({ x }) => x >= crop * 0.6);
  if (column.length !== 3) return false;
  const [top, middle, bottom] = column.sort((a, b) => a.y - b.y);
  if (top.button !== 'X' || middle.button !== 'A' || bottom.button !== 'B' || bottom.y < crop * 0.6) return false;
  const { x, y, size } = middle;
  const above = y - top.y, below = bottom.y - y;
  return column.every((hit) => Math.abs(hit.x - x) <= size * 0.2 && Math.abs(hit.size - size) <= size * 0.2) &&
    Math.min(above, below) >= size * 1.5 && Math.max(above, below) <= size * 2.5 &&
    Math.abs(above - below) <= size * 0.3;
}

// All detectors use one frame. Reuse each crop's buffers and skip unneeded reads.
function createScan(findHud) {
  function context(width, height) {
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) :
      Object.assign(document.createElement('canvas'), { width, height });
    return canvas.getContext('2d', { willReadFrequently: true });
  }

  let hud, grey, icons, centre, text, scene;
  return (frame, { width, height, known, prompts, breakIn, ocr, shadow }) => {
    let seen, hits, pixels;
    if (known) {
      hud ??= context(640, 400);
      grey ??= new Uint8Array(640 * 400);
      const unit = height / 1080;
      hud.drawImage(frame, 0, 680 * unit, 640 * unit, 400 * unit, 0, 0, 640, 400);
      const { data } = hud.getImageData(0, 0, 640, 400);
      for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
      seen = findHud(grey, known);
      if (breakIn) {
        centre ??= context(96, 96);
        const size = 96 * height / 900;
        centre.drawImage(frame, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 96, 96);
        seen.breakIn = matchBreakIn(centre.getImageData(0, 0, 96, 96).data);
      }
    }
    if (prompts) {
      icons ??= context(crop, crop);
      // Normalize a small lower-right crop to 720p, independent of window DPI.
      const size = crop * height / 720;
      icons.drawImage(frame, width - size, height - size, size, size, 0, 0, crop, crop);
      hits = matchPrompts(icons.getImageData(0, 0, crop, crop).data, crop, crop);
    }
    if (ocr) {
      // Reuse the decoded frame. Only these HUD regions enter the local
      // recognizer. Leave out the bottom-center subtitle strip.
      text ??= context(ocr.width, ocr.height);
      text.clearRect(0, 0, ocr.width, ocr.height);
      const scale = height / 720;
      for (const [name, r] of Object.entries(ocr.regions)) {
        if (name === 'card') {
          if (!seen.card || !seen.at) continue;
          const map = seen.at, unit = height / 1080;
          text.drawImage(frame, map.x * unit, (680 + map.y - 1.25 * map.h) * unit,
            map.w * unit, map.h * 1.2 * unit, r.x, r.y, r.w, r.h);
        } else {
          text.drawImage(frame, r.left * scale, r.top * scale, r.w * scale, r.h * scale, r.x, r.y, r.w, r.h);
        }
      }
      pixels = text.getImageData(0, 0, ocr.width, ocr.height).data;
    }
    const result = { seen, hits, pixels };
    if (shadow && !seen.unusable) {
      // Reuse the exact decoded frame behind the HUD decision.
      try {
        scene ??= context(512, 288);
        scene.drawImage(frame, 0, 0, 512, 288);
        result.shadowPixels = scene.getImageData(0, 0, 512, 288).data;
      } catch { /* An optional read must never discard the HUD scan. */ }
    }
    return result;
  };
}

// The sandboxed preload cannot import a local worker file from the Xbox origin.
// Bundle just our detector functions and constants. No page code or user data.
function createWorker(findHud) {
  const source = `
    'use strict';
    const crop = ${crop}, masks = ${JSON.stringify(masks)}, ring = ${JSON.stringify(ring)};
    ${matchPrompts}
    ${matchBreakIn}
    const scan = (${createScan})(${findHud});
    self.onmessage = ({ data: { frame, job } }) => {
      try {
        const result = scan(frame, job);
        const transfer = result.pixels ? [result.pixels.buffer] : [];
        if (result.shadowPixels) transfer.push(result.shadowPixels.buffer);
        self.postMessage(result, transfer);
      }
      finally { frame.close(); }
    };
    self.postMessage('ready');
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
      frame = new VideoFrame(video);
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(); }, 1000);
        const starting = !worker;
        worker ??= createWorker(findHud);
        worker.onerror = worker.onmessageerror = reject;
        const send = () => {
          worker.onmessage = ({ data }) => resolve(data);
          try { worker.postMessage({ frame, job }, [frame]); }
          catch (err) { reject(err); }
        };
        // A blocked worker fails asynchronously. Retain ownership until it
        // starts so the catch path can release the first video frame too.
        if (starting) worker.onmessage = send;
        else send();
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

// Observe ambiguous vehicle changes and briefly sample how they resolve.
// The only response used here is whether to stop sampling. Model output
// cannot reach the page, the state estimator or the controller.
function createShadowSampler(pad, report) {
  let pending = false, next = 0, followUntil = -Infinity;
  const uncertain = (state) => state === 'UNKNOWN' || state === 'ENTERING_VEHICLE' || state === 'EXITING_VEHICLE';
  const stable = (state) => state === 'ON_FOOT' || state === 'IN_VEHICLE' || state === 'FLYING';
  function prepare(sampled, sameStream) {
    if (!sameStream) followUntil = -Infinity;
    if (!report || pending || sampled < next) return;
    const { state, reason, wHeld } = pad.gameState();
    // The Xbox dashboard and a newly connected stream also look unknown.
    // Wait for movement or a game cue before sending any frame.
    if (state === 'UNKNOWN' && (reason === 'stale' || (reason === 'initial' && !wHeld))) return;
    if (uncertain(state)) followUntil = sampled + 1200;
    else if (sampled > followUntil || !stable(state)) return;
    next = sampled + 500;
    return { wHeld };
  }
  async function submit(pixels, { wHeld }, stream) {
    pending = true;
    try {
      // Compare against the decision AFTER this HUD scan, with W at capture.
      const { state, layer, reason } = pad.gameState();
      if (!uncertain(state) && !stable(state)) return;
      if (await report(pixels, { state, layer, reason, wHeld }, stream) === false) report = null;
    } catch {
      report = null;
    } finally {
      pending = false;
    }
  }
  return { prepare, submit };
}

function startPadScanner(pad, findHud, playingVideo, recognition, reportShadow) {
  const read = createReader(findHud);
  const render = createOverlay();
  const shadow = reportShadow && createShadowSampler(pad, reportShadow);
  let known = { x: 33, y: 204, w: 300, h: 167 }; // default map
  let state, timer, lastFrame, busy = false;
  let reading = false, text, nextRead = 0, stream = 0;

  // Let the cheap HUD scan finish immediately. OCR results can only inform
  // a subsequent fresh frame from this stream and this binding generation.
  async function readText(pixels, current, sampled, generation) {
    reading = true;
    nextRead = sampled + 450;
    try {
      const result = await recognition.read(pixels);
      if (generation !== stream || current !== state || !pad.watching() || document.hidden) return;
      const ms = Math.round(performance.now() - sampled);
      text = result && ms <= 600 ? { ...result, sampled, ms } : null;
    } catch {
      if (generation === stream && current === state) text = null;
    } finally {
      reading = false;
    }
  }

  async function tick() {
    const current = state;
    const hud = pad.watching();
    const prompts = current.mode === 'auto';
    if (!hud && !prompts) return;
    const video = !document.hidden && playingVideo();
    if (!video || video.readyState < 2) {
      lastFrame = null;
      text = null;
      stream++;
      if (prompts) render(current.keys);
      timer = setTimeout(tick, document.hidden ? 1000 : 250);
      return;
    }

    busy = true;
    const sampled = performance.now();
    const { videoWidth: width, videoHeight: height, srcObject, currentSrc } = video;
    let delay = 180;
    try {
      // Remote Play's clock can advance while the picture is frozen. Repeated
      // reads of that picture must not confirm a vehicle, its absence or a lock.
      const quality = video.getVideoPlaybackQuality?.();
      const frame = quality?.totalVideoFrames
        ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : video.currentTime;
      const sameStream = lastFrame?.video === video && lastFrame.srcObject === srcObject &&
        lastFrame.currentSrc === currentSrc && lastFrame.width === width && lastFrame.height === height &&
        frame >= lastFrame.frame;
      const fresh = hud && (!sameStream || lastFrame.frame !== frame);
      if (!fresh && !prompts) return;
      if (!sameStream) { stream++; text = null; }
      const breakIn = fresh && current.autoBreakIn;
      const ocr = fresh && current.hudOCR && !reading && sampled >= nextRead ? recognition?.layout : null;
      // Only consider MediaStream video, never a page's normal media files.
      const sample = fresh && shadow && srcObject?.active && srcObject.getVideoTracks?.().length &&
        shadow.prepare(sampled, sameStream);
      const result = await read(video, {
        width, height, known: fresh ? known : null, prompts: prompts || (fresh && current.watchMenu), breakIn, ocr,
        shadow: !!sample,
      });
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
      if (fresh && pad.watching()) {
        const { at, ...seen } = result.seen;
        if (at) known = at;
        if (result.hits) seen.menu = hasMenuStack(result.hits);
        if (text && sampled - text.sampled <= 850) seen.text = text;
        // Recheck an appearance or disappearance sooner, then idle at the HUD rate.
        if (breakIn && seen.breakIn !== !!(sameStream && lastFrame.visible)) delay = 60;
        lastFrame = { video, srcObject, currentSrc, width, height, frame, visible: seen.breakIn };
        pad.saw({ ...seen, sampled, newStream: !sameStream });
        if (result.pixels && current === state) readText(result.pixels, current, sampled, stream);
        if (result.shadowPixels && srcObject.active && current === state) shadow.submit(result.shadowPixels, sample, stream);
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

  return (mode, keys, autoBreakIn = false, watchMenu = false, hudOCR = false) => {
    state = { mode, keys, autoBreakIn, watchMenu, hudOCR };
    text = null;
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
