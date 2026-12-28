'use strict';
const $ = (sel) => document.querySelector(sel);
const api = window.padbridge;

const GROUPS = {
  face: 'ปุ่มหลัก', shoulder: 'ไหล่และไก', left: 'ก้านซ้าย', right: 'ก้านขวา (เมาส์คุมก้านนี้อยู่แล้ว)',
  dpad: 'D-pad', system: 'ปุ่มระบบ', game: 'คำสั่งแบบ PC', app: 'โปรแกรม',
};
const PREFIX = { left: 'ก้านซ้าย ', right: 'ก้านขวา ', dpad: 'D-pad ' };
const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

const KEY_NAMES = {
  Mouse0: 'คลิกซ้าย', Mouse1: 'คลิกกลาง', Mouse2: 'คลิกขวา', Mouse3: 'เมาส์ 4', Mouse4: 'เมาส์ 5',
  WheelUp: 'ล้อขึ้น', WheelDown: 'ล้อลง',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  ShiftLeft: 'Shift ซ้าย', ShiftRight: 'Shift ขวา', ControlLeft: 'Ctrl ซ้าย', ControlRight: 'Ctrl ขวา',
  CapsLock: 'Caps Lock', AltLeft: 'Alt ซ้าย', AltRight: 'Alt ขวา',
  Backslash: '\\', Slash: '/', Period: '.', Comma: ',', Semicolon: ';', Quote: "'", Backquote: '`',
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=',
};
const keyName = (code) => KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');

// Small buttons on the drawing only have room for about three characters.
const SHORT_NAMES = {
  Mouse0: 'M1', Mouse1: 'M3', Mouse2: 'M2', Mouse3: 'M4', Mouse4: 'M5', WheelUp: 'ล้อ↑', WheelDown: 'ล้อ↓',
  Space: 'Spc', Enter: 'Ent', Backspace: 'Bsp', Delete: 'Del', Insert: 'Ins', PageUp: 'PgU', PageDown: 'PgD',
  ShiftLeft: 'Shf', ShiftRight: 'Shf', ControlLeft: 'Ctl', ControlRight: 'Ctl', AltLeft: 'Alt', AltRight: 'Alt',
};
const shortName = (code) => SHORT_NAMES[code] ?? keyName(code).slice(0, 4);

let meta;                 // actions, limits, reserved, maxPerAction
let config;
let layer = 'foot';       // which set of bindings is shown: 'foot', 'drive' or 'fly'
let byId;                 // action id -> action
let listening = null;     // { id, index } while waiting for a new key
const tested = new Set();

const profile = () => config.profiles[config.active];
const isApp = (id) => byId[id].group === 'app';
const codesOf = (id) => (isApp(id) ? profile().app : profile()[layer])[id];
/** Edit a copy of the current profile, then save it. */
async function edit(change) {
  const next = structuredClone(config);
  change(next.profiles[next.active]);
  config = await api.save(next);
  render();
}
const fullName = (id) => (PREFIX[byId[id].group] ?? '') + byId[id].label;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function notify(text, warn = false) {
  $('#notice').textContent = text;
  $('#notice').classList.toggle('warn', warn);
}

// ── Mapping list ──
function allActions() {
  const extras = (profile().extras[layer] ?? []).map((x) => ({ ...x, group: 'game' }));
  const app = meta.appActions.filter(({ id }) => (id !== 'LAYER' || profile().drive) && (id !== 'FLY' || profile().fly));
  return [...meta.actions, ...extras, ...app];
}
function render() {
  const actions = allActions();
  byId = Object.fromEntries(actions.map((a) => [a.id, a]));
  const groups = new Map();
  for (const action of actions) {
    if (!groups.has(action.group)) groups.set(action.group, [el('h3', { textContent: GROUPS[action.group] })]);
    groups.get(action.group).push(renderRow(action));
  }
  $('#list').replaceChildren(...[...groups.values()].flat());

  for (const button of document.querySelectorAll('.pad [data-a]')) {
    const id = button.dataset.a;
    const codes = codesOf(id);
    const full = button.querySelector('.full');
    const short = button.querySelector('.short');
    if (full) full.textContent = codes.length ? keyName(codes[0]) : 'ว่าง';
    if (short) short.textContent = codes.length ? shortName(codes[0]) : '–';
    const label = `${fullName(id)}: ${codes.map(keyName).join(', ') || 'ยังไม่ได้ตั้งปุ่ม'}`;
    button.querySelector('title').textContent = label;
    button.setAttribute('aria-label', label);
    button.classList.toggle('unbound', !codes.length);
  }
  const { mouse, drive, fly, name, app } = profile();
  for (const input of document.querySelectorAll('[data-m]')) {
    const value = mouse[input.dataset.m];
    if (input.type === 'checkbox') input.checked = value;
    else input.value = +value.toFixed(2);
    if (input.type === 'range') input.nextElementSibling.value = value.toFixed(2);
  }
  const calKey = app.CALIBRATE.length ? keyName(app.CALIBRATE[0]) : 'ปุ่มวัดความเร็วกล้อง (ยังไม่ได้ตั้ง)';
  $('#calKey').textContent = calKey;
  $('#calSummary').textContent = mouse.calibrated ? 'ความเร็วกล้องของเกม: วัดแล้ว' : 'ความเร็วกล้องของเกม: ยังไม่ได้วัด ใช้ค่าประมาณ';
  $('#mapTitle').textContent = name;
  $('#layers').hidden = !drive;
  $('[data-layer=fly]').hidden = !fly;
  for (const button of document.querySelectorAll('[data-layer]')) button.ariaPressed = String(button.dataset.layer === layer);

  const game = window.GAMES[config.active];
  $('#gameName').textContent = name;
  $('#about').textContent = game.about ?? '';
  $('#onlineNotice').textContent = game.notice ?? '';
  $('#heroArt').innerHTML = game.art;
  $('#tips').replaceChildren(...game.tips.map((textContent) => el('li', { textContent })));
  $('#calState').textContent = mouse.calibrated
    ? `วัดความเร็วกล้องแล้ว เมาส์หมุนครบรอบที่ ${mouse.cm360} ซม.`
    : `เมื่อเข้าเกมแล้ว กด ${calKey} เพื่อวัดความเร็วกล้อง เมาส์จะเล็งแม่นหลังวัดเสร็จ`;
  for (const tile of document.querySelectorAll('.tile')) tile.ariaPressed = String(tile.dataset.id === config.active);
  renderCapture();
}

function renderRow({ id, label }) {
  const codes = codesOf(id);
  const isListening = (index) => listening?.id === id && listening.index === index;
  const slot = (index, text, className, name) => el('button', {
    className: isListening(index) ? `${className} listening` : className,
    textContent: isListening(index) ? 'กดปุ่มใหม่ (Esc ยกเลิก)' : text,
    ariaLabel: name,
    onclick: () => listen(id, index),
  });
  const chips = codes.map((code, i) => {
    const chip = el('span', { className: 'chip' }, slot(i, keyName(code), '', `เปลี่ยน ${keyName(code)} ของ ${fullName(id)}`));
    if (id !== 'TOGGLE' || codes.length > 1) {
      chip.append(el('button', {
        className: 'x', textContent: '×', ariaLabel: `ลบ ${keyName(code)} จาก ${fullName(id)}`,
        onclick: () => removeKey(id, i),
      }));
    }
    return chip;
  });
  if (codes.length < meta.maxPerAction) chips.push(slot(codes.length, '+ เพิ่ม', 'add', `เพิ่มปุ่มให้ ${fullName(id)}`));
  const row = el('div', { className: 'row' }, el('b', { textContent: label }), el('div', { className: 'chips' }, ...chips));
  row.dataset.row = id;
  return row;
}

async function removeKey(id, index) {
  const code = codesOf(id)[index];
  tested.delete(id);
  await edit((p) => { (isApp(id) ? p.app : p[layer])[id].splice(index, 1); });
  const empty = !codesOf(id).length;
  notify(empty ? `${fullName(id)} ยังไม่มีปุ่ม` : `ลบ ${keyName(code)} ออกจาก ${fullName(id)} แล้ว`, empty);
}

// ── Rebinding: wait for the next key, mouse button or wheel notch ──
function listen(id, index) {
  listening = { id, index };
  document.documentElement.dataset.rebinding = '1';
  render();
  notify(`กดปุ่มใหม่สำหรับ ${fullName(id)}`);
  document.querySelector(`[data-row="${id}"]`).scrollIntoView({ block: 'nearest' });
}
function stopListening() {
  listening = null;
  delete document.documentElement.dataset.rebinding;
}
function cancelListening() {
  stopListening();
  render();
  notify('ยกเลิกแล้ว ปุ่มเดิมยังอยู่');
}
async function assign(code) {
  if (!code || meta.reserved.includes(code)) { notify('ปุ่มนี้ใช้ไม่ได้ ลองปุ่มอื่น', true); return; }
  const { id, index } = listening;
  stopListening();
  if (codesOf(id).includes(code)) { render(); notify(`${keyName(code)} เป็นปุ่มของ ${fullName(id)} อยู่แล้ว`); return; }
  const owner = Object.keys(byId).find((a) => codesOf(a).includes(code));
  if (owner === 'TOGGLE' && codesOf('TOGGLE').length === 1) {
    render();
    notify(`${keyName(code)} เป็นปุ่มเริ่ม/หยุดปุ่มเดียวที่เหลือ เพิ่มปุ่มอื่นให้ก่อน`, true);
    return;
  }
  await edit((p) => {
    // An app shortcut works in both layers, so it must be free in both.
    const maps = isApp(id) ? [p.app, p.foot, p.drive, p.fly] : [p.app, p[layer]];
    for (const map of maps.filter(Boolean)) {
      for (const a of Object.keys(map)) if (a !== id) map[a] = map[a].filter((c) => c !== code);
    }
    (isApp(id) ? p.app : p[layer])[id][index] = code;
  });
  tested.delete(id);
  tested.delete(owner);
  const emptied = owner && !codesOf(owner).length;
  notify(`${fullName(id)} ใช้ ${keyName(code)} แล้ว` +
    (owner ? ` (ย้ายมาจาก ${fullName(owner)}${emptied ? ' ซึ่งตอนนี้ยังไม่มีปุ่ม' : ''})` : ''), emptied);
}

let swallowClicksUntil = 0;
const capture = (type, fn) => window.addEventListener(type, fn, { capture: true, passive: false });
const eat = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
capture('keydown', (e) => {
  if (!listening) return;
  eat(e);
  if (e.repeat) return;
  if (e.code === 'Escape') cancelListening(); else assign(e.code);
});
capture('mousedown', (e) => {
  if (!listening) return;
  eat(e);
  swallowClicksUntil = Infinity;      // the click that follows belongs to the binding
  assign(`Mouse${e.button}`);
});
capture('mouseup', () => { if (swallowClicksUntil === Infinity) swallowClicksUntil = performance.now() + 50; });
capture('wheel', (e) => {
  if (!listening) return;
  eat(e);
  if (e.deltaY) assign(e.deltaY < 0 ? 'WheelUp' : 'WheelDown');
});
for (const type of ['click', 'auxclick', 'contextmenu']) {
  capture(type, (e) => { if (performance.now() < swallowClicksUntil) eat(e); });
}
window.addEventListener('blur', () => { if (listening) cancelListening(); });

// ── Tester: reads the same patched navigator.getGamepads() that the Xbox page reads ──
function idleStatus() {
  const missing = meta.actions.filter((a) => !codesOf(a.id).length).length;
  $('#status').textContent = missing ? `มี ${missing} ปุ่มที่ยังไม่ได้ตั้ง` : 'กดคีย์บอร์ดหรือคลิกที่ว่างดูได้เลย กดเริ่มเพื่อทดสอบการขยับเมาส์';
}
function renderCapture() {
  const on = !!document.pointerLockElement;
  $('#start').hidden = on;
  if (on) $('#status').textContent = `กำลังทดสอบ กด ${keyName(codesOf('TOGGLE')[0])} หรือ Esc เพื่อหยุด`;
  else idleStatus();
}
document.addEventListener('pointerlockchange', renderCapture);

window.addEventListener('padinput', ({ detail: { code, action } }) => {
  if (['LAYER', 'FLY', 'POINTER', 'VEHICLE'].includes(action)) return;      // they report themselves
  if (action !== 'TOGGLE') {
    $('#status').textContent = action ? `${keyName(code)} → ${fullName(action)}` : `${keyName(code)} ยังไม่ได้ผูกกับปุ่มใด`;
  }
});

window.addEventListener('padpointer', ({ detail: on }) => {
  $('#status').textContent = on ? 'โหมดเมนู: ขยับเมาส์ = D-pad, คลิกซ้าย = A, คลิกขวา = B' : 'กลับสู่โหมดเล่นเกม';
});
window.addEventListener('padlayer', ({ detail }) => {
  if (detail === layer) return;
  layer = detail;
  tested.clear();
  if (config) render();
  if (document.pointerLockElement) $('#status').textContent = `สลับเป็นโหมด${{ foot: 'เดินเท้า', drive: 'ขับรถ', fly: 'บิน' }[layer]}`;
});

function pressedActions(pad) {
  const on = new Set(BUTTONS.filter((_, i) => pad.buttons[i].pressed));
  const [lx, ly, rx, ry] = pad.axes;
  for (const [p, x, y] of [['LS', lx, ly], ['RS', rx, ry]]) {
    if (x < -0.35) on.add(`${p}_LEFT`);
    if (x > 0.35) on.add(`${p}_RIGHT`);
    if (y < -0.35) on.add(`${p}_UP`);
    if (y > 0.35) on.add(`${p}_DOWN`);
  }
  return on;
}
function moveStick(id, x, y) {
  $(`.pad [data-a="${id}"] .cap`).setAttribute('transform', `translate(${x * 20} ${y * 20})`);
}
function tick() {
  requestAnimationFrame(tick);
  if ($('#setup').hidden) return;
  const pad = navigator.getGamepads().find(Boolean);
  const on = pressedActions(pad);
  for (const id of on) tested.add(id);
  const buttons = document.querySelectorAll('.pad [data-a]');
  for (const button of buttons) {
    button.classList.toggle('on', on.has(button.dataset.a));
    button.classList.toggle('tested', tested.has(button.dataset.a));
  }
  moveStick('LS', pad.axes[0], pad.axes[1]);
  moveStick('RS', pad.axes[2], pad.axes[3]);
  $('#progress').textContent = tested.size === buttons.length
    ? `ผ่านครบ ${buttons.length} ปุ่ม` : `ผ่าน ${tested.size}/${buttons.length}`;
}

// ── Wiring ──
function show(view) {
  if (listening) cancelListening();
  for (const id of ['home', 'setup']) $(`#${id}`).hidden = id !== view;
  for (const button of document.querySelectorAll('nav [data-view]')) {
    button.toggleAttribute('aria-current', button.dataset.view === view);
  }
}
async function selectGame(active) {
  tested.clear();
  layer = 'foot';
  window.setPadLayer('foot');
  config = await api.save({ ...config, active });
  render();
}
function buildTiles() {
  $('#tiles').replaceChildren(...Object.entries(config.profiles).map(([id, { name }]) => {
    const tile = el('button', { className: 'tile', onclick: () => selectGame(id) });
    tile.dataset.id = id;
    tile.innerHTML = `<svg viewBox="0 0 320 180" aria-hidden="true">${window.GAMES[id].art}</svg>`;
    tile.append(el('span', { textContent: name }));
    return tile;
  }));
  // Left/right moves between tiles, like a console dashboard.
  $('#tiles').onkeydown = (e) => {
    const step = { ArrowLeft: 'previousElementSibling', ArrowRight: 'nextElementSibling' }[e.key];
    if (step) document.activeElement[step]?.focus();
  };
}

async function main() {
  ({ config, ...meta } = await api.init());

  api.onChange((next) => { config = next; if (!listening) render(); });
  buildTiles();
  for (const button of document.querySelectorAll('nav [data-view]')) button.onclick = () => show(button.dataset.view);
  for (const button of document.querySelectorAll('[data-layer]')) button.onclick = () => window.setPadLayer(button.dataset.layer);
  $('#goSetup').onclick = () => show('setup');
  $('#play').onclick = () => api.play();
  $('#start').onclick = () => { $('#start').blur(); window.startCapture(); };
  $('#clear').onclick = () => tested.clear();
  for (const button of document.querySelectorAll('.pad [data-a]')) {
    button.onclick = () => listen(button.dataset.a, 0);
    button.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      listen(button.dataset.a, 0);
    };
  }

  for (const input of document.querySelectorAll('[data-m]')) {
    const key = input.dataset.m;
    if (input.type !== 'checkbox') [input.min, input.max] = meta.limits[key];
    if (input.type === 'range') input.oninput = () => { input.nextElementSibling.value = input.valueAsNumber.toFixed(2); };
    input.onchange = () => {
      const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
      edit((p) => { p.mouse[key] = Number.isNaN(value) ? profile().mouse[key] : value; });
    };
  }

  $('#export').onclick = async () => { if (await api.exportFile()) notify('ส่งออกไฟล์ตั้งปุ่มแล้ว'); };
  $('#import').onclick = async () => {
    const result = await api.importFile();
    if (!result) return;
    if (result.error) { notify('ไฟล์นี้ไม่ใช่ไฟล์ตั้งปุ่มของ PadBridge', true); return; }
    config = result.config;
    tested.clear();
    render();
    notify('นำเข้าการตั้งปุ่มแล้ว');
  };
  let confirmTimer;
  $('#reset').onclick = async (e) => {
    const button = e.currentTarget;
    clearTimeout(confirmTimer);
    if (!button.dataset.confirm) {
      button.dataset.confirm = '1';
      button.textContent = 'กดอีกครั้งเพื่อยืนยัน';
      confirmTimer = setTimeout(() => { delete button.dataset.confirm; button.textContent = 'คืนค่าเริ่มต้น'; }, 3000);
      return;
    }
    delete button.dataset.confirm;
    button.textContent = 'คืนค่าเริ่มต้น';
    config = await api.reset(config.active);
    tested.clear();
    render();
    notify(`คืนค่าปุ่มและเมาส์ของ ${profile().name} แล้ว`);
  };

  render();
  show('home');
  requestAnimationFrame(tick);
}
main();
