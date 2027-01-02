'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const handle = Buffer.from('the window');
process.env.PADBRIDGE_SUBS_RELAY = 'none';      // or each test asks the real server for its list

/** Starts main.js with an Electron that is only pretended, and opens the window of the game in front. */
async function start(t, { platform, keys, play = 'xbox' }) {
  const windows = [], shortcuts = new Set(), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-main-'));
  fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify({ platform: play }));
  class BrowserWindow extends EventEmitter {
    static getAllWindows = () => windows;
    focused = true;
    full = false;
    constructor() {
      super();
      windows.push(this);
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, session: { webRequest: { onErrorOccurred() {} } }, getURL: () => 'https://www.xbox.com/remoteplay',
        setWindowOpenHandler() {}, setWebRTCIPHandlingPolicy: () => { this.ps = true; }, send() {},
      });
    }
    loadURL() {}
    loadFile() {}
    isFocused() { return this.focused; }
    isFullScreen() { return this.full; }
    setFullScreen(full) { this.full = full; this.emit(full ? 'enter-full-screen' : 'leave-full-screen'); }
    getNativeWindowHandle() { return handle; }
  }
  const ready = Promise.resolve(), ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const app = Object.assign(new EventEmitter(), {
    userAgentFallback: '', commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => ready,
    getPath: () => folder, getVersion: () => '0.0.0',
  });
  const electron = {
    app, BrowserWindow, ipcMain, dialog: {}, net: {}, shell: {},
    Menu: { setApplicationMenu() {}, buildFromTemplate() {} },
    globalShortcut: { isRegistered: (keys) => shortcuts.has(keys), register: (keys) => shortcuts.add(keys), unregister: (keys) => shortcuts.delete(keys), unregisterAll: () => shortcuts.clear() },
    session: { defaultSession: { setPermissionRequestHandler() {} }, fromPartition: () => ({ registerPreloadScript() {}, setPermissionRequestHandler() {} }) },
  };
  const load = Module._load, system = Object.getOwnPropertyDescriptor(process, 'platform'), main = require.resolve('../src/main.js');
  Module._load = (name, ...rest) => {
    if (name === 'electron') return electron;
    if (!name.endsWith('.node')) return load(name, ...rest);
    if (keys && name.includes(`keys-${platform}`)) return keys;
    throw new Error('not built');
  };
  Object.defineProperty(process, 'platform', { ...system, value: platform });
  process.argv.push('--play');
  t.after(() => {
    Module._load = load;
    Object.defineProperty(process, 'platform', system);
    process.argv.pop();
    delete require.cache[main];
    return fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5 });      // the last line of the log may still be on its way, and needs this thread to get there
  });
  require(main);
  await ready;
  const game = windows.at(-1), { webContents } = game;
  return {
    app, game, shortcuts,
    /** What the page says when it took the mouse and the keys, or gave them back. */
    captured(on) { ipcMain.emit('input:captured', { sender: webContents, senderFrame: webContents.mainFrame }, on); },
  };
}

for (const play of ['xbox', 'ps']) test(`${play}: the system does without the keys only while the game fills the screen in front and has them`, async (t) => {
  let taken = null;
  const { app, game, captured } = await start(t, { platform: 'win32', play, keys: { take(window) { taken = window; return !!window; } } });
  const ways = {
    'the key that stops': [() => captured(false), () => captured(true)],
    'another window in front': [() => { game.focused = false; game.emit('blur'); }, () => { game.focused = true; game.emit('focus'); }],
    'out of the full screen': [() => game.setFullScreen(false), () => game.setFullScreen(true)],
    'a page that answers no more': [() => game.emit('unresponsive'), () => game.emit('responsive')],
    'a page that hung and was loaded again': [() => game.emit('unresponsive'), () => { game.webContents.emit('did-navigate', {}, '', 200); captured(true); }],
    'the page crashes': [() => game.webContents.emit('render-process-gone', {}, { reason: 'crashed' }), () => captured(true)],
    'the page goes elsewhere': [() => game.webContents.emit('did-navigate', {}, '', 200), () => captured(true)],
  };
  assert.equal(!!game.ps, play === 'ps', 'the window is that of this console');
  captured(true);
  assert.equal(taken, null, 'in a window the keys are those of the system too');
  game.setFullScreen(true);
  assert.equal(taken, handle);
  for (const [name, [leave, back]] of Object.entries(ways)) {
    leave();
    assert.equal(taken, null, name);
    back();
    assert.equal(taken, handle, `back after: ${name}`);
  }
  app.emit('will-quit');
  assert.equal(taken, null, 'the app ends');
});

test('without the module of the system the app plays on, and Escape is asked of the system as before', async (t) => {
  const { game, shortcuts, captured } = await start(t, { platform: 'linux' });
  captured(true);
  game.setFullScreen(true);
  assert.deepEqual([...shortcuts], ['Escape', 'Shift+Escape']);
});
