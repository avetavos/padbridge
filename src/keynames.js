'use strict';

// Names for KeyboardEvent.code values and mouse inputs; anything missing is derived from the code.
const FULL = {
  Mouse0: 'คลิกซ้าย', Mouse1: 'คลิกกลาง', Mouse2: 'คลิกขวา', Mouse3: 'เมาส์ 4', Mouse4: 'เมาส์ 5',
  WheelUp: 'ล้อขึ้น', WheelDown: 'ล้อลง',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  ShiftLeft: 'Shift ซ้าย', ShiftRight: 'Shift ขวา', ControlLeft: 'Ctrl ซ้าย', ControlRight: 'Ctrl ขวา',
  Escape: 'Esc', CapsLock: 'Caps Lock', AltLeft: 'Alt ซ้าย', AltRight: 'Alt ขวา',
  Backslash: '\\', Slash: '/', Period: '.', Comma: ',', Semicolon: ';', Quote: "'", Backquote: '`',
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=',
};

// Small buttons on the drawing only have room for about three characters.
const SHORT = {
  Mouse0: 'M1', Mouse1: 'M3', Mouse2: 'M2', Mouse3: 'M4', Mouse4: 'M5', WheelUp: 'ล้อ↑', WheelDown: 'ล้อ↓',
  Space: 'Spc', Enter: 'Ent', Backspace: 'Bsp', Delete: 'Del', Insert: 'Ins', PageUp: 'PgU', PageDown: 'PgD',
  ShiftLeft: 'Shf', ShiftRight: 'Shf', ControlLeft: 'Ctl', ControlRight: 'Ctl', AltLeft: 'Alt', AltRight: 'Alt',
};

// The pictures in keys.svg go by these names, or else by the full one.
const PICTURES = {
  Mouse0: 'M1', Mouse1: 'M3', Mouse2: 'M2', Mouse3: 'M4', Mouse4: 'M5', WheelUp: 'ล้อ↑', WheelDown: 'ล้อ↓',
  Enter: '↵', Backspace: '⌫', PageUp: 'PgUp', PageDown: 'PgDn', CapsLock: 'Caps',
  ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt',
};

const MAC = { ControlLeft: 'control ซ้าย', ControlRight: 'control ขวา', AltLeft: 'option ซ้าย', AltRight: 'option ขวา' };

/** The names and the pictures, `file`, for what is drawn over the game. A Mac prints other words on some keys. */
function forComputer(platform, file) {
  const keys = { full: FULL, short: SHORT, pictures: PICTURES };
  // Its pictures are at the end of keys.svg, and the last one of a name counts.
  return platform === 'darwin' ? { keys: { ...keys, full: { ...FULL, ...MAC } }, file: file.replaceAll(' mac"', '"') } : { keys, file };
}

module.exports = { full: FULL, short: SHORT, pictures: PICTURES, forComputer };
