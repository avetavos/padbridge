'use strict';
const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { WIDTH, HEIGHT, MAX_VIDEO_BYTES } = require('./cloud-vision');

const FRAME_COUNT = 3;
// LaunchServices may start Electron with only the system directories on PATH.
const FFMPEG = process.platform === 'darwin' &&
  ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((file) => existsSync(file)) || 'ffmpeg';

// Store private replay fixtures at the sampler's nominal 2 Hz. For the API,
// space samples a second apart so even a 1 Hz decoder can see the last one.
async function encodeVideo(frames, signal, { forReplay = false } = {}) {
  if (!Array.isArray(frames) || frames.length !== FRAME_COUNT || !frames.every((frame) =>
    (frame instanceof Uint8ClampedArray || Buffer.isBuffer(frame)) && frame.byteLength === WIDTH * HEIGHT * 4)) {
    throw new Error('Invalid video frames');
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(FFMPEG, [
      '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-filter_threads', '1',
      '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', WIDTH + 'x' + HEIGHT,
      '-framerate', forReplay ? '2' : '1', '-threads', '1', '-i', 'pipe:0', '-map', '0:v:0',
      '-an', '-sn', '-dn', '-map_metadata', '-1', '-c:v', 'libx264', '-threads', '1',
      '-preset', 'ultrafast', '-crf', forReplay ? '12' : '22', '-pix_fmt', 'yuv420p',
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1',
    ], { encoding: 'buffer', signal, timeout: 3000, maxBuffer: MAX_VIDEO_BYTES, windowsHide: true },
    (error, output) => {
      if (error || !output?.length) reject(new Error('Cannot encode clip with FFmpeg and libx264'));
      else resolve(output);
    });
    // An abort or missing encoder can close the pipe before all bytes are written.
    child.stdin.on('error', () => child.kill());
    for (const frame of frames) child.stdin.write(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
    child.stdin.end();
  });
}

module.exports = { FRAME_COUNT, FFMPEG, encodeVideo };
