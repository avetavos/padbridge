'use strict';
/* Runs the page side of src/preload.js outside a browser, with a clock the test controls. */
const fs = require('node:fs');
const path = require('node:path');
const { sanitize } = require('../src/config');

const source = fs.readFileSync(path.join(__dirname, '../src/preload.js'), 'utf8');
/** A top-level function of preload.js, which cannot be required because it needs Electron. */
function load(name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  const end = source.indexOf('\n}\n', start) + 2;
  return source.slice(start, end);
}

/** `keys` presses and releases by KeyboardEvent.code; `pad` is what the Xbox page would read. */
async function makeWorld(mouse = {}, { shadow = false } = {}) {
  const profile = sanitize().profiles.gta6;
  Object.assign(profile.mouse, mouse);
  let now = 1000;
  const listeners = {};
  const on = (type, fn) => { (listeners[type] ??= []).push(fn); };
  const fire = (type, props = {}) => {
    const event = { type, timeStamp: now, target: document.body, preventDefault() {}, stopImmediatePropagation() {}, ...props };
    for (const fn of listeners[type] ?? []) fn(event);
  };
  const element = () => ({
    style: {}, dataset: {}, classList: { toggle() {} }, append() {}, addEventListener() {}, remove() {}, blur() {}, setAttribute() {},
    querySelectorAll: () => [], appendChild(child) { child.parentNode = this; },
  });
  const document = {
    body: element(), documentElement: element(), fullscreenElement: null, pointerLockElement: null, addEventListener: on, createElement: element,
    exitPointerLock() { this.pointerLockElement = null; fire('pointerlockchange'); },
  };
  document.body.requestPointerLock = async () => { document.pointerLockElement = document.body; fire('pointerlockchange'); };
  class Navigator { getGamepads() { return [null, null, null, null]; } }
  const navigator = Object.assign(new Navigator(), { userAgent: '' });
  class HTMLElement {}
  class Gamepad {}
  class Event { constructor(type) { this.type = type; } }
  const window = { addEventListener: on, dispatchEvent() {} };
  const globals = {
    window, document, navigator, Navigator, HTMLElement, Gamepad, Event, performance: { now: () => now }, location: { hostname: '' },
    requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {}, setInterval() {},
  };
  const install = new Function(...Object.keys(globals), `return (${load('installVirtualPad')})`)(...Object.values(globals));
  const nothing = () => {};
  const api = install(profile, nothing, false, nothing, nothing, nothing, {
    drawing: '', keys: { full: {}, short: {} }, appActions: [], shadow, ocrLayout: mouse.hudOCR && require('../src/recognition').layout,
  }, nothing);

  const world = {
    api, fire,
    get now() { return now; },
    advance(ms) { now += ms; }, // advance the clock without reading the pad
    pad: () => navigator.getGamepads().find(Boolean),
    wait(ms, step = 4, each = nothing) { for (let t = 0; t < ms; t += step) { now += step; each(now); world.pad(); } },
    down: (code) => fire('keydown', { code, key: code }),
    up: (code) => fire('keyup', { code, key: code }),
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
