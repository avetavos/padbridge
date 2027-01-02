'use strict';
// Tries PadBridge in the real game by script: a copy of the app that takes steps from this command.
//   npm run live                                                     starts the copy; pick the console in it
//   npm run live -- '["need","เมนู"],["key","KeyS"],["win","a"],["trace"]'       steps, see `steps` below, or a file with them
// What it saves in dist/live shows the player's game and account, so it stays on this computer.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const home = path.join(__dirname, '../dist/live');

/** Goes after main.js: hands the steps to the game window, and saves what comes back. */
function inMain(home) {
  const save = (name, data) => { if (/^[\w.-]+$/.test(name)) fs.writeFileSync(path.join(home, name), data); };
  let last;
  setInterval(() => {
    let job;
    try { job = JSON.parse(fs.readFileSync(path.join(home, 'steps.json'), 'utf8')); } catch { return; }
    if (job.id === last) return;
    last = job.id;
    if (playWindow) playWindow.webContents.send('live:run', job);
    else save(`${job.id}.json`, '["the game window is not open"]');
  }, 100);
  ipcMain.on('live:save', (_e, name, data) => save(name, Buffer.from(data)));
  ipcMain.handle('live:window', async (_e, name) => save(name, (await playWindow.webContents.capturePage()).toJPEG(88)));
  ipcMain.handle('live:key', (_e, keyCode) => {                  // a real one: only that may take the mouse
    playWindow.focus();
    for (const type of ['keyDown', 'keyUp']) playWindow.webContents.sendInputEvent({ type, keyCode });
  });
}

/** Goes before preload.js: listens to what is read from the picture and what is done with it. */
function before() {
  if (!globalThis.watchScreen) return;
  const live = globalThis.live = { history: [], marks: [], times: [] };
  live.note = (kind, value) => { live.history.push([performance.now(), kind, value]); if (live.history.length > 9000) live.history.splice(0, 3000); };
  live.timed = (read) => async (...args) => {
    const start = performance.now();
    try { return await read(...args); } finally { live.times.push(performance.now() - start); }
  };
  window.addEventListener('wheel', ({ deltaY, wheelDeltaY }) => live.note('wheel', `${deltaY} ${wheelDeltaY}`), { capture: true, passive: true });
  const { padPrompts, watchScreen } = globalThis, { createLabels } = padPrompts;
  padPrompts.createLabels = (file) => {
    const label = createLabels(file);
    const heard = (labels, video, hits, about) => {
      if (hits) live.marks.push([Math.round(performance.now()), hits.map(({ button, x, y, size, dim, down, ring, held, said }) => ({ button, x, y, size, dim, down, ring, held, said }))]);
      if (live.marks.length > 40000) live.marks.splice(0, 10000);
      label(labels, video, hits, about);
    };
    return Object.assign(heard, label, { press: (names) => { live.note('keys', names.join(' ') || '-'); label.press(names); } });
  };
  let last = '';
  globalThis.watchScreen = (pad, ...rest) => watchScreen({ ...pad, saw(seen) {
    const now = [seen.ui, ...['map', 'clock', 'card', 'air', 'bars', 'blank'].filter((name) => seen[name]), seen.slot !== undefined && `slot ${seen.slot}`, ...seen.hits.map(({ button }) => button)].filter(Boolean).join(' ') || '-';
    if (now !== last) live.note('sees', last = now);
    pad.saw(seen);
  } }, ...rest);
}

/** Goes after preload.js: the steps. */
function after() {
  const { live } = globalThis;
  if (!live) return;
  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const playing = () => [...document.querySelectorAll('video')].find((v) => v.videoWidth);
  const save = async (name, canvas) => ipcRenderer.send('live:save', name, new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()));
  /** The set of keys in use, as the line at the top edge of the window tells. */
  const keys = () => [...document.querySelectorAll('body > div, :fullscreen > div')].find(({ style }) => style.top === '8px' && style.left === '50%')?.textContent.split('   ')[0] ?? '';
  const down = new Set();
  let said = [], working = [];
  const fire = (Kind, type, more) => {
    if (!document.pointerLockElement) throw new Error('the mouse is not captured: use the step f8, or press F8');
    live.note('does', `${type} ${more.code ?? more.button ?? more.deltaY}`);
    window.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, ...more }));
  };

  const steps = {
    wait,
    /** Takes the mouse for the game, or gives it back. The owner of the computer cannot use it meanwhile. */
    async f8() { await ipcRenderer.invoke('live:key', 'F8'); await wait(300); said.push(document.pointerLockElement ? 'the mouse is captured' : 'the mouse is free'); },
    /** Clicks what the Xbox page has at a part of the window, 0 to 1: to pick the console. */
    at(x, y) { const found = document.elementFromPoint(innerWidth * x, innerHeight * y)?.closest('button, a, [role=button]'); said.push(found ? 'clicked' : 'nothing to click there'); found?.click(); },
    /** Stops here unless this set of keys is in use within `ms`: "เดินเท้า", "เมนู", ... */
    async need(name, ms = 1500) {
      for (const end = performance.now() + ms; keys() !== name;) { if (performance.now() > end) throw new Error(`wanted ${name}, but it is ${keys()}`); await wait(30); }
    },
    /** Keys go by KeyboardEvent.code. What is still down at the end is let go. */
    async key(code, ms = 80) { steps.down(code); await wait(ms); steps.up(code); },
    /** Escape: the app takes it from the system, not from the page. */
    esc() { live.note('does', 'Escape'); ipcRenderer.emit('escape:pressed'); },
    down(code) { fire(KeyboardEvent, 'keydown', { code, key: code }); down.add(code); },
    up(code) { down.delete(code); fire(KeyboardEvent, 'keyup', { code, key: code }); },
    /** Buttons of the mouse: 0 left, 1 middle, 2 right. */
    async click(button, ms = 80) { steps.press(button); await wait(ms); steps.release(button); },
    press(button) { fire(MouseEvent, 'mousedown', { button }); down.add(button); },
    release(button) { down.delete(button); fire(MouseEvent, 'mouseup', { button }); },
    wheel: (deltaY, wheelDeltaY = 0) => fire(WheelEvent, 'wheel', { deltaY, wheelDeltaY }),
    /** Moves the mouse by so many counts: at 1600 DPI, 630 are a centimetre. */
    async move(x, y, ms) {
      live.note('does', `move ${x} ${y}`);
      const start = performance.now();
      for (let part = 0, atX = 0, atY = 0; part < 1;) {
        await wait(8);
        part = Math.min(1, (performance.now() - start) / ms);
        const movementX = Math.round(x * part) - atX, movementY = Math.round(y * part) - atY;
        atX += movementX;
        atY += movementY;
        if (movementX || movementY) window.dispatchEvent(new PointerEvent('pointerrawupdate', { movementX, movementY, bubbles: true }));
      }
    },
    /**
     * A picture of the video, for `npm run look`; of the window with the labels; and `n` of the video on one
     * sheet, while the next steps go on. With `left` and `top` only the 480 x 270 there, in full size.
     */
    async shot(name) { const video = playing(), canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight); canvas.getContext('2d').drawImage(video, 0, 0); await save(`${name}.jpg`, canvas); },
    win: (name) => ipcRenderer.invoke('live:window', `${name}.jpg`),
    sheet(name, n, every, left, top) {
      working.push((async () => {
        const sheet = new OffscreenCanvas(1920, 270 * Math.ceil(n / 4)), paint = sheet.getContext('2d'), start = performance.now();
        paint.font = 'bold 20px sans-serif';
        for (let i = 0; i < n; i++) {
          await wait(start + i * every - performance.now());
          const x = 480 * (i % 4), y = 270 * (i >> 2);
          paint.fillStyle = '#ff0';
          paint.drawImage(playing(), ...(left === undefined ? [] : [left, top, 480, 270]), x, y, 480, 270);
          paint.fillText(((performance.now() - start) / 1000).toFixed(2), x + 6, y + 20);
        }
        await save(`${name}.jpg`, sheet);
      })());
    },
    /** What was seen, done and pressed on the pad in the last `ms`, with the time in seconds. */
    trace(ms = 60000) { const list = live.history.filter(([at]) => at > performance.now() - ms); said.push(...list.map(([at, kind, value]) => `${((at - list[0][0]) / 1000).toFixed(2)} ${kind} ${value}`)); },
    /** How long it took to read the pictures since the last time. */
    times() { const list = live.times.splice(0).sort((a, b) => a - b), at = (part) => list[Math.floor(list.length * part)]?.toFixed(1); said.push(`${list.length} pictures read, median ${at(0.5)} ms, p95 ${at(0.95)} ms`); },
    /** Where the labels were since the last time, one line for each picture: [ms, buttons]. */
    marks: (name) => ipcRenderer.send('live:save', `${name}.json`, new TextEncoder().encode(live.marks.splice(0).map((line) => JSON.stringify(line)).join('\n'))),
  };

  // What the Xbox page reads from the pad, whenever that changes.
  const pad = contextBridge.executeInMainWorld({ func: () => () => {
    const pad = [...navigator.getGamepads()].find(Boolean);
    const names = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];
    return pad ? [...names.filter((_, i) => pad.buttons[i].pressed), ...['LX', 'LY', 'RX', 'RY'].filter((_, i) => Math.abs(pad.axes[i]) > 0.02)].join(' ') || '-' : '';
  } });
  let last = '', used = '';
  setInterval(() => {
    const now = pad();
    if (now !== last) live.note('pad', last = now);
    if (keys() !== used) live.note('set', used = keys());
  }, 8);

  ipcRenderer.on('live:run', async (_e, { id, steps: list }) => {
    said = [];
    try { for (const [name, ...args] of list) await steps[name](...args); }
    catch (err) { said.push(`stopped: ${err.message}`); }
    for (const held of down) { try { typeof held === 'number' ? steps.release(held) : steps.up(held); } catch { /* the app let go of everything */ } }
    down.clear();
    await Promise.all(working.splice(0));
    ipcRenderer.send('live:save', `${id}.json`, new TextEncoder().encode(JSON.stringify(said)));
  });
}

/** The copy: the app as it is, with the three above around it. */
function build(copy) {
  fs.rmSync(copy, { recursive: true, force: true });
  fs.cpSync(path.join(__dirname, '../src'), path.join(copy, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../package.json'), path.join(copy, 'package.json'));
  const edit = (name, change) => { const file = path.join(copy, 'src', name); fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8'))); };
  edit('main.js', (text) => `${text}\n(${inMain})(${JSON.stringify(path.dirname(copy))});\n`);
  edit('preload.js', (text) => `'use strict';\n(${before})();\n${text}\n(${after})();\n`);
  edit('screen.js', (text) => {
    const read = 'read = createReader(createMatcher, ps)';
    if (text.split(read).length !== 2) throw new Error(`screen.js has no single ${read} any more: bring scripts/live.js up to date`);
    return text.replace(read, 'read = globalThis.live.timed(createReader(createMatcher, ps))');
  });
}

async function send(given) {
  const list = fs.existsSync(given) ? fs.readFileSync(given, 'utf8') : given;
  const id = `steps-${Date.now()}`, answer = path.join(home, `${id}.json`);
  fs.writeFileSync(path.join(home, 'steps.json'), JSON.stringify({ id, steps: JSON.parse(`[${list}]`) }));
  for (const end = Date.now() + 120000; !fs.existsSync(answer);) {
    if (Date.now() > end) throw new Error('no answer in 2 minutes: is the copy running?');
    await new Promise((done) => { setTimeout(done, 100); });
  }
  await new Promise((done) => { setTimeout(done, 50); });          // written completely
  console.log(JSON.parse(fs.readFileSync(answer, 'utf8')).join('\n') || 'done');
  fs.rmSync(answer);
}

if (require.main === module) {
  if (process.argv[2]) send(process.argv[2]).catch((err) => { console.error(err.message); process.exitCode = 1; });
  else {
    build(path.join(home, 'app'));
    fs.rmSync(path.join(home, 'steps.json'), { force: true });
    spawnSync(process.execPath, [path.join(__dirname, 'start.js'), path.join(home, 'app'), '--play'], { stdio: 'inherit' });
  }
}

module.exports = { build };
