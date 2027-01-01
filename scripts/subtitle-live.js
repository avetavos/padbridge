'use strict';

// Plays a recording of the game in a window nobody sees, and runs the app's subtitle code over it just as it
// runs over the stream: same reader, same translator, same drawing. Prints for each line how long its Thai
// took, and keeps pictures of the window to look at. Recordings and pictures show the game: keep them in dist/.
//
//   electron scripts/subtitle-live.js <recording.mp4> [seconds] [folder for pictures]
//
// The translator is the one PADBRIDGE_SUBS_RELAY names; without it every line goes to Google. (The app itself
// asks the central server when the variable is not set.) PADBRIDGE_SUBS_LIST names a list of subtitle-list.js to use.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { start } = require('../src/subtitles');

const [clip, seconds = '90', shots] = process.argv.slice(2);
const middle = (list) => Math.round([...list].sort((a, b) => a - b)[list.length >> 1] ?? 0);
const most = (list) => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length * 0.9)] ?? 0);

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.whenReady().then(async () => {
  if (!clip) { console.log('which recording?'); app.exit(1); return; }
  const folder = fs.mkdtempSync(path.join(app.getPath('temp'), 'padbridge-subs-'));     // lines translated in this run only
  if (process.env.PADBRIDGE_SUBS_LIST) fs.copyFileSync(process.env.PADBRIDGE_SUBS_LIST, path.join(folder, 'subtitles-all.gz'));
  const page = path.join(folder, 'page.html');
  fs.writeFileSync(page, `<body style="margin:0;background:#000;overflow:hidden"><video src="${pathToFileURL(path.resolve(clip)).href}" muted autoplay style="width:100vw;height:100vh;object-fit:contain"></video>`);
  const win = new BrowserWindow({
    show: false, width: 1920, height: 1080, useContentSize: true, frame: false,
    webPreferences: { offscreen: true, preload: path.join(__dirname, '..', 'src', 'subtitles-page.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.webContents.setFrameRate(30);
  const lines = [], reads = [], busy = {};
  // Looks over the shoulder of the app's own answers, to time the reader.
  const watched = {
    on: (channel, fn) => ipcMain.on(channel, fn),
    handle: (channel, fn) => ipcMain.handle(channel, async (...args) => {
      const from = performance.now(), answer = await fn(...args);
      if (channel === 'subs:read' && answer?.ms) reads.push([answer.ms, performance.now() - from]);
      return answer;
    }),
  };
  ipcMain.on('profile:get', (e) => { e.returnValue = { mouse: { thaiSubs: true } }; });
  const vision = process.platform === 'darwin' ? require('../src/native/ocr.node') : null;      // built by npm run build:mouse
  start({ ipcMain: watched, from: (e) => e.sender === win.webContents, on: () => true, folder, relay: process.env.PADBRIDGE_SUBS_RELAY, log: (kind, text) => console.log(kind, text), vision });
  ipcMain.on('subs:shown', (_e, line) => {
    lines.push(line);
    console.log(`${(line.life / 1000).toFixed(1)} s on screen\tsure after ${Math.round(line.sure)} ms, Thai after ${line.thai ? `${Math.round(line.ms)} ms${line.swap ? `, the model's after ${Math.round(line.swap)}` : ''}` : '-'}\t${line.from}\t${line.text}\t${line.thai ?? ''}\tthere ${Math.round(line.there)} ms, ${line.letters} letters`);
  });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.log('page', e.message); });
  await win.loadFile(page);

  let shot = 0;
  const camera = shots && setInterval(async () => {
    const picture = await win.webContents.capturePage();
    fs.writeFile(path.join(shots, `${String(++shot).padStart(3, '0')}.jpg`), picture.toJPEG(85), () => {});
  }, 1500);
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const meter = setInterval(() => {
    for (const { type, cpu } of app.getAppMetrics()) (busy[type] ||= []).push(cpu.percentCPUUsage);
  }, 5000);

  setTimeout(async () => {
    clearInterval(camera);
    clearInterval(meter);
    const played = await win.webContents.executeJavaScript('document.querySelector("video").currentTime').catch(() => 0);
    await new Promise((done) => setTimeout(done, 3200));                               // the last lines are told when they are over
    const thai = lines.filter((line) => line.thai);
    const by = (from) => thai.filter((line) => line.from === from);
    console.log(`\nplayed ${played.toFixed(0)} s of the recording | lines ${lines.length}, with Thai ${thai.length} (${['memory', 'near', 'relay', 'google'].map((from) => `${from} ${by(from).length}`).join(', ')})`);
    console.log(`read for certain after ${middle(lines.map((line) => line.sure))} ms in the middle, 9 in 10 within ${most(lines.map((line) => line.sure))} ms`);
    const swapped = thai.filter((line) => line.swap);
    if (swapped.length) console.log(`the model's Thai took the place of Google's while the line was there: ${swapped.length} lines, after ${middle(swapped.map((line) => line.swap))} ms in the middle`);
    for (const from of ['memory', 'near', 'relay', 'google']) if (by(from).length) console.log(`${from}: Thai after ${middle(by(from).map((line) => line.ms))} ms in the middle, 9 in 10 within ${most(by(from).map((line) => line.ms))} ms`);
    console.log(`Thai over the line for 3/4 of its time or more: ${thai.filter((line) => line.ms <= line.life / 4).length} | for half or more: ${thai.filter((line) => line.ms <= line.life / 2).length} | while it was there: ${thai.filter((line) => line.ms < line.life).length} | only after it went: ${thai.filter((line) => line.ms >= line.life).length} | never: ${lines.length - thai.length}`);
    // What the reader is asked to do.
    const rest = (line) => line.there, fast = (line) => line.letters / Math.max(line.there, 1) * 1000;
    console.log(`the Thai on the screen: ${middle(thai.map(rest))} ms in the middle, the shortest tenth ${Math.round([...thai.map(rest)].sort((a, b) => a - b)[Math.floor(thai.length / 10)] ?? 0)} | letters a second asked of the reader: ${middle(thai.map(fast))} in the middle, 9 in 10 under ${most(thai.map(fast))} | lines that ask for more than 15: ${thai.filter((line) => fast(line) > 15).length}, more than 20: ${thai.filter((line) => fast(line) > 20).length}`);
    console.log(`reads ${reads.length} (${(reads.length / +seconds).toFixed(1)} a second) | the reader alone ${middle(reads.map(([ms]) => ms))} ms, with the way there and back ${middle(reads.map(([, all]) => all))} ms`);
    console.log(`busy, % of one core: ${Object.entries(busy).map(([type, list]) => `${type} ${Math.round(list.reduce((a, b) => a + b, 0) / list.length)}`).join(', ')}`);
    app.exit(0);
  }, +seconds * 1000);
});
