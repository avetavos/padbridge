'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/**
 * Runs in the page's own JS world, before any page script. Must stay
 * self-contained: it is serialized, so it cannot use anything outside itself.
 */
function installVirtualPad(initialProfile, onProfile, isTester, saveCalibration, grabEscape, onEscape) {
  // W3C "standard" gamepad layout: array index = button index.
  const BUTTONS = [
    'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU',
    'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE',
  ];
  const WHEEL_TAP_MS = 80;
  const CAPS_TAP_MS = 120;
  const APP_ACTIONS = ['TOGGLE', 'LAYER', 'FLY', 'CALIBRATE', 'STATS', 'POINTER'];
  const LAYER_NAMES = { foot: 'เดินเท้า', drive: 'ขับรถ', fly: 'บิน' };
  const isMac = navigator.userAgent.includes('Mac');
  // Movement faster than the game can turn is finished afterwards, up to this long.
  const CARRY_MS = 120;
  // Menu mode: the mouse works menus the way it does on a computer. Consoles have no
  // pointer, so moving the mouse steps the selection and clicking confirms it.
  const POINTER_MAP = {
    A: ['Mouse0', 'Enter', 'Space'], B: ['Mouse2', 'Backspace'], X: ['KeyR'], Y: ['KeyF'],
    UP: ['WheelUp', 'ArrowUp', 'KeyW'], DOWN: ['WheelDown', 'ArrowDown', 'KeyS'],
    LEFT: ['ArrowLeft', 'KeyA'], RIGHT: ['ArrowRight', 'KeyD'],
    LB: ['KeyQ'], RB: ['KeyE'], VIEW: ['Tab'], MENU: ['KeyP'], GUIDE: ['F9'],
  };
  const STEP_CM = 0.4;            // mouse travel per menu step
  const STEP_MS = 60;             // how long a step is pressed, and the pause after it

  // ── State ──
  const held = new Set();         // physical inputs currently down
  const tapUntil = new Map();     // inputs with no release event -> release time
  const mouse = { dx: 0, dy: 0, x: 0, y: 0, last: performance.now() };
  let active = false;
  let profile;
  let layer = 'foot';             // 'foot', 'drive' or 'fly'
  let extras = new Map();         // multi-button commands of the current layer, by id
  let macros = [];                // running and queued step sequences
  const radial = { x: 0, y: 0 };  // mouse position inside an open weapon/radio wheel
  let actionOf;                   // input code -> action, for the current layer
  let showStats = true;
  let statsBox;
  let statsText = '';
  let statsColor = '';
  let calibration = null;
  let pointerMode = false;
  let steps = [];                 // queued menu steps: { action, start }

  function releaseAll() {
    held.clear();
    tapUntil.clear();
    mouse.dx = mouse.dy = mouse.x = mouse.y = 0;
    steps = [];
    macros = [];
    radial.x = radial.y = 0;
  }
  function setLayer(next) {
    layer = profile[next] ? next : 'foot';
    extras = new Map((profile.extras[layer] ?? []).map((x) => [x.id, x]));
    actionOf = new Map();
    for (const map of [pointerMode ? POINTER_MAP : profile[layer], profile.app]) {
      for (const [action, codes] of Object.entries(map)) {
        for (const code of codes) actionOf.set(code, action);
      }
    }
    releaseAll();
    if (isTester) window.dispatchEvent(new CustomEvent('padlayer', { detail: layer }));
    else renderStats();
  }
  /** Change bindings mid-game; keys still held keep working under their new meaning. */
  function switchLayer(next) {
    const keep = [...held];
    setLayer(next);
    for (const code of keep) if (actionOf.has(code) && !extras.get(actionOf.get(code))?.steps) held.add(code);
    flash(`โหมด${LAYER_NAMES[layer]}`);
  }
  function applyProfile(next) {
    const changed = next.name !== profile?.name;
    profile = next;
    if (changed) pointerMode = false;
    setLayer(changed ? 'foot' : layer);
  }
  applyProfile(initialProfile);
  onProfile((next) => { applyProfile(next); grabEscape(active && profile.escMenu); renderHud(); });

  function queueSteps() {
    const travel = (profile.mouse.dpi / 2.54) * STEP_CM;
    const horizontal = Math.abs(mouse.dx) > Math.abs(mouse.dy);
    const distance = horizontal ? mouse.dx : mouse.dy;
    if (Math.abs(distance) < travel) return;
    const action = horizontal ? (distance > 0 ? 'RIGHT' : 'LEFT') : (distance > 0 ? 'DOWN' : 'UP');
    if (steps.length < 3) steps.push({ action });
    mouse.dx = mouse.dy = 0;
  }

  // ── State -> gamepad ──
  function activeActions(now) {
    const pressed = new Set();
    for (const code of held) pressed.add(actionOf.get(code));
    for (const [code, until] of tapUntil) {
      if (now < until) pressed.add(actionOf.get(code));
      else tapUntil.delete(code);
    }
    const on = new Set();
    for (const action of pressed) {
      const extra = extras.get(action);
      if (!extra) on.add(action);
      else for (const button of (pressed.has('LT') && extra.aim) || extra.hold || []) on.add(button);
    }
    if (macros.length) {
      const [macro] = macros;
      macro.start ??= now;
      let at = now - macro.start;
      const step = macro.steps.find(([, ms]) => { if (at < ms) return true; at -= ms; return false; });
      if (step) for (const button of step[0]) on.add(button);
      else if (at > 50) macros.shift();       // a short gap, so repeats register separately
    }
    if (steps.length) {
      const [step] = steps;
      step.start ??= now;
      if (now < step.start + STEP_MS) on.add(step.action);
      else if (now > step.start + STEP_MS * 2) steps.shift();
    }
    return on;
  }
  function keyStick(on, prefix) {
    const x = on.has(`${prefix}_RIGHT`) - on.has(`${prefix}_LEFT`);
    const y = on.has(`${prefix}_DOWN`) - on.has(`${prefix}_UP`);
    const len = Math.hypot(x, y) || 1;
    return [x / len, y / len];
  }
  /** With a weapon or radio wheel open, the mouse points at a slot, as it does on a PC. */
  function radialStick() {
    const cm = profile.mouse.dpi / 2.54;
    radial.x += mouse.dx;
    radial.y += mouse.dy;
    mouse.dx = mouse.dy = 0;
    const distance = Math.hypot(radial.x, radial.y);
    if (distance > cm) { radial.x *= cm / distance; radial.y *= cm / distance; }
    if (distance < cm * 0.35) return [0, 0];
    return [radial.x / Math.hypot(radial.x, radial.y), radial.y / Math.hypot(radial.x, radial.y)];
  }

  /**
   * Make the camera turn by the same angle per centimetre of mouse as on a PC.
   *
   * The game turns at  maxTurn * ((stick - deadzone) / (1 - deadzone)) ^ curve  deg/s.
   * We know how many degrees the mouse asked for, so we solve that for `stick`.
   */
  function mouseStick(now, aiming) {
    const m = profile.mouse;
    const dt = now - mouse.last;
    // The page may poll several times per frame; only consume movement every ~8 ms.
    if (dt >= 8) {
      const span = Math.min(dt, 100);
      const degPerCount = (360 * 2.54) / (m.cm360 * m.dpi) * (aiming ? m.adsScale : 1);
      const maxTurn = aiming ? m.adsTurn : m.maxTurn;
      // How long the stick would have to be fully deflected to cover the pending movement.
      const toMs = (degPerCount / maxTurn) * 1000;
      const wantX = mouse.dx * toMs;
      const wantY = mouse.dy * toMs * m.vertical * (m.invertY ? -1 : 1);
      const want = Math.hypot(wantX, wantY);
      const given = Math.min(want, span);
      const share = want ? given / want : 0;
      const k = m.smoothing;
      mouse.x = mouse.x * k + (wantX * share / span) * (1 - k);
      mouse.y = mouse.y * k + (wantY * share / span) * (1 - k);
      const left = Math.min(want - given, CARRY_MS);
      mouse.dx *= want ? left / want : 0;
      mouse.dy *= want ? left / want : 0;
      mouse.last = now;
    }
    const speed = Math.hypot(mouse.x, mouse.y);     // fraction of maxTurn, 0..1
    if (speed < 0.0005) return [0, 0];
    const out = m.deadzone + (1 - m.deadzone) * Math.min(1, speed) ** (1 / m.curve);
    return [(mouse.x / speed) * out, (mouse.y / speed) * out];
  }

  // ── Calibration: measure how the running game turns its camera ──
  const TURNS = 3;
  const STEPS = [
    { id: 'deadzone', text: 'ยืนนิ่งๆ ในที่โล่ง กด Space เพื่อเริ่ม แล้วกด Space อีกครั้งทันทีที่ภาพเริ่มหมุน' },
    { id: 'full', text: `จำจุดตรงกลางจอไว้ กด Space เพื่อเริ่มหมุน แล้วกดอีกครั้งเมื่อครบ ${TURNS} รอบ` },
    { id: 'half', text: 'เหมือนเดิมแต่หมุนช้าลง กด Space เพื่อเริ่ม แล้วกดอีกครั้งเมื่อครบ 1 รอบ' },
    { id: 'slow', text: 'รอบนี้ช้ามาก กด Space เพื่อเริ่ม แล้วกดอีกครั้งเมื่อครบ 1 รอบ' },
    { id: 'ads', text: 'ถือปืนที่ใช้ศูนย์เล็งธรรมดา กด Space เพื่อเล็งและหมุน แล้วกดอีกครั้งเมื่อครบ 1 รอบ' },
  ];
  // Stick starts at 0 and reaches 0.5 after 12 s.
  const rampAt = (ms) => Math.min(0.5, (ms / 12000) * 0.5);

  const FRACTION = { half: 0.5, slow: 0.3 };
  const stickAt = (deadzone, fraction) => deadzone + (1 - deadzone) * fraction;

  /**
   * People notice the camera moving a little after it starts, so the deadzone reads
   * high, which spoils slow aiming. Find the deadzone (at or just below the reading)
   * whose curve explains both the half-speed and the slow turn.
   */
  function fitCurve({ deadzone: seen, maxTurn, half, slow }) {
    const curveFrom = (dz, fraction, speed) =>
      Math.log(speed / maxTurn) / Math.log((stickAt(seen, fraction) - dz) / (1 - dz));
    let best = null;
    for (let dz = Math.max(0, seen - 0.08); dz <= seen + 0.02; dz += 0.0005) {
      const a = curveFrom(dz, FRACTION.half, half);
      const b = curveFrom(dz, FRACTION.slow, slow);
      const error = Math.abs(a - b);
      if (!best || error < best.error) best = { deadzone: dz, curve: (a + b) / 2, error };
    }
    return { deadzone: best.deadzone, curve: best.curve };
  }

  function calibrationPad(now) {
    const { step, startedAt, result } = calibration;
    const on = new Set();
    if (!startedAt) return { on, x: 0 };
    const id = STEPS[step].id;
    if (id === 'deadzone') return { on, x: rampAt(now - startedAt) };
    if (FRACTION[id]) return { on, x: stickAt(result.deadzone, FRACTION[id]) };
    if (id === 'ads') {
      on.add('LT');
      return { on, x: now - startedAt > 600 ? 1 : 0 };   // let the aim animation finish first
    }
    return { on, x: 1 };
  }
  function calibrationNext(now) {
    const c = calibration;
    if (!c.startedAt) { c.startedAt = now; renderHud(); return; }
    const ms = now - c.startedAt;
    if (ms < 400) return;                                 // accidental double press
    const id = STEPS[c.step].id;
    if (id === 'deadzone') c.result.deadzone = rampAt(Math.max(0, ms - 250));   // reaction + stream delay
    if (id === 'full') c.result.maxTurn = (360 * TURNS) / (ms / 1000);
    if (FRACTION[id]) c.result[id] = 360 / (ms / 1000);
    if (id === 'ads') c.result.adsTurn = 360 / (Math.max(100, ms - 600) / 1000);
    c.step += 1;
    c.startedAt = 0;
    if (c.step === STEPS.length) {
      calibration = null;
      saveCalibration({ maxTurn: c.result.maxTurn, adsTurn: c.result.adsTurn, ...fitCurve(c.result) });
      flash('วัดเสร็จแล้ว เล็งด้วยเมาส์ได้เลย');
      return;
    }
    renderHud();
  }

  const vibrationActuator = {
    type: 'dual-rumble',
    effects: ['dual-rumble'],
    playEffect: async () => 'complete',
    reset: async () => 'complete',
  };

  // A fresh snapshot each time, as Chrome does, so callers can diff old vs new.
  function snapshot(index) {
    const now = performance.now();
    let on;
    let look;
    if (calibration) {
      const c = calibrationPad(now);
      on = c.on;
      look = [c.x, 0];
    } else {
      on = activeActions(now);
      const byKeys = keyStick(on, 'RS');
      // LT means "aim" on foot but "brake" in a car.
      const wheelOpen = !macros.length && (profile.radial[layer] ?? []).some((button) => on.has(button));
      if (!wheelOpen) radial.x = radial.y = 0;
      const byMouse = pointerMode ? [0, 0]
        : wheelOpen ? radialStick() : mouseStick(now, layer === 'foot' && on.has('LT'));
      look = byKeys[0] || byKeys[1] ? byKeys : byMouse;
    }
    const fields = {
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      index,
      connected: true,
      mapping: 'standard',
      timestamp: now,
      axes: [...keyStick(on, 'LS'), ...look],
      buttons: BUTTONS.map((name) => {
        const pressed = on.has(name);
        return { pressed, touched: pressed, value: pressed ? 1 : 0 };
      }),
      vibrationActuator,
    };
    const pad = Object.create(Gamepad.prototype);
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(pad, key, { value, enumerable: true });
    }
    return pad;
  }

  // ── Patch the Gamepad API ──
  const nativeGetGamepads = Navigator.prototype.getGamepads;
  const isVirtual = (p) => p && p.vibrationActuator === vibrationActuator;

  function getGamepads() {
    // The tester shows only the virtual pad, never a real controller.
    let pads = [];
    if (!isTester) {
      try { pads = Array.from(nativeGetGamepads.call(navigator)); } catch { /* blocked by policy */ }
    }
    while (pads.length < 4) pads.push(null);
    const free = pads.findIndex((p) => !p);
    if (free !== -1) pads[free] = snapshot(free);   // real controllers keep their slots
    return pads;
  }
  Object.defineProperty(Navigator.prototype, 'getGamepads', {
    value: getGamepads, configurable: true, writable: true,
  });

  function announce() {
    const gamepad = getGamepads().find(isVirtual);
    if (!gamepad) return;
    // GamepadEvent's constructor rejects non-native gamepads, so decorate a plain Event.
    const event = new Event('gamepadconnected');
    Object.defineProperty(event, 'gamepad', { value: gamepad });
    window.dispatchEvent(event);
  }

  // ── Capture on/off (Pointer Lock) ──
  async function startCapture() {
    const target = document.fullscreenElement || document.body;
    try {
      // Raw input without OS mouse acceleration, where supported.
      await target.requestPointerLock({ unadjustedMovement: true });
    } catch {
      try { await target.requestPointerLock(); }
      catch (err) { console.warn('[PadBridge] pointer lock failed:', err); }
    }
  }
  document.addEventListener('pointerlockchange', () => {
    active = !!document.pointerLockElement;
    calibration = null;
    pointerMode = false;
    setLayer(layer);
    releaseAll();
    if (active) announce();
    grabEscape(active && profile.escMenu);
    renderHud();
  });
  window.addEventListener('blur', releaseAll);
  // In games where Escape means "pause", the main process catches the key for us,
  // because the browser would otherwise use it to release the mouse.
  onEscape(() => {
    if (!active) return;
    if (calibration) { calibration = null; flash('ยกเลิกการวัดแล้ว ใช้ค่าเดิม'); return; }
    macros.push({ steps: [[['MENU'], 100]] });
  });

  // ── Input ──
  // Capture phase on window: we see events before the page and hide them from it.
  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, passive: false });
  const isTyping = (el) => el instanceof HTMLElement &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  // While the settings page waits for a new key, keep our hands off.
  const paused = () => isTester && document.documentElement.dataset.rebinding === '1';
  // Lets the tester show which physical key arrived, bound or not.
  const report = (code) => {
    if (isTester) window.dispatchEvent(new CustomEvent('padinput', { detail: { code, action: actionOf.get(code) } }));
  };

  function runAppAction(action) {
    if (action === 'LAYER' || action === 'FLY') {
      const target = action === 'FLY' ? 'fly' : 'drive';
      if (profile[target]) {
        const back = action === 'FLY' ? layer === 'fly' : layer !== 'foot';
        switchLayer(back ? 'foot' : target);
      }
      return true;
    }
    if (action === 'POINTER') {
      pointerMode = !pointerMode;
      setLayer(layer);
      flash(pointerMode ? 'โหมดเมนู: ขยับเมาส์เพื่อเลือก คลิกซ้ายตกลง คลิกขวาย้อนกลับ' : 'กลับสู่โหมดเล่นเกม');
      if (isTester) window.dispatchEvent(new CustomEvent('padpointer', { detail: pointerMode }));
      return true;
    }
    if (action === 'STATS') { showStats = !showStats; renderStats(); return true; }
    if (action === 'CALIBRATE') {
      if (!isTester) {
        releaseAll();
        calibration = { step: 0, startedAt: 0, result: {} };
        renderHud();
      }
      return true;
    }
    return false;
  }

  /** A key, button or wheel notch bound to a control went down. */
  function press(code, tapMs = 0) {
    const extra = extras.get(actionOf.get(code));
    const aiming = extra?.aim && activeActions(performance.now()).has('LT');
    if (extra?.steps && !aiming) {
      if (macros.length < 2) macros.push({ steps: extra.steps });
      return;
    }
    if (extra?.toLayer) switchLayer(extra.toLayer);
    if (tapMs) tapUntil.set(code, performance.now() + tapMs);
    else held.add(code);
  }

  listen('keydown', (e) => {
    if (paused()) return;
    const action = actionOf.get(e.code);
    if (action === 'TOGGLE' && (active || !isTyping(e.target))) {
      swallow(e);
      if (e.repeat) return;
      if (active) { report(e.code); document.exitPointerLock(); } else startCapture();
      return;
    }
    // Release explicitly: Electron does not always do it for Escape as Chrome does.
    if (active && e.code === 'Escape') { swallow(e); document.exitPointerLock(); return; }
    // The tester lights up keys even before capture starts, without blocking the page.
    if (isTester && !active && !e.metaKey && !isTyping(e.target) && action in profile[layer] && !e.repeat) press(e.code, e.code === 'CapsLock' ? CAPS_TAP_MS : 0);
    if (!active || e.metaKey) return;
    if (calibration) {
      swallow(e);
      if (e.repeat) return;
      if (e.code === 'Space') calibrationNext(performance.now());
      else if (action === 'CALIBRATE') { calibration = null; flash('ยกเลิกการวัดแล้ว ใช้ค่าเดิม'); }
      return;
    }
    if (!action && !isTester) return;
    swallow(e);
    if (e.repeat) return;
    if (runAppAction(action)) { report(e.code); return; }
    if (action) press(e.code, e.code === 'CapsLock' ? CAPS_TAP_MS : 0);
    report(e.code);
  });
  listen('keyup', (e) => {
    // macOS drops keyup for keys held together with Cmd, so clear everything.
    if (e.key === 'Meta') held.clear();
    held.delete(e.code);
    // On a Mac, Caps Lock sends only key-down when it turns on and only key-up when it turns off.
    if (active && isMac && e.code === 'CapsLock' && actionOf.has(e.code)) press(e.code, CAPS_TAP_MS);
    if (active && actionOf.has(e.code)) swallow(e);
  });
  listen('mousemove', (e) => {
    if (!active) return;
    mouse.dx += e.movementX;
    mouse.dy += e.movementY;
    if (pointerMode) queueSteps();
    swallow(e);
  });
  listen('mousedown', (e) => {
    if (!active) {
      // Tester: clicks on empty space light up too; clicks on controls stay normal clicks.
      const code = `Mouse${e.button}`;
      if (isTester && !paused() && actionOf.get(code) in profile[layer] &&
          !e.target.closest('button, input, label, summary, [data-a]')) held.add(code);
      return;
    }
    swallow(e);
    const code = `Mouse${e.button}`;
    if (calibration) return;
    if (actionOf.get(code) === 'TOGGLE') { document.exitPointerLock(); return; }
    if (runAppAction(actionOf.get(code))) { report(code); return; }
    if (actionOf.has(code)) press(code);
    report(code);
  });
  listen('mouseup', (e) => {
    held.delete(`Mouse${e.button}`);
    if (active) swallow(e);
  });
  listen('wheel', (e) => {
    if (!active) return;
    swallow(e);
    if (!e.deltaY) return;
    const code = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
    if (calibration) return;
    const action = actionOf.get(code);
    if (action && !APP_ACTIONS.includes(action)) press(code, WHEEL_TAP_MS);
    report(code);
  });
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu',
    'pointermove', 'pointerdown', 'pointerup']) {
    listen(type, (e) => { if (active) swallow(e); });
  }

  // ── On-page status (play window only; the settings page has its own UI) ──
  let hud;
  let hudTimer;
  const keyName = (code) => code.replace(/^(Key|Digit)/, '').replace('Backslash', '\\');
  const keyLabel = (action) => keyName(profile.app[action][0] ?? '');

  function showHud(text, { background = '#33383f', hideAfter = 0, center = false } = {}) {
    if (isTester || !document.body) return;
    if (!hud) {
      hud = document.createElement('button');
      hud.type = 'button';
      hud.tabIndex = -1;
      hud.addEventListener('click', () => { hud.blur(); startCapture(); });
    }
    hud.style.cssText = 'position:fixed;z-index:2147483647;padding:10px 16px;border:0;border-radius:8px;' +
      'font:15px/1.5 system-ui,"Leelawadee UI",Thonburi,sans-serif;color:#fff;cursor:pointer;max-width:560px;' +
      `transition:opacity .3s;background:${background};` +
      (center ? 'left:50%;top:32px;transform:translateX(-50%)' : 'left:24px;bottom:24px');
    hud.textContent = text;
    clearTimeout(hudTimer);
    if (hideAfter) hudTimer = setTimeout(() => { hud.style.opacity = '0'; }, hideAfter);
    const parent = document.fullscreenElement || document.body;
    if (hud.parentNode !== parent) parent.appendChild(hud);
  }
  const stopKeys = () => [...(profile.escMenu ? [] : ['Esc']), ...profile.app.TOGGLE.map((c) => keyName(c))].join(' หรือ ');
  const flash = (text) => showHud(text, { background: '#1c6b3c', hideAfter: 1800 });

  function renderHud() {
    if (calibration) {
      const { step, startedAt } = calibration;
      const hint = startedAt ? 'กำลังวัด กด Space เมื่อถึงจุดที่บอก' : STEPS[step].text;
      showHud(`${step + 1}/${STEPS.length}  ${hint}`, { center: true });
    } else if (active) {
      showHud(`${profile.name}: เริ่มแล้ว กด ${stopKeys()} เพื่อหยุด` +
        (profile.mouse.calibrated || !keyLabel('CALIBRATE') ? '' : ` กด ${keyLabel('CALIBRATE')} เพื่อวัดความเร็วกล้องของเกมนี้`),
      { background: '#1c6b3c', hideAfter: 4000 });
    } else {
      showHud(`คลิกที่นี่ หรือกด ${keyLabel('TOGGLE')} เพื่อใช้คีย์บอร์ดและเมาส์ (${profile.name})`);
    }
  }
  // ── Connection stats: ping comes from the stream's own WebRTC connection ──
  const peers = new Set();
  let previous = null;

  if (!isTester && window.RTCPeerConnection) {
    const Native = window.RTCPeerConnection;
    window.RTCPeerConnection = class RTCPeerConnection extends Native {
      constructor(...args) { super(...args); peers.add(this); }
    };
    setInterval(updateStats, 1000);
  }
  async function updateStats() {
    let ping = null;
    let video = null;
    for (const peer of peers) {
      if (peer.connectionState === 'closed') { peers.delete(peer); continue; }
      if (peer.connectionState !== 'connected') continue;
      const reports = [...(await peer.getStats()).values()];
      const transport = reports.find((x) => x.type === 'transport' && x.selectedCandidatePairId);
      const pair = reports.find((x) => x.type === 'candidate-pair' &&
        (transport ? x.id === transport.selectedCandidatePairId : x.nominated && x.state === 'succeeded'));
      if (Number.isFinite(pair?.currentRoundTripTime)) ping = Math.round(pair.currentRoundTripTime * 1000);
      video = reports.find((x) => x.type === 'inbound-rtp' && x.kind === 'video') ?? video;
    }
    statsText = '';
    if (ping !== null) {
      statsText = `Ping ${ping} ms`;
      statsColor = ping <= 30 ? '#7be3a4' : ping <= 70 ? '#ffd479' : '#ff9a8a';
      if (video) {
        if (video.framesPerSecond) statsText += `   ${Math.round(video.framesPerSecond)} fps`;
        if (previous && video.id === previous.id) {
          const lost = Math.max(0, video.packetsLost - previous.packetsLost);
          const received = video.packetsReceived - previous.packetsReceived;
          if (received + lost > 0) statsText += `   แพ็กเก็ตหาย ${((100 * lost) / (received + lost)).toFixed(1)}%`;
        }
      }
    }
    previous = video;
    renderStats();
  }
  function renderStats() {
    if (isTester || !document.body) return;
    if (!statsBox) {
      statsBox = document.createElement('div');
      statsBox.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;padding:4px 10px;border-radius:6px;' +
        'background:rgba(0,0,0,.65);font:14px/1.4 system-ui,"Leelawadee UI",Thonburi,sans-serif;' +
        'font-variant-numeric:tabular-nums;white-space:pre;pointer-events:none';
    }
    const mode = active && profile.drive ? LAYER_NAMES[layer] : '';
    statsBox.textContent = [mode, statsText].filter(Boolean).join('   ');
    statsBox.style.color = statsText ? statsColor : '#ffffff';
    statsBox.hidden = !showStats || !statsBox.textContent;
    const parent = document.fullscreenElement || document.body;
    if (statsBox.parentNode !== parent) parent.appendChild(statsBox);
  }

  document.addEventListener('fullscreenchange', () => { renderHud(); renderStats(); });
  window.addEventListener('load', () => { renderHud(); announce(); });

  if (isTester) Object.assign(window, { startCapture, setPadLayer: setLayer });
}

const isSettings = location.protocol === 'file:';
const isXbox = location.protocol === 'https:' && /(^|\.)xbox\.com$/.test(location.hostname);

if (isSettings || isXbox) {
  contextBridge.executeInMainWorld({
    func: installVirtualPad,
    args: [
      ipcRenderer.sendSync('profile:get'),
      (callback) => { ipcRenderer.on('profile:changed', (_e, profile) => callback(profile)); },
      isSettings,
      (result) => { ipcRenderer.send('calibration:save', result); },
      (on) => { ipcRenderer.send('escape:grab', !!on); },
      (callback) => { ipcRenderer.on('escape:pressed', () => callback()); },
    ],
  });
}

// Only the app's own page may change settings; the main process checks this again.
if (isSettings) {
  contextBridge.exposeInMainWorld('padbridge', {
    init: () => ipcRenderer.invoke('settings:init'),
    save: (config) => ipcRenderer.invoke('settings:save', config),
    reset: (profileId) => ipcRenderer.invoke('settings:reset', profileId),
    importFile: () => ipcRenderer.invoke('settings:import'),
    exportFile: () => ipcRenderer.invoke('settings:export'),
    play: () => ipcRenderer.invoke('play:open'),
    onChange: (callback) => { ipcRenderer.on('config:changed', (_e, config) => callback(config)); },
  });
}
