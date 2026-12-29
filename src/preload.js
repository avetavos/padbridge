'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/**
 * Runs in the page's own JS world, before any page script. Must stay
 * self-contained: it is serialized, so it cannot use anything outside itself.
 */
function installVirtualPad(initialProfile, onProfile, isTester, saveCalibration, reportCapture, onEscape, assets, measure, updatePrompts = () => {}) {
  // W3C "standard" gamepad layout: array index = button index.
  const BUTTONS = [
    'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU',
    'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE',
  ];
  const WHEEL_TAP_MS = 80;
  const CAPS_TAP_MS = 120;
  // The page reads the pad once per frame, so a very short press could fall between two reads.
  const MIN_PRESS_MS = 50;
  const RING_TIMEOUT_MS = 600; // stop holding if the scanner or video stalls
  const LAYER_NAMES = { foot: 'เดินเท้า', drive: 'ยานพาหนะ', fly: 'บิน' };
  const isMac = navigator.userAgent.includes('Mac');
  // Movement faster than the game can turn is finished afterwards, up to this long.
  const CARRY_MS = 300;
  // Steering with keys: first response, then the time to reach full lock and to let go.
  const STEER_START = 0.25;
  const STEER_IN_MS = 160;
  const STEER_OUT_MS = 80;
  // Menu mode: the mouse works menus the way it does on a computer. Consoles have no
  // pointer, so moving the mouse steps the selection and clicking confirms it.
  const PC_MENU = {
    A: ['Enter', 'Mouse0', 'ShiftLeft', 'ShiftRight'], B: ['Backspace', 'Mouse2', 'KeyR'],
    X: ['Space', 'KeyX'], Y: ['KeyF'], LB: ['Tab'], RB: ['KeyQ', 'Mouse4'],
    UP: ['WheelUp', 'ArrowUp', 'KeyW'], DOWN: ['WheelDown', 'ArrowDown', 'KeyS'],
    LEFT: ['ArrowLeft', 'KeyA'], RIGHT: ['ArrowRight', 'KeyD', 'KeyE'],
    VIEW: ['KeyV'], MENU: ['KeyP'], GUIDE: ['F9'],
  };
  const movement = { KeyW: 'LS_UP', KeyA: 'LS_LEFT', KeyS: 'LS_DOWN', KeyD: 'LS_RIGHT' };
  const STEP_CM = 0.4;            // mouse travel per menu step
  const STEP_MS = 60;             // how long a step is pressed, and the pause after it

  // ── State ──
  const held = new Map();         // physical inputs and when each went down
  let cachedActions = null;
  const tapUntil = new Map();     // inputs released by a timer -> release time
  const mouse = { dx: 0, dy: 0 };  // counts not used yet, for menus and weapon wheels
  const look = {};                // where the mouse has pointed the camera, see mouseStick()
  const steering = { x: 0, y: 0, at: 0 };
  const game = createGameState();
  const scenes = { menu: 'MENU', map: 'MENU', scan: 'VEHICLE_SCAN', locked: 'VEHICLE_SCAN',
    wasted: 'WASTED', busted: 'BUSTED' };
  let recognized = null, presence = null;
  let shadowLabel = assets.shadow;
  let watchingMenu = false;
  let rumbleCount = 0;
  let active = false;
  let blurred = false;
  let wantLock = false;           // the page can lock the mouse too; only our own lock counts
  let profile;
  let layer = 'foot';             // 'foot', 'drive' or 'fly'
  let extras = new Map();         // multi-button commands of the current layer, by id
  let macros = [];                // running and queued step sequences
  const radial = { x: 0, y: 0, rotation: 0, at: 0 };
  const lockRing = { active: false, last: -Infinity, missed: false, dismissed: false };
  const rotateKeys = { ArrowLeft: -1, ArrowRight: 1 };
  let actionOf;                   // input code -> action, for the current layer
  let showStats = 1;              // 0 hidden, 1 short, 2 with details
  let showOverlay = false;
  let overlay = null;             // { host, faces } once built
  let overlayButton;
  let statsBox;
  let statsText = '';
  let statsColor = '';
  let calibration = null;         // measuring by hand: { step, startedAt, result }
  let measuring = null;           // measuring from the picture: what the stick is held at
  let pointerMode = false;
  let promptMode = 'auto';
  let steps = [];                 // queued menu steps: { action, start }

  function resetLook() {
    Object.assign(look, {
      askedX: 0, askedY: 0,       // degrees the mouse has asked for so far
      stepX: 0, stepY: 0, at: 0,  // the latest mouse event: its share, and when it happened
      gap: look.gap ?? 8,         // usual time between mouse events, ms
      givenX: 0, givenY: 0,       // degrees passed on, which the game can only turn so fast
      trail: [], polled: performance.now(), // calibrated positions or low-latency impulses
      firstMove: null, lastMove: 0, lastEvent: 0, pendingAt: null,
      outX: 0, outY: 0, aiming: false,
    });
  }
  function setHeld(code, downAt = performance.now()) {
    held.set(code, downAt);
    tapUntil.delete(code);
    cachedActions = null;
  }
  function resetStick() {
    radial.x = radial.y = radial.rotation = mouse.dx = mouse.dy = 0;
    resetLook();
  }
  function releaseAll() {
    held.clear();
    cachedActions = null;
    steering.x = steering.y = 0;
    steering.moving = false;
    tapUntil.clear();
    Object.assign(lockRing, { active: false, last: -Infinity, missed: false, dismissed: false });
    resetStick();
    steps = [];
    macros = [];
  }
  function setLayer(next) {
    layer = profile[next] ? next : 'foot';
    extras = new Map((profile.extras[layer] ?? []).map((x) => [x.id, x]));
    actionOf = new Map();
    for (const map of [pointerMode ? PC_MENU : profile[layer], profile.app]) {
      for (const [action, codes] of Object.entries(map)) {
        for (const code of codes) actionOf.set(code, action);
      }
    }
    releaseAll();
    if (isTester) window.dispatchEvent(new CustomEvent('padlayer', { detail: layer }));
    else { renderStats(); fillOverlay(); syncPrompts(); }
  }
  function watchRing() {
    return active && !blurred && !calibration && !measuring && !pointerMode && layer === 'foot' && profile.mouse.autoBreakIn;
  }
  function syncPrompts() {
    if (isTester) return;
    const hudOCR = active && !blurred && !calibration && !measuring && !pointerMode &&
      !!assets.ocrLayout && profile.mouse.hudOCR;
    if (!hudOCR) recognized = null;
    watchingMenu = active && !blurred && !calibration && !measuring && !pointerMode &&
      promptMode !== 'auto' && game.watchMenu(performance.now());
    if (!active || !promptMode || calibration || measuring) {
      updatePrompts(null, undefined, watchRing(), watchingMenu, hudOCR);
      return;
    }
    // Prefer dedicated menu aliases. Never advertise a key already taken by a shortcut.
    const labels = {};
    const names = {
      Backspace: '⌫', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      Mouse0: 'M1', Mouse2: 'M2', Mouse1: 'M3', Mouse3: 'M4', Mouse4: 'M5',
      ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl',
    };
    for (const [button, preferred] of Object.entries({ A: 'Enter', B: 'Backspace', X: 'Space', Y: 'KeyF' })) {
      const sends = (action) => action === button || (button === 'Y' && action === 'VEHICLE');
      const code = sends(actionOf.get(preferred)) ? preferred : [...actionOf].find(([, action]) => sends(action))?.[0];
      if (code) labels[button] = names[code] ?? keyName(code);
    }
    updatePrompts(promptMode, labels, watchRing(), watchingMenu, hudOCR);
  }

  // A visual hint changes only how mouse movement is interpreted. It must
  // never press a button or clear held movement keys.
  function setAutoStick(on) {
    if (lockRing.active === on) return;
    lockRing.active = on;
    if (!manualStick()) resetStick();
    requestAnimationFrame(renderStats);
  }
  function expireRing(now) {
    if (now - lockRing.last > RING_TIMEOUT_MS) setAutoStick(false);
  }
  const interruptsRing = (action) => /^(LT|RT|LB|MENU|GUIDE|B)$/.test(action) || extras.get(action)?.steps;
  function checkRing(visible, newStream, now) {
    expireRing(now);
    if (newStream) {
      setAutoStick(false);
      lockRing.last = -Infinity;
      lockRing.missed = false;
    }
    if (visible === undefined) return; // no fresh frame
    if (!visible) {
      if (lockRing.missed) {
        setAutoStick(false);
        lockRing.dismissed = false;
      }
      lockRing.missed = true;
      return;
    }
    // Require two fresh detections to enter, tolerate one missed frame.
    const confirmed = now - lockRing.last <= RING_TIMEOUT_MS && (lockRing.active || !lockRing.missed);
    lockRing.last = now;
    lockRing.missed = false;
    if (!lockRing.dismissed && confirmed && !macros.length &&
        ![...held.keys()].some((code) => interruptsRing(actionOf.get(code)))) setAutoStick(true);
  }
  // State estimation runs only on intent changes and new HUD observations.
  // The poll loop reads the committed bindings and a single exit flag. Keep
  // this factory inside installVirtualPad so Electron can serialize it.
  function createGameState() {
    const FRESH_MS = 700, ENTRY_MS = 5000, EXIT_MS = 4000;
    let last = -Infinity, lastUsable = -Infinity, menuAt = -Infinity;
    let manual = false, request = null, restore = null;
    let evidence = 'initial', confidence = 'unknown';
    let menu = false, menuHits = 0;
    let map = false, mapSince = null, mapHits = 0, covered = false, missed = false;
    let cardSince = null, lastCard = -Infinity;
    let flight = null;

    function resetEvidence() {
      flight = null;
      mapSince = cardSince = null;
      lastCard = lastUsable = -Infinity;
      mapHits = menuHits = 0;
      map = missed = covered = menu = false;
      evidence = 'initial';
      confidence = 'unknown';
    }
    function reset(newProfile = false) {
      recognized = null;
      // Losing focus or replacing the stream invalidates the evidence.
      // Keep the walking guard until we can tell how an exit ended.
      if (newProfile) manual = false;
      if (newProfile || !request?.exit) request = null;
      resetEvidence();
      last = menuAt = -Infinity;
      restore = null;
    }
    function choose() {
      flight = recognized = null;
      manual = true;
      request = restore = null;
      cardSince = null;
      evidence = 'initial';
      confidence = 'unknown';
    }
    function door(at, layer, inLock) {
      if (scenes[freshText(at)?.cue]) return;
      if ((menu || menuHits > 0) && at - last <= FRESH_MS) return;
      flight = null;
      manual = false;
      restore = cardSince = null;
      request = {
        at, exit: layer !== 'foot', allowMap: !map && !inLock && !menu,
        sawNoMap: !map && mapHits >= 2 && !covered && at - lastUsable <= FRESH_MS,
      };
    }
    function opened(at) {
      menuAt = at;
      if (request && !request.exit) request = null;
      restore = null;
    }
    function commit(next, why, strength) {
      request = restore = cardSince = null;
      evidence = why;
      confidence = strength;
      return next;
    }
    function observe(frame, layer, input) {
      const { sampled: at, newStream, map: visible, card, clock } = frame;
      if (newStream && Number.isFinite(last)) reset();
      if (at - last > FRESH_MS) {
        resetEvidence();
        restore = null;
        if (request && at - request.at > FRESH_MS) request.allowMap = false;
      }
      last = at;
      // A menu can obscure the minimap or show a panel that resembles a
      // vehicle card. Its right-hand prompts can be clear even when the
      // minimap crop is black. Freeze decisions on the first hit.
      if (frame.menu !== undefined) {
        menuHits = frame.menu ? Math.max(1, menuHits + 1) : Math.min(-1, menuHits - 1);
        if (menuHits >= 2) menu = true;
        if (menuHits <= -2) menu = false;
      }
      if (frame.menu || menu || scenes[recognized?.cue]) {
        opened(at);
        flight = null;
        mapSince = cardSince = null;
        lastUsable = -Infinity;
        return;
      }
      if (frame.unusable) {
        resetEvidence();
        restore = null;
        if (request) request.allowMap = false;
        return;
      }
      lastUsable = at;
      const age = request ? at - request.at : Infinity;
      if (visible && card && age >= 0) {
        cardSince ??= at;
        lastCard = at;
      } else cardSince = null;

      if (!visible && map && !missed) { missed = true; mapHits = 0; return; }
      missed = !visible;
      if (visible !== map || mapSince === null) {
        map = visible;
        mapSince = at;
        mapHits = 0;
        covered = !map && (at - menuAt < 1200 || input.covering);
      }
      mapHits++;
      if (manual) return;
      const duration = at - mapSince;

      if (layer === 'foot') {
        // A command beside a door is an opportunity to interact, not
        // evidence that the player has already entered the vehicle.
        if (recognized?.cue === 'interaction' && (!request || recognized.sampled >= request.at)) {
          if (request) request.allowMap = false;
          restore = cardSince = null;
          return;
        }
        // Input alone describes intent. An ambiguous interaction cancels
        // the map shortcut, but a fresh vehicle card can still confirm it.
        if (clock || input.lock || input.aim || (visible && age <= 0)) {
          if (request) request.allowMap = false;
          restore = null;
        }
        if (request && (age >= ENTRY_MS || input.lock || input.aim || clock)) request = null;
        if (request && !visible && mapHits >= 2 && !covered && age >= 0) request.sawNoMap = true;
        if (input.aim) { cardSince = null; return; }
        // Be stricter before remapping held movement without a door request.
        const confirmMs = !request && input.walking ? 350 : 120;
        if (cardSince !== null && at - cardSince >= confirmMs) return commit('drive', 'card', 'high');
        if (!visible || mapHits < 3 || duration < 350 || duration > 1500) return;
        // A mission map can appear alongside a door prompt just after an
        // OCR sample. Give that ambiguous map one read of its own. Bound
        // the grace period so an unavailable reader cannot stall controls.
        if (profile.mouse.hudOCR && assets.ocrLayout && duration < 800 &&
            !(recognized?.sampled >= mapSince)) return;
        if (request?.allowMap && request.sawNoMap && mapSince > request.at) return commit('drive', 'doorMap', 'medium');
        if (restore && at - restore.at < 3000) return commit(restore.layer, 'return', 'medium');
        return;
      }
      // The same OCR result can accompany several HUD samples. Only
      // independent reads of the same make and model can refine the layer.
      if (layer === 'drive' && !request && visible && card && recognized?.aircraft) {
        if (flight?.vehicle === recognized.vehicle && recognized.sampled > flight.sampled &&
            recognized.sampled - flight.sampled <= 1200) return commit('fly', 'aircraft', 'high');
        flight = recognized;
      } else flight = null;
      // Keep W walking during an exit until fresh evidence resolves it.
      // A frozen stream must never change a held W back into RT on a timer.
      if (at - lastCard < 450) {
        if (cardSince !== null && at - cardSince >= 350) {
          if (request?.exit && age >= EXIT_MS) return commit(layer, 'card', 'high');
          if (!request && layer !== 'fly') { evidence = 'card'; confidence = 'high'; }
        }
        return;
      }
      if (request?.exit) {
        if (mapHits >= 2 && ((!visible && mapSince > request.at) || age > 1500)) return commit('foot', 'exit', 'medium');
      } else if (!visible && !covered && duration > (input.pedals ? 6000 : 2500)) {
        // A cutscene or ejection. Only allow a quick, uninterrupted return.
        const next = commit('foot', 'lostMap', 'medium');
        restore = { layer, at };
        return next;
      }
    }

    function describe(now, layer) {
      const stable = { foot: 'ON_FOOT', drive: 'IN_VEHICLE', fly: 'FLYING' }[layer];
      const cue = freshText(now)?.cue;
      if (scenes[cue]) return [scenes[cue], 'high', cue];
      if (menu && now - last <= FRESH_MS) return ['MENU', 'medium', 'prompts'];
      if (cue === 'interaction' && layer === 'foot') return ['INTERACTION', 'high', cue];
      if (cue === 'hotwire' && layer !== 'foot') return ['HOTWIRE', 'medium', cue];
      if (manual) return [stable, 'manual', 'manual'];
      if (request && now - request.at < (request.exit ? EXIT_MS : ENTRY_MS)) {
        return [request.exit ? 'EXITING_VEHICLE' : 'ENTERING_VEHICLE', 'pending', 'door'];
      }
      if (now - lastUsable > FRESH_MS) return ['UNKNOWN', 'unknown', 'stale'];
      if (request?.exit) return ['UNKNOWN', 'pending', 'door'];
      if (layer === 'foot' && cardSince !== null) return ['UNKNOWN', 'pending', 'panel'];
      if (layer !== 'foot' && !map) return ['UNKNOWN', 'unknown', covered ? 'covered' : 'noMap'];
      if (evidence === 'initial') {
        if (!map && mapHits >= 3) return ['ON_FOOT', 'medium', 'noMap'];
        return ['UNKNOWN', 'unknown', 'initial'];
      }
      return [stable, confidence, evidence];
    }
    return {
      reset, choose, door, opened, observe, describe,
      get last() { return last; },
      get exiting() { return !!request?.exit; },
      get inMenu() { return menu; },
      watchMenu: (now) => menu || now - menuAt < 1800,
    };
  }

  const OPENS = /^(MENU|GUIDE|LB|UP|DOWN|LEFT|RIGHT|MAP)$/;
  function freshText(now) {
    return recognized && now - recognized.sampled <= 850 ? recognized : null;
  }
  const leaving = () => !isTester && game.exiting;
  function chooseLayer(next) {
    game.choose();
    switchLayer(next);
  }
  function openedMenu() {
    game.opened(performance.now());
    if (promptMode !== 'auto' && !pointerMode && !watchingMenu) syncPrompts();
  }
  function saw(frame) {
    const { sampled = performance.now(), newStream } = frame;
    if (!active || blurred || pointerMode || measuring || calibration || (!newStream && sampled <= game.last)) return;
    recognized = profile.mouse.hudOCR && !newStream && sampled >= frame.text?.sampled &&
      sampled - frame.text.sampled <= 850 ? frame.text : null;
    const input = { aim: false, walking: false, pedals: false, covering: false, lock: manualStick() };
    for (const code of held.keys()) {
      const action = actionOf.get(code);
      if (action === 'LT' && layer === 'foot') input.aim = true;
      if (action === 'RT' || action === 'LT') input.pedals = true;
      if (action?.startsWith('LS_')) input.walking = true;
      if (OPENS.test(action)) input.covering = true;
    }
    if (watchRing()) {
      if (frame.menu || game.inMenu || scenes[recognized?.cue]) checkRing(false, true, sampled);
      else checkRing(frame.card ? false : frame.breakIn, newStream, sampled);
      input.lock ||= frame.breakIn || lockRing.active;
    }
    const next = game.observe({ ...frame, sampled }, layer, input);
    if (next && next !== layer) switchLayer(next);
    else {
      if (next) {
        // The exit failed. Don't ease a walking stick into the first
        // throttle sample, even when the vehicle layer stayed the same.
        steering.y = 0;
        cachedActions = null;
      }
      if (watchingMenu && !game.watchMenu(sampled)) syncPrompts();
      if (showStats === 2 || next) renderStats();
    }
  }

  /** Change bindings mid-game; keys still held keep working under their new meaning. */
  function switchLayer(next) {
    const keep = [...held];
    if (pointerMode) {
      pointerMode = false;
      keep.length = 0; // don't turn held menu clicks into shots
      if (isTester) window.dispatchEvent(new CustomEvent('padpointer', { detail: false }));
    }
    setLayer(next);
    for (const [code, downAt] of keep) if (actionOf.has(code) && !extras.get(actionOf.get(code))?.steps) setHeld(code, downAt);
    flash(`โหมด${LAYER_NAMES[layer]}`);
  }
  function applyProfile(next) {
    const changed = next.name !== profile?.name;
    profile = next;
    mouse.countsPerCm = profile.mouse.dpi / 2.54;
    mouse.degreesPerCount = 360 / (profile.mouse.cm360 * mouse.countsPerCm);
    if (changed) { game.reset(true); pointerMode = false; promptMode = 'auto'; }
    setLayer(changed ? 'foot' : layer);
  }
  applyProfile(initialProfile);
  onProfile((next) => {
    applyProfile(next);
    for (const peer of peers) tuneReceivers(peer);
    reportCapture(active);
    renderHud();
  });

  function queueSteps() {
    const travel = mouse.countsPerCm * STEP_CM;
    const horizontal = Math.abs(mouse.dx) > Math.abs(mouse.dy);
    const distance = horizontal ? mouse.dx : mouse.dy;
    if (Math.abs(distance) < travel) return;
    const action = horizontal ? (distance > 0 ? 'RIGHT' : 'LEFT') : (distance > 0 ? 'DOWN' : 'UP');
    if (steps.length < 3) steps.push({ action });
    mouse.dx = mouse.dy = 0;
  }

  // ── State -> gamepad ──
  const pending = () => !!(tapUntil.size || macros.length || steps.length);
  function activeActions(now) {
    const cacheable = !pending() && !leaving();
    if (cacheable && cachedActions) return cachedActions;
    const pressed = new Set();
    for (const code of held.keys()) pressed.add(actionOf.get(code));
    for (const [code, until] of tapUntil) {
      if (now < until) pressed.add(actionOf.get(code));
      else tapUntil.delete(code);
    }
    const on = new Set();
    for (const action of pressed) {
      const extra = extras.get(action);
      if (!extra) on.add(action);
      else if (extra.stick) on.add('STICK');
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
    // On foot the pedals would be a weapon, so walk away from a vehicle, don't accelerate.
    if (leaving()) {
      if (on.delete('RT')) on.add('LS_UP');
      if (on.delete('LT')) on.add('LS_DOWN');
    }
    if (cacheable) cachedActions = on;
    return on;
  }
  function keyStick(on, prefix) {
    const x = on.has(`${prefix}_RIGHT`) - on.has(`${prefix}_LEFT`);
    const y = on.has(`${prefix}_DOWN`) - on.has(`${prefix}_UP`);
    const len = Math.hypot(x, y) || 1;
    return [x / len, y / len];
  }
  // In a lock, hold the right stick at the last angle. The wheel nudges it
  // and the arrows rotate it without sending a D-pad or weapon command.
  const manualStick = () => !pointerMode && profile[layer].STICK?.some((code) => held.has(code));
  function holdingStick() {
    if (lockRing.active) expireRing(performance.now());
    return lockRing.active || manualStick();
  }
  function turnStick(degrees) {
    const angle = (radial.x || radial.y ? Math.atan2(radial.y, radial.x) : -Math.PI / 2) + degrees * Math.PI / 180;
    radial.x = Math.cos(angle) * mouse.countsPerCm;
    radial.y = Math.sin(angle) * mouse.countsPerCm;
  }
  function rotateStick(now) {
    if (radial.rotation) turnStick(radial.rotation * 75 * Math.min(50, now - radial.at) / 1000);
    radial.at = now;
  }
  function radialStick(lock, now) {
    const cm = mouse.countsPerCm;
    if (lock) rotateStick(now);
    radial.x += mouse.dx;
    radial.y += mouse.dy;
    mouse.dx = mouse.dy = 0;
    const distance = Math.hypot(radial.x, radial.y);
    if (distance < cm * (lock ? 0.08 : 0.35)) return [0, 0];
    const direction = [radial.x / distance, radial.y / distance];
    if (distance > cm) { radial.x *= cm / distance; radial.y *= cm / distance; }
    return direction;
  }

  function lookScale(aiming) {
    if (measuring || calibration) return 1;
    if (layer === 'foot') return aiming ? profile.mouse.adsScale : 1;
    if (leaving()) return 1;
    return layer === 'fly' ? profile.mouse.flyScale : profile.mouse.driveScale;
  }

  /** Add a mouse movement to the path the camera should follow. */
  function moveLook(dx, dy, at) {
    const m = profile.mouse;
    const perCount = mouse.degreesPerCount * lookScale(look.aiming);
    const x = dx * perCount;
    const y = dy * perCount * m.vertical * (m.invertY ? -1 : 1);
    const since = at - look.at;
    if (since < 1) { look.stepX += x; look.stepY += y; } else {     // <1 ms: one movement in parts
      if (since < 25) look.gap += (since - look.gap) * 0.1;
      Object.assign(look, { stepX: x, stepY: y, at });
    }
    look.askedX += x;
    look.askedY += y;
  }

  // Remote Play may poll several times between two game frames. Expose a movement
  // on the very first read and keep it visible for one game frame. A flick above
  // the stick limit never builds up a backlog, and a reversal drops the old turn.
  function fastLook(now, aiming, frame, topX, topY) {
    const m = profile.mouse;
    const { trail } = look;
    const elapsed = now - look.polled;
    if (aiming !== look.aiming) {
      trail.length = 0;
      look.firstMove = null;
      look.outX = look.outY = 0;
      look.aiming = aiming;
    }
    if (elapsed <= 0 && !mouse.dx && !mouse.dy) return;
    look.polled = now;
    while (trail.length && now - trail[0][0] >= frame - 0.001) trail.shift();
    if (mouse.dx || mouse.dy) {
      const scale = mouse.degreesPerCount * lookScale(aiming) * m.fps;
      const x = mouse.dx * scale / topX;
      const y = mouse.dy * scale * m.vertical * (m.invertY ? -1 : 1) / topY;
      mouse.dx = mouse.dy = 0;
      const length = Math.hypot(x, y);
      const reversed = x * look.outX + y * look.outY < 0;
      if (reversed || !trail.length) look.firstMove = now;
      if (reversed || length >= 1) trail.length = 0;
      look.lastMove = now;
      const limit = Math.max(1, length);
      trail.push([now, x / limit, y / limit]);
    } else if (trail.length && look.lastMove - look.firstMove >= frame - 0.001 &&
        now - look.lastEvent >= 9 && Math.hypot(look.outX * topX, look.outY * topY) > 10) {
      // A sustained turn has stopped. Allow a 125 Hz mouse one 8 ms gap plus
      // scheduling jitter. Fine aim and isolated counts still need a full frame.
      trail.length = 0;
    }
    let x = 0, y = 0;
    for (const [at, dx, dy] of trail) {
      // Fractional last poll when game and polling periods don't divide evenly.
      const weight = Math.min(1, (frame - (now - at)) / Math.min(frame, elapsed || frame));
      x += dx * weight;
      y += dy * weight;
    }
    const old = m.smoothing ** ((elapsed || 8) / 8);
    const scale = (1 - old) / Math.max(1, Math.hypot(x, y));
    look.outX = look.outX * old + x * scale;
    look.outY = look.outY * old + y * scale;
  }

  /**
   * Make the camera turn by the same angle per centimetre of mouse as on a PC.
   *
   * A stick sets a speed. Average over a game frame so that the angle depends
   * on how far the mouse moved, even when the web page polls much faster.
   *
   * The game turns at  top * ((stick - deadzone) / (1 - deadzone)) ^ curve  deg/s,
   * which we solve for `stick`.
   */
  function mouseStick(now, aiming) {
    const m = profile.mouse;
    const frame = 1000 / m.fps;
    const topX = aiming ? m.adsTurn : m.maxTurn;
    const topY = topX * m.verticalTurn;
    const elapsed = now - look.polled;
    if (m.lowLatency && !measuring) {
      fastLook(now, aiming, frame, topX, topY);
    } else if (elapsed > 0) {
      look.polled = now;
      look.aiming = aiming;
      // The hand has moved on since the last event: assume it kept going until the next is due.
      const since = now - look.at;
      const ahead = since < look.gap * 1.5 ? Math.min(1, since / look.gap) : 0;
      const x = look.askedX + look.stepX * ahead - look.givenX;
      const y = look.askedY + look.stepY * ahead - look.givenY;
      // Time the game needs for a turn at full stick. What does not fit now is finished later.
      const timeFor = (dx, dy) => Math.hypot(dx / topX, dy / topY) * 1000;
      const share = Math.min(1, Math.min(elapsed, frame) / (timeFor(x, y) || 1));
      look.givenX += x * share;
      look.givenY += y * share;
      const left = [look.askedX - look.givenX, look.askedY - look.givenY];
      const keep = Math.min(1, CARRY_MS / (timeFor(...left) || 1));
      look.askedX = look.givenX + left[0] * keep;
      look.askedY = look.givenY + left[1] * keep;

      const { trail } = look;
      trail.push([now, look.givenX, look.givenY]);
      while (trail.length > 2 && trail[1][0] <= now - frame) trail.shift();
      const [from, to] = [trail[0], trail[1] ?? trail[0]];
      const k = to === from ? 0 : Math.min(1, Math.max(0, (now - frame - from[0]) / (to[0] - from[0])));
      const speed = (given, axis, top) => ((given - from[axis] - (to[axis] - from[axis]) * k) / frame) * 1000 / top;
      const old = m.smoothing ** (elapsed / 8);
      look.outX = look.outX * old + speed(look.givenX, 1, topX) * (1 - old);
      look.outY = look.outY * old + speed(look.givenY, 2, topY) * (1 - old);
    }
    const speed = Math.hypot(look.outX, look.outY);   // as a fraction of the top speed
    if (speed < 0.0002) return [0, 0];
    const out = m.deadzone + (1 - m.deadzone) * Math.min(1, speed) ** (1 / m.curve);
    return [(look.outX / speed) * out, (look.outY / speed) * out];
  }

  /**
   * Movement keys are all or nothing. On foot that is what we want, but a vehicle would jerk
   * from lock to lock, so there the stick rolls over quickly instead of jumping.
   */
  function moveStick(now, on) {
    const target = keyStick(on, 'LS');
    const elapsed = Math.min(now - steering.at, 50);
    steering.at = now;
    const roll = (value, goal) => {
      if (layer === 'foot' || leaving()) return goal;
      if (goal && value / goal < STEER_START) return goal * STEER_START;     // react at once
      const step = elapsed / (goal ? STEER_IN_MS : STEER_OUT_MS);
      return value < goal ? Math.min(goal, value + step) : Math.max(goal, value - step);
    };
    steering.x = roll(steering.x, target[0]);
    steering.y = roll(steering.y, target[1]);
    steering.moving = steering.x !== target[0] || steering.y !== target[1];
    return [steering.x, steering.y];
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
    // The browser provides motor intensities, with no indication of the
    // event that caused them. Count requests for diagnostics only.
    playEffect: async (effect, params) => {
      if (active && !blurred && !isTester && effect === 'dual-rumble' && params?.duration > 0 &&
          (params.strongMagnitude > 0 || params.weakMagnitude > 0)) rumbleCount++;
      return 'complete';
    },
    reset: async () => 'complete',
  };

  // A fresh snapshot each time, as Chrome does, so callers can diff old vs new.
  function snapshot(index) {
    const now = performance.now();
    polls += 1;
    if (look.pendingAt !== null) {
      const wait = now - look.pendingAt;
      if (statsRun && showStats === 2 && wait >= 0) {
        statsRun.wait += wait;
        statsRun.peak = Math.max(statsRun.peak, wait);
        statsRun.samples++;
      }
      look.pendingAt = null;
    }
    let on;
    let stick;                    // right stick
    if (measuring?.buttons) {
      on = new Set(measuring.buttons);
      stick = [measuring.x, measuring.y];
    } else if (calibration) {
      const c = calibrationPad(now);
      on = c.on;
      stick = [c.x, 0];
    } else {
      on = activeActions(now);
      const byKeys = keyStick(on, 'RS');
      // LT means "aim" on foot but "brake" in a car.
      if (lockRing.active) expireRing(now);
      const lock = lockRing.active || on.has('STICK');
      const wheelOpen = lock || (!macros.length && (profile.radial[layer] ?? []).some((button) => on.has(button)));
      if (!wheelOpen) radial.x = radial.y = 0;
      if (wheelOpen || pointerMode) resetLook();
      else if (!profile.mouse.lowLatency || measuring) mouse.dx = mouse.dy = 0;
      const byMouse = pointerMode ? [0, 0]
        : wheelOpen ? radialStick(lock, now) : mouseStick(now, layer === 'foot' && on.has('LT'));
      stick = byKeys[0] || byKeys[1] ? byKeys : byMouse;
    }
    const pad = Object.create(Gamepad.prototype);
    function field(key, value) {
      Object.defineProperty(pad, key, { value, enumerable: true });
    }
    field('id', 'Xbox 360 Controller (XInput STANDARD GAMEPAD)');
    field('index', index);
    field('connected', true);
    field('mapping', 'standard');
    field('timestamp', now);
    field('axes', [...moveStick(now, on), ...stick]);
    field('buttons', BUTTONS.map((id) => {
      const pressed = on.has(id);
      return { pressed, touched: pressed, value: pressed ? 1 : 0 };
    }));
    field('vibrationActuator', vibrationActuator);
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
    wantLock = true;
    try {
      // Raw input without OS mouse acceleration, where supported.
      await target.requestPointerLock({ unadjustedMovement: true });
    } catch {
      try { await target.requestPointerLock(); }
      catch (err) { console.warn('[PadBridge] pointer lock failed:', err); }
    }
    updateCapture();
  }
  function updateCapture() {
    if (!document.pointerLockElement) wantLock = false;
    if (active === wantLock) return;
    active = wantLock;
    presence = null;
    rumbleCount = 0;
    game.reset();
    rawMouse = false;
    calibration = measuring = null;
    pointerMode = false;
    setLayer(layer);
    if (active) announce();
    reportCapture(active);
    renderHud();
  }
  document.addEventListener('pointerlockchange', updateCapture);
  window.addEventListener('blur', () => {
    blurred = true;
    presence = null;
    game.reset();
    releaseAll();
    if (active) { renderStats(); syncPrompts(); }
  });
  window.addEventListener('focus', () => {
    blurred = false;
    if (active) syncPrompts();
  });
  // In games where Escape means "pause", the main process catches the key for us,
  // because the browser would otherwise use it to release the mouse.
  onEscape(() => {
    if (!active) return;
    if (calibration || measuring) { stopCalibration(); return; }
    setAutoStick(false);
    macros.push({ steps: [[['MENU'], 100]] });
    openedMenu();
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
    if (action === 'FOOT') {
      const dismiss = lockRing.active || lockRing.dismissed || performance.now() - lockRing.last <= RING_TIMEOUT_MS;
      chooseLayer('foot');
      lockRing.dismissed = dismiss;
      return true;
    }
    if (action === 'PROMPTS') {
      promptMode = promptMode === 'auto' ? 'legend' : promptMode === 'legend' ? null : 'auto';
      syncPrompts();
      flash(promptMode === 'auto' ? 'แสดงปุ่ม PC ทับไอคอน' : promptMode ? 'แสดงแถบเทียบปุ่ม' : 'ซ่อนป้ายปุ่ม PC');
      return true;
    }
    if (action === 'LAYER' || action === 'FLY') {
      const target = action === 'FLY' ? 'fly' : 'drive';
      if (profile[target]) {
        const back = action === 'FLY' ? layer === 'fly' : layer !== 'foot';
        chooseLayer(back ? 'foot' : target);
      }
      return true;
    }
    if (action === 'POINTER') {
      pointerMode = !pointerMode;
      game.reset();
      setLayer(layer);
      flash(pointerMode ? 'โหมดเมนู ขยับเมาส์เพื่อเลือก คลิกซ้ายตกลง คลิกขวาย้อนกลับ กด WASD เพื่อกลับไปเล่น' : 'กลับสู่โหมดเล่นเกม');
      if (isTester) window.dispatchEvent(new CustomEvent('padpointer', { detail: pointerMode }));
      return true;
    }
    if (action === 'OVERLAY') { toggleOverlay(); return true; }
    if (action === 'STATS') { showStats = (showStats + 1) % 3; syncStats(); return true; }
    if (action === 'CALIBRATE') {
      if (!isTester) {
        releaseAll();
        game.reset();
        measuring = {};
        syncPrompts();
        if (showOverlay) toggleOverlay();
        measure();
      }
      return true;
    }
    return false;
  }
  function stopCalibration() {
    calibration = measuring = null;
    releaseAll();
    syncPrompts();
    flash('ยกเลิกการวัดแล้ว ใช้ค่าเดิม');
  }

  /** A key, button or wheel notch bound to a control went down. */
  function press(code, tapMs = 0) {
    const action = actionOf.get(code);
    const extra = extras.get(action);
    if (lockRing.active && interruptsRing(action)) setAutoStick(false);
    if (extra?.stick && !holdingStick()) {
      resetStick();
      flash('ค้างปุ่มนี้ไว้ ใช้เมาส์ชี้มุม หรือกด ← → หมุน แล้วใช้ล้อเมาส์ปรับละเอียด');
    }
    if (rotateKeys[code] && (action === 'LEFT' || action === 'RIGHT') && holdingStick()) {
      rotateStick(performance.now());
      radial.rotation = rotateKeys[code];
      return;
    }
    // On foot Y alone does more than open doors.
    if (!pointerMode && (action === 'VEHICLE' || (action === 'Y' && layer !== 'foot'))) {
      game.door(performance.now(), layer, lockRing.active);
      cachedActions = null;
      if (showStats === 2 || leaving()) renderStats();
    }
    if (OPENS.test(action)) openedMenu();
    const aiming = extra?.aim && activeActions(performance.now()).has('LT');
    if (extra?.steps && !aiming) {
      if (macros.length < 2) macros.push({ steps: extra.steps });
      return;
    }
    if (tapMs) tapUntil.set(code, performance.now() + tapMs);
    else setHeld(code);
  }
  function release(code) {
    if (radial.rotation && radial.rotation === rotateKeys[code]) {
      rotateStick(performance.now());
      radial.rotation = 0;
    }
    const down = held.get(code);
    if (down === undefined) return;
    held.delete(code);
    cachedActions = null;
    if (extras.get(actionOf.get(code))?.stick) {
      if (!holdingStick()) resetStick();
      return;
    }
    const until = down + MIN_PRESS_MS;
    if (performance.now() < until) tapUntil.set(code, until);
  }

  listen('keydown', (e) => {
    if (paused()) return;
    // GTA VI menus can close in the game without notifying the page. Resume
    // gameplay on the first movement key, before looking up its binding.
    if (active && pointerMode && !e.metaKey && !e.repeat &&
        (profile.foot[movement[e.code]]?.includes(e.code) || profile[layer].STICK?.includes(e.code))) switchLayer(layer);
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
    if (calibration || measuring) {
      swallow(e);
      if (e.repeat) return;
      if (calibration && e.code === 'Space') calibrationNext(performance.now());
      else if (action === 'CALIBRATE') stopCalibration();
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
    if (e.key === 'Meta') releaseAll();
    release(e.code);
    // On a Mac, Caps Lock sends only key-down when it turns on and only key-up when it turns off.
    if (active && isMac && e.code === 'CapsLock' && actionOf.has(e.code)) press(e.code, CAPS_TAP_MS);
    if (active && actionOf.has(e.code)) swallow(e);
  });
  // Normal mouse events are bundled once per screen frame. Raw ones arrive as the mouse sends
  // them, so use those where the browser has them.
  let rawMouse = false;
  function moved(e) {
    if (!active || measuring || !(e.movementX || e.movementY)) return;
    if (e.type === 'pointerrawupdate') rawMouse = true;
    else if (rawMouse) return;
    if (lockRing.active) expireRing(performance.now());
    moves += 1;
    look.lastEvent = e.timeStamp;
    // Time the oldest movement waiting for the next real getGamepads read.
    if (showStats === 2 && statsRun && !pointerMode) {
      look.pendingAt ??= e.getCoalescedEvents?.()[0]?.timeStamp ?? e.timeStamp;
    }
    mouse.dx += e.movementX;
    mouse.dy += e.movementY;
    if (pointerMode) queueSteps();
    else if (!profile.mouse.lowLatency) moveLook(e.movementX, e.movementY, e.timeStamp);
  }
  listen('pointerrawupdate', (e) => { moved(e); if (active) swallow(e); });
  listen('mousemove', (e) => { moved(e); if (active) swallow(e); });
  listen('mousedown', (e) => {
    if (!active) {
      // Tester: clicks on empty space light up too; clicks on controls stay normal clicks.
      const code = `Mouse${e.button}`;
      if (isTester && !paused() && actionOf.get(code) in profile[layer] &&
          !e.target.closest('button, input, label, summary, [data-a]')) press(code);
      return;
    }
    swallow(e);
    const code = `Mouse${e.button}`;
    if (calibration || measuring) return;
    if (actionOf.get(code) === 'TOGGLE') { document.exitPointerLock(); return; }
    if (runAppAction(actionOf.get(code))) { report(code); return; }
    if (actionOf.has(code)) press(code);
    report(code);
  });
  listen('mouseup', (e) => {
    release(`Mouse${e.button}`);
    if (active) swallow(e);
  });
  listen('wheel', (e) => {
    if (!active) return;
    swallow(e);
    if (!e.deltaY) return;
    const code = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
    if (calibration || measuring) return;
    if (holdingStick()) {
      turnStick(Math.sign(e.deltaY) * 5);
      return;
    }
    const action = actionOf.get(code);
    if (action && !Object.hasOwn(profile.app, action)) press(code, WHEEL_TAP_MS);
    report(code);
  });
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu',
    'pointermove', 'pointerdown', 'pointerup']) {
    listen(type, (e) => { if (active) swallow(e); });
  }

  // ── On-page status (play window only; the settings page has its own UI) ──
  let hud;
  let hudTimer;
  const keyName = (code) => assets.keys.full[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
  const shortName = (code) => assets.keys.short[code] ?? keyName(code).slice(0, 4);
  const keyLabel = (action) => (profile.app[action][0] ? keyName(profile.app[action][0]) : '');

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
    if (hideAfter) hudTimer = setTimeout(() => { hud.style.opacity = '0'; hud.style.pointerEvents = 'none'; }, hideAfter);
    const parent = document.fullscreenElement || document.body;
    if (hud.parentNode !== parent) parent.appendChild(hud);
  }
  const stopKeys = () => profile.app.TOGGLE.map((c) => keyName(c)).join(' หรือ ');
  const flash = (text) => showHud(text, { background: '#1c6b3c', hideAfter: 1800 });

  // ── Key map drawn over the game ──
  const OVERLAY_CSS = `
    :host { position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; }
    .face { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 3vw; padding: 3vh 3vw;
      font: 15px/1.5 system-ui, "Leelawadee UI", Thonburi, sans-serif; color: #eceff1; }
    /* Two copies: surfaces at 50% so the game shows through, and lettering at full strength on top. */
    .surfaces { background: #101312; opacity: .5; }
    .surfaces :is(text, ul) { visibility: hidden; }
    .lettering svg :is(path, circle, rect):not(.icon) { visibility: hidden; }
    svg { flex: 0 1 auto; width: min(74vw, 165vh); max-height: 94vh; }
    :is(.body, .dish) { stroke: #9fb0a8; stroke-width: 1.5; }
    .seam { fill: none; stroke: #7d8d86; stroke-width: 1.5; }
    .p { stroke: #c3d0ca; stroke-width: 1.5; }
    path.p, circle.p:not([fill]) { fill: #4a5852; }
    .ring { fill: none; stroke: #101312; stroke-width: 2; }
    .box { fill: #29302d; stroke: #c3d0ca; stroke-width: 1.5; }
    .line { fill: none; stroke: #fff; stroke-width: 2; }
    .dot { fill: #fff; }
    .on :is(.p, .box) { fill: #45d483; stroke: #b9f5d2; }
    .on .line { stroke: #45d483; stroke-width: 3; }
    .on .dot { fill: #45d483; }
    .icon { fill: none; stroke: #fff; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
    text { fill: #fff; font-size: 16px; paint-order: stroke; stroke: #101312; stroke-width: 3px; stroke-linejoin: round; }
    .n { font-weight: 600; } .full { text-anchor: end; } .short, .letter { text-anchor: middle; }
    .short { font-size: 15px; } .letter { font-weight: 700; }
    ul { flex: none; margin: 0; padding: 0; list-style: none; max-height: 94vh; text-shadow: 0 0 3px #101312, 0 0 3px #101312, 0 0 3px #101312; }
    li { display: flex; gap: 12px; } b { min-width: 96px; text-align: right; }`;

  function buildOverlay() {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    root.adoptedStyleSheets = [sheet];
    const drawing = new DOMParser().parseFromString(
      assets.drawing.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml').documentElement;
    const faces = ['surfaces', 'lettering'].map((name) => {
      const face = document.createElement('div');
      face.className = `face ${name}`;
      face.append(document.importNode(drawing, true), document.createElement('ul'));
      root.append(face);
      return face;
    });
    overlay = { host, faces };
  }
  /** Write the keys of the current profile and layer onto the drawing. */
  function fillOverlay() {
    if (!overlay) return;
    const extraRows = [];
    for (const { id, label, set } of pointerMode ? [] : profile.extras[layer] ?? []) {
      const codes = profile[layer][id];
      const last = extraRows.at(-1);
      if (set && last?.[1] === set && codes.length) last[0] = [last[0][0], codes[0]];
      else extraRows.push([codes, set ?? label, !!set]);
    }
    const rows = [
      ...extraRows,
      ...assets.appActions
        .filter(({ id }) => (id !== 'LAYER' || profile.drive) && (id !== 'FLY' || profile.fly))
        .map(({ id, label }) => [profile.app[id], label]),
    ].filter(([codes]) => codes?.length);
    for (const face of overlay.faces) {
      for (const node of face.querySelectorAll('[data-a]')) {
        const code = [...actionOf].find(([, action]) => action === node.dataset.a)?.[0];
        const full = node.querySelector('.full');
        const short = node.querySelector('.short');
        if (full) full.textContent = code ? keyName(code) : 'ว่าง';
        if (short) short.textContent = code ? shortName(code) : '–';
      }
      face.querySelector('ul').replaceChildren(...rows.map(([codes, label, range]) => {
        const row = document.createElement('li');
        const key = document.createElement('b');
        key.textContent = codes.map(keyName).join(range ? ' – ' : ' / ');
        row.append(key, label);
        return row;
      }));
    }
  }
  function lightOverlay() {
    if (!showOverlay) return;
    requestAnimationFrame(lightOverlay);
    const on = activeActions(performance.now());
    for (const node of overlay.faces[0].querySelectorAll('[data-a]')) node.classList.toggle('on', on.has(node.dataset.a));
  }
  function toggleOverlay() {
    if (isTester) return;
    showOverlay = !showOverlay;
    if (showOverlay && !overlay) buildOverlay();
    if (showOverlay) { fillOverlay(); requestAnimationFrame(lightOverlay); }
    renderOverlay();
  }
  function renderOverlay() {
    if (isTester || !document.body) return;
    const parent = document.fullscreenElement || document.body;
    if (!showOverlay) overlay?.host.remove();
    else if (overlay.host.parentNode !== parent) parent.appendChild(overlay.host);
    if (!overlayButton) {
      overlayButton = document.createElement('button');
      overlayButton.type = 'button';
      overlayButton.tabIndex = -1;
      overlayButton.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:2147483647;padding:10px 16px;border:0;border-radius:8px;' +
        'font:15px/1.5 system-ui,"Leelawadee UI",Thonburi,sans-serif;color:#fff;background:#33383f;cursor:pointer';
      overlayButton.addEventListener('click', () => { overlayButton.blur(); toggleOverlay(); });
    }
    const key = keyLabel('OVERLAY');
    overlayButton.textContent = `${showOverlay ? 'ซ่อน' : 'แสดง'}ผังปุ่ม${key ? ` (${key})` : ''}`;
    // While playing the mouse is captured, so the button could not be clicked anyway.
    overlayButton.hidden = active;
    if (overlayButton.parentNode !== parent) parent.appendChild(overlayButton);
  }

  function renderHud() {
    renderOverlay();
    syncPrompts();
    if (calibration) {
      const { step, startedAt } = calibration;
      const hint = startedAt ? 'กำลังวัด กด Space เมื่อถึงจุดที่บอก' : STEPS[step].text;
      showHud(`${step + 1}/${STEPS.length}  ${hint}`, { center: true });
    } else if (active) {
      showHud(`${profile.name}: เริ่มแล้ว กด ${stopKeys()} เพื่อหยุด` +
        (keyLabel('OVERLAY') ? ` กด ${keyLabel('OVERLAY')} เพื่อดูผังปุ่ม` : '') +
        (profile.mouse.calibrated || !keyLabel('CALIBRATE') ? '' : ` กด ${keyLabel('CALIBRATE')} เพื่อวัดความเร็วกล้องของเกมนี้`),
      { background: '#1c6b3c', hideAfter: 4000 });
    } else {
      showHud(`คลิกที่นี่ หรือกด ${keyLabel('TOGGLE')} เพื่อใช้คีย์บอร์ดและเมาส์ (${profile.name})`);
    }
  }
  // ── Connection stats: ping comes from the stream's own WebRTC connection ──
  const peers = new Set();
  const priorTargets = new WeakMap();
  const peerStreams = new WeakMap();
  let statsRun = null;
  let polls = 0, moves = 0;

  function tuneReceivers(peer) {
    // Synchronized tracks use the larger target. Keep unrelated voice audio alone.
    const synced = new Set();
    for (const stream of peerStreams.get(peer) ?? []) {
      if (stream.getVideoTracks().length) {
        for (const track of stream.getAudioTracks()) synced.add(track);
      }
    }
    for (const receiver of peer.getReceivers?.() ?? []) {
      if (!('jitterBufferTarget' in receiver)) continue;
      try {
        if (profile.mouse.lowLatency && (receiver.track?.kind === 'video' || synced.has(receiver.track))) {
          if (!priorTargets.has(receiver)) priorTargets.set(receiver, receiver.jitterBufferTarget);
          receiver.jitterBufferTarget = 0;
        } else if (priorTargets.has(receiver)) {
          if (receiver.jitterBufferTarget === 0) receiver.jitterBufferTarget = priorTargets.get(receiver);
          priorTargets.delete(receiver);
        }
      } catch { /* Optional browser hint. Leave unsupported receivers alone. */ }
    }
  }

  if (!isTester && window.RTCPeerConnection) {
    const Native = window.RTCPeerConnection;
    window.RTCPeerConnection = class RTCPeerConnection extends Native {
      constructor(...args) {
        super(...args);
        const streams = new Set();
        peerStreams.set(this, streams);
        this.addEventListener('track', (event) => {
          for (const stream of event.streams ?? []) streams.add(stream);
          tuneReceivers(this);
        });
        this.addEventListener('connectionstatechange', () => {
          if (this.connectionState === 'connected') { peers.add(this); tuneReceivers(this); }
          else peers.delete(this);
          syncStats();
        });
      }
      close() {
        super.close();
        if (peers.delete(this)) syncStats();
      }
    };
  }
  function syncStats() {
    look.pendingAt = null;
    if (statsRun?.frame) {
      statsRun.frame.cancel();
      statsRun.frame = null;
    }
    if (!showStats || !peers.size) {
      clearTimeout(statsRun?.timer);
      statsRun = null;
      statsText = '';
    } else if (!statsRun) {
      statsRun = { previous: null, timer: null, wait: 0, peak: 0, samples: 0 };
      updateStats(statsRun);
    }
    renderStats();
  }
  // Sample a single WebRTC frame per stats interval, only while details are open.
  // receiveTime is the LAST packet. expectedDisplayTime is a prediction.
  function sampleFrame(video) {
    const player = [...document.querySelectorAll('video')].find((v) =>
      !v.paused && v.videoWidth && v.requestVideoFrameCallback &&
      (!video.trackIdentifier || v.srcObject?.getVideoTracks?.().some((t) => t.id === video.trackIdentifier)));
    if (!player) return null;
    const sample = { cancel: () => player.cancelVideoFrameCallback(id) };
    const id = player.requestVideoFrameCallback((_now, { receiveTime, expectedDisplayTime }) => {
      if (Number.isFinite(receiveTime) && expectedDisplayTime >= receiveTime) {
        sample.ms = Math.round(expectedDisplayTime - receiveTime);
      }
    });
    return sample;
  }
  async function updateStats(run) {
    let ping = null;
    let video = null;
    let codec;
    for (const peer of peers) {
      let reports;
      try { reports = await peer.getStats(); }
      catch { reports = null; }  // The stream can close during a read.
      if (run !== statsRun) return;
      if (!reports || !peers.has(peer)) continue;
      let selected, nominated, incoming;
      for (const report of reports.values()) {
        if (report.type === 'transport' && report.selectedCandidatePairId) selected ??= report.selectedCandidatePairId;
        if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') nominated ??= report;
        if (report.type === 'inbound-rtp' && report.kind === 'video') incoming ??= report;
      }
      const pair = selected ? reports.get(selected) : nominated;
      if (Number.isFinite(pair?.currentRoundTripTime)) ping = Math.round(pair.currentRoundTripTime * 1000);
      if (incoming) {
        video = incoming;
        codec = reports.get(incoming.codecId)?.mimeType?.split('/').pop();
      }
    }
    statsText = '';
    if (ping !== null) {
      statsText = `Ping ${ping} ms`;
      statsColor = ping <= 30 ? '#7be3a4' : ping <= 70 ? '#ffd479' : '#ff9a8a';
      if (video) {
        if (video.framesPerSecond) statsText += `   ${Math.round(video.framesPerSecond)} fps`;
        const previous = run.previous;
        if (previous && video.id === previous.id) {
          const lost = Math.max(0, video.packetsLost - previous.packetsLost);
          const received = video.packetsReceived - previous.packetsReceived;
          if (received + lost > 0) statsText += `   แพ็กเก็ตหาย ${((100 * lost) / (received + lost)).toFixed(1)}%`;
          if (showStats === 2) statsText += details(video, previous, codec, run);
        }
      }
    }
    polls = moves = 0;
    run.wait = run.peak = run.samples = 0;
    run.frame?.cancel();
    run.frame = showStats === 2 && video ? sampleFrame(video) : null;
    run.previous = video;
    renderStats();
    // Schedule after the read so slow calls never overlap within a run.
    run.timer = setTimeout(() => updateStats(run), 1000);
  }
  /** Where the time goes, for tracking down delay. */
  function details(now, before, codec, run) {
    const seconds = (now.timestamp - before.timestamp) / 1000;
    const perFrame = (total, count) => {
      const frames = now[count] - before[count];
      const ms = 1000 * (now[total] - before[total]);
      return frames > 0 && ms >= 0 ? (ms / frames).toFixed(0) : '–';
    };
    const rate = (count) => seconds > 0 ? (count / seconds).toFixed(0) : '–';
    const dropped = now.framesDropped - before.framesDropped;
    const format = [codec, now.frameHeight && `${now.frameHeight}p`, dropped >= 0 && `ตก ${dropped} เฟรม`].filter(Boolean);
    return (format.length ? '   ' + format.join(' ') : '') +
      `\nรอในบัฟเฟอร์ ${perFrame('jitterBufferDelay', 'jitterBufferEmittedCount')} ms   ถอดรหัส ${perFrame('totalDecodeTime', 'framesDecoded')} ms` +
      `   รับถึงถอดรหัสเสร็จ ${perFrame('totalProcessingDelay', 'framesDecoded')} ms` +
      (run.frame?.ms != null ? `\nแพ็กเก็ตสุดท้ายถึงเวลาฉายโดยประมาณ ${run.frame.ms} ms` : '') +
      `\nหน้าเว็บอ่านจอย ${rate(polls)}/วินาที   เมาส์ ${rate(moves)}/วินาที${rawMouse ? ' (ดิบ)' : ''}` +
      (active && assets.nativeMouse && profile.mouse.uncoalesced ? '   AppKit' : '') +
      (run.samples ? `\nเมาส์ถึงอ่านจอย เฉลี่ย ${(run.wait / run.samples).toFixed(1)} ms   สูงสุด ${run.peak.toFixed(1)} ms` : '');
  }
  function gameState() {
    const now = performance.now();
    let result = game.describe(now, layer);
    if (!active || blurred || measuring || calibration) result = ['UNKNOWN', 'unknown', 'inactive'];
    else if (pointerMode) result = ['MENU', 'manual', 'pointer'];
    else if (!scenes[result[2]] && result[0] !== 'MENU') {
      if (lockRing.active && now - lockRing.last <= RING_TIMEOUT_MS) result = ['BREAK_IN', 'high', 'ring'];
      else if (layer === 'foot' && [...held.keys()].some((code) => actionOf.get(code) === 'LT')) {
        result = ['AIMING', 'input', 'aim'];
      }
    }
    const [state, confidence, reason] = result;
    return { state, confidence, reason, layer, wHeld: !!shadowLabel && held.has('KeyW'), rumbleCount, text: freshText(now),
      region: presence && now - presence.at < 45000 ? presence.region : null };
  }
  function stateDetails() {
    const { state, confidence, reason, rumbleCount, text, region } = gameState();
    const levels = { high: 'มั่นใจสูง', medium: 'มั่นใจปานกลาง', manual: 'เลือกเอง',
      input: 'จากปุ่ม', unknown: 'ยังไม่ทราบ', pending: 'รอยืนยัน' };
    const reasons = {
      initial: 'ข้อมูลยังไม่พอ', stale: 'ไม่มีภาพใหม่ที่ใช้ได้', inactive: 'หยุดตรวจชั่วคราว',
      manual: 'ล็อกผังปุ่ม', pointer: 'โหมดเมนู', prompts: 'ปุ่ม X A B', door: 'สั่งขึ้นหรือลงรถ',
      ring: 'วงแหวนกลางจอ', aim: 'กดเล็ง', panel: 'เห็นป้ายคล้ายชื่อรถ', card: 'ป้ายชื่อรถ',
      doorMap: 'แผนที่ปรากฏหลังสั่งขึ้นรถ', return: 'แผนที่กลับมา', exit: 'สั่งลงรถและป้ายหาย',
      lostMap: 'แผนที่หายต่อเนื่อง', covered: 'แผนที่ถูกบัง', noMap: 'ไม่เห็นแผนที่',
      map: 'เมนูแผนที่', menu: 'ข้อความเมนู', scan: 'ข้อมูลรถ', locked: 'รถล็อกอยู่',
      wasted: 'เสียชีวิต', busted: 'ถูกจับ', interaction: 'มีคำสั่งให้โต้ตอบ', hotwire: 'คำแนะนำต่อสายไฟ',
      aircraft: 'ยืนยันชื่ออากาศยานสองครั้ง',
    };
    const details = [];
    if (profile.mouse.hudOCR && assets.ocrLayout) {
      details.push(text ? `OCR ${text.ms} ms` : 'OCR …');
      if (text?.action || text?.vehicle) details.push(text.action || text.vehicle);
    }
    if (region) details.push('Xbox · ' + region);
    if (shadowLabel) details.push(shadowLabel);
    return `${state} · ${levels[confidence]} · ${reasons[reason]} · คำสั่งสั่น ${rumbleCount}` +
      (details.length ? '\n' + details.join('   ') : '');
  }
  function renderStats() {
    if (isTester || !document.body) return;
    if (!statsBox) {
      statsBox = document.createElement('div');
      statsBox.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;padding:4px 10px;border-radius:6px;' +
        'background:rgba(0,0,0,.65);font:14px/1.4 system-ui,"Leelawadee UI",Thonburi,sans-serif;' +
        'font-variant-numeric:tabular-nums;white-space:pre;pointer-events:none';
    }
    const mode = !active ? '' : pointerMode ? 'เมนู' : lockRing.active ? 'Break In • อัตโนมัติ' :
      leaving() ? 'กำลังลงรถ · เดิน' : profile.drive ? LAYER_NAMES[layer] : '';
    let text = [mode, statsText].filter(Boolean).join('   ');
    if (active && showStats === 2 && profile.drive) text += '\n' + stateDetails();
    if (statsBox.textContent !== text) statsBox.textContent = text;
    statsBox.style.color = statsText ? statsColor : '#ffffff';
    statsBox.hidden = !showStats || !statsBox.textContent;
    const parent = document.fullscreenElement || document.body;
    if (statsBox.parentNode !== parent) parent.appendChild(statsBox);
  }

  document.addEventListener('fullscreenchange', () => { renderHud(); renderStats(); });
  window.addEventListener('load', () => {
    renderHud();
    announce();
    // Now and then the site's page never finishes starting. Say what to do instead of sitting there.
    if (location.hostname === 'play.xbox.com') {
      setTimeout(() => {
        const started = Object.keys(document.body).some((key) => key.startsWith('__react'));
        if (!started) showHud('หน้าเว็บ Xbox โหลดไม่เสร็จ กด F5 เพื่อโหลดใหม่', { background: '#8a4b12', center: true });
        if (!started) console.error('[PadBridge] page did not start');
      }, 15000);
    }
  });

  if (isTester) Object.assign(window, {
    startCapture, setPadLayer: setLayer, hasPendingPadInput: () => pending() || steering.moving,
  });

  // For the code that watches the picture, which runs outside the page.
  return {
    /** Whether to look for signs of a vehicle now, and what was seen. */
    watching: () => active && !blurred && !measuring && !calibration && !pointerMode,
    saw, gameState,
    stopShadow: () => { shadowLabel = null; },
    presence: (region) => {
      if (!active || blurred) return;
      presence = region ? { at: performance.now(), region } : null;
      if (showStats === 2) renderStats();
    },
    measuring: () => !!measuring,
    /** Hold the right stick and buttons; without arguments, the mouse path is in control. */
    hold: (x, y = 0, buttons = []) => { if (measuring) measuring = x === undefined ? {} : { x, y, buttons }; },
    /** Move the mouse path, as mouse counts. */
    move: (dx, dy) => { if (measuring) moveLook(dx, dy, performance.now()); },
    say: (text) => { if (measuring) showHud(text, { center: true }); },
    finish: (text) => { measuring = null; releaseAll(); syncPrompts(); flash(text); },
    byHand: () => { measuring = null; calibration = { step: 0, startedAt: 0, result: {} }; renderHud(); },
  };
}

/**
 * Reads from the picture how far the game's camera has turned. While the player stands still
 * every direction has its own view, so one slow turn gives a map to look directions up in.
 * Runs in the preload's own world; `pad` is what installVirtualPad() returned.
 */
function cameraEye(pad, video) {
  const W = 64, H = 36;               // enough to tell directions apart, and quick to compare
  const paint = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
  paint.imageSmoothingQuality = 'medium';

  // ── Pictures ──
  /** The picture's brightness with exposure taken out: average 0, spread 1. */
  function grab() {
    paint.drawImage(video, 0, 0, W, H);
    const { data } = paint.getImageData(0, 0, W, H);
    const image = new Float32Array(W * H);
    for (let i = 0; i < image.length; i++) image[i] = 0.3 * data[i * 4] + 0.6 * data[i * 4 + 1] + 0.1 * data[i * 4 + 2];
    const mean = image.reduce((a, b) => a + b) / image.length;
    const spread = Math.sqrt(image.reduce((a, b) => a + (b - mean) ** 2, 0) / image.length) || 1;
    return image.map((v) => (v - mean) / spread);
  }
  const dot = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i] * b[i]; return sum; };
  const average = (images) => {
    const sum = new Float32Array(W * H);
    for (const image of images) for (let i = 0; i < sum.length; i++) sum[i] += image[i] / images.length;
    return sum;
  };
  /** What sets this picture apart from the average one, so the HUD and the player don't count. */
  const unlike = (image, base) => {
    const view = image.map((v, i) => v - base[i]);
    const size = Math.sqrt(dot(view, view)) || 1;
    return view.map((v) => v / size);
  };

  const nextFrame = (start) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no picture')), 2000);
    video.requestVideoFrameCallback((now, info) => {
      clearTimeout(timer);
      if (!pad.measuring()) reject(new Error('cancelled'));
      else resolve({ at: now - start, time: info.rtpTimestamp === undefined ? info.mediaTime * 1000 : info.rtpTimestamp / 90, image: grab() });
    });
  });
  /** Hold the stick and collect the frames shown meanwhile. `enough` can end it early. */
  async function hold([x, y = 0, buttons = []], ms, enough = () => false) {
    const frames = [];
    const start = performance.now();
    pad.hold(x, y, buttons);
    while (performance.now() - start < ms && !enough(frames)) frames.push(await nextFrame(start));
    return frames;
  }
  const after = (frames, ms) => frames.filter((f) => f.at > ms);

  // ── Turns ──
  /** Time for one full turn at a steady speed: when the first views come round again. */
  function turnTime(frames, base = average(frames.map((f) => f.image))) {
    if (frames.length < 40) return null;
    const views = frames.map((f) => unlike(f.image, base));
    const BIN = 1000 / 120;
    const sum = [], count = [];
    for (let a = 0; a < 20; a++) {
      for (let i = a; i < frames.length; i++) {
        const bin = Math.round((frames[i].time - frames[a].time) / BIN);
        sum[bin] = (sum[bin] ?? 0) + dot(views[a], views[i]);
        count[bin] = (count[bin] ?? 0) + 1;
      }
    }
    const around = (list, i) => (list[i - 1] ?? 0) + (list[i] ?? 0) + (list[i + 1] ?? 0);
    const score = Array.from(sum, (_, i) => (around(count, i) ? around(sum, i) / around(count, i) : 0));
    const left = score.findIndex((v, i) => v < 0.35 && i * BIN > 300);   // the first views are out of sight
    if (left < 0) return null;
    // Every first view must have had the time to come back, or a passing car can look like a turn.
    const last = Math.round((frames.at(-1).time - frames[19].time) / BIN) - 12;
    const best = Math.max(0, ...score.slice(left, Math.max(left, last)));
    if (best < 0.55) return null;
    for (let i = left + 2; i < last; i++) {
      if (score[i] < best * 0.85 || score[i] < score[i - 1] || score[i] < score[i + 1]) continue;
      const [a, b, c] = [score[i - 2], score[i], score[i + 2]];
      const shift = a + c - 2 * b < 0 ? (a - c) / (a + c - 2 * b) : 0;
      return (i + Math.max(-2, Math.min(2, shift))) * BIN;
    }
    return null;
  }
  /** Drop repeats: a 60 fps stream shows each frame of a 30 fps game twice. */
  function gameFrames(frames) {
    const change = frames.map((f, i) => (i ? 1 - dot(f.image, frames[i - 1].image) / f.image.length : 1));
    const typical = change.slice(1).sort((a, b) => b - a)[Math.floor(change.length / 4)];
    return frames.filter((_, i) => change[i] > typical * 0.35);
  }
  /** Turn one steady full turn into a map from view to direction. */
  function makeMap(frames, turn) {
    const [first] = frames;
    const used = frames.filter((f) => f.time - first.time < turn);
    const base = average(used.map((f) => f.image));
    return { base, views: used.map((f) => unlike(f.image, base)), angles: used.map((f) => ((f.time - first.time) / turn) * 360) };
  }
  /** Direction of a picture, in degrees, interpolated between the closest views on the map. */
  function locate({ base, views, angles }, image) {
    const view = unlike(image, base);
    const n = views.length;
    let near = 0, match = -1;
    views.forEach((v, i) => { const m = dot(v, view); if (m > match) { match = m; near = i; } });
    let best = { miss: Infinity, angle: angles[near] };
    for (const i of [(near + n - 1) % n, near]) {
      const [from, to] = [views[i], views[(i + 1) % n]];           // the last view leads back to the first
      let along = 0, length = 0;
      for (let k = 0; k < view.length; k++) {
        const step = to[k] - from[k];
        along += (view[k] - from[k]) * step;
        length += step * step;
      }
      const k = Math.min(1, Math.max(0, along / length));
      let miss = 0;
      for (let j = 0; j < view.length; j++) miss += (view[j] - from[j] - k * (to[j] - from[j])) ** 2;
      const step = i + 1 < n ? angles[i + 1] - angles[i] : 360 - angles[i] + angles[0];
      if (miss < best.miss) best = { miss, angle: angles[i] + k * step };
    }
    return { angle: best.angle, match };
  }
  /** Follow the camera through a series of frames: [time, degrees], without jumps at 360. */
  function track(map, frames) {
    let previous = null;
    return frames.map((f) => {
      let { angle, match } = locate(map, f.image);
      if (previous !== null) angle += 360 * Math.round((previous - angle) / 360);
      previous = angle;
      return { at: f.at, time: f.time, angle, match };
    });
  }
  /** Slope of the best straight line, deg/s. */
  function speedOf(points) {
    const t = points.reduce((a, p) => a + p.time, 0) / points.length;
    const g = points.reduce((a, p) => a + p.angle, 0) / points.length;
    return (1000 * points.reduce((a, p) => a + (p.time - t) * (p.angle - g), 0)) / points.reduce((a, p) => a + (p.time - t) ** 2, 0);
  }

  /**
   * How far the distant scenery slid between two pictures, in pixels, level or upright.
   * Only the upper half counts: what is close moves more than the camera turns.
   */
  function slide(a, b, upright) {
    const RANGE = upright ? 9 : 16;
    const score = [];
    for (let shift = -RANGE; shift <= RANGE; shift++) {
      let ab = 0, aa = 0, bb = 0, ma = 0, mb = 0, n = 0;
      const [dx, dy] = upright ? [0, shift] : [shift, 0];
      for (let y = Math.max(0, -dy); y < Math.min(H, H - dy) && y < H * 0.55 + RANGE; y++) {
        for (let x = Math.max(0, -dx); x < Math.min(W, W - dx); x++) {
          const u = a[y * W + x], v = b[(y + dy) * W + x + dx];
          ab += u * v; aa += u * u; bb += v * v; ma += u; mb += v; n += 1;
        }
      }
      score.push((ab / n - (ma / n) * (mb / n)) / Math.sqrt((aa / n - (ma / n) ** 2) * (bb / n - (mb / n) ** 2) || 1));
    }
    const i = score.indexOf(Math.max(...score));
    if (i === 0 || i === score.length - 1) return null;
    const [l, m, r] = [score[i - 1], score[i], score[i + 1]];
    return i - RANGE + (l - r) / (2 * (l + r - 2 * m) || 1);
  }
  /** Speed at which the scenery slides while the stick is held, in pixels per second. */
  function slideSpeed(frames, upright) {
    const points = frames.map((f) => ({ time: f.time, angle: slide(frames[0].image, f.image, upright) }));
    const end = points.findIndex((p) => p.angle === null);
    const used = end < 0 ? points : points.slice(0, end);
    return used.length < 8 ? null : Math.abs(speedOf(used));
  }

  return { hold, after, average, turnTime, gameFrames, makeMap, track, speedOf, slideSpeed };
}

/**
 * Fit  speed = top * ((stick - deadzone) / (1 - deadzone)) ^ curve  to measured [stick, speed]
 * pairs. Errors count in proportion to the speed, and less where it was too slow to measure well.
 */
function fitStick(points) {
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const lowest = Math.min(...points.map(([stick]) => stick));
  const weights = points.map(([, speed]) => 1 / (0.04 + 0.4 / speed) ** 2);
  const total = sum(weights);
  const ys = points.map(([, speed]) => Math.log(speed));
  const my = sum(ys.map((y, i) => y * weights[i])) / total;
  let best = null;
  for (let deadzone = 0; deadzone < lowest; deadzone += 0.005) {
    const xs = points.map(([stick]) => Math.log((stick - deadzone) / (1 - deadzone)));
    const mx = sum(xs.map((x, i) => x * weights[i])) / total;
    const curve = sum(xs.map((x, i) => weights[i] * (x - mx) * (ys[i] - my))) / sum(xs.map((x, i) => weights[i] * (x - mx) ** 2));
    const error = Math.sqrt(sum(xs.map((x, i) => weights[i] * (my + curve * (x - mx) - ys[i]) ** 2)) / total);
    if (!best || error < best.error) best = { deadzone, curve, maxTurn: Math.exp(my - curve * mx), error };
  }
  return best;
}

/** Works out how the running game answers the right stick. Takes about 45 seconds. */
async function measureCamera(pad, video) {
  const { hold, after, average, turnTime, gameFrames, makeMap, track, speedOf, slideSpeed } = cameraEye(pad, video);
  const say = (step) => pad.say(`กำลังวัดความเร็วกล้อง อย่าเพิ่งแตะเมาส์ กด F7 เพื่อยกเลิก (${step}/4)`);
  // From the stick moving to the picture following. Generous: 0.2 s is normal over a stream.
  const SETTLE = 450;
  const everyHalfSecond = (test) => (frames) => frames.length % 30 === 0 && test(frames);

  // 1. Spin fast to see every direction once.
  say(1);
  await hold([0], 300);
  const spin = after(await hold([1], 3200), 700);
  const base = average(spin.map((f) => f.image));

  // 2. Then one slower turn, sharp enough to find directions in.
  say(2);
  let map = null;
  for (const stick of [0.65, 0.45, 0.85]) {
    let turn = null;
    const frames = await hold([stick], 14000, everyHalfSecond((f) => { turn = turnTime(after(f, 800), base); return turn; }));
    if (!turn) continue;
    map = makeMap(gameFrames(after(frames, 800)), turn);
    if (turn > 3000) break;                          // slow enough for a good map
  }
  if (!map) throw new Error('no full turn');
  const steady = after(await hold([-0.8], 1300), SETTLE);
  const shown = gameFrames(steady);
  const fps = ((shown.length - 1) * 1000) / (shown.at(-1).time - shown[0].time);

  // 3. The speed at other stick positions, turning left and right in turn.
  say(3);
  const points = [];
  let side = 1;
  for (const stick of [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    const frames = after(await hold([stick * side], stick < 0.33 ? 1700 : 1200), SETTLE);
    const speed = speedOf(track(map, frames)) * side;
    if (speed > 0.4) points.push([stick, speed]);
    side = -side;
  }
  if (points.length < 5) throw new Error('camera does not follow the stick');
  const { deadzone, curve, maxTurn, error } = fitStick(points);
  const speedAt = (stick) => maxTurn * Math.max(0, (stick - deadzone) / (1 - deadzone)) ** curve;

  // 4. Up and down against sideways, then a full turn while aiming.
  say(4);
  const gentle = deadzone + (1 - deadzone) * (18 / maxTurn) ** (1 / curve);     // about 18 deg/s
  const speeds = [];
  for (const [x, y] of [[gentle, 0], [0, -gentle], [0, gentle], [-gentle, 0]]) {
    await hold([0], 350);
    speeds.push(slideSpeed(after(await hold([x, y], 750), 280), !x));
  }
  const [right, up, down, left] = speeds;
  const across = [right, left].filter(Boolean), upright = [up, down].filter(Boolean);
  const verticalTurn = across.length && upright.length
    ? (upright.reduce((a, b) => a + b) / upright.length) / (across.reduce((a, b) => a + b) / across.length) : null;

  await hold([0, 0, ['LT']], 900);
  let turn = null;
  await hold([0.8, 0, ['LT']], 15000, everyHalfSecond((f) => { turn = turnTime(after(f, 600), base); return turn; }));
  await hold([0], 300);
  const adsTurn = turn ? (360000 / turn) * (maxTurn / speedAt(0.8)) : null;

  return { deadzone, curve, maxTurn, adsTurn, verticalTurn, fps, error, points };
}

/**
 * GTA VI shows its small map in vehicles, with a card naming the vehicle when you get in.
 * Looks for both in the bottom-left corner: `grey` is 640 x 400 brightness values, at the
 * size they have in a 1080p picture. The map is known by its frame, a thin bright line around
 * a box. `known` is where the frame was before; the game's settings can move and resize it.
 */
function findHud(grey, known) {
  const W = 640, H = 400, BESIDE = 5, OVER = 3;
  // A fade or blank video is not evidence that the player left a vehicle.
  let low = 255, high = 0;
  for (let i = 0; i < grey.length && high - low < 10; i += 127) {
    low = Math.min(low, grey[i]);
    high = Math.max(high, grey[i]);
  }
  if (high - low < 10) return { map: false, clock: false, card: false, unusable: true };
  /**
   * How much of a straight line, give or take 2, is part of a frame. `bright`: brighter than what
   * is on both sides of it. `step`: on top of a white floor the frame does not show, but there
   * one side of it is darker than the other, all along.
   */
  const line = (at, from, to, upright) => {
    const [along, across, limit] = upright ? [W, 1, W] : [1, W, H];
    let bright = 0, step = 0;
    for (let k = Math.max(BESIDE, at - 2); k <= Math.min(limit - BESIDE - 1, at + 2); k++) {
      let on = 0, up = 0, down = 0;
      for (let i = from; i < to; i++) {
        const v = grey[k * across + i * along] - OVER;
        const before = grey[(k - BESIDE) * across + i * along], after = grey[(k + BESIDE) * across + i * along];
        if (v > before && v > after) on += 1;
        if (after - before > OVER + 1) up += 1; else if (before - after > OVER + 1) down += 1;
      }
      bright = Math.max(bright, on / (to - from));
      step = Math.max(step, up / (to - from), down / (to - from));
    }
    return { bright, step };
  };
  /** The four sides of a box. The corners are round, so leave them out. */
  const sides = ({ x, y, w, h }) => {
    const c = Math.round(h * 0.09);
    if (x < 0 || y < 0 || x + w >= W || y + h >= H) return [];
    return [line(y, x + c, x + w - c), line(y + h, x + c, x + w - c), line(x, y + c, y + h - c, true), line(x + w, y + c, y + h - c, true)];
  };

  // On a bright street two edges can fade. In that case also require the
  // player arrow, a white centre surrounded by a dark disc, at its usual spot.
  const hasArrow = ({ x, y, w, h }) => {
    const cx = Math.round(x + w / 2), cy = Math.round(y + h * 130 / 167);
    const r = Math.round(h * 7 / 167);
    const i = cy * W + cx;
    return grey[i] > 160 && grey[i - r] < 90 && grey[i + r] < 90 &&
      grey[i - r * W] < 90 && grey[i + r * W] < 90;
  };
  const frame = known ? sides(known) : [];
  const solid = frame.filter(({ bright, step }) => bright > 0.41 || step > 0.66).length;
  const faded = solid === 2 && frame.every(({ bright, step }) => bright > 0.27 || step > 0.55) && hasArrow(known);
  let map = solid >= 3 || faded ? known : null;
  if (!map) {
    // Somewhere else: find level lines, and try the boxes that a pair of them could belong to.
    const lines = [];
    const hits = new Uint8Array(W);
    for (let y = BESIDE; y < H - BESIDE; y++) {
      const row = y * W, above = row - BESIDE * W, below = row + BESIDE * W;
      let total = 0;
      for (let x = 0; x < W; x += 2) total += hits[x] = grey[row + x] - OVER > grey[above + x] && grey[row + x] - OVER > grey[below + x] ? 1 : 0;
      if (total < 60) continue;
      let dense = 0, from = -1, last = -1;
      const close = () => { if (from >= 0 && last - from > 120) lines.push({ y, from: from - 22, to: last }); from = -1; };
      for (let x = 0; x < W; x += 2) {
        dense += hits[x] - (x >= 24 ? hits[x - 24] : 0);        // hits among the last 12 samples
        if (dense < 8) continue;
        if (from >= 0 && x - last > 60) close();
        if (from < 0) from = x;
        last = x;
      }
      close();
    }
    let best = 0.5;
    for (const top of lines) {
      for (const bottom of lines) {
        const h = bottom.y - top.y;
        if (h < 80 || h > 300 || Math.abs(top.from - bottom.from) > 40 || Math.abs(top.to - bottom.to) > 40) continue;
        const w = Math.round(h * 1.8);
        const from = Math.min(top.from, bottom.from), to = Math.max(top.to, bottom.to);
        if (to - from < w * 0.75 || to - from > w * 1.05) continue;
        for (let x = from - Math.round(h * 0.09) - 8; x <= from + 8; x += 3) {
          const box = { x, y: top.y, w, h };
          const weakest = Math.min(...sides(box).map(({ bright }) => bright));
          if (Number.isFinite(weakest) && weakest > best) { best = weakest; map = box; }
        }
      }
    }
  }
  if (!map) return { map: false, clock: false, card: false };

  // The rest is read at places given from the map's top-left corner, at its default size.
  const unit = map.h / 167;
  // Recover the upper median and fraction brighter than it + 60, without sorting pixels.
  const bins = new Uint32Array(256);
  const lettering = (x, y, w, h) => {
    bins.fill(0);
    const left = Math.max(0, Math.round(map.x + x * unit)), top = Math.max(0, Math.round(map.y + y * unit));
    const right = Math.min(W, Math.ceil(map.x + (x + w) * unit)), bottom = Math.min(H, Math.ceil(map.y + (y + h) * unit));
    if (right <= left || bottom <= top) return 0;
    for (let j = top; j < bottom; j++) {
      for (let i = j * W + left, end = j * W + right; i < end; i++) bins[grey[i]]++;
    }
    const n = (right - left) * (bottom - top);
    let usual = 0, count = bins[0];
    while (count <= (n >> 1)) count += bins[++usual];
    let brighter = 0;
    for (let k = usual + 61; k < bins.length; k++) brighter += bins[k];
    return brighter / n;
  };
  /** Best share of a level line, give or take 2, below which it gets brighter, or just different. */
  const edge = (at, brighter) => {
    const from = Math.max(0, map.x + 6), to = Math.min(W, map.x + map.w - 6);
    let best = 0;
    for (let y = Math.max(3, Math.round(map.y + at * unit) - 2), end = y + 4; y <= Math.min(H - 4, end); y++) {
      let on = 0;
      for (let x = from; x < to; x++) {
        const change = grey[(y + 3) * W + x] - grey[(y - 3) * W + x];
        if ((brighter ? change : Math.abs(change)) > OVER) on += 1;
      }
      best = Math.max(best, on / (to - from));
    }
    return best;
  };
  /** Share of an area where neighbours are alike: a drawn surface, not the world. */
  const smooth = (x, y, w, h) => {
    let n = 0, on = 0;
    for (let j = Math.max(0, Math.round(map.y + y * unit)); j < Math.min(H, map.y + (y + h) * unit); j++) {
      for (let i = Math.max(0, Math.round(map.x + x * unit)); i < Math.min(W - 2, map.x + (x + w) * unit - 2); i++) {
        n += 1; if (Math.abs(grey[j * W + i + 2] - grey[j * W + i]) < 4) on += 1;
      }
    }
    return n ? on / n : 0;
  };
  // "9:08 am" spans the whole row. An isolated map icon can be just as bright.
  const clock = [218, 234, 250, 266].every((x) => lettering(x, 11, 16, 18) > 0.055);
  // The card sits on top of the map: white lettering on a dark panel, and under it a lighter strip
  // with two dim icons. District names and GPS directions push it up by different amounts.
  const card = [0, -48, -68].some((up) => {
    const top = edge(up - 48, true);
    if (top <= 0.4) return false;
    const bottom = edge(up - 9);
    if (bottom <= 0.72) return false;
    // Require a more uniform strip when either edge blends into the background.
    const minSmooth = top > 0.6 && bottom > 0.9 ? 0.75 : 0.9;
    return smooth(20, up - 44, 260, 32) > minSmooth &&
      lettering(20, up - 140, 260, 90) > 0.03 && lettering(20, up - 44, 260, 32) < 0.07;
  });
  return { map: true, clock, card, at: map };
}

const isSettings = location.protocol === 'file:';
const isXbox = location.protocol === 'https:' && /(^|\.)xbox\.com$/.test(location.hostname);

let pad, overlayAssets;
if (isSettings || isXbox) {
  overlayAssets = ipcRenderer.sendSync('overlay:get');
  pad = contextBridge.executeInMainWorld({
    func: installVirtualPad,
    args: [
      ipcRenderer.sendSync('profile:get'),
      (callback) => { ipcRenderer.on('profile:changed', (_e, profile) => callback(profile)); },
      isSettings,
      (result) => { ipcRenderer.send('calibration:save', result); },
      (on) => { ipcRenderer.send('input:captured', !!on); },
      (callback) => { ipcRenderer.on('escape:pressed', () => callback()); },
      overlayAssets,
      () => { calibrate(); },
      (...options) => globalThis.updatePadPrompts?.(...options),
    ],
  });
}

const playingVideo = () => [...document.querySelectorAll('video')].find((v) => v.videoWidth && !v.paused);

if (isXbox && globalThis.startPadScanner) {
  const recognition = overlayAssets.ocrLayout && {
    layout: overlayAssets.ocrLayout,
    read: (pixels) => ipcRenderer.invoke('game:ocr', pixels),
  };
  const shadow = overlayAssets.shadow && (async (pixels, baseline, stream) => {
    const keep = await ipcRenderer.invoke('game:shadow', pixels, baseline, stream).catch(() => false);
    if (keep === false) pad.stopShadow();
    return keep;
  });
  globalThis.updatePadPrompts = globalThis.startPadScanner(pad, findHud, playingVideo, recognition, shadow);
  if (overlayAssets.presence) ipcRenderer.on('game:presence', (_e, region) => pad.presence(region));
}

async function calibrate() {
  try {
    const video = playingVideo();
    if (!video) throw new Error('no video');
    const result = await measureCamera(pad, video);
    console.warn('[PadBridge] measured', JSON.stringify(result));
    ipcRenderer.send('calibration:save', result);
    pad.finish('วัดเสร็จแล้ว เล็งด้วยเมาส์ได้เลย');
  } catch (err) {
    console.warn('[PadBridge] measuring failed:', err.message);
    if (err.message !== 'cancelled') pad.byHand();
  }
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
    showLog: () => ipcRenderer.invoke('log:show'),
    onChange: (callback) => { ipcRenderer.on('config:changed', (_e, config) => callback(config)); },
  });
}
