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
/** Shortcuts for PadBridge itself; shared by both layers of a profile. */
const APP_ACTIONS = [
  { id: 'TOGGLE', label: 'เริ่ม / หยุด', group: 'app' },
  { id: 'LAYER', label: 'สลับเดินเท้า / ขับรถ', group: 'app' },
  { id: 'FLY', label: 'สลับโหมดบิน', group: 'app' },
  { id: 'CALIBRATE', label: 'วัดความเร็วกล้อง', group: 'app' },
  { id: 'STATS', label: 'แสดง / ซ่อน ping', group: 'app' },
  { id: 'OVERLAY', label: 'แสดง / ซ่อนผังปุ่ม', group: 'app' },
  { id: 'POINTER', label: 'โหมดเมนู (คลิก = A)', group: 'app' },
];

const APP = { TOGGLE: ['F8', 'Backslash'], LAYER: ['KeyZ'], FLY: ['KeyB'], CALIBRATE: ['F7'], STATS: ['F6'], OVERLAY: ['Backquote', 'F10'], POINTER: ['KeyN'] };
const MOVE = { LS_UP: ['KeyW'], LS_DOWN: ['KeyS'], LS_LEFT: ['KeyA'], LS_RIGHT: ['KeyD'] };
const LOOK = { RS_UP: ['KeyI'], RS_DOWN: ['KeyK'], RS_LEFT: ['KeyJ'], RS_RIGHT: ['KeyL'] };
const SHOOT = { LT: ['Mouse2'], RT: ['Mouse0'] };
const SYSTEM = { MENU: ['KeyP'], GUIDE: ['F9'] };

const PITCH_ROLL = {
  LS_UP: ['Numpad8', 'ArrowUp'], LS_DOWN: ['Numpad5', 'ArrowDown'], LS_LEFT: ['Numpad4', 'ArrowLeft'], LS_RIGHT: ['Numpad6', 'ArrowRight'],
};

/**
 * Commands a PC has one key for but a controller needs several buttons for.
 *   hold     buttons pressed while the key is down
 *   aim      used instead while LT is held
 *   steps    buttons pressed in sequence, [buttons, ms]
 *   toLayer  bindings to switch to when pressed
 */
const VEHICLE_IN = { id: 'VEHICLE', label: 'ขึ้นรถ (สลับปุ่มให้เอง)', hold: ['Y'], toLayer: 'drive' };
const VEHICLE_OUT = { id: 'VEHICLE', label: 'ลงรถ (สลับปุ่มให้เอง)', hold: ['Y'], toLayer: 'foot' };
const SPECIAL = { id: 'SPECIAL', label: 'ความสามารถพิเศษ', hold: ['LS', 'RS'] };
const THROW = (buttons, ms = 120) => ({ id: 'THROW', label: 'ปาระเบิด', steps: [[['LT'], 60], [buttons, ms]] });
const wheelSlot = (id, label, ...direction) => ({ id, label, steps: [[['LB'], 150], [['LB', ...direction], 250], [['LB'], 50]] });

// deadzone..adsTurn describe how the game turns the camera. The shipped values are
// only starting points: in-game calibration replaces them with measured ones.
const MOUSE = {
  dpi: 800, cm360: 30, vertical: 1, adsScale: 0.8, invertY: false, smoothing: 0.15,
  deadzone: 0.15, maxTurn: 240, curve: 1.5, adsTurn: 120, calibrated: false,
};

/**
 * Game profiles. Layers map action -> physical inputs: KeyboardEvent.code values
 * (independent of the Thai/English layout), Mouse0-4, WheelUp or WheelDown.
 */
const PROFILES = {
  general: {
    name: 'เกมทั่วไป',
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, GUIDE: ['F9'],
      A: ['Space'], B: ['KeyC', 'Backspace'], X: ['KeyR'], Y: ['KeyF'], LB: ['KeyQ'], RB: ['KeyE'],
      LS: ['ShiftLeft'], RS: ['Mouse1', 'KeyV'],
      UP: ['ArrowUp', 'WheelUp'], DOWN: ['ArrowDown', 'WheelDown'], LEFT: ['ArrowLeft'], RIGHT: ['ArrowRight'],
      VIEW: ['Tab'], MENU: ['Enter'],
    },
  },
  // Both GTA profiles follow the default keys of GTA V on PC.
  gta5: {
    name: 'GTA V', rev: 2, escMenu: true,
    radial: { foot: ['LB', 'DOWN'], drive: ['LEFT', 'DOWN'] },
    extras: {
      foot: [
        VEHICLE_IN, THROW(['LT', 'LEFT']), SPECIAL,
        { id: 'NEXT', label: 'อาวุธถัดไป / ซูมเข้า', hold: ['RIGHT'], aim: ['UP'] },
        { id: 'PREV', label: 'อาวุธก่อนหน้า / ซูมออก', hold: ['LEFT'], aim: ['DOWN'] },
        { id: 'HEAVY', label: 'โจมตีหนัก', hold: ['RT'] },
        wheelSlot('MELEE', 'มือเปล่า / อาวุธประชิด', 'RS_DOWN'), wheelSlot('SHOTGUN', 'ลูกซอง', 'RS_DOWN', 'RS_LEFT'),
        wheelSlot('HEAVYGUN', 'อาวุธหนัก', 'RS_LEFT'), wheelSlot('THROWN', 'อาวุธขว้าง', 'RS_UP', 'RS_LEFT'),
        wheelSlot('PISTOL', 'ปืนพก', 'RS_UP'), wheelSlot('SMG', 'ปืนกลมือ', 'RS_UP', 'RS_RIGHT'),
        wheelSlot('RIFLE', 'ไรเฟิลจู่โจม', 'RS_RIGHT'), wheelSlot('SNIPER', 'สไนเปอร์', 'RS_DOWN', 'RS_RIGHT'),
      ],
      drive: [VEHICLE_OUT, { id: 'DRIVEBY', label: 'ยิงจากในรถ', hold: ['LB', 'RB'] }, SPECIAL],
      fly: [VEHICLE_OUT],
    },
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, ...SYSTEM,
      A: ['ShiftLeft', 'Enter'], B: ['KeyR', 'Backspace'], X: ['Space'], Y: ['KeyY'],
      LB: ['Tab'], RB: ['KeyQ'], LS: ['ControlLeft'], RS: ['KeyC'],
      UP: ['ArrowUp', 'Mouse1'], DOWN: ['ArrowDown', 'AltLeft'], LEFT: ['ArrowLeft'], RIGHT: ['ArrowRight', 'KeyE'],
      VIEW: ['KeyV'],
      VEHICLE: ['KeyF'], THROW: ['KeyG'], SPECIAL: ['CapsLock'], HEAVY: ['KeyO'], NEXT: ['WheelUp'], PREV: ['WheelDown'],
      MELEE: ['Digit1', 'Digit2'], SHOTGUN: ['Digit3'], HEAVYGUN: ['Digit4'], THROWN: ['Digit5'],
      PISTOL: ['Digit6'], SMG: ['Digit7'], RIFLE: ['Digit8'], SNIPER: ['Digit9'],
    },
    drive: {
      ...LOOK, ...SYSTEM,
      RT: ['KeyW'], LT: ['KeyS'], LS_LEFT: ['KeyA'], LS_RIGHT: ['KeyD'], LS_UP: ['ShiftLeft'], LS_DOWN: ['ControlLeft'],
      LB: ['Mouse2'], RB: ['Space'], Y: ['KeyY'], X: ['Tab', 'WheelUp', 'WheelDown'], A: ['KeyX', 'Enter'], B: ['KeyR', 'Backspace'],
      LS: ['KeyE'], RS: ['KeyC'],
      UP: ['ArrowUp', 'Mouse1'], DOWN: ['ArrowDown', 'AltLeft'], LEFT: ['ArrowLeft', 'KeyQ'], RIGHT: ['ArrowRight', 'KeyH'],
      VIEW: ['KeyV'],
      VEHICLE: ['KeyF'], DRIVEBY: ['Mouse0'], SPECIAL: ['CapsLock'],
    },
    fly: {
      ...LOOK, ...SYSTEM, ...PITCH_ROLL,
      RT: ['KeyW'], LT: ['KeyS'], LB: ['KeyA'], RB: ['KeyD'], A: ['Space', 'Mouse0', 'Enter'], X: ['Tab', 'WheelUp', 'WheelDown'],
      B: ['KeyR', 'Backspace'], Y: ['KeyY'], LS: ['KeyG'], RS: ['KeyC'],
      UP: ['Mouse1'], DOWN: ['AltLeft'], LEFT: ['KeyQ'], RIGHT: ['KeyE', 'KeyH'], VIEW: ['KeyV'],
      VEHICLE: ['KeyF'],
    },
  },
  gta6: {
    name: 'GTA VI', escMenu: true,
    radial: { foot: ['LB', 'LEFT', 'DOWN', 'RIGHT'], drive: ['LB', 'LEFT', 'DOWN', 'RIGHT'] },
    extras: {
      foot: [
        VEHICLE_IN, THROW(['LT', 'RB'], 500), { ...SPECIAL, label: 'Focus' },
        { id: 'NEXT', label: 'สลับอาวุธ / ซูมเข้า', steps: [[['LT'], 200], [['LT', 'Y'], 100]], aim: ['UP'] },
        { id: 'PREV', label: 'สลับอาวุธ / ซูมออก', steps: [[['LT'], 200], [['LT', 'Y'], 100]], aim: ['DOWN'] },
      ],
      drive: [VEHICLE_OUT],
      fly: [VEHICLE_OUT],
    },
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, ...SYSTEM,
      A: ['Space', 'Enter'], B: ['ControlLeft', 'Backspace'], X: ['KeyR', 'KeyO'], Y: ['KeyE'],
      LB: ['Tab'], RB: ['KeyQ'], LS: ['ShiftLeft'], RS: ['KeyC'],
      UP: ['ArrowUp', 'Mouse1'], DOWN: ['ArrowDown', 'AltLeft'], LEFT: ['ArrowLeft'], RIGHT: ['ArrowRight'],
      VIEW: ['KeyM', 'KeyV'],
      VEHICLE: ['KeyF'], THROW: ['KeyG'], SPECIAL: ['CapsLock'], NEXT: ['WheelUp'], PREV: ['WheelDown'],
    },
    drive: {
      ...LOOK, ...SYSTEM,
      RT: ['KeyW'], LT: ['KeyS'], LS_LEFT: ['KeyA'], LS_RIGHT: ['KeyD'], LS_UP: ['ShiftLeft'], LS_DOWN: ['ControlLeft'],
      RB: ['Mouse0'], LB: ['Tab'], A: ['Space', 'Enter'], B: ['KeyH', 'KeyX', 'Backspace'], X: ['KeyR'], Y: ['KeyY'],
      LS: ['KeyE'], RS: ['KeyC'],
      UP: ['ArrowUp', 'Mouse1'], DOWN: ['ArrowDown', 'AltLeft'], LEFT: ['ArrowLeft', 'KeyQ'], RIGHT: ['ArrowRight'],
      VIEW: ['KeyM', 'KeyV'],
      VEHICLE: ['KeyF'],
    },
    fly: {
      ...LOOK, ...SYSTEM, ...PITCH_ROLL,
      RT: ['KeyW'], LT: ['KeyS'], X: ['KeyA'], B: ['KeyD', 'Backspace'], RB: ['Space', 'Mouse0'], LB: ['Tab'],
      A: ['Enter'], Y: ['KeyY'], LS: ['KeyG'], RS: ['KeyC'],
      UP: ['Mouse1'], DOWN: ['AltLeft'], LEFT: ['KeyQ'], RIGHT: ['KeyE'], VIEW: ['KeyM', 'KeyV'],
      VEHICLE: ['KeyF'],
    },
  },
  cod: {
    name: 'Call of Duty',
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, ...SYSTEM,
      A: ['Space', 'Enter'], B: ['KeyC', 'ControlLeft', 'Backspace'], X: ['KeyR', 'KeyF'], Y: ['Digit1', 'WheelUp', 'WheelDown'],
      LB: ['KeyQ'], RB: ['KeyG'], LS: ['ShiftLeft'], RS: ['KeyV', 'Mouse1'],
      UP: ['ArrowUp', 'KeyT'], DOWN: ['ArrowDown', 'KeyB'], LEFT: ['ArrowLeft', 'Digit3'], RIGHT: ['ArrowRight', 'Digit4'],
      VIEW: ['Tab'],
    },
  },
  deadspace: {
    name: 'Dead Space',
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, ...SYSTEM,
      A: ['KeyE', 'Enter'], B: ['KeyF', 'Backspace'], X: ['KeyR'], Y: ['KeyC'],
      LB: ['KeyQ'], RB: ['Space'], LS: ['ShiftLeft'], RS: ['KeyX', 'Mouse1'],
      UP: ['ArrowUp', 'Digit1', 'WheelUp'], RIGHT: ['ArrowRight', 'Digit2'], DOWN: ['ArrowDown', 'Digit3', 'WheelDown'], LEFT: ['ArrowLeft', 'Digit4'],
      VIEW: ['Tab'],
    },
  },
  battlefield: {
    name: 'Battlefield 6',
    foot: {
      ...MOVE, ...LOOK, ...SHOOT, ...SYSTEM,
      A: ['Space', 'Enter'], B: ['KeyC', 'ControlLeft', 'Backspace'], X: ['KeyR', 'KeyE'], Y: ['Digit1', 'WheelUp', 'WheelDown'],
      LB: ['KeyQ'], RB: ['KeyG'], LS: ['ShiftLeft'], RS: ['KeyF', 'Mouse1'],
      UP: ['ArrowUp', 'KeyX'], DOWN: ['ArrowDown', 'KeyT'], LEFT: ['ArrowLeft', 'Digit3'], RIGHT: ['ArrowRight', 'Digit4'],
      VIEW: ['Tab', 'KeyM'],
    },
    drive: {
      ...LOOK, ...SYSTEM,
      RT: ['KeyW'], LT: ['KeyS'], LS_LEFT: ['KeyA'], LS_RIGHT: ['KeyD'], LS_UP: ['ArrowUp'], LS_DOWN: ['ArrowDown'],
      A: ['KeyF', 'Enter'], B: ['Space', 'Backspace'], X: ['KeyE'], Y: ['Digit1', 'WheelUp', 'WheelDown'],
      LB: ['Mouse2'], RB: ['Mouse0'], LS: ['ShiftLeft'], RS: ['KeyV', 'Mouse1'],
      UP: ['KeyQ'], DOWN: ['KeyT'], LEFT: ['ArrowLeft', 'Digit3'], RIGHT: ['ArrowRight', 'Digit4'],
      VIEW: ['Tab', 'KeyM'],
    },
  },
};

const LIMITS = {
  dpi: [100, 12800], cm360: [8, 100], vertical: [0.3, 3], adsScale: [0.2, 2], smoothing: [0, 0.8],
  deadzone: [0, 0.5], maxTurn: [40, 1500], curve: [0.5, 4], adsTurn: [10, 1500],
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

function sanitizeProfile(id, input) {
  const preset = PROFILES[id];
  const src = isObject(input) ? { ...input } : {};
  // Bindings saved from an older preset of this game are replaced; calibration is kept.
  const rev = preset.rev ?? 1;
  if ((src.rev ?? 1) < rev) for (const name of LAYERS) delete src[name];

  const appUsed = new Set();
  const givenApp = isObject(src.app) ? { ...src.app } : {};
  // Without a toggle there is no way to start capturing.
  if (!Array.isArray(givenApp.TOGGLE) || !givenApp.TOGGLE.some(isValidCode)) delete givenApp.TOGGLE;
  // A shortcut added by an update must not take a key the user already bound to a control.
  const taken = LAYERS.flatMap((name) => (isObject(src[name]) ? Object.values(src[name]).flat() : []));
  for (const { id: action } of APP_ACTIONS) {
    if (action !== 'TOGGLE' && !Array.isArray(givenApp[action])) givenApp[action] = APP[action].filter((c) => !taken.includes(c));
  }
  const app = fillBindings(APP_ACTIONS.map((a) => a.id), givenApp, APP, appUsed);

  const extras = preset.extras ?? {};
  const layer = (name) => {
    if (!preset[name]) return null;
    const ids = [...ACTIONS, ...(extras[name] ?? [])].map((a) => a.id);
    return fillBindings(ids, isObject(src[name]) ? src[name] : {}, preset[name], new Set(appUsed));
  };

  const m = isObject(src.mouse) ? src.mouse : {};
  const mouse = { ...MOUSE };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (Number.isFinite(m[key])) mouse[key] = Math.min(max, Math.max(min, m[key]));
  }
  for (const key of ['invertY', 'calibrated']) if (typeof m[key] === 'boolean') mouse[key] = m[key];

  return {
    name: preset.name, rev, escMenu: !!preset.escMenu, radial: preset.radial ?? {}, extras,
    app, foot: layer('foot'), drive: layer('drive'), fly: layer('fly'), mouse,
  };
}

/** Version 1 had one flat set of bindings; keep it as the general profile. */
function upgrade(src) {
  if (!isObject(src.bindings) || isObject(src.profiles)) return src;
  const { TOGGLE, ...foot } = src.bindings;
  return { active: 'general', profiles: { general: { app: { TOGGLE }, foot, mouse: { invertY: src.mouse?.invertY } } } };
}

/** Turn untrusted input (disk, import, IPC) into a complete, conflict-free config. */
function sanitize(input) {
  const src = upgrade(isObject(input) ? input : {});
  const given = isObject(src.profiles) ? src.profiles : {};
  return {
    version: 2,
    active: Object.hasOwn(PROFILES, src.active) ? src.active : 'general',
    profiles: Object.fromEntries(Object.keys(PROFILES).map((id) => [id, sanitizeProfile(id, given[id])])),
  };
}

module.exports = { ACTIONS, APP_ACTIONS, LIMITS, RESERVED, MAX_PER_ACTION, sanitize };
