'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createClient, VIDEO_MODEL, WIDTH, HEIGHT } = require('../src/cloud-vision');
const { encodeVideo, FRAME_COUNT, FFMPEG } = require('../src/video');
const { frames } = require('./cloud-replay');

const PIXELS = WIDTH * HEIGHT * 4;
const MAX_FRAMES = 1200;
const DEFAULT_LIMIT = 8;

function options(args) {
  if (!args.length) return { limit: DEFAULT_LIMIT };
  if (args.length !== 2 || args[0] !== '--limit' || !/^[1-9]\d*$/.test(args[1]) ||
      !Number.isSafeInteger(Number(args[1]))) throw new Error('Usage: node scripts/video-replay.js [--limit N]');
  return { limit: Number(args[1]) };
}

function sampleFrames(file) {
  // The seekable fd protocol also handles MP4s with an index at the end.
  // Limit both passes. Decode only the first video track, excluding cover art.
  const source = fs.lstatSync(file);
  if (!source.isFile() || source.size > 32 * 1024 * 1024) throw new Error('Expected a regular MP4 up to 32 MiB.');
  function decode(filter, count, format) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (stat.ino !== source.ino || stat.dev !== source.dev || stat.size !== source.size ||
          stat.mtimeMs !== source.mtimeMs) throw new Error('Clip changed during replay.');
      return execFileSync(FFMPEG, [
        '-v', 'error', '-xerror', '-nostdin', '-protocol_whitelist', 'fd', '-threads', '1', '-filter_threads', '1',
        '-max_pixels', '8847360', '-f', 'mov', '-fd', '0', '-i', 'fd:', '-map', '0:V:0', '-an', '-sn', '-dn',
        '-threads', '1', '-vf', filter, '-fps_mode', 'passthrough', '-enc_time_base', '1:1000',
        '-frames:v', String(count), '-f', format, 'pipe:1',
      ], { stdio: [fd, 'pipe', 'pipe'], timeout: 10000, maxBuffer: PIXELS * FRAME_COUNT });
    } finally {
      fs.closeSync(fd);
    }
  }

  // Inspect presentation timestamps in ms, not the advertised duration or FPS.
  // A fixed-rate filter alone can silently omit the real final frame.
  const timeline = decode('scale=1:1,format=gray', MAX_FRAMES + 1, 'framecrc').toString();
  const pts = [...timeline.matchAll(/^0,\s*-?\d+,\s*(-?\d+),\s*(\d+),/gm)];
  const times = pts.map((match) => Number(match[1]));
  if (times.length < FRAME_COUNT || times.length > MAX_FRAMES ||
      times.at(-1) - times[0] + Number(pts.at(-1)[2]) > 10001) throw new Error('Expected a short clip.');
  const indices = Array.from({ length: FRAME_COUNT }, (_, i) => {
    const target = times.at(-1) - 500 * (FRAME_COUNT - 1 - i);
    const distance = (time) => Math.abs(time - target);
    const nearest = times.reduce((best, t, j) => distance(t) <= distance(times[best]) ? j : best, 0);
    if (distance(times[nearest]) >= 250) throw new Error('Clip lacks half-second samples.');
    return nearest;
  });
  const select = indices.map((i) => `eq(n,${i})`).join('+');
  const pixels = decode(`select='${select}',scale=${WIDTH}:${HEIGHT},format=rgba`, FRAME_COUNT, 'rawvideo');
  if (pixels.length !== PIXELS * FRAME_COUNT) throw new Error('Incomplete video samples.');
  return indices.map((_, i) => pixels.subarray(i * PIXELS, (i + 1) * PIXELS));
}

function jpeg(frame) {
  return execFileSync(FFMPEG, [
    '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-threads', '1', '-filter_threads', '1',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', WIDTH + 'x' + HEIGHT, '-i', 'pipe:0',
    '-map_metadata', '-1', '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1',
  ], { input: frame, timeout: 3000, maxBuffer: 256 * 1024, stdio: 'pipe' });
}

async function replay(root, client, {
  limit = DEFAULT_LIMIT, sample = sampleFrames, still = jpeg, encode = encodeVideo, now = () => performance.now(),
} = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid pair limit');
  const pairs = [], seen = new Set();
  let duplicates = 0, requests = 0, failure;
  for (const { file, label } of frames(root, /\.mp4$/i)) {
    let image, video;
    try {
      const samples = sample(file);
      const hash = createHash('sha256');
      for (const pixels of samples) hash.update(pixels);
      const key = hash.digest('hex');
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      image = still(samples.at(-1));
      video = await encode(samples);
    } catch {
      failure = 'Cannot sample clip. Check FFmpeg with fd and libx264, MP4 up to 32 MiB, 10 s, 1200 frames and three samples 0.5 s apart.';
      break;
    }

    // Alternate the first request, keeping only complete pairs for comparison.
    const pair = { label };
    try {
      for (const kind of pairs.length % 2 ? ['video', 'image'] : ['image', 'video']) {
        requests++;
        const start = now();
        const result = await (kind === 'image' ? client.classify(image) : client.classifyVideo(video));
        pair[kind + 'Ms'] = now() - start;
        pair[kind] = result.prediction;
      }
    } catch (error) {
      failure = error.message;
      break;
    }
    pairs.push(pair);
    if (pairs.length >= limit) break;
  }
  const scored = pairs.filter((p) => p.label !== 'unlabeled');
  const image = scored.filter((p) => p.image === p.label).length;
  const video = scored.filter((p) => p.video === p.label).length;
  const both = scored.filter((p) => p.video === p.label && p.image === p.label).length;
  const lines = [
    `${client.model} · pairs ${pairs.length}/${limit}, requests ${requests}, duplicates ${duplicates}`,
    `Labeled matches  image ${image}/${scored.length}, video ${video}/${scored.length}`,
    `Both correct ${both}, image only ${image - both}, video only ${video - both}, neither ${scored.length - image - video + both}`,
  ];
  for (const kind of ['image', 'video']) {
    const times = pairs.map((p) => p[kind + 'Ms']).sort((a, b) => a - b);
    const ms = (p) => times[Math.ceil(p * times.length) - 1].toFixed(1);
    if (times.length) lines.push(`${kind} cloud round trip p50 ${ms(0.5)} ms, p95 ${ms(0.95)} ms`);
  }
  for (const pair of pairs) lines.push(`${pair.label}  image=${pair.image} video=${pair.video}`);
  if (failure) lines.push('Stopped. ' + failure);
  else if (!pairs.length) lines.push('Add MP4 clips under local-clips/<last-frame label>/.');
  return { pairs, errors: failure ? 1 : 0, text: lines.join('\n') };
}

async function main() {
  const args = options(process.argv.slice(2));
  const result = await replay(join(__dirname, '..', 'local-clips'), createClient(VIDEO_MODEL), args);
  console.log(result.text);
  if (result.errors) process.exitCode = 1;
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { options, replay, sampleFrames, jpeg };
