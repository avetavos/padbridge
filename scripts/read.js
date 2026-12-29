'use strict';
// What the app reads from a picture of the game, with its own code, in a hidden window.
//   npm run look -- drive a.jpg b.png      what it sees; the pictures with the labels on them go to dist/look
//   npm run bench:read                     how long that takes in a video, in scenes drawn here
//   npm run bench:read -- d07344f a.jpg    the same next to the code of a commit, in your own pictures
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { makeWorld } = require('../test/world');

const root = path.join(__dirname, '..');
const [mode, ...given] = process.argv.slice(2);
const files = given.filter((name) => fs.existsSync(name)), words = given.filter((name) => !fs.existsSync(name));
/** A file of the app: the one of now, or of a commit. */
const code = (name, commit) => (commit ? execFileSync('git', ['show', `${commit}:src/${name}`], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, 'src', name), 'utf8'));

/** In the window: gives the two functions below what they share. */
function setUp() {
  const { readFileSync } = require('node:fs');
  globalThis.use = (text) => new Function('module', 'process', `${text}\nreturn module.exports;`)({ exports: {} }, {});
  globalThis.open = (file) => createImageBitmap(new Blob([readFileSync(file)]));
  globalThis.job = { width: 1920, height: 1080, known: { x: 33, y: 284, w: 300, h: 167 }, prompts: true };
}

/** In the window: reads a picture as if the video stood still, and puts the labels on it. */
async function look(screen, prompts, keys, file, labels) {
  const canvas = document.querySelector('canvas') ?? document.body.appendChild(document.createElement('canvas'));
  document.body.style.margin = 0;
  Object.assign(canvas, { width: 1920, height: 1080, videoWidth: 1920, videoHeight: 1080 });
  canvas.getContext('2d').drawImage(await open(file), 0, 0, 1920, 1080);
  const { createScan, PARTS } = use(screen), { createMatcher, createLabels } = use(prompts);
  const scan = createScan(PARTS, createMatcher);
  let seen;
  for (let i = 0; i < 8; i++) seen = scan(canvas, { ...job, wheel: true }, () => {});       // each part of the picture twice
  globalThis.label?.(null);
  globalThis.label = createLabels(keys);
  label(labels, canvas, seen.marks, seen.about);
  return seen;
}

/** In the window: sends moving scenes through a real video connection, and reads the frames that come out. */
async function bench(versions, files) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }), paint = canvas.getContext('2d');
  // A street: shapes of every size and brightness, always the same ones.
  const street = new OffscreenCanvas(3840, 1080), brush = street.getContext('2d');
  let seed = 1;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * n; };
  for (let i = 0; i < 3000; i++) {
    brush.fillStyle = `hsl(${random(360)} 30% ${random(70)}%)`;
    brush.fillRect(random(3840), random(1080), random(160), random(90));
  }
  const button = (name, x, y) => {
    paint.fillStyle = '#f5f5f5';
    paint.beginPath();
    paint.arc(x, y, 13.5, 0, 7);
    paint.fill();
    Object.assign(paint, { fillStyle: '#080808', font: '700 17px Arial', textAlign: 'center' });
    paint.fillText(name, x, y + 6);
  };
  const scenes = files.length
    ? Object.fromEntries(await Promise.all(files.map(async (file) => { const picture = await open(file); return [file.split('/').at(-1), () => paint.drawImage(picture, 0, 0, 1920, 1080)]; })))
    : {
      'a street': (n) => { paint.drawImage(street, -960 - 900 * Math.sin(n / 40), 0); ['X', 'A', 'B'].forEach((name, i) => button(name, 1500 + 150 * i, 1036)); },
      '24 buttons': () => { paint.fillStyle = '#6b4a78'; paint.fillRect(0, 0, 1920, 1080); for (let i = 0; i < 24; i++) button('ABXA'[i % 4], 990 + 600 * (i % 2), 260 + 68 * (i >> 1)); },
    };
  let scene, n = 0;
  // One button moves through every scene, as fast as something does when the player turns quickly.
  setInterval(() => { n += 1; scene?.(n); button('Y', 500 + 400 * Math.sin(n / 25), 400 + 100 * Math.cos(n / 14)); }, 1000 / 30);

  const from = new RTCPeerConnection(), to = new RTCPeerConnection();
  from.onicecandidate = ({ candidate }) => candidate && to.addIceCandidate(candidate);
  to.onicecandidate = ({ candidate }) => candidate && from.addIceCandidate(candidate);
  const video = Object.assign(document.createElement('video'), { muted: true, autoplay: true });
  to.ontrack = ({ track }) => { video.srcObject = new MediaStream([track]); };
  const [track] = canvas.captureStream(30).getVideoTracks();
  track.contentHint = 'detail';
  const sender = from.addTransceiver(track, { direction: 'sendonly', sendEncodings: [{ maxBitrate: 2e7 }] });
  const h264 = RTCRtpSender.getCapabilities('video').codecs.filter(({ mimeType }) => mimeType === 'video/H264');
  if (h264.length) sender.setCodecPreferences(h264);
  await from.setLocalDescription();
  await to.setRemoteDescription(from.localDescription);
  await to.setLocalDescription();
  await from.setRemoteDescription(to.localDescription);
  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
  for (let i = 0; video.videoWidth !== 1920; i++) {
    if (i > 120) throw new Error(`the video came as ${video.videoWidth} x ${video.videoHeight}`);
    await wait(100);
  }

  const rows = [];
  for (const [name, draw] of Object.entries(scenes)) {
    scene = draw;
    await wait(500);
    const runs = versions.map(({ title, screen, prompts }) => {
      const { createScan, PARTS } = use(screen);
      return { title, scan: createScan(PARTS, use(prompts).createMatcher), placed: [], read: [], found: 0, followed: 0 };
    });
    // The versions take turns with the same part of the scene, and with whatever else the computer does.
    for (let round = 0; round < 3; round++) {
      for (const run of runs) {
        n = 60 * round;
        await wait(200);
        for (const end = performance.now() + 2000; performance.now() < end;) {
          await wait(5);
          const frame = new VideoFrame(video), start = performance.now();
          let placed;
          const { marks } = run.scan(frame, { ...job, wheel: false }, () => { placed ??= performance.now() - start; });
          run.read.push(performance.now() - start);
          frame.close();
          if (placed) run.placed.push(placed);
          run.found = Math.max(run.found, marks.length);
          run.followed += marks.some(({ button }) => button === 'Y');
        }
      }
    }
    const at = (list, part) => +(list.sort((a, b) => a - b)[Math.floor(list.length * part)] ?? NaN).toFixed(1);
    for (const { title, placed, read, found, followed } of runs) {
      rows.push({ scene: name, code: title, 'labels ms': at(placed, 0.5), 'labels p95': at(placed, 0.95), 'read ms': at(read, 0.5), 'read p95': at(read, 0.95), buttons: found, 'followed %': Math.round((100 * followed) / read.length) });
    }
  }
  return rows;
}

app.whenReady().then(async () => {
  app.dock?.hide();
  const window = new BrowserWindow({
    show: false, width: 1920, height: 1080, useContentSize: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: mode === 'look' },
  });
  await window.loadURL('about:blank');
  const run = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(${args.map((arg) => JSON.stringify(arg)).join()})`);
  await run(setUp);
  if (mode === 'look') {
    const world = await makeWorld(), [place = 'foot'] = words;
    world.tap({ foot: 'F8', drive: 'F1', fly: 'F2', menu: 'F3' }[place]);
    if (place === 'foot') world.tap('F8');
    fs.mkdirSync(path.join(root, 'dist/look'), { recursive: true });
    for (const file of files) {
      const { marks, hits, ...seen } = await run(look, code('screen.js'), code('prompts.js'), code('keys.svg'), path.resolve(file), world.labels);
      console.log(`\n${file}: ${JSON.stringify(seen)}`);
      console.table(marks.map(({ button, x, y, size, ring, held, said }) => ({ button, x: Math.round(x), y: Math.round(y), size: +size.toFixed(1), ring, held, said })));
      await new Promise((done) => { setTimeout(done, 300); });               // drawn by then
      fs.writeFileSync(path.join(root, 'dist/look', `${path.parse(file).name}-${place}.png`), (await window.webContents.capturePage()).toPNG());
    }
  } else {
    const versions = [...words, undefined].map((commit) => ({ title: commit ?? 'now', screen: code('screen.js', commit), prompts: code('prompts.js', commit) }));
    console.table(await run(bench, versions, files.map((file) => path.resolve(file))));
  }
  app.quit();
}).catch((err) => { console.error(err); app.exit(1); });
