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
let rows = new Map();     // command id -> { node, state }
let padButtons;           // parts of the controller drawing
let mouseInputs;

const profile = () => config.profiles[config.active];
const groupsOf = (id) => (id === 'app' ? { ใช้ได้ทุกเวลา: meta.appActions } : meta.commands[id].groups);
const keysOf = (p, id) => (id === 'app' ? p.app : p.keys[id]);
const codesOf = (id) => keysOf(profile(), tab)[id];
// Situations of play. An action that has the same name and keys in several of them is one to the player: it is changed in all.
const PLACES = ['foot', 'drive', 'fly'];
const TABS = { กำลังเล่น: PLACES, 'หน้าจอที่เปิดอยู่': ['menu', 'map', 'phone', 'camera', 'studio', 'xbox'], 'ตอนกดค้างหรือทำกิจกรรม': ['weapons', 'radio', 'markers', 'partner', 'scope', 'workout'], PadBridge: ['app'] };
const nameOf = (label) => label.split(' (')[0];
/** The other situations where this action is the same one, with the same keys. */
function twins(id) {
  if (!PLACES.includes(tab)) return [];
  return PLACES.filter((place) => {
    const twin = place !== tab && Object.values(groupsOf(place)).flat().find((command) => command.id === id);
    return twin && nameOf(twin.label) === nameOf(commands.get(id).label) && String(profile().keys[place][id]) === String(codesOf(id));
  });
}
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
  rows = new Map();
  commands = new Map(Object.values(groupsOf(id)).flat().map((command) => [command.id, command]));
  $('#list').replaceChildren(el('div', {}, ...Object.entries(groupsOf(id)).map(([title, group]) =>
    el('section', {}, el('h2', { textContent: title }), ...group.map((command) => {
      const row = { node: el('div'), state: '' };
      rows.set(command.id, row);
      return row.node;
    })))));
  $('#list').scrollTop = 0;
  notify('คลิกปุ่มที่อยากเปลี่ยน แล้วกดปุ่มใหม่ หรือกดปุ่มไหนก็ได้เพื่อดูว่าทำอะไร');
  $('#title').textContent = id === 'app' ? 'ปุ่มของ PadBridge' : meta.commands[id].name;
  for (const button of document.querySelectorAll('#tabs button')) button.ariaPressed = String(button.dataset.tab === id);
  const openers = [...new Set(Object.values(meta.commands).flatMap(({ groups }) => Object.values(groups).flat())
    .filter(({ opens }) => opens === id && id !== 'phone').map((command) => command.id))];
  const keys = openers.flatMap((opener) => profile().keys.drive[opener] ?? profile().keys.foot[opener] ?? []).slice(0, 1);
  $('#when').textContent = id === 'app' ? 'ใช้ได้ทุกสถานการณ์'
    : (keys.length ? `ใช้ตอนกด ${keyName(keys[0])} ค้าง ` : '') + meta.commands[id].when;
  render();
}

/** The machine to play on. Not part of a profile: the keys are the same for both. */
async function choose(change) {
  const next = structuredClone(config);
  change(next);
  try { config = await api.save(next); } catch { notify('บันทึกไม่สำเร็จ ลองอีกครั้ง', true); }
  renderPlatform();
}
let installing = '';            // how the bridge to a PlayStation is getting on, in words
function renderPlatform() {
  const ps = config.platform === 'ps', ready = meta.platform === 'win32' && !meta.psBridge;
  $('#platform').value = config.platform;
  $('#ps').hidden = !ps;
  $('#installPs').hidden = $('#psTerms').hidden = !ready;
  $('#psState').textContent = installing || (meta.psBridge ? '' : ready ? 'ก่อนเล่นครั้งแรก ต้องติดตั้งตัวเชื่อมกับ PlayStation ในเครื่องนี้' : 'ยังไม่ได้ติดตั้งตัวเชื่อม PlayStation ในเครื่องนี้ ดูวิธีติดตั้งใน README');
}

function render() {
  renderPlatform();
  for (const command of commands.values()) {
    const row = rows.get(command.id);
    const state = JSON.stringify([codesOf(command.id), listening?.id === command.id ? listening.index : null]);
    if (row.state === state) continue;
    const node = renderRow(command);
    row.node.replaceWith(node);
    rows.set(command.id, { node, state });
  }
  for (const button of padButtons) renderPadLabel(button);

  const { mouse, picture } = profile();
  for (const input of document.querySelectorAll('#picture input')) input.checked = picture[input.name] === input.value;
  for (const button of document.querySelectorAll('#presets button')) {
    button.ariaPressed = String(Object.keys(picture).every((console) => picture[console] === meta.presets[button.value][console]));
  }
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
  const { label } = commands.get(id), places = [tab, ...twins(id)];
  if (!await edit((p) => { for (const place of places) keysOf(p, place)[id].splice(index, 1); })) return;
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
  const same = twins(id), free = same.filter((place) => !Object.values(profile().keys[place]).flat().includes(code));
  const saved = await edit((p) => {
    for (const { place, command } of owners) {
      const keys = keysOf(p, place);
      keys[command.id] = keys[command.id].filter((c) => c !== code);
    }
    for (const place of [tab, ...free]) keysOf(p, place)[id][index] = code;
  });
  if (!saved) return;
  const emptied = owners.some(({ place, command }) => !keysOf(profile(), place)[command.id].length);
  notify(`"${label}" ใช้ ${keyName(code)} แล้ว` +
    (owners.length ? ` ย้ายมาจาก "${owners[0].command.label}"${emptied ? ' ซึ่งตอนนี้ยังไม่มีปุ่ม' : ''}` : '') +
    (free.length ? ` เปลี่ยนในชุด${free.map((place) => meta.commands[place].name).join(' และ')}ด้วย` : '') +
    (same.length > free.length ? ` แต่ในชุด${same.filter((place) => !free.includes(place)).map((place) => meta.commands[place].name).join(' และ')}ยังเป็นปุ่มเดิม เพราะที่นั่นใช้ ${keyName(code)} อยู่` : ''),
  emptied || same.length > free.length);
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
  const text = name ? `${keyName(code)} คือ "${name}"` : `${keyName(code)} ไม่ได้ใช้ในสถานการณ์นี้`;
  $('#status').textContent = text;
  if (!listening) notify(text);
  if (id && rows.has(id)) {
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
const looking = () => $('#home').hidden;
let sticks;
let frame = null;

function requestTick() {
  if (looking() && frame === null) frame = requestAnimationFrame(tick);
}
function tick() {
  frame = null;
  if (!looking()) return;
  const pad = navigator.getGamepads().find(Boolean);
  // Mouse smoothing needs regular samples during capture. Otherwise wake on input.
  if (document.pointerLockElement || window.hasPendingPadInput()) requestTick();
  const on = pressedButtons(pad);
  for (const button of padButtons) button.classList.toggle('on', on.has(button.dataset.a));
  sticks.forEach((stick, i) => stick.setAttribute('transform', `translate(${pad.axes[i * 2] * 11} ${pad.axes[i * 2 + 1] * 11})`));
  const active = new Set(window.activeCommands());
  for (const [id, { node }] of rows) node.classList.toggle('on', active.has(id));
}
window.addEventListener('keydown', (e) => { if (!e.repeat) requestTick(); }, true);
for (const type of ['keyup', 'mousedown', 'mouseup', 'blur']) {
  window.addEventListener(type, requestTick, true);
}
document.addEventListener('pointerlockchange', requestTick);

// ── Wiring ──
function show(view) {
  if (listening) cancelListening();
  for (const page of document.querySelectorAll('main')) page.hidden = page.id !== view;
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
  // The page of the translation is there only on a computer that can read the game's lines. Its option is one of the mouse's in the stored settings, from when it was on that page.
  if (meta.thaiSubs) $('nav [data-view=subs]').hidden = false;
  else for (const part of document.querySelectorAll('#subs, nav [data-view=subs]')) part.remove();
  mouseInputs = document.querySelectorAll('[data-m]');

  for (const [value, { name, gives, ...sizes }] of Object.entries(meta.presets)) {
    $('#presets').append(el('button', { value, onclick: () => edit((p) => { Object.assign(p.picture, sizes); }) }, el('b', { textContent: name }), el('span', { textContent: gives })));
  }
  for (const [console, sizes] of Object.entries(meta.pictures)) {
    $(`#picture [data-console=${console}]`).append(...sizes.map(({ id, name, gives, data = '' }) => el('label', {},
      el('input', { type: 'radio', name: console, value: id, onchange: () => edit((p) => { p.picture[console] = id; }) }), el('b', { textContent: name }), el('span', { textContent: gives }), el('small', { textContent: data }))));
  }

  if (meta.homePicture) $('#heroArt').replaceWith(el('img', { id: 'heroArt', alt: '', src: meta.homePicture }));
  $('.pad').innerHTML = meta.drawing;
  padButtons = document.querySelectorAll('.pad [data-a]');
  sticks = ['LS', 'RS'].map((id) => $(`.pad [data-a="${id}"] .cap`));
  for (const [title, ids] of Object.entries(TABS)) {
    $('#tabs').append(el('h2', { textContent: title }), ...ids.map((id) => {
      const button = el('button', { textContent: id === 'app' ? 'ปุ่มของโปรแกรม' : meta.commands[id].name, onclick: () => {
        if (listening) cancelListening();
        if (id !== 'app') window.setPadLayer(id);
        if (id !== tab) showTab(id);
      } });
      button.dataset.tab = id;
      return button;
    }));
  }

  api.onChange((next) => { config = next; if (!listening) render(); });
  for (const button of document.querySelectorAll('nav [data-view]')) button.onclick = () => show(button.dataset.view);
  $('#goSetup').onclick = () => show('keys');
  $('#play').onclick = () => api.play();
  $('#platform').onchange = (e) => choose((c) => { c.platform = e.target.value; });
  const say = (text) => { installing = text; renderPlatform(); };
  $('#installPs').textContent = `ติดตั้งตัวเชื่อม (โหลด ${meta.psBridgeMB} MB)`;
  $('#installPs').onclick = async ({ currentTarget: button }) => {
    button.disabled = true;
    say('กำลังเริ่มโหลด');
    meta.psBridge = await api.installBridge();
    button.disabled = false;
    say(meta.psBridge ? 'ติดตั้งตัวเชื่อมแล้ว' : 'ติดตั้งไม่สำเร็จ ดูว่าเครื่องต่ออินเทอร์เน็ตอยู่ แล้วลองอีกครั้ง');
  };
  api.onInstalling((percent) => say(percent < 100 ? `กำลังโหลด ${percent}%` : 'โหลดครบแล้ว กำลังติดตั้ง'));
  $('#showLog').onclick = () => api.showLog();
  const form = $('#feedback form');
  const hint = () => { form.text.placeholder = form.kind.value === 'idea' ? 'อยากให้แอปทำอะไรได้ หรือทำอะไรให้ดีขึ้น' : 'เกิดอะไรขึ้น ตอนกำลังทำอะไรในเกม และกดปุ่มอะไร'; };
  form.onchange = hint;
  hint();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const [button, status] = [form.querySelector('button'), form.querySelector('[role=status]')];
    button.disabled = true;
    status.textContent = 'กำลังส่ง';
    const arrived = await api.sendFeedback(form.kind.value, form.text.value);
    button.disabled = false;
    status.textContent = arrived ? 'ส่งแล้ว ขอบคุณที่ช่วยบอก' : 'ส่งไม่ถึง ข้อความยังอยู่ ลองอีกครั้งในอีกหนึ่งนาที';
    if (arrived) form.text.value = '';
  };
  $('#start').onclick = () => { $('#start').blur(); window.startCapture(); };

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
