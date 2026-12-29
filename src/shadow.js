'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createClient, WIDTH, HEIGHT, VIDEO_MODEL } = require('./cloud-vision');
const { encodeVideo, FRAME_COUNT } = require('./video');

const states = ['UNKNOWN', 'ENTERING_VEHICLE', 'EXITING_VEHICLE', 'ON_FOOT', 'IN_VEHICLE', 'FLYING'];
// Those that gameState() in preload.js can give with one of these states.
const reasons = ['initial', 'stale', 'manual', 'door', 'exit', 'card', 'clock', 'scale', 'aircraft', 'bars', 'lostMap', 'noMap', 'noCard'];

// Canvas returns opaque RGBA. Electron's bitmap input is BGRA on little-endian
// platforms. This IPC copy is disposable and never goes back to the renderer.
function jpeg(pixels) {
  const { nativeImage } = require('electron');
  const data = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let i = 0; i < data.length; i += 4) {
    const red = data[i];
    data[i] = data[i + 2];
    data[i + 2] = red;
    data[i + 3] = 255;
  }
  return nativeImage.createFromBitmap(data, { width: WIDTH, height: HEIGHT }).toJPEG(85);
}

// Allow one operation at a time. The renderer receives a sampling flag only.
function monitor({ label, video, handle, status, limit }) {
  let pending, next = 0, stopped = false;
  const maxGap = 950;
  let frames = [], generation, first, last, expiry;
  function discard() {
    clearTimeout(expiry);
    frames = [];
  }
  function stop(reason) {
    stopped = true;
    status(reason);
    return false;
  }
  async function sample(pixels, baseline, stream) {
    if (stopped) return false;
    const start = performance.now();
    if (pending || start < next || !(pixels instanceof Uint8ClampedArray) ||
        pixels.byteLength !== WIDTH * HEIGHT * 4) return null;
    const { state, layer, reason, wHeld } = baseline ?? {};
    if (!states.includes(state) || !reasons.includes(reason) ||
        !['foot', 'drive', 'fly'].includes(layer) || typeof wHeld !== 'boolean') return null;
    const meta = { at: Date.now(), state, layer, reason, wHeld };
    let input = pixels;
    if (video && (!Number.isSafeInteger(stream) || stream < 1)) return null;
    next = start + 500;
    if (video) {
      if (generation !== stream || start - last > maxGap) discard();
      if (!frames.length) first = start;
      generation = stream;
      last = start;
      frames.push(pixels);
      clearTimeout(expiry);
      if (frames.length < FRAME_COUNT) {
        expiry = setTimeout(discard, maxGap);
        return true;
      }
      input = frames;
      meta.historyMs = Math.round(start - first);
      discard();
    }
    pending = new AbortController();
    const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(video ? 8000 : 4000)]);
    limit--;
    try {
      await handle(input, signal, meta, start);
    } catch (err) {
      // Losing capture cancels the current request. Other errors stop this
      // session rather than retrying paid requests in the background.
      if (!pending.signal.aborted) return stop(Number.isInteger(err.status)
        ? 'disabled after HTTP ' + err.status : 'disabled after timeout or processing failure');
    } finally {
      pending = null;
    }
    return limit > 0 || stop('sample limit reached');
  }
  function cancel() {
    discard();
    pending?.abort();
  }
  return { sample, cancel, get label() { return stopped ? null : label; } };
}

// Join only the last sample's local baseline to the prediction after inference.
function observe(client, encode, record, status, limit = 120, video = false) {
  const label = 'Cloud · ' + client.model + (video ? ' · video' : '') + ' · ทดลองเทียบผล';
  async function handle(input, signal, meta, start) {
    let result;
    if (video) {
      const mp4 = await encode(input, signal);
      signal.throwIfAborted();
      result = await client.classifyVideo(mp4, signal);
    } else {
      result = await client.classify(encode(input), signal);
    }
    signal.throwIfAborted();
    const ms = Math.round((performance.now() - start) * 10) / 10;
    await record({ ...meta, model: client.model, ms, ...result });
  }
  return monitor({ label, video, handle, status, limit });
}

// Collection is a separate, local-only mode. Nothing scans this directory
// for uploads. Only clips explicitly copied to local-clips/ enter replay.
function startCollector(status, dir = path.resolve(__dirname, '../.shadow/clips')) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const limit = 12;
  async function handle(frames, signal) {
    const data = await encodeVideo(frames, signal, { forReplay: true });
    signal.throwIfAborted();
    await fs.promises.writeFile(path.join(dir, randomUUID() + '.mp4'), data, { flag: 'wx', mode: 0o600 });
  }
  status('saving up to ' + limit + ' clips locally');
  return monitor({ label: 'กำลังเก็บคลิปในเครื่อง · สูงสุด ' + limit + ' คลิป', video: true, handle, status, limit });
}

function startShadow(provider, status, video = false) {
  if (video) {
    if (provider !== undefined && provider !== VIDEO_MODEL) throw new Error('Video requires ' + VIDEO_MODEL);
    provider = VIDEO_MODEL;
  }
  const client = createClient(provider);
  const dir = path.resolve(__dirname, '../.shadow');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record = (row) => fs.promises.appendFile(path.join(dir, video ? 'video.jsonl' : 'cloud.jsonl'),
    JSON.stringify(row) + '\n', { mode: 0o600 });
  const limit = video ? 30 : 120;
  status(client.model + ' enabled, up to ' + limit + (video ? ' clips' : ' frames'));
  return observe(client, video ? encodeVideo : jpeg, record, status, limit, video);
}

module.exports = { startShadow, startCollector, observe };
