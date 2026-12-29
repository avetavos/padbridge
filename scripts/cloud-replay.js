'use strict';
const fs = require('node:fs');
const { join, extname } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createClient, providers, WIDTH, HEIGHT } = require('../src/cloud-vision');

const labels = ['foot', 'driver', 'passenger', 'transition', 'menu', 'unknown', 'unlabeled'];

function options(args) {
  let limit, provider, skip;
  for (let i = 0; i < args.length; i++) {
    if (!provider && args[i].startsWith('--provider=') && providers.includes(args[i].slice(11))) {
      provider = args[i].slice(11);
    } else if (!limit && args[i] === '--limit' && /^[1-9]\d*$/.test(args[i + 1]) && Number.isSafeInteger(Number(args[i + 1]))) {
      limit = Number(args[++i]);
    } else if (skip === undefined && args[i] === '--skip' && /^\d+$/.test(args[i + 1]) && Number.isSafeInteger(Number(args[i + 1]))) {
      skip = Number(args[++i]);
    } else {
      throw new Error(`Usage: node scripts/cloud-replay.js [--limit N] [--skip N] [--provider=${providers.join('|')}]`);
    }
  }
  return { limit: limit ?? 50, provider, skip: skip ?? 0 };
}

// Round-robin so one large folder doesn't use the entire request budget.
function* frames(root, extension = /\.(jpe?g|png|webp)$/i) {
  const directory = (path) => fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
  if (!directory(root)) return;
  const groups = labels.map((label) => {
    const dir = join(root, label);
    if (!directory(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && extension.test(entry.name))
      .map((entry) => join(dir, entry.name)).sort();
  });
  for (let i = 0; groups.some((group) => i < group.length); i++) {
    for (const [index, files] of groups.entries()) {
      if (files[i]) yield { label: labels[index], file: files[i] };
    }
  }
}

function jpeg(file) {
  const codec = { '.png': 'png', '.webp': 'webp' }[extname(file).toLowerCase()] ?? 'mjpeg';
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    return execFileSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-threads', '1', '-filter_threads', '1',
      '-f', 'image2pipe', '-c:v', codec, '-i', 'pipe:0', '-map_metadata', '-1', '-frames:v', '1',
      '-vf', `scale=${WIDTH}:${HEIGHT}`, '-threads', '1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1',
    ], { stdio: [fd, 'pipe', 'pipe'], timeout: 10000 });
  } finally {
    fs.closeSync(fd);
  }
}

async function replay(root, client, convert, limit, now = () => performance.now(), skip = 0) {
  const seen = new Set(), times = [], rows = new Map();
  let duplicates = 0, uncertain = 0, conversionErrors = 0, requestError;
  for (const { label, file } of frames(root)) {
    let image;
    try {
      image = convert(file);
      if (!image.length) throw new Error();
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Could not open an image or find ffmpeg.');
      conversionErrors++;
      continue;
    }
    const hash = createHash('sha256').update(image).digest('hex');
    if (seen.has(hash)) { duplicates++; continue; }
    seen.add(hash);
    // Resume in the same round-robin order without paying for repeats.
    if (seen.size <= skip) continue;
    try {
      const start = now();
      const { prediction } = await client.classify(image);
      times.push(now() - start);
      const row = rows.get(label) ?? { count: 0, matches: 0, predicted: {} };
      row.count++;
      if (prediction === label) row.matches++;
      if (prediction === 'unknown') uncertain++;
      row.predicted[prediction] = (row.predicted[prediction] ?? 0) + 1;
      rows.set(label, row);
    } catch (error) {
      requestError = error.message;
      break;
    }
    if (times.length === limit) break;
  }

  const errors = conversionErrors + Number(!!requestError);
  const scored = [...rows].filter(([label]) => label !== 'unlabeled').map(([, row]) => row);
  const output = [
    `${client.model} · requests ${Math.max(0, seen.size - skip)}/${limit}, successful ${times.length}, duplicates ${duplicates}, errors ${errors}`,
    `Labeled matches ${scored.reduce((n, r) => n + r.matches, 0)}/${scored.reduce((n, r) => n + r.count, 0)}`,
    `Uncertain (predicted unknown) ${uncertain}`,
  ];
  for (const [label, { count, matches, predicted }] of rows) {
    const score = label === 'unlabeled' ? `${count} unscored` : `${matches}/${count} matches`;
    const counts = Object.entries(predicted).map(([name, n]) => `${name}=${n}`).join(' ');
    output.push(`${label}  ${score}  ${counts}`);
  }
  const warm = times.slice(1).sort((a, b) => a - b);
  const percentile = (p) => warm[Math.ceil(p * warm.length) - 1].toFixed(1);
  output.push(warm.length ? `Warm cloud round trip p50 ${percentile(0.5)} ms, p95 ${percentile(0.95)} ms` :
    'Warm cloud round trip unavailable (need two successful requests).');
  if (!seen.size && !errors) output.push(`Add images under local-frames/{${labels.join(',')}}/.`);
  if (conversionErrors) output.push(`Image conversion errors ${conversionErrors}`);
  if (requestError) {
    output.push(`Stopped after a failed request. ${requestError}`);
    output.push(`With the same files and provider, resume later with --skip ${skip + times.length} --limit ${limit - times.length}`);
  }
  return { errors, text: output.join('\n') };
}

async function main() {
  const { limit, provider, skip } = options(process.argv.slice(2));
  const root = join(__dirname, '..', 'local-frames');
  const result = await replay(root, createClient(provider), jpeg, limit, undefined, skip);
  console.log(result.text);
  if (result.errors) process.exitCode = 1;
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { options, replay, jpeg, frames };
