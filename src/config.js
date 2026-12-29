'use strict';

/** Every control on the virtual controller, in display order. */
const ACTIONS = [
  { id: 'A', label: 'A', group: 'face' },
  { id: 'B', label: 'B', group: 'face' },
  { id: 'X', label: 'X', group: 'face' },
  { id: 'Y', label: 'Y', group: 'face' },
  { id: 'LB', label: 'LB', group: 'shoulder' },
  { id: 'RB', label: 'RB', group: 'shoulder' },
  { id: 'LT', label: 'LT', group: 'shoulder' },
  { id: 'RT', label: 'RT', group: 'shoulder' },
  { id: 'LS_UP', label: 'ขึ้น', group: 'left' },
  { id: 'LS_DOWN', label: 'ลง', group: 'left' },
  { id: 'LS_LEFT', label: 'ซ้าย', group: 'left' },
  { id: 'LS_RIGHT', label: 'ขวา', group: 'left' },
  { id: 'LS', label: 'กดก้าน (LS)', group: 'left' },
  { id: 'RS_UP', label: 'ขึ้น', group: 'right' },
  { id: 'RS_DOWN', label: 'ลง', group: 'right' },
  { id: 'RS_LEFT', label: 'ซ้าย', group: 'right' },
  { id: 'RS_RIGHT', label: 'ขวา', group: 'right' },
  { id: 'RS', label: 'กดก้าน (RS)', group: 'right' },
  { id: 'UP', label: 'ขึ้น', group: 'dpad' },
  { id: 'DOWN', label: 'ลง', group: 'dpad' },
  { id: 'LEFT', label: 'ซ้าย', group: 'dpad' },
  { id: 'RIGHT', label: 'ขวา', group: 'dpad' },
  { id: 'VIEW', label: 'View', group: 'system' },
  { id: 'MENU', label: 'Menu', group: 'system' },
  { id: 'GUIDE', label: 'Xbox', group: 'system' },
];
/** Shortcuts for PadBridge itself; the same on foot, in vehicles and in the air. */
const APP_ACTIONS = [
  { id: 'TOGGLE', label: 'เริ่ม / หยุด', group: 'app' },
  { id: 'LAYER', label: 'สลับเดินเท้า / ยานพาหนะ', group: 'app' },
  { id: 'FLY', label: 'สลับโหมดบิน', group: 'app' },
  { id: 'CALIBRATE', label: 'วัดความเร็วกล้อง', group: 'app' },
  { id: 'STATS', label: 'แสดง / ซ่อน ping และสถานะเกม', group: 'app' },
  { id: 'OVERLAY', label: 'แสดง / ซ่อนผังปุ่ม', group: 'app' },
  { id: 'FOOT', label: 'กลับสู่โหมดเดินเท้า', group: 'app' },
  { id: 'PROMPTS', label: 'ป้ายปุ่ม PC บนภาพ / แถบเทียบปุ่ม / ปิด', group: 'app' },
  { id: 'POINTER', label: 'โหมดเมนู (คลิก = A)', group: 'app' },
];

const APP = {
  TOGGLE: ['F8', 'Backslash'], LAYER: ['KeyZ'], FLY: ['KeyB'], CALIBRATE: ['F7'], STATS: ['F6'],
  OVERLAY: ['Backquote', 'F10'], POINTER: ['F3'], FOOT: ['F5'], PROMPTS: ['F4'],
};
const MOVE = { LS_UP: ['KeyW'], LS_DOWN: ['KeyS'], LS_LEFT: ['KeyA'], LS_RIGHT: ['KeyD'] };
const LOOK = { RS_UP: ['KeyI'], RS_DOWN: ['KeyK'], RS_LEFT: ['KeyJ'], RS_RIGHT: ['KeyL'] };
const SHOOT = { LT: ['Mouse2'], RT: ['Mouse0'] };
const SYSTEM = { MENU: ['KeyP'], GUIDE: ['F9'] };

// These keys retain the same meaning on foot and in vehicles.
const COMMON = {
  ...LOOK, ...SYSTEM,
  UP: ['ArrowUp'], DOWN: ['ArrowDown'], LEFT: ['ArrowLeft'], RIGHT: ['KeyE', 'ArrowRight'],
  VIEW: ['KeyV'], LB: ['Tab'], RS: ['KeyC', 'Mouse1'], Y: ['KeyY'],
  VEHICLE: ['KeyF'], SPECIAL: ['CapsLock', 'Mouse3'], MAP: ['KeyM'], STICK: ['AltLeft', 'AltRight', 'KeyT'],
};
const VEHICLE_KEYS = {
  RT: ['KeyW'], LT: ['KeyS'], LS_LEFT: ['KeyA', 'Numpad4'], LS_RIGHT: ['KeyD', 'Numpad6'],
  LS_UP: ['ShiftLeft', 'ShiftRight', 'Numpad8'], LS_DOWN: ['ControlLeft', 'ControlRight', 'Numpad5'],
};

/**
 * Commands a PC has one key for but a controller needs several buttons for.
 *   hold     buttons pressed while the key is down
 *   aim      used instead while LT is held
 *   steps    buttons pressed in sequence, [buttons, ms]
 *   stick    while held, the mouse pushes the right stick and it stays there
 *   set      commands with the same text here share one line on the key map
 */
const STICK = { id: 'STICK', label: 'ดันก้านขวาค้างด้วยเมาส์', stick: true };
const FOCUS = { id: 'SPECIAL', label: 'Focus', hold: ['LS', 'RS'] };
const MAP = { id: 'MAP', label: 'แผนที่', steps: [[['MENU'], 100], [[], 900], [['A'], 100]] };
// The weapon wheel needs LB held for a moment before it is open.
const wheelSlot = (id, label, ...direction) => ({
  id, label, set: 'เลือกอาวุธจากวงล้อ', steps: [[['LB'], 350], [['LB', ...direction], 250], [['LB'], 50]],
});

// deadzone..fps describe how the game turns the camera, measured with Look Sensitivity 14, Response
// Curve Standard and right deadzone 0. In-game calibration replaces them with the player's own.
const MOUSE = {
  driveScale: 1, flyScale: 1, hudOCR: false,
  dpi: 800, cm360: 20, vertical: 1, adsScale: 0.8, invertY: false, smoothing: 0, lowLatency: false, uncoalesced: false, autoBreakIn: false,
  deadzone: 0, maxTurn: 218, curve: 3, adsTurn: 140, verticalTurn: 1, fps: 30, calibrated: false,
};

/**
 * Keyboard and mouse for the Default control scheme of GTA VI. Layers map
 * action -> physical inputs: KeyboardEvent.code values (independent of the Thai/English
 * layout), Mouse0-4, WheelUp or WheelDown. `rev` goes up when saved bindings no longer fit.
 */
const PRESET = {
  name: 'GTA VI', rev: 3,
  radial: { foot: ['LB', 'LEFT', 'DOWN', 'RIGHT'], drive: ['LB', 'LEFT', 'DOWN', 'RIGHT'] },
  extras: {
    foot: [
      { id: 'VEHICLE', label: 'ขึ้นยานพาหนะ', hold: ['Y'] }, MAP, STICK, FOCUS,
      { id: 'THROW', label: 'ปาระเบิด', steps: [[['LT'], 60], [['LT', 'RB'], 500]] },
      { id: 'SHOULDER', label: 'กระโดด / สลับไหล่ตอนเล็ง', hold: ['A'], aim: ['LEFT'] },
      { id: 'NEXT', label: 'สลับอาวุธ / ซูมเข้า', steps: [[['LT'], 200], [['LT', 'Y'], 100]], aim: ['UP'] },
      { id: 'PREV', label: 'สลับอาวุธ / ซูมออก', steps: [[['LT'], 200], [['LT', 'Y'], 100]], aim: ['DOWN'] },
      wheelSlot('SLOT1', 'ช่องอาวุธบน', 'RS_UP'), wheelSlot('SLOT2', 'ช่องอาวุธบนขวา', 'RS_UP', 'RS_RIGHT'),
      wheelSlot('SLOT3', 'ช่องอาวุธขวา (มือเปล่า)', 'RS_RIGHT'), wheelSlot('SLOT4', 'ช่องอาวุธล่างขวา', 'RS_DOWN', 'RS_RIGHT'),
      wheelSlot('SLOT5', 'ช่องอาวุธล่าง', 'RS_DOWN'), wheelSlot('SLOT6', 'ช่องอาวุธล่างซ้าย', 'RS_DOWN', 'RS_LEFT'),
      wheelSlot('SLOT7', 'ช่องอาวุธซ้าย', 'RS_LEFT'), wheelSlot('SLOT8', 'ช่องอาวุธบนซ้าย', 'RS_UP', 'RS_LEFT'),
    ],
    drive: [{ id: 'VEHICLE', label: 'ลงยานพาหนะ', hold: ['Y'] }, MAP, FOCUS, STICK],
    fly: [{ id: 'VEHICLE', label: 'ลงยานพาหนะ', hold: ['Y'] }, MAP, FOCUS, STICK],
  },
  foot: {
    ...COMMON, ...MOVE, ...SHOOT,
    A: ['Space', 'Enter'], B: ['ControlLeft', 'ControlRight', 'Backspace'], X: ['KeyR'],
    RB: ['KeyQ', 'Mouse4'], LS: ['ShiftLeft', 'ShiftRight'], SHOULDER: ['KeyX'],
    THROW: ['KeyG'], NEXT: ['WheelUp'], PREV: ['WheelDown'],
    SLOT1: ['Digit1'], SLOT2: ['Digit2'], SLOT3: ['Digit3'], SLOT4: ['Digit4'],
    SLOT5: ['Digit5'], SLOT6: ['Digit6'], SLOT7: ['Digit7'], SLOT8: ['Digit8'],
  },
  // One set for everything that moves: in an aircraft the same keys give throttle, roll and pitch.
  drive: {
    ...COMMON, ...VEHICLE_KEYS,
    RB: ['Mouse0', 'KeyQ', 'Mouse4'], A: ['Space', 'Enter'], B: ['KeyH', 'KeyR', 'Backspace'],
    X: ['KeyX'], LS: ['KeyN', 'KeyG'],
  },
  fly: {
    ...COMMON, ...VEHICLE_KEYS,
    X: ['KeyQ', 'KeyX'], B: ['KeyE', 'KeyR', 'Backspace'], RIGHT: ['ArrowRight'],
    RB: ['Space', 'Mouse0', 'Mouse4'], A: ['Enter'], LS: ['KeyG'],
  },
};

const LIMITS = {
  driveScale: [0.25, 3], flyScale: [0.25, 3],
  dpi: [100, 12800], cm360: [8, 100], vertical: [0.3, 3], adsScale: [0.2, 2], smoothing: [0, 0.8],
  deadzone: [0, 0.5], maxTurn: [40, 1500], curve: [0.5, 4], adsTurn: [10, 1500], verticalTurn: [0.2, 3], fps: [20, 120],
};

// Escape is used by PadBridge itself; the others don't give reliable key-up events.
const RESERVED = ['Escape', 'MetaLeft', 'MetaRight'];
const MAX_PER_ACTION = 4;
const LAYERS = ['foot', 'drive', 'fly'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isValidCode = (c) => typeof c === 'string' && /^[A-Za-z0-9]{1,32}$/.test(c) && !RESERVED.includes(c);

/** Fill a set of actions from user input, then defaults, using every code at most once. */
function fillBindings(ids, given, defaults, used) {
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  const take = (id, codes = []) => {
    for (const code of codes) {
      if (out[id].length >= MAX_PER_ACTION) break;
      if (!isValidCode(code) || used.has(code)) continue;
      used.add(code);
      out[id].push(code);
    }
  };
  for (const id of ids) if (Array.isArray(given[id])) take(id, given[id]);
  for (const id of ids) if (!Array.isArray(given[id])) take(id, defaults[id]);
  return out;
}

// Only bindings whose defaults changed in revision 3. Drop a saved row only
// when it exactly matches the old default, so custom keys still take priority.
const OLD_COMMON = {
  RS: ['KeyC'], UP: ['ArrowUp', 'Mouse1'], DOWN: ['ArrowDown', 'AltLeft'], RIGHT: ['ArrowRight'], STICK: ['KeyT'],
};
const OLD_BINDINGS = {
  app: { POINTER: ['KeyN'] },
  foot: {
    ...OLD_COMMON, B: ['ControlLeft', 'Backspace'], X: ['KeyR', 'KeyO', 'KeyX'], Y: ['KeyE', 'KeyY'],
    RB: ['KeyQ'], LS: ['ShiftLeft'], SPECIAL: ['CapsLock'],
  },
  drive: {
    ...OLD_COMMON, B: ['KeyH', 'KeyX', 'Backspace'], X: ['KeyR'], RB: ['Mouse0'], LS: ['KeyE', 'KeyG'],
    LS_UP: ['ShiftLeft', 'Numpad8'], LS_DOWN: ['ControlLeft', 'Numpad5'], LEFT: ['ArrowLeft', 'KeyQ'],
  },
  fly: {
    B: ['KeyD', 'Backspace'], X: ['KeyA'], RB: ['Space', 'Mouse0'], RS: ['KeyC'],
    LS_UP: ['Numpad8', 'ArrowUp'], LS_DOWN: ['Numpad5', 'ArrowDown'], LS_LEFT: ['Numpad4', 'ArrowLeft'], LS_RIGHT: ['Numpad6', 'ArrowRight'],
    UP: ['Mouse1'], DOWN: ['AltLeft'], LEFT: ['KeyQ'], RIGHT: ['KeyE'],
  },
};

function sanitizeProfile(input) {
  const src = isObject(input) ? { ...input } : {};
  const { name, rev, radial, extras } = PRESET;
  const previous = Number.isInteger(src.rev) ? src.rev : 1;
  if (previous < 2) for (const id of LAYERS) delete src[id];
  if (previous < 3) {
    for (const [layer, defaults] of Object.entries(OLD_BINDINGS)) {
      if (!isObject(src[layer])) continue;
      const given = src[layer] = { ...src[layer] };
      for (const [action, keys] of Object.entries(defaults)) {
        const saved = given[action];
        if (Array.isArray(saved) && saved.length === keys.length && keys.every((k, i) => k === saved[i])) delete given[action];
      }
    }
  }

  const appUsed = new Set();
  const givenApp = isObject(src.app) ? { ...src.app } : {};
  // Without a toggle there is no way to start capturing.
  if (!Array.isArray(givenApp.TOGGLE) || !givenApp.TOGGLE.some(isValidCode)) delete givenApp.TOGGLE;
  // A shortcut added by an update must not take a key the user already bound to a control.
  const taken = LAYERS.flatMap((id) => (isObject(src[id]) ? Object.values(src[id]).flat() : []));
  for (const { id: action } of APP_ACTIONS) {
    if (action !== 'TOGGLE' && !Array.isArray(givenApp[action])) givenApp[action] = APP[action].filter((c) => !taken.includes(c));
  }
  const app = fillBindings(APP_ACTIONS.map((a) => a.id), givenApp, APP, appUsed);
  const layer = (id) => fillBindings([...ACTIONS, ...extras[id]].map((a) => a.id), isObject(src[id]) ? src[id] : {}, PRESET[id], new Set(appUsed));

  let m = isObject(src.mouse) ? src.mouse : {};
  // Without a calibration, the rest was tuned by eye against the old numbers.
  if (previous < 2 && !m.calibrated) m = { dpi: m.dpi, invertY: m.invertY };
  const mouse = { ...MOUSE };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (Number.isFinite(m[key])) mouse[key] = Math.min(max, Math.max(min, m[key]));
  }
  for (const key of ['invertY', 'calibrated', 'lowLatency', 'uncoalesced', 'autoBreakIn', 'hudOCR']) if (typeof m[key] === 'boolean') mouse[key] = m[key];

  return { name, rev, radial, extras, app, foot: layer('foot'), drive: layer('drive'), fly: layer('fly'), mouse };
}

/**
 * Turn untrusted input (disk, import, IPC) into a complete, conflict-free config. The file still
 * has room for several games, as in 1.3.0, but GTA VI is the only one left.
 */
function sanitize(input) {
  const given = isObject(input) && isObject(input.profiles) ? input.profiles : {};
  return { version: 2, active: 'gta6', profiles: { gta6: sanitizeProfile(given.gta6) } };
}

module.exports = { ACTIONS, APP_ACTIONS, LIMITS, RESERVED, MAX_PER_ACTION, sanitize };
