'use strict';
const $ = (sel) => document.querySelector(sel);
const api = window.padbridge;

const GROUPS = {
  face: 'ปุ่มหลัก', shoulder: 'ไหล่และไก', left: 'ก้านซ้าย', right: 'ก้านขวา (เมาส์คุมก้านนี้อยู่แล้ว)',
  dpad: 'D-pad', system: 'ปุ่มระบบ', game: 'คำสั่งแบบ PC', app: 'โปรแกรม',
};
const PREFIX = { left: 'ก้านซ้าย ', right: 'ก้านขวา ', dpad: 'D-pad ' };
const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

const keyName = (code) => meta.keys.full[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
const shortName = (code) => meta.keys.short[code] ?? keyName(code).slice(0, 4);

let meta;                 // actions, limits, reserved, maxPerAction
let config;
let layer = 'foot';       // which set of bindings is shown: 'foot', 'drive' or 'fly'
let byId;                 // action id -> action
let listening = null;     // { id, index } while waiting for a new key
const tested = new Set();
let padButtons, padById;   // populated after the controller drawing loads
let mouseInputs;

const profile = () => config.profiles[config.active];
const isApp = (id) => byId[id].group === 'app';
const codesOf = (id) => (isApp(id) ? profile().app : profile()[layer])[id];
/** Edit a copy of the current profile, then save it. */
async function edit(change) {
  const next = structuredClone(config);
  change(next.profiles[next.active]);
  try {
    config = await api.save(next);
  } catch {
    render();
    notify('บันทึกไม่สำเร็จ ลองอีกครั้ง', true);
    return false;
  }
  render();
  return true;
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
  return [...meta.actions, ...extras, ...meta.appActions];
}
function renderMappings() {
  const actions = allActions();
  byId = Object.fromEntries(actions.map((a) => [a.id, a]));
  const groups = new Map();
  for (const action of actions) {
    if (!groups.has(action.group)) groups.set(action.group, [el('h3', { textContent: GROUPS[action.group] })]);
    groups.get(action.group).push(renderRow(action));
  }
  $('#list').replaceChildren(...[...groups.values()].flat());
  for (const button of padButtons) renderPadLabel(button);
  for (const button of document.querySelectorAll('[data-layer]')) button.ariaPressed = String(button.dataset.layer === layer);
}

function renderPadLabel(button) {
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

// IPC returns new arrays even for unchanged bindings. Within the same layer,
// replace only the rows that changed or entered or left rebinding mode.
let rendered = {};
function render() {
  const { mouse, app } = profile();
  const bindings = { ...profile()[layer], ...app };
  if (layer !== rendered.layer) {
    renderMappings();
  } else {
    for (const [id, action] of Object.entries(byId)) {
      const before = rendered.bindings[id];
      const codes = bindings[id];
      const changed = codes.length !== before.length || codes.some((code, i) => code !== before[i]);
      if (changed || id === listening?.id || id === rendered.listening?.id) {
        $(`[data-row="${id}"]`).replaceWith(renderRow(action));
      }
      if (changed && padById.has(id)) renderPadLabel(padById.get(id));
    }
  }
  rendered = { layer, bindings, listening };
  for (const input of mouseInputs) {
    const value = mouse[input.dataset.m];
    if (input.type === 'checkbox') input.checked = value;
    else if (input.valueAsNumber !== +value.toFixed(2)) input.value = +value.toFixed(2);
    if (input.type === 'range' && input.nextElementSibling.value !== value.toFixed(2)) input.nextElementSibling.value = value.toFixed(2);
  }
  const calKey = app.CALIBRATE.length ? keyName(app.CALIBRATE[0]) : 'ปุ่มวัดความเร็วกล้อง (ยังไม่ได้ตั้ง)';
  $('#calKey').textContent = calKey;
  $('#calSummary').textContent = mouse.calibrated ? 'ความเร็วกล้องของเกม: วัดแล้ว' : 'ความเร็วกล้องของเกม: ยังไม่ได้วัด ใช้ค่าประมาณ';
  $('#calState').textContent = mouse.calibrated
    ? `วัดความเร็วกล้องแล้ว เมาส์หมุนครบรอบที่ ${mouse.cm360} ซม.`
    : `เมื่อเข้าเกมแล้ว กด ${calKey} เพื่อวัดความเร็วกล้อง เมาส์จะเล็งแม่นหลังวัดเสร็จ`;
  renderCapture();
  requestTick();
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
  const saved = await edit((p) => { (isApp(id) ? p.app : p[layer])[id].splice(index, 1); });
  if (!saved) return;
  clearTests(id);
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
  const saved = await edit((p) => {
    // App shortcuts must be free in every layer.
    const maps = isApp(id) ? [p.app, p.foot, p.drive, p.fly] : [p.app, p[layer]];
    for (const map of maps) {
      for (const a of Object.keys(map)) if (a !== id) map[a] = map[a].filter((c) => c !== code);
    }
    (isApp(id) ? p.app : p[layer])[id][index] = code;
  });
  if (!saved) return;
  clearTests(id, owner);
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
  if (detail === layer) { requestTick(); return; }
  layer = detail;
  clearTests();
  if (config) render();
  if (document.pointerLockElement) $('#status').textContent = `สลับเป็นโหมด${{ foot: 'เดินเท้า', drive: 'ยานพาหนะ', fly: 'บิน' }[layer]}`;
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
const setup = $('#setup');
const progress = $('#progress');
let leftStick, rightStick;
let frame = null;
let lastPad = null;

function requestTick() {
  if (!setup.hidden && frame === null) frame = requestAnimationFrame(tick);
}
function clearTests(...ids) {
  if (ids.length) for (const id of ids) tested.delete(id);
  else tested.clear();
  lastPad = null;   // refresh highlights even if inputs have not changed
  requestTick();
}
function moveStick(cap, axes, offset) {
  const x = axes[offset];
  const y = axes[offset + 1];
  if (x === lastPad?.axes[offset] && y === lastPad?.axes[offset + 1]) return;
  cap.setAttribute('transform', `translate(${x * 11} ${y * 11})`);
}
function tick() {
  frame = null;
  if (setup.hidden) return;
  const pad = navigator.getGamepads().find(Boolean);
  // Mouse smoothing needs regular samples during capture. Otherwise wake on input.
  if (document.pointerLockElement || window.hasPendingPadInput()) requestTick();
  if (lastPad && pad.axes.every((v, i) => v === lastPad.axes[i]) &&
      pad.buttons.every((b, i) => b.pressed === lastPad.buttons[i].pressed)) return;

  const on = pressedActions(pad);
  for (const id of on) tested.add(id);
  for (const button of padButtons) {
    button.classList.toggle('on', on.has(button.dataset.a));
    button.classList.toggle('tested', tested.has(button.dataset.a));
  }
  moveStick(leftStick, pad.axes, 0);
  moveStick(rightStick, pad.axes, 2);
  const text = tested.size === padButtons.length
    ? `ผ่านครบ ${padButtons.length} ปุ่ม` : `ผ่าน ${tested.size}/${padButtons.length}`;
  if (progress.textContent !== text) progress.textContent = text;
  lastPad = pad;
}
window.addEventListener('keydown', (e) => { if (!e.repeat) requestTick(); }, true);
for (const type of ['keyup', 'mousedown', 'mouseup', 'blur']) {
  window.addEventListener(type, requestTick, true);
}
document.addEventListener('pointerlockchange', requestTick);

// ── Wiring ──
function show(view) {
  if (listening) cancelListening();
  for (const id of ['home', 'setup']) $(`#${id}`).hidden = id !== view;
  for (const button of document.querySelectorAll('nav [data-view]')) {
    button.toggleAttribute('aria-current', button.dataset.view === view);
  }
  requestTick();
}

async function main() {
  ({ config, ...meta } = await api.init());
  if (meta.nativeMouse) $('#nativeMouse').hidden = false;
  else $('#nativeMouse').remove();
  if (meta.nativeOCR) $('#hudOCR').hidden = false;
  else $('#hudOCR').remove();
  mouseInputs = document.querySelectorAll('[data-m]');

  $('.pad').innerHTML = meta.drawing;
  padButtons = document.querySelectorAll('.pad [data-a]');
  padById = new Map([...padButtons].map((button) => [button.dataset.a, button]));
  leftStick = padById.get('LS').querySelector('.cap');
  rightStick = padById.get('RS').querySelector('.cap');
  api.onChange((next) => { config = next; if (!listening) render(); });
  for (const button of document.querySelectorAll('nav [data-view]')) button.onclick = () => show(button.dataset.view);
  for (const button of document.querySelectorAll('[data-layer]')) button.onclick = () => window.setPadLayer(button.dataset.layer);
  $('#goSetup').onclick = () => show('setup');
  $('#play').onclick = () => api.play();
  $('#showLog').onclick = () => api.showLog();
  $('#start').onclick = () => { $('#start').blur(); window.startCapture(); };
  $('#clear').onclick = () => clearTests();
  for (const button of padButtons) {
    button.onclick = () => listen(button.dataset.a, 0);
    button.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      listen(button.dataset.a, 0);
    };
  }

  for (const input of mouseInputs) {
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
    clearTests();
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
    clearTests();
    render();
    notify('คืนค่าปุ่มและเมาส์แล้ว');
  };

  render();
  show('home');
}
main();
