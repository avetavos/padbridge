'use strict';
// What the app reads from a picture of the game, with its own code, in a hidden window.
//   npm run look -- drive a.jpg b.png      what it sees; the pictures with the labels on them go to dist/look
//                                          (foot, drive, fly, menu or map: whose keys are on the labels)
//   npm run look -- foot LT a.jpg b.jpg    the same while LT is held; the pictures follow one another, as in a video
//   npm run look -- ps menu a.png          the same for a picture of a PlayStation, which draws its own buttons
//   npm run look                           the same with a scene drawn here, for when there is no picture of the game
//   npm run bench:read                     how long that takes in a video, in scenes drawn here
//   npm run bench:read -- d07344f a.jpg    the same next to the code of a commit, in your own pictures
//   npm run bench:follow -- d07344f        how far a label is from a button that moves, on what is on the screen
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { makeWorld } = require('../test/world');
const { forComputer } = require('../src/keynames');

const root = path.join(__dirname, '..');
const [mode, ...given] = process.argv.slice(2);
const files = given.filter((name) => fs.existsSync(name)), words = given.filter((name) => !fs.existsSync(name) && name !== 'ps'), ps = given.includes('ps');
/** A file of the app: the one of now, or of a commit. */
const code = (name, commit) => (commit ? execFileSync('git', ['show', `${commit}:src/${name}`], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, 'src', name), 'utf8'));

/** In the window: gives the functions below what they share. */
function setUp() {
  const { readFileSync } = require('node:fs');
  globalThis.use = (text) => new Function('module', 'process', `${text}\nreturn module.exports;`)({ exports: {} }, {});
  globalThis.open = (file) => createImageBitmap(new Blob([readFileSync(file)]));
  globalThis.job = { width: 1920, height: 1080, known: { x: 33, y: 284, w: 300, h: 167 }, prompts: true };
  // A street: shapes of every size and brightness, always the same ones.
  globalThis.street = new OffscreenCanvas(3840, 1080);
  const brush = street.getContext('2d');
  let seed = 1;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * n; };
  for (let i = 0; i < 3000; i++) {
    brush.fillStyle = `hsl(${random(360)} 30% ${random(70)}%)`;
    brush.fillRect(random(3840), random(1080), random(160), random(90));
  }
  globalThis.button = (paint, name, x, y, light = '#f5f5f5') => {
    paint.fillStyle = light;
    paint.beginPath();
    paint.arc(x, y, 13.5, 0, 7);
    paint.fill();
    Object.assign(paint, { fillStyle: '#080808', font: '700 17px Arial', textAlign: 'center' });
    paint.fillText(name, x, y + 6);
  };
  /** One button of each kind: to press, that cannot be used, and to hold, for the part `held`. */
  globalThis.drawn = (paint, held = 0.4) => {
    paint.drawImage(street, 0, 0);
    paint.fillStyle = '#1c1c24';
    paint.fillRect(1500, 860, 420, 220);
    button(paint, 'A', 1866, 917);
    button(paint, 'X', 1866, 968, '#676767');
    for (const [part, color] of [[1, '#737373'], [held, '#fff']]) {
      Object.assign(paint, { strokeStyle: color, lineWidth: 4.5 });
      paint.beginPath();
      paint.arc(1866, 1036, 19, -Math.PI / 2, (2 * part - 0.5) * Math.PI);
      paint.stroke();
    }
    button(paint, 'B', 1866, 1036);
    button(paint, 'Y', 700, 400);
  };
}

/** In the window: reads a picture as if the video stood still, and puts the labels on it. */
async function look(screen, prompts, keys, file, labels, down, ps) {
  const canvas = document.querySelector('canvas') ?? document.body.appendChild(document.createElement('canvas'));
  document.body.style.margin = 0;
  Object.assign(canvas, { width: 1920, height: 1080, videoWidth: 1920, videoHeight: 1080 });
  const paint = canvas.getContext('2d');
  if (file) paint.drawImage(await open(file), 0, 0, 1920, 1080); else drawn(paint);
  const { createScan, PARTS } = use(screen), { createMatcher, createLabels } = use(prompts);
  globalThis.scan ??= createScan(PARTS, createMatcher, ps);
  let seen;
  for (let i = 0; i < 8; i++) seen = scan(canvas, { ...job, wheel: true, down }, () => {});       // each part of the picture twice
  globalThis.label?.(null);
  globalThis.label = createLabels(keys);
  label(labels, canvas, seen.marks, seen.about);
  return seen;
}

/** In the window: what is painted on a canvas, as it comes out of a real video connection. */
async function connect(canvas) {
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
  return video;
}

/** In the window: sends moving scenes through a real video connection, and reads the frames that come out. */
async function bench(versions, files) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }), paint = canvas.getContext('2d');
  const scenes = files.length
    ? Object.fromEntries(await Promise.all(files.map(async (file) => { const picture = await open(file); return [file.split('/').at(-1), () => paint.drawImage(picture, 0, 0, 1920, 1080)]; })))
    : {
      'a street': (n) => { paint.drawImage(street, -960 - 900 * Math.sin(n / 40), 0); ['X', 'A', 'B'].forEach((name, i) => button(paint, name, 1500 + 150 * i, 1036)); },
      '24 buttons': () => { paint.fillStyle = '#6b4a78'; paint.fillRect(0, 0, 1920, 1080); for (let i = 0; i < 24; i++) button(paint, 'ABXA'[i % 4], 990 + 600 * (i % 2), 260 + 68 * (i >> 1)); },
    };
  let scene, n = 0;
  // One button moves through every scene, as fast as something does when the player turns quickly.
  setInterval(() => { n += 1; scene?.(n); button(paint, 'Y', 500 + 400 * Math.sin(n / 25), 400 + 100 * Math.cos(n / 14)); }, 1000 / 30);

  const video = await connect(canvas);
  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

  const rows = [];
  for (const [name, draw] of Object.entries(scenes)) {
    scene = draw;
    await wait(500);
    const runs = versions.map(({ title, screen, prompts }) => {
      const { createScan, PARTS } = use(screen);
      return { title, scan: createScan(PARTS, use(prompts).createMatcher), placed: [], read: [], found: 0, followed: 0 };
    });
    // The versions take turns with the same part of the scene. Every second time in the other order: whatever
    // else the computer does, and how warm it is, should not count for one of them only.
    for (let round = 0; round < 4; round++) {
      for (const run of round % 2 ? [...runs].reverse() : runs) {
        n = 60 * round;
        await wait(200);
        for (const end = performance.now() + 1500; performance.now() < end;) {
          await wait(5);
          const frame = new VideoFrame(video), start = performance.now();
          let placed;
          const { marks } = run.scan(frame, { ...job, wheel: false }, () => { placed ??= performance.now() - start; });
          run.read.push(performance.now() - start);
          frame.close();
          if (placed) run.placed.push(placed);
          // At the start of a turn the moving button is suddenly elsewhere, and still known where it was.
          if (end - performance.now() < 1200) run.found = Math.max(run.found, marks.length);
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

/** In the window: the whole app watches a button go round, at the 60 pictures a second of the stream and 30 of the game. */
async function follow(versions, keys) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }), paint = canvas.getContext('2d');
  const at = (n, speed) => [960 + 400 * Math.sin(n * speed / 400), 450 + 200 * Math.cos(n * speed / 400)];
  let n = 0, speed = 10;
  // The number of the picture is written in it, as 12 dark or light squares.
  setInterval(() => {
    n += 1;
    paint.drawImage(street, 0, 0);
    button(paint, 'Y', ...at(n, speed));
    for (let i = 0; i < 12; i++) { paint.fillStyle = n >> i & 1 ? '#fff' : '#000'; paint.fillRect(i * 32, 0, 32, 32); }
  }, 1000 / 30);
  // Straight from the canvas: a slow computer cannot also encode this many pictures.
  const video = document.body.appendChild(Object.assign(document.createElement('video'), { muted: true, autoplay: true, srcObject: canvas.captureStream(60) }));
  document.body.style.margin = 0;
  video.style.cssText = 'position:fixed;inset:0;width:1920px;height:1080px';
  const small = new OffscreenCanvas(12, 1).getContext('2d', { willReadFrequently: true });
  let shown = 0;
  const count = () => {
    small.drawImage(video, 0, 0, 384, 32, 0, 0, 12, 1);
    const { data } = small.getImageData(0, 0, 12, 1);
    shown = 0;
    for (let i = 0; i < 12; i++) if (data[4 * i] > 127) shown |= 1 << i;
    video.requestVideoFrameCallback(count);
  };
  video.requestVideoFrameCallback(count);
  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const pad = { watching: () => 0, looksFor: () => ({}), choosing: () => false, pressing: () => [], saw: () => {} };
  const rows = [];
  for (const { title, screen, prompts } of versions) {
    let on = true;
    globalThis.padPrompts = use(prompts);
    const show = use(screen).watchScreen({ ...pad, watching: () => (on ? 0 : null) }, () => (on ? video : null), keys);
    show('auto', { Y: 'F' });
    for (speed of [4, 10, 25]) {
      n = 0;
      await wait(speed === 4 ? 5000 : 1500);
      const off = [];
      let none = 0, most = 0;
      for (const end = performance.now() + 4000; performance.now() < end;) {
        await wait(2);
        const all = [...document.querySelectorAll('kbd')], [x, y] = at(shown, speed);
        if (!all.length) { none += 1; continue; }
        most = Math.max(most, all.length);
        off.push(Math.min(...all.map((label) => {
          const [left, top] = label.style.translate.split(' ').map(parseFloat);
          return Math.hypot(left + label.offsetWidth / 2 - x, top + label.offsetHeight / 2 - y);
        })));
      }
      off.sort((a, b) => a - b);
      rows.push({ code: title, 'px per picture': speed, 'mean off px': +(off.reduce((sum, v) => sum + v, 0) / off.length).toFixed(1), 'p95 off px': +off[Math.floor(off.length * 0.95)]?.toFixed(1), 'on it %': Math.round((100 * off.filter((v) => v < 6).length) / (off.length + none)), labels: most, 'no label %': Math.round((100 * none) / (off.length + none)) });
    }
    show('off');
    on = false;
    await wait(700);
  }
  return rows;
}

if (process.platform === 'win32') app.commandLine.appendSwitch('force_high_performance_gpu');           // as the app does
app.whenReady().then(async () => {
  app.dock?.hide();
  const window = new BrowserWindow({
    show: mode === 'follow', width: 1920, height: 1080, useContentSize: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: mode === 'look' },
  });
  await window.loadURL('about:blank');
  const run = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(${args.map((arg) => JSON.stringify(arg)).join()})`);
  await run(setUp);
  if (mode !== 'look') await window.webContents.executeJavaScript(`globalThis.connect = ${connect}; 0`);
  if (mode === 'look') {
    const world = await makeWorld({}, { ps }), [place = 'foot', ...down] = words;
    if (place === 'map') world.api.saw({ ui: 'map' });
    else world.tap({ foot: 'F8', drive: 'F1', fly: 'F2', menu: 'F3' }[place]);
    if (place === 'foot') world.tap('F8');
    fs.mkdirSync(path.join(root, 'dist/look'), { recursive: true });
    for (const file of files.length ? files : [null]) {
      const { marks, hits, ...seen } = await run(look, code('screen.js'), code('prompts.js'), forComputer(process.platform, code('keys.svg')).file, file && path.resolve(file), world.labels, down, ps);
      console.log(`\n${file ?? 'drawn here'}: ${JSON.stringify(seen)}`);
      console.table(marks.map(({ button, x, y, size, dim, down: low, ring, held, said }) => ({ button, x: Math.round(x), y: Math.round(y), size: +size.toFixed(1), dim, down: low, ring, held, said })));
      await new Promise((done) => { setTimeout(done, 300); });               // drawn by then
      fs.writeFileSync(path.join(root, 'dist/look', `${path.parse(file ?? 'drawn').name}-${place}.png`), (await window.webContents.capturePage()).toPNG());
    }
  } else {
    const versions = [...words, undefined].map((commit) => ({ title: commit ?? 'now', screen: code('screen.js', commit), prompts: code('prompts.js', commit) }));
    console.table(await (mode === 'follow' ? run(follow, versions, code('keys.svg')) : run(bench, versions, files.map((file) => path.resolve(file)))));
  }
  app.quit();
}).catch((err) => { console.error(err); app.exit(1); });
