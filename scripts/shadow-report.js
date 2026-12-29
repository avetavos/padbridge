'use strict';
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');

async function report(path) {
  const labels = { foot: 0, driver: 0, passenger: 0, transition: 0, menu: 0, unknown: 0 };
  const times = [], fromFirstFrame = [];
  const differences = new Map();
  let skipped = 0, held = 0;
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { skipped++; continue; }
    const { state, layer, reason, wHeld, prediction, confidence, ms } = row ?? {};
    if (!['foot', 'drive', 'fly'].includes(layer) || typeof wHeld !== 'boolean' ||
        typeof state !== 'string' || !/^[A-Z_]+$/.test(state) ||
        typeof reason !== 'string' || !/^[a-zA-Z]+$/.test(reason) ||
        typeof prediction !== 'string' || !Object.hasOwn(labels, prediction) ||
        !Number.isFinite(confidence) || confidence < 0 || confidence > 1 ||
        !Number.isFinite(ms) || ms < 0) {
      skipped++;
      continue;
    }
    times.push(ms);
    if (Number.isFinite(row.historyMs) && row.historyMs >= 0) fromFirstFrame.push(row.historyMs + ms);
    labels[prediction]++;
    if (wHeld) held++;
    // The drive layer can still send walking inputs during an exit.
    if ((layer === 'drive' && (prediction === 'foot' || prediction === 'passenger')) ||
        (layer === 'foot' && prediction === 'driver')) {
      const key = `${layer} vs ${prediction} (${state}, ${reason})`;
      const counts = differences.get(key) ?? { samples: 0, held: 0 };
      counts.samples++;
      if (wHeld) counts.held++;
      differences.set(key, counts);
    }
  }

  console.log(`Samples ${times.length}, W held ${held}, skipped ${skipped}`);
  if (!times.length) return;
  function timing(label, values) {
    values.sort((a, b) => a - b);
    const percentile = (p) => values[Math.ceil(p * values.length) - 1].toFixed(1);
    console.log(`${label} p50 ${percentile(0.5)} ms, p95 ${percentile(0.95)} ms`);
  }
  timing('Last sample to result (includes encoding)', times);
  if (fromFirstFrame.length) timing('First video sample to result', fromFirstFrame);
  console.log('Predictions', Object.entries(labels).map(([label, n]) => `${label} ${n}`).join(', '));
  console.log('Foot and driving layer disagreements by sample. No ground truth or throttle measurements.');
  if (!differences.size) console.log('None');
  for (const [key, counts] of [...differences].sort(([, a], [, b]) => b.held - a.held || b.samples - a.samples)) {
    console.log(`${key}  ${counts.samples}, W held ${counts.held}`);
  }
}

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/shadow-report.js <path>');
  process.exitCode = 1;
} else {
  report(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
