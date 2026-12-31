'use strict';
const $ = (sel) => document.querySelector(sel);
const api = window.padbridge;

// Order of the buttons in the Gamepad API.
const PAD = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

let meta;                 // commands, buttons, limits, key names, ... from the main process
let config;
let tab = 'foot';         // the situation whose keys are shown, or 'app' for PadBridge's own shortcuts
let commands;             // those on this tab, by id
let listening = null;     // { id, index } while waiting for a new key
const tested = new Set(); // commands on this tab that were tried
let rows = new Map();     // command id -> { node, state }
let padButtons;           // parts of the controller drawing
let mouseInputs;

const profile = () => config.profiles[config.active];
const groupsOf = (id) => (id === 'app' ? { ใช้ได้ทุกเวลา: meta.appActions } : meta.commands[id].groups);
const keysOf = (p, id) => (id === 'app' ? p.app : p.keys[id]);
const codesOf = (id) => keysOf(profile(), tab)[id];
const keyName = (code) => meta.keys.full[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
const shortName = (code) => meta.keys.short[code] ?? keyName(code).slice(0, 4);
const appKey = (id) => (profile().app[id][0] ? keyName(profile().app[id][0]) : '(ยังไม่ได้ตั้งปุ่ม)');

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

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function notify(text, warn = false) {
  $('#notice').textContent = text;
  $('#notice').classList.toggle('warn', warn);
}

// ── Commands and their keys ──
function showTab(id) {
  tab = id;
  tested.clear();
  rows = new Map();
  commands = new Map(Object.values(groupsOf(id)).flat().map((command) => [command.id, command]));
  $('#list').replaceChildren(...Object.entries(groupsOf(id)).flatMap(([title, group]) => [
    el('h3', { textContent: title }),
    ...group.map((command) => {
      const row = { node: el('div'), state: '' };
      rows.set(command.id, row);
      return row.node;
    }),
  ]));
  $('#list').scrollTop = 0;
  for (const button of $('#tabs').children) button.ariaPressed = String(button.dataset.tab === id);
  const openers = [...new Set(Object.values(meta.commands).flatMap(({ groups }) => Object.values(groups).flat())
    .filter(({ opens }) => opens === id && id !== 'phone').map((command) => command.id))];
  const keys = openers.flatMap((opener) => profile().keys.drive[opener] ?? profile().keys.foot[opener] ?? []).slice(0, 1);
  $('#when').textContent = id === 'app' ? 'ปุ่มของ PadBridge เอง ใช้ได้ทุกสถานการณ์'
    : (keys.length ? `ใช้ตอนกด ${keyName(keys[0])} ค้าง ` : '') + meta.commands[id].when;
  render();
}

function render() {
  for (const command of commands.values()) {
    const row = rows.get(command.id);
    const state = JSON.stringify([codesOf(command.id), listening?.id === command.id ? listening.index : null]);
    if (row.state === state) continue;
    const node = renderRow(command);
    row.node.replaceWith(node);
    rows.set(command.id, { node, state });
  }
  for (const button of padButtons) renderPadLabel(button);

  const { mouse } = profile();
  for (const input of mouseInputs) {
    const value = mouse[input.dataset.m];
    if (input.type === 'checkbox') input.checked = value;
    else if (input.valueAsNumber !== +value.toFixed(2)) input.value = +value.toFixed(2);
    if (input.type === 'range') input.nextElementSibling.value = value.toFixed(2);
  }
  for (const node of document.querySelectorAll('[data-key]')) node.textContent = appKey(node.dataset.key);
  $('#calSummary').textContent = mouse.calibrated ? 'ความเร็วกล้องของเกม: วัดแล้ว' : 'ความเร็วกล้องของเกม: ยังไม่ได้วัด ใช้ค่าประมาณ';
  $('#calState').textContent = mouse.calibrated
    ? `วัดความเร็วกล้องแล้ว เมาส์หมุนครบรอบที่ ${mouse.cm360} ซม.`
    : `เมื่อเข้าเกมแล้ว กด ${appKey('CALIBRATE')} เพื่อวัดความเร็วกล้อง เมาส์จะเล็งแม่นหลังวัดเสร็จ`;
  renderCapture();
  requestTick();
}

function renderRow({ id, label, keys }) {
  const codes = codesOf(id);
  const isListening = (index) => listening?.id === id && listening.index === index;
  const slot = (index, text, className, name) => el('button', {
    className: isListening(index) ? `${className} listening` : className,
    textContent: isListening(index) ? 'กดปุ่มใหม่ (Esc ยกเลิก)' : text,
    ariaLabel: name,
    onclick: () => listen(id, index),
  });
  const chips = codes.map((code, i) => {
    const chip = el('span', { className: 'chip' }, slot(i, keyName(code), '', `เปลี่ยน ${keyName(code)} ของ ${label}`));
    if (id !== 'TOGGLE' || codes.length > 1) {
      chip.append(el('button', {
        className: 'x', textContent: '×', ariaLabel: `ลบ ${keyName(code)} จาก ${label}`,
        onclick: () => removeKey(id, i),
      }));
    }
    return chip;
  });
  if (codes.length < meta.maxPerAction) chips.push(slot(codes.length, '+', 'add', `เพิ่มปุ่มให้ ${label}`));
  return el('div', { className: codes.length || !keys.length ? 'row' : 'row unbound' }, el('b', { textContent: label }), el('div', { className: 'chips' }, ...chips));
}

/** The command on this tab that presses just this button of the controller. */
const commandFor = (button) => [...commands.values()].find(({ hold, tap }) => (hold ?? tap)?.join() === button);
function renderPadLabel(button) {
  const id = button.dataset.a;
  const command = commandFor(id);
  const code = command && codesOf(command.id)[0];
  const full = button.querySelector('.full');
  const short = button.querySelector('.short');
  if (full) full.textContent = code ? keyName(code) : '–';
  if (short) short.textContent = code ? shortName(code) : '–';
  const name = meta.buttons.find((b) => b.id === id).label;
  const text = command ? `${name}: ${command.label}${code ? ` (${keyName(code)})` : ''}` : `${name}: ไม่มีปุ่มที่กดเดี่ยวๆ ในสถานการณ์นี้`;
  button.querySelector('title').textContent = text;
  button.setAttribute('aria-label', text);
  button.classList.toggle('none', !code);
}

async function removeKey(id, index) {
  const code = codesOf(id)[index];
  const { label } = commands.get(id);
  if (!await edit((p) => { keysOf(p, tab)[id].splice(index, 1); })) return;
  const empty = !codesOf(id).length;
  notify(empty ? `"${label}" ยังไม่มีปุ่ม` : `ลบ ${keyName(code)} ออกจาก "${label}" แล้ว`, empty);
}

// ── Rebinding: wait for the next key, mouse button or wheel notch ──
function listen(id, index) {
  listening = { id, index };
  document.documentElement.dataset.rebinding = '1';
  render();
  notify(`กดปุ่มใหม่สำหรับ "${commands.get(id).label}"`);
  rows.get(id).node.scrollIntoView({ block: 'nearest' });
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
  const { label } = commands.get(id);
  stopListening();
  if (codesOf(id).includes(code)) { render(); notify(`${keyName(code)} เป็นปุ่มของ "${label}" อยู่แล้ว`); return; }

  // Shortcuts of the app must be free everywhere, and a command's key within its own situation.
  const places = tab === 'app' ? ['app', ...Object.keys(meta.commands)] : ['app', tab];
  const owners = places.flatMap((place) => Object.values(groupsOf(place)).flat()
    .filter((command) => keysOf(profile(), place)[command.id].includes(code)).map((command) => ({ place, command })));
  if (owners.some(({ command }) => command.id === 'TOGGLE') && profile().app.TOGGLE.length === 1) {
    render();
    notify(`${keyName(code)} เป็นปุ่มเริ่ม/หยุดปุ่มเดียวที่เหลือ เพิ่มปุ่มอื่นให้ก่อน`, true);
    return;
  }
  const saved = await edit((p) => {
    for (const { place, command } of owners) {
      const keys = keysOf(p, place);
      keys[command.id] = keys[command.id].filter((c) => c !== code);
    }
    keysOf(p, tab)[id][index] = code;
  });
  if (!saved) return;
  const emptied = owners.some(({ place, command }) => !keysOf(profile(), place)[command.id].length);
  notify(`"${label}" ใช้ ${keyName(code)} แล้ว` +
    (owners.length ? ` ย้ายมาจาก "${owners[0].command.label}"${emptied ? ' ซึ่งตอนนี้ยังไม่มีปุ่ม' : ''}` : ''), emptied);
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
function renderCapture() {
  const on = !!document.pointerLockElement;
  $('#start').hidden = on;
  $('#status').textContent = on ? `กำลังทดสอบ กด ${appKey('TOGGLE')} หรือ Esc เพื่อหยุด`
    : 'กดคีย์บอร์ดหรือคลิกที่ว่างดูได้เลย กดเริ่มเพื่อทดสอบการขยับเมาส์';
}
document.addEventListener('pointerlockchange', renderCapture);

window.addEventListener('padinput', ({ detail: { code, action, id, label } }) => {
  if (action === 'TOGGLE') return;
  const name = action ? meta.appActions.find((a) => a.id === action).label : label;
  $('#status').textContent = name ? `${keyName(code)} → ${name}` : `${keyName(code)} ไม่ได้ใช้ในสถานการณ์นี้`;
  if (id && rows.has(id)) {
    tested.add(id);
    rows.get(id).node.scrollIntoView({ block: 'nearest' });
  }
});
window.addEventListener('padlayer', ({ detail }) => { if (config && detail !== tab) showTab(detail); });

function pressedButtons(pad) {
  const on = new Set(PAD.filter((_, i) => pad.buttons[i].pressed));
  const [lx, ly, rx, ry] = pad.axes;
  for (const [stick, x, y] of [['LS', lx, ly], ['RS', rx, ry]]) {
    if (x < -0.35) on.add(`${stick}_LEFT`);
    if (x > 0.35) on.add(`${stick}_RIGHT`);
    if (y < -0.35) on.add(`${stick}_UP`);
    if (y > 0.35) on.add(`${stick}_DOWN`);
  }
  return on;
}
const setup = $('#setup');
let sticks;
let frame = null;

function requestTick() {
  if (!setup.hidden && frame === null) frame = requestAnimationFrame(tick);
}
function tick() {
  frame = null;
  if (setup.hidden) return;
  const pad = navigator.getGamepads().find(Boolean);
  // Mouse smoothing needs regular samples during capture. Otherwise wake on input.
  if (document.pointerLockElement || window.hasPendingPadInput()) requestTick();
  const on = pressedButtons(pad);
  for (const button of padButtons) button.classList.toggle('on', on.has(button.dataset.a));
  sticks.forEach((stick, i) => stick.setAttribute('transform', `translate(${pad.axes[i * 2] * 11} ${pad.axes[i * 2 + 1] * 11})`));
  const active = new Set(window.activeCommands());
  for (const [id, { node }] of rows) {
    node.classList.toggle('on', active.has(id));
    node.classList.toggle('tested', tested.has(id));
  }
  $('#progress').textContent = tab === 'app' ? '' : `ลองแล้ว ${tested.size}/${rows.size}`;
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
  sticks = ['LS', 'RS'].map((id) => $(`.pad [data-a="${id}"] .cap`));
  for (const button of padButtons) {
    const pick = () => {
      const command = commandFor(button.dataset.a);
      if (command) listen(command.id, 0);
      else notify('ปุ่มนี้ไม่มีคำสั่งที่กดเดี่ยวๆ ในสถานการณ์นี้ เลือกคำสั่งจากรายการแทน');
    };
    button.onclick = pick;
    button.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  }
  const tabs = [...Object.entries(meta.commands).map(([id, { name }]) => [id, name]), ['app', 'โปรแกรม']];
  $('#tabs').append(...tabs.map(([id, name]) => {
    const button = el('button', { textContent: name, onclick: () => {
      if (listening) cancelListening();
      if (id !== 'app') window.setPadLayer(id);
      if (id !== tab) showTab(id);
    } });
    button.dataset.tab = id;
    return button;
  }));

  api.onChange((next) => { config = next; if (!listening) render(); });
  for (const button of document.querySelectorAll('nav [data-view]')) button.onclick = () => show(button.dataset.view);
  $('#goSetup').onclick = () => show('setup');
  $('#play').onclick = () => api.play();
  $('#showLog').onclick = () => api.showLog();
  $('#start').onclick = () => { $('#start').blur(); window.startCapture(); };
  $('#clear').onclick = () => { tested.clear(); requestTick(); };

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
    render();
    notify('คืนค่าปุ่มและเมาส์แล้ว');
  };

  showTab('foot');
  show('home');
}
main();
