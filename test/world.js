'use strict';
/* Runs the page side of src/preload.js outside a browser, with a clock the test controls. */
const fs = require('node:fs');
const path = require('node:path');
const { APP_ACTIONS, COMMANDS, commandsFor, sanitize } = require('../src/config');

const source = fs.readFileSync(path.join(__dirname, '../src/preload.js'), 'utf8');
const assets = { keys: require('../src/keynames'), appActions: APP_ACTIONS, commands: COMMANDS };
/** A top-level function of preload.js, which cannot be required because it needs Electron. */
function load(name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  const end = source.indexOf('\n}\n', start) + 2;
  return source.slice(start, end);
}

/** `keys` presses and releases by KeyboardEvent.code; `pad` is what the Xbox page would read. */
async function makeWorld(mouse = {}, { shadow = false, keys = {}, ps = false } = {}) {
  const profile = sanitize({ profiles: { gta6: { rev: 4, keys } } }).profiles.gta6;
  Object.assign(profile.mouse, mouse);
  let now = 1000;
  const listeners = {};
  const notes = [];                         // what the page writes for the log of the app
  const on = (type, fn) => { (listeners[type] ??= []).push(fn); };
  const fire = (type, props = {}) => {
    const event = { type, timeStamp: now, target: document.body, preventDefault() {}, stopImmediatePropagation() {}, ...props };
    for (const fn of listeners[type] ?? []) fn(event);
  };
  const element = () => ({
    style: {}, dataset: {}, classList: { toggle() {} }, append() {}, addEventListener() {}, remove() {}, blur() {}, setAttribute() {},
    querySelectorAll: () => [], appendChild(child) { child.parentNode = this; },
  });
  const made = [];                          // what the page put on itself: its hint, its labels
  const document = {
    body: element(), documentElement: element(), fullscreenElement: null, pointerLockElement: null, addEventListener: on, createElement: () => made[made.push(element()) - 1], querySelectorAll: () => [],
    hasFocus: () => document.focused !== false, exitPointerLock() { this.pointerLockElement = null; fire('pointerlockchange'); },
  };
  document.body.requestPointerLock = async () => { document.pointerLockElement = document.body; fire('pointerlockchange'); };
  class Navigator { getGamepads() { return [null, null, null, null]; } }
  const navigator = Object.assign(new Navigator(), { userAgent: '', keyboard: { keys: null, async lock(keys) { this.keys = document.fullscreenElement && keys; }, unlock() { this.keys = null; } } });
  class HTMLElement {}
  class Gamepad {}
  class Event { constructor(type) { this.type = type; } }
  // The page's connection to the console. Only what comes in on its "message" channel matters here.
  let hear, peer;
  class RTCPeerConnection {
    constructor() { peer = this; this.heard = {}; }
    addEventListener(type, fn) { this.heard[type] = fn; }
    createDataChannel() { return { addEventListener(type, fn) { if (type === 'message') hear = fn; } }; }
  }
  const window = { addEventListener: on, dispatchEvent() {}, RTCPeerConnection };
  const globals = {
    window, document, navigator, Navigator, HTMLElement, Gamepad, Event, performance: { now: () => now }, location: { hostname: '' },
    requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {}, setInterval() {},
    console: { warn: (...said) => { notes.push(said.join(' ')); }, error() {} },
  };
  const install = new Function(...Object.keys(globals), `return (${load('installVirtualPad')})`)(...Object.values(globals));
  const nothing = () => {};
  let escape, labels;
  const reported = [];                      // what the main process is told about the mouse
  const more = { shadow, ocrLayout: mouse.hudOCR && require('../src/recognition').layout, console: ps ? 'PlayStation' : 'Xbox', commands: commandsFor(ps ? 'PlayStation' : 'Xbox') };
  const api = install(profile, nothing, false, nothing, (on) => reported.push(on), (fn) => { escape = fn; }, { ...assets, ...more }, nothing, (mode, next) => { labels = next; });
  new window.RTCPeerConnection().createDataChannel('message');

  const world = {
    api, fire, document, navigator, reported, notes,
    escape: () => escape(),
    /** The picture of the console comes. */
    stream() { peer.connectionState = 'connected'; peer.heard.connectionstatechange(); },
    /** The button at the bottom that says how to start. */
    hint: () => made.find(({ textContent }) => /F8/.test(textContent ?? '')),
    /** The console says which title is in front. */
    message: (title) => hear({ data: JSON.stringify({ target: '/streaming/properties/titleinfo', content: JSON.stringify(title) }) }),
    /** The names on the labels, by pad button. */
    get labels() { return labels; },
    get now() { return now; },
    advance(ms) { now += ms; }, // advance the clock without reading the pad
    pad: () => navigator.getGamepads().find(Boolean),
    wait(ms, step = 4, each = nothing) { for (let t = 0; t < ms; t += step) { now += step; each(now); world.pad(); } },
    down: (code) => (/^Mouse/.test(code) ? fire('mousedown', { button: +code[5] }) : fire('keydown', { code, key: code })),
    up: (code) => (/^Mouse/.test(code) ? fire('mouseup', { button: +code[5] }) : fire('keyup', { code, key: code })),
    tap(code) { world.down(code); world.wait(60); world.up(code); },
    /** Which buttons and sticks are in use. */
    using() {
      const { axes, buttons } = world.pad();
      const names = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];
      return [...names.filter((_, i) => buttons[i].pressed), ...['LX', 'LY', 'RX', 'RY'].filter((_, i) => Math.abs(axes[i]) > 0.01)];
    },
  };
  world.down('F8');
  for (let i = 0; i < 5; i++) await null;       // let the pointer lock promise settle
  return world;
}

module.exports = { makeWorld, load };
