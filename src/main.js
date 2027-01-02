'use strict';
const { app, BrowserWindow, Menu, WebContentsView, dialog, globalShortcut, ipcMain, net, session, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BUTTONS, APP_ACTIONS, COMMANDS, commandsFor, LIMITS, PICTURES, PICTURE_PRESETS, RESERVED, MAX_PER_ACTION, PS_MODELS, sanitize, changes } = require('./config');

const { forComputer, ...KEY_NAMES } = require('./keynames');
const { layout, createRecognizer } = require('./recognition');
const { createPresence } = require('./presence');
const { findUpdate } = require('./update');
const { createBridge, findBridge, places } = require('./ps');
const { installBridge, BRIDGE } = require('./ps-install');
const { sendFeedback } = require('./feedback');
// Thai subtitles read the game's lines with the text reader of Windows, or with the helper of macOS that reads the HUD.
let subtitles = ['win32', 'darwin'].includes(process.platform) ? require('./subtitles') : null;
// PadBridge's own server (server/subtitles.mjs). The variable names another one, to try things out.
const SERVER = process.env.PADBRIDGE_SUBS_RELAY || require('./subtitles').SERVER;
const readPresence = createPresence(process.env);
delete process.env.PADBRIDGE_HA_TOKEN;
const collectClips = !app.isPackaged && process.argv.includes('--collect-clips');
const cloudMode = !app.isPackaged && !collectClips && process.argv.includes('--cloud');
const videoMode = collectClips || (cloudMode && process.argv.includes('--video'));
const skipLocalOCR = videoMode || process.argv.includes('--no-local-ocr');
let shadow;
let recognize, presenceTimer, presenceInFlight = false, nextPresenceAt = 0;

const PLAY_URL = 'https://www.xbox.com/remoteplay';
const PLAY_PARTITION = 'persist:xbox';
// The play window of a PlayStation is a page of ours: chiaki-ng talks to the console, see src/ps.js.
const PS_FILE = path.join(__dirname, 'playstation', 'index.html');
const PS_URL = pathToFileURL(PS_FILE).href;
const PS_PARTITION = 'playstation';   // in memory: that page keeps nothing
// Sony's own page, where the player signs in to PlayStation Network. Kept, so the next time needs no password.
const PSN_PARTITION = 'persist:psn';
const SETTINGS_FILE = path.join(__dirname, 'settings', 'index.html');
const SETTINGS_URL = pathToFileURL(SETTINGS_FILE).href;
const DRAWING = fs.readFileSync(path.join(__dirname, 'controller.svg'), 'utf8');
const OVER_GAME = forComputer(process.platform, fs.readFileSync(path.join(__dirname, 'keys.svg'), 'utf8'));
const PRELOAD = path.join(__dirname, 'preload.js');
// Hosts that may load inside the play window; anything else opens in the normal browser.
const ALLOWED_HOSTS = ['xbox.com', 'live.com', 'microsoft.com', 'microsoftonline.com', 'xboxlive.com'];

let settingsWindow = null;
let playWindow = null;
let playUrl = PLAY_URL;           // the page of the console the play window was opened for
let bridge;
let config = sanitize();

// ── Config file ──
const configPath = () => path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  try { return sanitize(JSON.parse(fs.readFileSync(configPath(), 'utf8'))); }
  catch (err) {
    if (err.code !== 'ENOENT') console.warn('Ignoring unreadable config:', err.message);
    return sanitize();
  }
}
const activeProfile = () => config.profiles[config.active];
function setConfig(input) {
  const next = sanitize(input);
  // Write then rename, so a crash can't leave a half-written file.
  const tmp = `${configPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(changes(next), null, 2));
  fs.renameSync(tmp, configPath());
  config = next;
  for (const win of [settingsWindow, playWindow]) win?.webContents.send('profile:changed', activeProfile());
  return config;
}

// ── Problem log for the Xbox page ──
const logPath = () => path.join(app.getPath('userData'), 'remote-play.log');
const MAX_LOG = 500 * 1024;
let logSize = 0;

/** Addresses and messages can carry sign-in tokens, so drop queries and anything token-like. */
const redact = (text) => String(text)
  .replace(/[?#][^\s"')]*/g, '')
  .replace(/[A-Za-z0-9_\-.+/=]{60,}/g, '[…]')
  .slice(0, 600);
function log(kind, text) {
  if (logSize > MAX_LOG) return;
  const line = `${new Date().toISOString()} ${kind} ${redact(text)}\n`;
  logSize += line.length;
  fs.appendFile(logPath(), line, () => {});
}
function watchForProblems(webContents) {
  webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log(e.level, e.message);
  });
  webContents.on('did-navigate', (_e, url, status) => log('page', `${status} ${url}`));
  webContents.on('did-fail-load', (_e, code, description, url) => log('load-failed', `${code} ${description} ${url}`));
  webContents.on('render-process-gone', (_e, { reason }) => log('crashed', reason));
  webContents.session.webRequest.onErrorOccurred((d) => {
    if (d.error !== 'net::ERR_ABORTED') log('request-failed', `${d.error} ${d.url}`);
  });
}

// ── Capture-scoped changes in the desktop process ──
// Chromium releases the mouse on Escape before the page or 'before-input-event' can see it,
// so take the key from the system instead, only while the game window is focused and captured.
let nativeMouse;
let nativeKeys;
let captured = false;
let hangs = false;       // the page of the game
let keysTaken = false;
function watchingGame() {
  if (!captured || !playWindow?.isFocused()) return false;
  const url = playWindow.webContents.getURL();
  return playUrl === PS_URL ? url === PS_URL : /^https:\/\/(?:[a-z0-9-]+\.)*xbox\.com\//i.test(url);
}
// Only ask an explicitly configured provider while playing. Coarse location
// is diagnostic, never an input to the movement state machine.
async function pollPresence() {
  if (!readPresence || !watchingGame() || presenceInFlight) return;
  const target = playWindow;
  if (Date.now() >= nextPresenceAt) {
    nextPresenceAt = Date.now() + 30000;
    presenceInFlight = true;
    const region = await readPresence().catch(() => null);
    presenceInFlight = false;
    if (target === playWindow && watchingGame()) target.webContents.send('game:presence', region);
  }
  if (watchingGame()) presenceTimer = setTimeout(pollPresence, Math.max(1000, nextPresenceAt - Date.now()));
}
function updateInput() {
  clearTimeout(presenceTimer);
  if (shadow && !watchingGame()) shadow.cancel();
  if (readPresence) pollPresence();
  const playing = captured && !!playWindow?.isFocused();
  const uncoalesced = playing && activeProfile().mouse.uncoalesced;
  const applied = nativeMouse?.setUncoalesced(uncoalesced);
  if (uncoalesced) log('mouse', applied ? 'AppKit uncoalesced' : 'AppKit unavailable');
  // With Shift as well: a key held down makes it another shortcut, and the player may be running.
  for (const keys of ['Escape', 'Shift+Escape']) {
    if (playing === globalShortcut.isRegistered(keys)) continue;
    if (!playing) globalShortcut.unregister(keys);
    else if (!globalShortcut.register(keys, () => playWindow?.webContents.send('escape:pressed'))) log('escape', `${keys} is taken by another program`);
  }
  takeKeys(playing && !hangs && playWindow.isFullScreen());
}
/**
 * In full screen the keys are for the game alone: Caps Lock turns nothing on, and no key opens the Start menu or
 * another window. F1 to F12 stay as they are. The player gets the keys back with F8 or by leaving the full screen.
 */
function takeKeys(on) {
  const taken = !!nativeKeys?.take(on ? playWindow.getNativeWindowHandle() : null);
  if (on && !taken && nativeKeys) log('keys', 'the system did not give them');
  if (taken === keysTaken) return;
  keysTaken = taken;
  log('keys', taken ? 'for the game alone' : 'for the system again');
}
/** Chromium gave the mouse back on Escape. It refuses to take it again for 1.25 s, and without a click or key. */
function recapture() {
  setTimeout(() => {
    if (!captured || !playWindow?.isFocused()) return;
    playWindow.webContents.executeJavaScript('document.pointerLockElement || (document.fullscreenElement || document.body).requestPointerLock({ unadjustedMovement: true })', true)
      .catch((err) => log('escape', `mouse not taken again: ${err.message}`));
  }, 1300);
}
function setCaptured(on) { captured = on; hangs = false; updateInput(); }

// ── Windows ──
const isAllowed = (url) => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && ALLOWED_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch { return false; }
};
const openOutside = (url) => { if (/^https?:/.test(url)) shell.openExternal(url); };

const webPreferences = (extra) => ({
  preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, ...extra,
});

function openSettings() {
  if (settingsWindow) { settingsWindow.show(); settingsWindow.focus(); return; }
  settingsWindow = new BrowserWindow({
    width: 1180, height: 800, minWidth: 940, minHeight: 620,
    title: 'PadBridge', backgroundColor: '#101312',
    webPreferences: webPreferences(),
  });
  settingsWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.loadFile(SETTINGS_FILE);
}

function openPlay() {
  if (playWindow) { playWindow.show(); playWindow.focus(); return; }
  const ps = config.platform === 'ps';
  playUrl = ps ? PS_URL : PLAY_URL;
  playWindow = new BrowserWindow({
    width: 1280, height: 760, title: ps ? 'PlayStation Remote Play' : 'Remote Play', backgroundColor: ps ? '#121314' : '#000000',   // the page of consoles is dark, but not black
    // The sound of the PlayStation starts with the picture, before the player has clicked.
    webPreferences: webPreferences(ps ? { partition: PS_PARTITION, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
      : { partition: PLAY_PARTITION, backgroundThrottling: false }),
  });
  const { webContents } = playWindow;
  // Windows lets no socket that is tied to a network card reach 127.0.0.1, where the picture of the PlayStation is.
  if (ps) webContents.setWebRTCIPHandlingPolicy('default_public_interface_only');
  watchForProblems(webContents);
  webContents.on('will-navigate', (e) => {
    if (ps ? e.url !== PS_URL : !isAllowed(e.url)) { e.preventDefault(); openOutside(e.url); }
  });
  webContents.setWindowOpenHandler(({ url }) => {
    if (!ps && isAllowed(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, webPreferences: webPreferences({ partition: PLAY_PARTITION }) } };
    }
    openOutside(url);
    return { action: 'deny' };
  });
  webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat) {
      e.preventDefault();
      playWindow.setFullScreen(!playWindow.isFullScreen());
    }
    // While playing, F5 is a key of the game. Otherwise it reloads the page.
    if (input.type === 'keyDown' && input.key === 'F5' && !input.isAutoRepeat && !captured) {
      e.preventDefault();
      playWindow.loadURL(playUrl);
    }
  });
  webContents.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !playWindow) return;   // -3: replaced by another navigation
    dialog.showMessageBox(playWindow, {
      type: 'error', message: 'เปิดหน้า Xbox Remote Play ไม่ได้',
      detail: `ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง (${description})`, buttons: ['ลองอีกครั้ง', 'ปิด'], cancelId: 1,
    }).then(({ response }) => { if (response === 0) playWindow?.loadURL(playUrl); });
  });
  playWindow.on('closed', () => { playWindow = null; setCaptured(false); if (ps) bridge.stop(); });
  webContents.on('did-navigate', () => setCaptured(false));
  webContents.on('render-process-gone', () => setCaptured(false));
  for (const event of ['focus', 'blur', 'enter-full-screen', 'leave-full-screen']) playWindow.on(event, updateInput);
  // Keys taken for a page that hangs would leave the player with none.
  for (const event of ['responsive', 'unresponsive']) playWindow.on(event, () => { hangs = event === 'unresponsive'; updateInput(); });
  playWindow.loadURL(playUrl);
}

/**
 * The player signs in to PlayStation Network on Sony's own page, in a window that has none of our scripts.
 * Sony then sends the browser to an address with a code in it: chiaki-ng changes that code for the tokens
 * it keeps. PadBridge keeps neither. True when the player is signed in.
 */
let psnWindow = null;
const PSN_HINT = 84;   // px, the height of our words above Sony's page
async function signInToPSN(fresh) {
  if (psnWindow) { psnWindow.focus(); return false; }
  // Signing out comes before anything that can fail: chiaki-ng forgets the account, and so does Sony's page.
  if (fresh) { await bridge.signOut(); await session.fromPartition(PSN_PARTITION).clearStorageData(); }
  const page = await bridge.signInPage();
  if (!playWindow || psnWindow || !page || ![page.url, page.back].every((url) => /^https:\/\//.test(url))) return false;
  return new Promise((done) => {
    let address = '';
    // Our own words on top (signin.html), and Sony's page under them in a view of its own.
    psnWindow = new BrowserWindow({
      parent: playWindow, width: 520, height: 760, title: 'ลงชื่อเข้าใช้ PlayStation Network', backgroundColor: '#121314',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    psnWindow.loadFile(path.join(__dirname, 'playstation', 'signin.html'));
    // No passkeys here: macOS gives them only to apps that Sony's site names, so a request would wait
    // until it times out. Without the API, Sony's page has only its other ways (QR code, e-mail) to offer.
    const sony = new WebContentsView({ webPreferences: { partition: PSN_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, disableBlinkFeatures: 'WebAuth' } });
    psnWindow.contentView.addChildView(sony);
    const fit = () => {
      const [width, height] = psnWindow.getContentSize();
      sony.setBounds({ x: 0, y: PSN_HINT, width, height: height - PSN_HINT });
    };
    fit();
    psnWindow.on('resize', fit);
    const back = (e) => {
      if (!e.url.startsWith(page.back)) return;
      e.preventDefault();
      address = e.url;
      psnWindow?.close();
    };
    sony.webContents.on('will-redirect', back);
    sony.webContents.on('will-navigate', back);
    sony.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
    // A view's page does not go away with its window.
    psnWindow.on('closed', () => { if (!sony.webContents.isDestroyed()) sony.webContents.close(); psnWindow = null; done(address ? bridge.signedIn(address) : false); });
    // Sony's page has this way in for its programs on a computer: the QR code comes first, the fields on request.
    sony.webContents.loadURL(`${page.url}&elements_visibility=showPSSignInPC`);
    sony.webContents.focus();
  });
}

// ── IPC ──
ipcMain.on('profile:get', (e) => { e.returnValue = activeProfile(); });
ipcMain.on('overlay:get', (e) => {
  const console = e.sender === playWindow?.webContents && playUrl === PS_URL ? 'PlayStation' : 'Xbox';
  e.returnValue = { keys: OVER_GAME.keys, appActions: APP_ACTIONS, commands: commandsFor(console), nativeMouse: !!nativeMouse,
    ocrLayout: recognize ? layout : null, presence: !!readPresence, console,
    shadow: e.sender === playWindow?.webContents && e.senderFrame === e.sender.mainFrame ? shadow?.label : null };
});
ipcMain.handle('game:shadow', (e, pixels, baseline, stream) => {
  if (!shadow || !watchingGame() || e.sender !== playWindow.webContents ||
      e.senderFrame !== e.sender.mainFrame) return null;
  return shadow.sample(pixels, baseline, stream);
});
ipcMain.handle('game:ocr', (e, pixels) => {
  if (!recognize || !watchingGame() || !activeProfile().mouse.hudOCR ||
      e.sender !== playWindow.webContents || e.senderFrame !== e.sender.mainFrame) return null;
  return recognize(pixels);
});
ipcMain.on('keys:get', (e) => { e.returnValue = OVER_GAME.file; });
// ── PlayStation: only its own page in the play window may start the programs, ask for the picture or press buttons ──
const fromPS = (e) => !!playWindow && e.sender === playWindow.webContents && e.senderFrame === e.sender.mainFrame && e.senderFrame.url === PS_URL;
// The picture of a PlayStation takes the whole screen when it comes, as the page of Xbox does with its own. The page
// fills it, not the window: only then does the browser leave Escape to keepEscape(), and on Windows it gives the mouse
// back at every press otherwise. Once for a try: F11 still leaves it. The browser puts the window back as it was.
let psScreen = false;   // a try is on and has no picture yet
const askPage = (code) => playWindow?.webContents.executeJavaScript(code, true).catch((err) => log('screen', err.message));
const fillScreen = () => {
  if (psScreen) askPage('document.documentElement.requestFullscreen()');
  psScreen = false;
};
const leaveScreen = () => {
  psScreen = false;
  askPage('document.fullscreenElement && document.exitFullscreen()');
};
ipcMain.handle('ps:consoles', async (e) => {
  if (!fromPS(e)) return null;
  leaveScreen();                                                // the player is choosing again
  const answer = await bridge.consoles();
  for (const one of answer.consoles ?? []) one.model = Object.hasOwn(config.psModels, one.name) ? config.psModels[one.name] : PS_MODELS[0];
  return answer;
});
// The player says which model a console is, for its picture. What is not a model or a name does not get past sanitize().
ipcMain.handle('ps:model', (e, name, model) => { if (fromPS(e)) setConfig({ ...config, psModels: { ...config.psModels, [String(name)]: model } }); });
ipcMain.handle('ps:signin', (e, fresh) => (fromPS(e) ? signInToPSN(fresh === true) : false));
ipcMain.handle('ps:start', (e, name, fresh) => {
  if (!fromPS(e)) return null;
  psScreen = true;
  return bridge.start(String(name), fresh === true);
});
ipcMain.handle('ps:pin', (e, digits) => { if (fromPS(e)) bridge.pin(String(digits)); });
ipcMain.handle('ps:offer', async (e, sdp) => {
  const answer = fromPS(e) ? await bridge.offer(fetch, sdp) : null;
  // There is a picture, so chiaki-ng has put its own window over ours.
  if (answer && playWindow) { app.focus({ steal: true }); playWindow.focus(); fillScreen(); }
  return answer;
});
ipcMain.on('ps:input', (e, axes, buttons) => { if (fromPS(e)) bridge.input(axes, buttons); });
ipcMain.handle('ps:ping', (e) => (fromPS(e) ? bridge.ping() : null));
ipcMain.on('input:captured', (e, on) => {
  if (playWindow && e.sender === playWindow.webContents && e.senderFrame === e.sender.mainFrame) { if (on === 'again') recapture(); else setCaptured(on === true); }
});
// Comes from the Xbox page's window, so accept nothing but the measured numbers.
ipcMain.on('calibration:save', (e, result) => {
  if (!playWindow || e.sender !== playWindow.webContents) return;
  if (!['deadzone', 'maxTurn', 'curve'].every((key) => Number.isFinite(result?.[key]))) return;
  const next = structuredClone(config);
  const { mouse } = next.profiles[next.active];
  // Aiming can be missing: without a gun in hand there is nothing to measure.
  for (const key of ['deadzone', 'maxTurn', 'curve', 'adsTurn', 'fps']) {
    if (Number.isFinite(result[key])) mouse[key] = result[key];
  }
  mouse.calibrated = true;
  // Edits initiated by the settings page already get the result in their reply.
  setConfig(next);
  settingsWindow?.webContents.send('config:changed', config);
});

/** The picture behind the home page that the player has put in the app's data folder, or null for the drawn one. */
function homePicture() {
  try { return `data:image/jpeg;base64,${fs.readFileSync(path.join(app.getPath('userData'), 'home.jpg'), 'base64')}`; } catch { return null; }
}
function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (e.senderFrame?.url !== SETTINGS_URL) throw new Error('Not allowed');
    return fn(...args);
  });
}
handle('settings:init', () => ({
  config, buttons: BUTTONS, appActions: APP_ACTIONS, commands: COMMANDS, limits: LIMITS, pictures: PICTURES, presets: PICTURE_PRESETS, reserved: RESERVED, maxPerAction: MAX_PER_ACTION, platform: process.platform,
  drawing: DRAWING, homePicture: homePicture(), keys: KEY_NAMES, nativeMouse: !!nativeMouse, nativeOCR: !!recognize, thaiSubs: !!subtitles, psBridge: !!findBridge(), psBridgeMB: Math.round(BRIDGE.size / 1e6),
}));
let installing = null;
handle('ps:install', () => installing ??= installBridge(net.fetch, places().bridge, (percent) => settingsWindow?.webContents.send('ps:installing', percent))
  .then(() => true, (err) => { log('ps', `the bridge was not installed: ${err.message}`); return false; })
  .finally(() => { installing = null; }));
handle('settings:save', (next) => setConfig(next));
handle('settings:reset', (id) => {
  const { [id]: _dropped, ...profiles } = config.profiles;
  return setConfig({ ...config, profiles });
});
handle('settings:export', async () => {
  const { canceled, filePath } = await dialog.showSaveDialog(settingsWindow, {
    defaultPath: 'padbridge-keys.json', filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled) return false;
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2));
  return true;
});
handle('settings:import', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(settingsWindow, {
    properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled) return null;
  let data;
  try { data = JSON.parse(fs.readFileSync(filePaths[0], 'utf8')); } catch { return { error: true }; }
  if (!data?.profiles?.gta6) return { error: true };
  return { config: setConfig(data) };
});
handle('play:open', () => openPlay());
// Only what the player wrote, the version and the system. Not the log: names of consoles and addresses can be in it.
handle('feedback:send', (kind, text) => sendFeedback(net.fetch, SERVER, { kind, text, version: app.getVersion(), system: `${process.platform} ${os.release()} ${process.arch}` }));
handle('log:show', () => shell.showItemInFolder(fs.existsSync(logPath()) ? logPath() : app.getPath('userData')));

/** Says so when there is a newer release. Not over the game: there the mouse is taken. */
async function tellUpdate() {
  const update = await findUpdate(net.fetch, app.getVersion(), process.platform, process.arch);
  if (!update) return;
  log('update', `${update.version} is out`);
  if (!settingsWindow || playWindow) return;
  const { response } = await dialog.showMessageBox(settingsWindow, {
    type: 'info', title: 'PadBridge', message: `มี PadBridge ${update.version} แล้ว กรุณาอัปเดต`,
    detail: `ตอนนี้ใช้รุ่น ${app.getVersion()} กดดาวน์โหลดแล้วเปิดไฟล์ที่ได้เพื่อติดตั้งทับ ปุ่มที่ตั้งไว้ยังอยู่`,
    buttons: ['ดาวน์โหลด', 'ไว้ทีหลัง'], defaultId: 0, cancelId: 1,
  });
  if (response === 0) shell.openExternal(update.url);
}

// ── App ──
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Look like the Chromium we are, so the site doesn't reject an unknown browser.
  app.userAgentFallback = app.userAgentFallback
    .replace(/\s(Electron|PadBridge|padbridge)\/\S+/g, '');

  app.on('second-instance', openSettings);
  // A laptop with two graphics chips gives us the slow one: on a GTX 1050 a label comes in 6 ms, on the Intel beside it in 15.
  if (process.platform === 'win32') app.commandLine.appendSwitch('force_high_performance_gpu');
  app.whenReady().then(() => {
    config = loadConfig();
    let vision = null;
    if (process.platform === 'darwin' && fs.existsSync(path.join(__dirname, 'native/ocr.node'))) {
      try { vision = require('./native/ocr.node'); }
      catch { console.warn('Apple Vision OCR unavailable'); }
    }
    if (vision && !skipLocalOCR) recognize = createRecognizer(vision);
    if (process.platform === 'darwin' && !vision) subtitles = null;      // a Mac without the helper has nothing to read with
    if (process.platform === 'darwin' && fs.existsSync(path.join(__dirname, 'native/mouse.node'))) {
      try { nativeMouse = require('./native/mouse.node'); }
      catch (err) { console.warn('AppKit mouse option unavailable:', err.message); }
    }
    fs.writeFileSync(logPath(), `PadBridge ${app.getVersion()} ${process.platform} ${process.arch}\n`);
    try { nativeKeys = require(`./native/keys-${process.platform}.node`); }
    catch (err) { log('keys', `the system keeps its own: ${err.code}`); }
    subtitles?.start({
      ipcMain, log, folder: app.getPath('userData'), relay: SERVER,
      from: (e) => !!playWindow && e.sender === playWindow.webContents && e.senderFrame === e.sender.mainFrame,
      on: () => activeProfile().mouse.thaiSubs, vision,
    });
    if (cloudMode || collectClips) {
      const provider = process.argv.find((arg) => arg.startsWith('--provider='))?.slice('--provider='.length);
      const channel = collectClips ? 'clips' : 'cloud';
      const status = (message) => { log(channel, message); console.log(channel, message); };
      try {
        const { startShadow, startCollector } = require('./shadow');
        shadow = collectClips ? startCollector(status) : startShadow(provider, status, videoMode);
        app.once('will-quit', () => shadow.cancel());
      } catch {
        status(collectClips ? 'disabled, check output directory' : 'disabled, check provider and API key configuration');
      }
    }
    if (activeProfile().mouse.hudOCR) log('ocr', skipLocalOCR ? 'disabled for this session' : recognize ? 'Vision ready' : 'Vision unavailable');
    if (activeProfile().mouse.uncoalesced) log('mouse', nativeMouse ? 'AppKit ready' : 'AppKit unavailable');
    // Windows/Linux: no menu, so Ctrl+W and friends can't close the game.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
        { label: 'Remote Play', submenu: [{ label: 'โหลดหน้าใหม่', click: () => { if (playWindow) playWindow.loadURL(playUrl); else openPlay(); } }] }])
      : null);

    const granted = ['pointerLock', 'fullscreen', 'keyboardLock', 'storage-access', 'top-level-storage-access'];
    // The first two run before preload.js and hand it their functions; see watchScreen().
    for (const file of ['prompts.js', 'screen.js', ...(subtitles ? ['subtitles-page.js'] : [])]) {
      const filePath = path.join(__dirname, file);
      session.fromPartition(PLAY_PARTITION).registerPreloadScript({ type: 'frame', matches: ['https://*.xbox.com/*'], filePath });
      session.fromPartition(PS_PARTITION).registerPreloadScript({ type: 'frame', filePath });      // it loads nothing but our own page
    }
    bridge = createBridge(path.join(app.getPath('userData'), 'playstation'), log, (text, over) => {
      if (over === true) leaveScreen();                           // the stream is over, or never came
      playWindow?.webContents.send('ps:status', text, over === 'pin' ? over : over === true);
    }, () => config.profiles[config.active].picture.ps);
    for (const s of [session.defaultSession, session.fromPartition(PLAY_PARTITION), session.fromPartition(PS_PARTITION)]) {
      s.setPermissionRequestHandler((_wc, permission, done) => done(granted.includes(permission)));
    }
    openSettings();
    if (process.argv.includes('--play')) openPlay();
    if (app.isPackaged) tellUpdate();
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) openSettings();
    });
  });
  app.on('will-quit', () => { nativeMouse?.setUncoalesced(false); nativeKeys?.take(null); globalShortcut.unregisterAll(); bridge?.stop(); });
  app.on('window-all-closed', () => app.quit());
}
