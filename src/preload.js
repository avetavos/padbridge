'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/**
 * Runs in the page's own JS world, before any page script. Must stay
 * self-contained: it is serialized, so it cannot use anything outside itself.
 */
function installVirtualPad(initialProfile, onProfile, isTester, saveCalibration, reportCapture, onEscape, assets, measure, updatePrompts = () => {}, pressLabels = () => {}, drawKey = (name) => name, toConsole = async () => null) {
  // W3C "standard" gamepad layout: array index = button index.
  const BUTTONS = [
    'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU',
    'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE',
  ];
  const TAP_MS = 80;
  const CAPS_TAP_MS = 120;
  // The page reads the pad once per frame, so a very short press could fall between two reads.
  const MIN_PRESS_MS = 50;
  // A wheel or menu that is open while a key is down needs this long to appear.
  const OPEN_MS = 200;
  const TURN_MS = 100;            // the game throws away a B that comes as a direction is let go: 6 of 8 at 0 ms, 1 of 8 at 60, none at 100
  const LEAVE_MS = 2000;          // at most this long Escape holds the B of a shop; the ring takes 0.8 s to fill
  const WHEEL_MS = 260;
  const PLACES = ['foot', 'drive', 'fly'];
  const OVER = ['phone', 'weapons', 'radio', 'markers', 'partner', 'scope', 'camera', 'workout', 'studio'];      // keys laid over those of a place
  const isMac = navigator.userAgent.includes('Mac');
  // Movement faster than the game can turn is lost, but for what one report of the mouse and this many ms bring.
  // It was finished afterwards: a camera that goes on after the hand has stopped makes players sick.
  const CARRY_MS = 4;
  // A hand that stops ends the turn at once if the stick is still out this far by then, as after about 40 degrees
  // a second. After a slower move the last frame of the game is finished: aiming needs the distance.
  const SWEEP = 0.1;
  // Steering with keys: first response, then the time to reach full lock and to let go.
  const STEER_START = 0.25;
  const STEER_IN_MS = 160;
  const STEER_OUT_MS = 80;
  // A stick in a hand is never exactly 0 on one axis while the other is pushed, and the game takes
  // an exact 0 there as no push at all when the cue ball is placed at pool.
  const BESIDE = 0.005;
  const LOST_MS = 5000;           // without a connection this long, the stream is not coming back
  const STEP_CM = 0.4;            // mouse travel per menu step
  const STEP_MS = 60;             // how long a step is pressed, and the pause after it
  const GLIDE_PX = 300;           // a wheel that glides: this far is a notch, and one roll 600 to 1400
  // On the map a full stick moves this many pixels of a 1080p picture a second, and the first fifth nothing.
  const PAN_SPEED = 1085;
  const PAN_DEADZONE = 0.2;
  const PAN_RAMP = 280;           // it takes this long, ms, to get up to speed
  const PAN_PER_CM = 420;
  const PAN_TILT = 1.4;           // it is seen at an angle, so up and down look shorter
  const YOKE_CM = 3;              // cm of mouse from the middle to full stick, flying with the mouse
  const FRESH_MS = 700;           // what the picture showed counts no longer than this without a new one

  // ── State ──
  const down = new Map();         // every input that is down, and since when
  const held = new Map();         // those that press something: { command, at }
  let taps = [];                  // buttons let go by a timer: { command, buttons, until }
  let macros = [];                // running and queued step sequences: { steps, at, since }
  let wheel = null;               // choosing a weapon: { target, turns, from, last }
  let steps = [];                 // queued menu steps: { button, start }
  let waiting = [];               // keys pressed while something may be closing, see closing()
  let cached = null;              // buttons pressed, while nothing changes
  const mouse = { dx: 0, dy: 0 }; // counts not used yet, for menus and wheels
  const look = {};                // low-latency camera, see fastLook()
  const steering = { x: 0, y: 0, at: 0 };
  const radial = { x: 0, y: 0, rotation: 0, at: 0 };
  let aimingNow = false;

  // Where the player is, and what the game has open over it: 'menu', 'map', 'phone' or nothing.
  // Told by the picture, see saw(), or by hand.
  let place = 'foot';
  let open = null;
  let pinned = false;             // opened by hand, so the picture does not close it
  let outside = false;            // the console itself or another app is in front of the game
  // A PlayStation does not tell what is in front, and the bridge does not pass its PS button on. The key of that button
  // says that its own pages are, or the game again: see release(). A menu of the game says the latter too: see saw().
  const ps = assets.console === 'PlayStation';
  let back = -Infinity;           // PlayStation: pictures in a row with a menu of the game, since its own pages covered that
  const setName = (id) => (ps && id === 'xbox' ? 'PlayStation' : assets.commands[id].name);
  let shown = null;               // tester: a layer picked on the settings page
  const sight = {};               // what the picture showed last
  let exit;                       // the B in the corner where menus say how to leave them, if it is there
  let sure = false;               // whether `place` is known, or only assumed
  let why = 'initial';            // what that rests on, for F6
  let byHand = false;             // the player picked the place, so it stands until F, or until Z asks the game
  let left = null;                // the kind of vehicle the player is getting out of
  let asked = -Infinity;          // when the game was last asked to show the vehicle's name
  let asks = 0;
  const used = {};                // when a command was last given that the picture may answer
  const ring = {};                // of a lock, in the middle of the picture, see watchRing()
  let words = null, craft = null; // what was read last, see recognition.js, and the aircraft it named
  let region = null;              // from the player's Xbox profile: { name, at }
  let rumbles = 0;                // that the page asked for
  let observer = assets.shadow;   // the name of what looks at the game as well, to compare; see shadow.js

  let active = false;
  let wantLock = false;           // the page can lock the mouse too; only our own lock counts
  let profile;
  let askPicture = () => {};       // asks the Xbox again for the size of the picture, once its page has
  let tables = {};                // layer -> input code -> command
  let shortcuts = new Map();      // input code -> action of the app
  let showStats = 1;              // 0 hidden, 1 short, 2 with details
  let showOverlay = false;
  let overlay = null;             // { host, root } once built
  let overlayButton, fadeOverlayButton;
  let statsBox;
  let statsText = '';
  const GOOD = '#7be3a4';
  let statsColor = '', told = '', tellTimer = 0;
  let calibration = null;         // measuring by hand: { step, startedAt, result }
  let measuring = null;           // measuring from the picture: what the stick is held at
  let promptMode = 'auto';

  // ── Which command a key gives ──
  /** Layers of keys that count now, the first one first. */
  function layers(now = performance.now()) {
    if (shown) return OVER.includes(shown) ? [shown, shown === 'studio' ? 'menu' : place] : [shown];
    if (outside) return ['xbox'];
    if (inStudio(now)) return ['studio', 'menu'];
    if (open && open !== 'phone') return [open];
    const opener = [...held.values()].find(({ command, at }) => command.opens && command.opens !== 'phone' && now - at >= OPEN_MS);
    const zooms = now - sight.zoomAt < 500;
    // Of all there is on the phone, only its camera zooms.
    return [opener?.command.opens, open === 'phone' && zooms && 'camera', open, lifting(now) ? 'workout' : (aiming() || zooms) && 'scope', place].filter(Boolean);
  }
  /** A list that lies over the map. */
  const overList = () => open === 'menu' && sight.overMap;
  function commandFor(code) {
    for (const layer of overList() ? [...layers(), 'map'] : layers()) {
      const command = tables[layer].get(code);
      // With a list over the map, the key that closes the map closes the list, and the map when pressed again. The
      // map takes 0.6 s to be seen after that, and B would then lead from it to the pause menu.
      if (command?.id === 'CLOSE' && layer === 'map' && overList() && performance.now() - used.close > 1000) return { ...command, hold: ['B'] };
      // The buttons that change the weapon or the station would move through the phone.
      if (command && open === 'phone' && layer === place && code.startsWith('Wheel')) return undefined;
      // Weights go up with the keys of 'workout' alone: the buttons of the mouse stay out of it.
      if (command && layer === 'foot' && lifting() && command.hold?.some((button) => button === 'LT' || button === 'RT')) return undefined;
      if (command) return command;
    }
    // Like Escape: the arrows go through a menu whatever its keys are, and no label or setting tells of it.
    if (open === 'menu' && code?.startsWith('Arrow')) return [...tables.menu.values()].find(({ hold }) => hold?.[0] === code.slice(5).toUpperCase());
    return undefined;
  }
  const holding = (test) => [...held.values()].some(({ command }) => test(command));
  /** At a machine that the left stick moves up and down: the keys to walk do that. */
  const working = (now = performance.now()) => place === 'foot' && !outside && now - sight.stickAt < 500;
  const lifting = (now = performance.now()) => place === 'foot' && !outside && now - sight.liftAt < 500;
  // Nothing on the screen tells of the Photo Studio while the player has its menu hidden.
  const inStudio = (now = performance.now()) => !outside && (now - sight.studioAt < 500 || sight.bareAt > 0);
  // LT means "aim" on foot but "brake" in a car.
  const aiming = () => place === 'foot' && !outside && !lifting() && (!open || open === 'phone') && holding(({ hold }) => hold?.includes('LT'));

  function setHeld(code, command, at = performance.now()) {
    held.set(code, { command, at });
    cached = null;
  }
  /** Let go of the keys. Presses that the game may not have noticed yet are finished first. */
  function releaseKeys() {
    const now = performance.now();
    for (const { command, at } of held.values()) {
      const until = at + Math.max(MIN_PRESS_MS, command.least ?? 0);
      if (command.hold && !command.move && now < until) taps.push({ command, buttons: command.hold, until });
    }
    held.clear();
    cached = null;
    steps = [];
    waiting = [];
    steering.x = steering.y = 0;
    steering.moving = false;
    mouse.dx = mouse.dy = 0;
    radial.x = radial.y = radial.rotation = 0;
    for (const path of [turning, panning]) path.reset();
    yoke.x = yoke.y = 0;
    resetLook();
  }
  function releaseAll() {
    down.clear();
    showPresses();
    macros = [];
    wheel = null;
    Object.assign(ring, { on: false, from: -Infinity, last: -Infinity, refused: false });
    releaseKeys();
    taps = [];
  }

  /** The situation changed. Keys for walking and driving that are down go on with their new meaning. */
  function change(nextPlace, nextOpen, nextOutside = outside) {
    if (nextPlace === place && nextOpen === open && nextOutside === outside) return;
    const moved = nextPlace !== place;
    if (moved) sight.routeAt = -Infinity;                         // a route that ended before says nothing about the new place
    place = nextPlace;
    if (open !== nextOpen) taps = taps.filter(({ leaves }) => !leaves);
    open = nextOpen;
    outside = nextOutside;
    releaseKeys();
    for (const [code, at] of down) {
      const command = commandFor(code);
      if (command?.move) setHeld(code, command, at);
    }
    showLayer();
  }
  function showLayer() {
    if (isTester) window.dispatchEvent(new CustomEvent('padlayer', { detail: shown ?? place }));
    else { renderStats(); fillOverlay(); syncPrompts(); }
  }

  function applyProfile(next) {
    const before = profile?.picture.xbox;
    profile = next;
    if (before && before !== next.picture.xbox) askPicture();
    mouse.countsPerCm = profile.mouse.dpi / 2.54;
    mouse.degreesPerCount = 360 / (profile.mouse.cm360 * mouse.countsPerCm);
    shortcuts = new Map(Object.entries(profile.app).flatMap(([action, codes]) => codes.map((code) => [code, action])));
    tables = Object.fromEntries(Object.entries(assets.commands).map(([layer, { groups }]) => [layer, new Map(
      Object.values(groups).flat().flatMap((command) => profile.keys[layer][command.id].map((code) => [code, command])))]));
    releaseAll();
    if (!isTester) showLayer();
  }

  // ── What the picture shows ──
  /** Start over: nothing is known about where the player is. */
  function forget() {
    const now = performance.now();
    Object.assign(sight, { mapFrom: now, mapAt: now, hiddenAt: -Infinity, uiAt: -Infinity, refused: false, airAt: -Infinity, named: false, alone: null, paired: false, label: false, blank: null, slot: null, slotAt: -Infinity, blurAt: -Infinity, bars: false, hits: [], hitsAt: -Infinity, fresh: true, touched: null, airFrom: null, barsFrom: null, lost: false, lookedAt: -Infinity, backAt: -Infinity, zoomAt: -Infinity, scrollAt: -Infinity, liftAt: -Infinity, stickAt: -Infinity, waterAt: -Infinity, pullAt: -Infinity, lockAt: -Infinity, studioAt: -Infinity, bareAt: 0, routeAt: -Infinity, written: false, arriving: false, focus: false, focusAt: -Infinity });
    sure = byHand = false;
    why = 'initial';
    left = words = craft = null;
    asks = 0;
    for (const what of ['door', 'phone', 'close', 'pick', 'key']) used[what] = -Infinity;
  }
  function settle(next, reason, certain = true) {
    sure = certain;
    why = reason;
    sight.fresh = false;
    asks = 0;
    if (!left) used.door = -Infinity;
    left = null;
    if (next !== 'fly') sight.named = false;
    change(next, open);
  }

  /** Getting out. The keys are those for walking at once: what drives a car would fire a weapon. */
  function stepOut(now) {
    const from = place;
    change('foot', open);
    left = from;
    sure = byHand = false;
    asks = 0;
    used.door = used.out = now;
  }

  /** Called for every look at the picture; see readScreen() in screen.js for what is in it. */
  function saw(seen) {
    if (!active || measuring || calibration || (outside && !ps)) return;
    const now = performance.now();
    if (outside) {
      // Only the picture tells that the game is back, and of all it shows only a menu of the game is never on a page of the console.
      back = seen.ui ? back + 1 : 0;
      if (back < 2) return;
      takeFront(true, now);
    }
    if (labelsFor() !== labelled) syncPrompts();                  // a wheel is held open, and has its own keys
    if (now - sight.lookedAt > FRESH_MS) sight.backAt = now;
    if (!seen.blank) sight.lookedAt = now;
    words = seen.text ?? null;
    sight.bars = seen.bars ?? sight.bars;                         // null: too dark to tell
    if (seen.hits) { sight.hits = seen.hits; sight.hitsAt = now; }
    if (seen.hits?.some(({ button, x, y }) => button === 'R' && Math.hypot(x - 642, y - 362) < 30)) sight.lockAt = now;
    if (seen.zoom) sight.zoomAt = now;
    if (seen.scroll) sight.scrollAt = now;
    if (seen.water) sight.waterAt = now;
    if (seen.pull) sight.pullAt = now;
    // The car runs, half a second after the pull at most. Held on, the key would tilt the camera; it brakes when pressed again.
    else if (now - sight.pullAt > 800) for (const [code, { command }] of held) if (command.hold?.[0] === 'RS_DOWN' && command.offer) { held.delete(code); cached = null; }
    if (seen.lift) sight.liftAt = now;
    if (seen.stick) sight.stickAt = now;
    if (seen.studio) sight.studioAt = now;
    if (seen.map || (seen.ui && now - sight.bareAt > 1000)) sight.bareAt = 0;
    exit = seen.hits?.find(({ button, x, y }) => button === 'B' && Math.abs(x - 1244) < 6 && Math.abs(y - 691) < 6);
    // RERACK is where menus have their way out, and so is the EXIT of a lift, and CAMERA with the markers, which show while a key is held.
    if (lifting(now) || working(now) || (!exit && holding(({ opens }) => opens && opens !== 'phone'))) seen.ui = null;
    if (seen.slot !== undefined && seen.slot !== null) {
      sight.slot = seen.slot; sight.filled = seen.filled; sight.slotAt = now;
      // While the wheel fades, the place that was lit before the choice still is.
      if (now - choseAt > 500) lastSlot = seen.slot;
    }
    else if (seen.filled === 0) sight.blurAt = now;

    // Menus, the map and the phone all show a way out, in the same spot. While its button is down it is small and
    // pale, and reads as no way out. Shops want it held: the menu is still there, and the key must not be let go.
    if (open && !seen.ui && exit?.down) sight.uiAt = now;
    if (!seen.ui) sight.refused = false;
    if (seen.ui && !sight.refused) {
      sight.uiAt = now;
      const next = seen.ui === 'map' ? 'map' : now - used.phone < 3000 ? 'phone' : 'menu';
      if (next === 'phone') used.phone = now;
      pinned = false;
      // A map that its own key opened is closed by that key; one that came from the menu goes back to it.
      if (next === 'map' && open !== 'map' && !sight.overMap) sight.byKey = macros.some(({ command }) => command?.id === 'MAP') || now - used.map < 3000;
      // The pause menu comes half a second after the player closed the map; anything else lies over it.
      if (next !== open) sight.overMap = open === 'map' && now - used.close > 1000;
      change(place, next);
    } else if (open && !pinned) {
      // Pages follow one another with a gap, unless the player is on the way out. Behind the map there is always
      // the pause menu, which comes up out of the dark, and behind a list over the map the map. Only the Menu
      // button goes from there right into the game. On a PlayStation M opens the map itself: behind that is the game.
      const closed = now - used.close < 2000;
      const more = (open === 'map' ? !(ps && sight.byKey) : sight.overMap) && !(closed && used.menu);
      const out = closed && !more && !seen.blank;
      if (now - sight.uiAt > (out ? 40 : more || now - used.pick < 2000 ? 800 : 300)) change(place, null);
    }
    if (!seen.blank) sight.blank = null; else sight.blank ??= now;
    // How far it is to a destination, on the map. With the compass of the game on, that is up there instead, and the
    // route is the line on the map and then the dot where it ends. Shops are as pink as that dot, so a route starts with
    // its line, and pink counts for nothing where the distance is on the map. What hides the map does not end a route.
    sight.written ||= !!seen.route;
    const way = !sight.written && seen.way, goesOn = now - sight.routeAt < 5000 && (way || !seen.map);
    if (seen.route || way === 'line' || goesOn) sight.routeAt = now;
    if (seen.ui || (open && open !== 'phone') || SCENES[wordsAt(now)?.cue]) sight.mapAt = sight.mapFrom = sight.hiddenAt = now;
    else if (!seen.blank) watchPlace(seen, now);
    else {
      // The map cannot show in a black picture, and comes back after it: RESET took 3 s, and the map 0.4 s more.
      sight.mapAt = Math.max(sight.mapAt, now - 1500);
      if (now - sight.blank > 500) sure = sight.focus = false;                  // loading, or waking up somewhere else
    }
    watchRing(seen.breakIn && (!seen.card || atLock(now)), now);
    if (showStats === 2) renderStats();
  }

  /**
   * In every kind of vehicle the game shows its small map, and a card with the name when you get in.
   * On foot the map also comes up when wanted, in missions, and for a destination. What settles it:
   * the button for the time of day brings up the card as well, but only in a vehicle.
   */
  function watchPlace({ map, clock, card, panel, air }, now) {
    const { bars } = sight;
    // The cinematic camera hides the map, and so do the menus that are open while a key is held.
    // So does Focus, until it is ended or the map is back.
    if (place === 'foot' || (map && now - sight.focusAt > 600)) sight.focus = false;
    if (bars || sight.focus || wheel || macros.length || holding(({ opens }) => opens)) sight.mapAt = sight.hiddenAt = now;
    // After a scene, or a place without the map such as a repair shop, the player may well sit in a car: ask again.
    if (!bars) sight.barsFrom = null; else sight.barsFrom ??= now;
    if (bars && now - sight.barsFrom > 1000) sight.lost = true;
    if (map && !bars && sight.lost) {
      sight.lost = false;
      if (place === 'foot') { sure = false; asks = 0; }
    }
    if (map) {
      // A flash can hide it for a moment. And when nothing changes there can be 150 ms from one look to the next.
      if (now - sight.mapAt > (sight.noMap ? 150 : 700)) {
        sight.mapFrom = now;
        // Without the player doing anything it can be a mission, but also the wheel of a car.
        if (place === 'foot' && now - sight.hiddenAt > 2000) { sure = false; asks = 0; }
      }
      sight.mapAt = now;
    }
    sight.noMap = !map;
    const there = map ? now - sight.mapFrom : 0;
    const gone = now - sight.mapAt;
    const sinceDoor = now - used.door;
    // In the cinematic camera the time comes without the card, also in a vehicle. Something like a card, `panel`,
    // is no card: in a dark barn it was someone in the light, as the time came up. But the time is not alone then.
    if (!clock || card || panel || bars) sight.alone = null; else sight.alone ??= now;
    sight.paired = clock && (card || sight.paired);
    sight.label = clock || card;
    if (air) { sight.airAt = now; sight.airFrom ??= now; } else sight.airFrom = null;
    if (byHand) return;

    if (left) {
      // On the way out, which takes two seconds. The map goes, unless a destination is set.
      if (gone > 40) { left = null; sure = true; why = 'exit'; }
      // After a break the first pictures can be old ones, and W would drive off again.
      if (sinceDoor < 2500 || now - sight.backAt < 350) return;
    }
    // Starting out with the cinematic camera on. The one that comes when nobody plays goes at the first
    // press of a button. One that stays was turned on by the player, which only works in a vehicle.
    if (sight.fresh && bars) { if (sight.touched !== null && now - sight.touched > 1500) settle('drive', 'bars', false); return; }
    // Reading the name of an aircraft twice is as good as seeing its scale.
    const name = place === 'drive' && card ? wordsAt(now) : null;
    const again = name?.aircraft && craft?.vehicle === name.vehicle && name.sampled > craft.sampled && name.sampled - craft.sampled <= 1200;
    if (!again) craft = name;
    else { settle('fly', 'aircraft'); sight.named = true; return; }
    // Where a route ends the game can stop the car and take the player out by itself: the map stays, and F was
    // never pressed. At a house that took 3.5 s from when the distance left the map (1080p recording), so after
    // 5 the game is asked. Asked too early it answers with the card, which stays for 8 s: until 20 s a card
    // leaves it open, and the game is asked again. The pink dot that is left with the compass on goes later, when the
    // player stands outside already: then after 2, as in two drives no pink was there for 1.2 s at most.
    // shortcut: one arrival measured with each, a slower one gets walking keys only at the second ask, 9 s after
    // the first; set the 5 s and the 2 again when more arrivals are recorded.
    const past = now - sight.routeAt;
    const arriving = place !== 'foot' && past > (sight.written ? 5000 : 2000) && past < 20000;
    if (arriving && !sight.arriving) { sure = false; asks = 0; }
    sight.arriving = arriving;
    // An aircraft adds a scale to the map. So does a parachute, but that comes without a card. The scale stays
    // beside the card: for 11 s in a sea plane (1080p recording), never away for longer than 0.22 s. A card
    // without it is a boat or a car, also after a scene that began in an aircraft.
    // shortcut: an aircraft known by its name alone keeps its keys at any card, set this right when one is met.
    const flying = air || ((place === 'fly' || left === 'fly') && (sight.named || now - sight.airAt < 1500));
    if (card) { settle(flying ? 'fly' : 'drive', 'card', !arriving); return; }
    if (place === 'drive' && air && now - sight.airFrom > 120) { settle('fly', 'scale'); return; }
    // The two fade out in any order, so a time that came with a card has to be alone for longer.
    if (sight.alone && now - sight.alone > (sight.paired ? 700 : place === 'foot' || !sure ? 200 : 1500)) { settle('foot', 'clock'); return; }

    if (place === 'foot') {
      if (there > 350 && !sure) askOrRest(now);
      if (gone > 1500) { sure = true; why = 'noMap'; sight.fresh = false; }
    } else if (gone > (sinceDoor < 9000 ? 300 : 2500)) {
      sight.lost = true;
      settle('foot', 'lostMap', false);                           // thrown out, arrested, or in a scene
    } else if (map && place === 'fly' && !sight.named && now - sight.airAt > 1500) {
      if (now - asked > 1200 && now - asked < 3000) settle('drive', 'scale'); else ask(now);     // the scale is gone
    } else if (!sure && there > 350) askOrRest(now);
  }
  function askOrRest(now) {
    if (asks < 2) ask(now); else { sure = true; why = 'noCard'; }
  }
  function ask(now) {
    if (now - asked < 3000 || sight.label || sight.bars || open || aiming() || macros.length || wheel || holding(({ opens }) => opens)) return;
    asked = now;
    asks += 1;
    taps.push({ buttons: ['DOWN'], until: now + TAP_MS });
    cached = null;
  }

  // ── More to go by, where the player turned it on ──
  // What words on screen stand for. All of these hide the map.
  const SCENES = { menu: 'MENU', map: 'MENU', scan: 'VEHICLE_SCAN', locked: 'VEHICLE_SCAN', wasted: 'WASTED', busted: 'BUSTED' };
  const wordsAt = (now) => (words && profile.mouse.hudOCR && now - words.sampled <= 850 ? words : null);

  const looksForRing = () => active && !outside && !open && (place === 'foot' || atLock()) && !measuring && !calibration && profile.mouse.autoBreakIn;
  /** A stick to pull back, for a bar in the door or the wires. Once it is down its arrow is gone, and the ring tells. */
  const pulls = (now = performance.now()) => now - sight.pullAt < 500 || (ring.on && sight.pullAt > ring.from - 500);
  /** In a car the ring is looked for when its stick is seen: some start with a cloned key, turned any way. */
  const atLock = (now = performance.now()) => ring.on || pulls(now) || now - sight.lockAt < 500;
  /** The ring of a lock only changes what the mouse does. It presses nothing, and keys that are down stay down. */
  function setRing(on) {
    if (ring.on === on) return;
    ring.on = on;
    requestAnimationFrame(renderStats);
  }
  /** One look can be wrong, either way: it counts when it stays, and is gone when it stays away. */
  function watchRing(there, now) {
    if (there) {
      if (now - ring.last > 200) ring.from = now;
      ring.last = now;
    }
    const gone = now - ring.last > 200;
    if (gone) ring.refused = false;
    setRing(!gone && now - ring.from > 150 && !ring.refused && looksForRing() && !macros.length && !wheel && !holding(endsRing));
  }
  const endsRing = (command) => !!(command.steps || command.turn || command.opens) || command.slot !== undefined
    || !!command.hold?.some((button) => ['LT', 'RT', 'LB', 'MENU', 'GUIDE', 'B'].includes(button));

  /**
   * A button that closes things was pressed, and the picture has not shown yet what it did. A step
   * up in a menu would bring up the phone in the game, so until then nothing else is passed on.
   */
  const closing = (now) => !!open && open !== 'phone' && now - used.close < 400;
  const closes = (command) => command.hold?.find((button) => button === 'B' || button === 'MENU');
  function startClosing(now, button) {
    const turning = [...held.values(), ...steps.filter(({ start }) => start)]
      .some(({ command, button: step }) => [step, ...(command?.hold ?? [])].some((id) => /^(UP|DOWN|LEFT|RIGHT)$/.test(id)));
    if (turning) used.turn = now;
    used.close = now;
    used.menu = button === 'MENU';
    used.pick = -Infinity;
    steps = [];
    for (const [code, { command }] of held) if (!closes(command)) { held.delete(code); waiting.push(code); }
    cached = null;
    return turning ? TURN_MS : 0;
  }
  const prompts = (now) => (now - sight.hitsAt < 500 ? sight.hits.map(({ button }) => button) : []);
  /** Whether something is on screen now, for step sequences that wait for it. */
  const onScreen = (scene, now) => ({
    cinema: () => sight.bars,
    autodrive: () => sight.bars && prompts(now).includes('B'),
    weapons: () => now - sight.slotAt < 150,
    water: () => now - sight.waterAt < 1000,
    pull: () => now - sight.pullAt < 500,
  }[scene]?.() ?? (open === scene && !pinned));

  /** On the way to the map a stray key would choose something else in the menu, which has Load Game in it. */
  const alone = () => !isTester && !!macros[0]?.command.alone;
  /**
   * While we hold the weapon wheel or the radio open, the game takes most buttons for a choice in there. Those
   * wait until it is gone. Moving goes on, and so do the triggers, except where they go through the guns.
   */
  function holdsOpen() {
    const [macro] = macros, on = wheel ? ['LB'] : macro?.steps[macro.at ?? 0]?.[0];
    return on?.find((id) => /^(LB|UP|DOWN|LEFT|RIGHT)$/.test(id));
  }
  function mustWait(command) {
    const button = holdsOpen();
    if (!button) return false;
    if (command.slot !== undefined || command.turn) return !wheel;
    if (command.steps) return !!wheel;                         // they take turns by themselves
    return (command.hold ?? command.tap ?? []).some((id) => !/^[LR]S/.test(id) && (button === 'LB' || !/^[LR]T$/.test(id)));
  }

  // ── State -> gamepad ──
  const pending = () => !!(taps.length || macros.length || steps.length || waiting.length || wheel);
  function activeButtons(now) {
    if (waiting.length && !closing(now) && !holdsOpen()) {
      for (const code of waiting.splice(0)) press(code, down.has(code) ? 0 : TAP_MS);
    }
    const cacheable = !pending();
    if (cacheable && cached) return cached;
    const on = new Set();
    if (!alone()) for (const { command } of held.values()) for (const button of command.hold ?? []) on.add(button);
    if (taps.length) {
      taps = taps.filter(({ until }) => now < until);
      for (const { buttons } of taps) for (const button of buttons) on.add(button);
    }
    if (macros.length) {
      const [macro] = macros;
      macro.at ??= 0;
      macro.since ??= now;
      for (let step; (step = macro.steps[macro.at]); macro.at++) {
        const [, ms, scene] = step;
        if (scene && onScreen(scene, now)) macro.since = now;
        else if (now - macro.since >= ms) macro.since += ms;
        else break;
      }
      const step = macro.steps[macro.at];
      if (open && step?.[0].includes('A')) used.pick = now;
      if (step) for (const button of step[0]) on.add(button);
      else if (now - macro.since > 50) macros.shift();     // a short gap, so repeats register separately
    }
    if (wheel) {
      turnWheel(now);
      if (wheel) on.add('LB');
    }
    if (steps.length) {
      const [step] = steps;
      step.start ??= now;
      if (now < step.start + STEP_MS) on.add(step.button);
      else if (now > step.start + STEP_MS * 2) steps.shift();
    }
    // Both sticks start and end Focus, whichever keys they are on. See watchPlace().
    const both = on.has('LS') && on.has('RS');
    if (both && !sight.both) { sight.focus = !sight.focus; sight.focusAt = now; }
    sight.both = both;
    if (now - used.turn < TURN_MS) { on.delete('B'); on.delete('MENU'); }
    else if (cacheable) cached = on;
    return on;
  }

  /**
   * Hold the weapon wheel open and point at a slot until the picture shows it as chosen, or at least
   * that the wheel is open: the world behind it goes blurred a while before the slots can be seen.
   * Without a picture to go by, allow the usual time for each.
   */
  function turnWheel(now) {
    // The wheel is there 450 ms after the press at the soonest. A bright door can look like a slot before that.
    const seen = now - sight.slotAt < 150 && sight.slotAt > wheel.from + 400 ? sight.slot : null;
    // Until it is known which places are empty, wait for them to show: pointing at an empty one changes nothing.
    if (wheel.turns && (seen !== null || now - wheel.from > (sight.filled === undefined ? 1000 : 450))) {
      // Go on from the weapon in hand, past places with nothing in them.
      wheel.target ??= seen ?? wheel.guess;
      for (const way = Math.sign(wheel.turns); wheel.turns; wheel.turns -= way) {
        for (let i = 0; i < 8; i++) {
          wheel.target = (wheel.target + way + 8) % 8;
          // Bare hands and the binoculars have keys of their own: a notch in a fight must not leave the player without a weapon.
          if (wheel.target !== 2 && wheel.target !== 3 && (sight.filled === undefined || sight.filled & (1 << wheel.target))) break;
        }
      }
      wheel.pushed = now;
    }
    if (wheel.target === null) return;
    if (seen !== null || now - wheel.from > WHEEL_MS) wheel.pushed ??= now;
    const settled = now - wheel.last > wheel.linger;
    const blurred = now - sight.blurAt < 100 && now - wheel.from > 400 && now - wheel.pushed > 140;
    if (settled && wheel.pushed && (seen === wheel.target || blurred || now - wheel.pushed > 450)) {
      lastSlot = wheel.target;
      choseAt = now;
      wheel = null;
    }
  }
  let lastSlot = 2;               // empty hands
  let choseAt = -Infinity;
  /** `slot` picks one, `turn` goes on by one from the weapon in hand. */
  function useWheel({ slot = null, turn = 0 }) {
    const now = performance.now();
    if (!wheel) wheel = { target: null, turns: 0, from: now, last: now, linger: 0, guess: lastSlot, pushed: null };
    wheel.last = now;
    if (turn) { wheel.turns += turn; wheel.linger = 280; }
    else Object.assign(wheel, { target: slot, turns: 0, linger: 0, pushed: null });
    cached = null;
  }

  function keyStick(on, prefix) {
    const x = on.has(`${prefix}_RIGHT`) - on.has(`${prefix}_LEFT`);
    const y = on.has(`${prefix}_DOWN`) - on.has(`${prefix}_UP`);
    const len = Math.hypot(x, y) || 1;
    return [x / len, y / len];
  }
  function queueSteps() {
    const travel = mouse.countsPerCm * STEP_CM;
    const horizontal = Math.abs(mouse.dx) > Math.abs(mouse.dy);
    const distance = horizontal ? mouse.dx : mouse.dy;
    if (Math.abs(distance) < travel) return;
    const button = horizontal ? (distance > 0 ? 'RIGHT' : 'LEFT') : (distance > 0 ? 'DOWN' : 'UP');
    if (steps.length < 3) steps.push({ button });
    mouse.dx = mouse.dy = 0;
  }

  // In a lock, hold the right stick at the last angle. The wheel nudges it
  // and the arrows rotate it without sending a D-pad or weapon command.
  const ROTATE = { ArrowLeft: -1, ArrowRight: 1 };
  function holdingStick() {
    if (ring.on && (!looksForRing() || performance.now() - ring.last > 600)) setRing(false);     // or the pictures stopped
    return ring.on || holding(({ stick }) => stick);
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

  // The rows of the radio: a stick that stays up goes on from row to row by itself. So one move of the
  // mouse is one short push, and the rest of the same move counts for nothing.
  const row = { way: 0, until: 0, moved: 0 };
  const ROW_MS = 120, ROW_REST_MS = 150;
  function rowStick(now) {
    if (mouse.dy) row.moved = now;
    if (row.way) {
      mouse.dx = mouse.dy = 0;
      if (now < row.until) return [0, row.way];
      if (now - row.moved >= ROW_REST_MS) row.way = radial.x = radial.y = 0;
      return [0, 0];
    }
    row.way = Math.round(radialStick(false, now)[1]);
    row.until = now + ROW_MS;
    return [0, row.way];
  }

  /** What moving the mouse does now. */
  function mouseRole() {
    if (holdingStick()) return 'lock';
    if (!shown && inStudio()) return 'look';
    const scene = shown && !PLACES.includes(shown) ? shown : outside ? 'xbox' : open;
    if (scene === 'menu' || scene === 'xbox') return 'steps';
    if (scene === 'map') return 'pan';
    if (holding(({ yoke }) => yoke)) return 'yoke';
    const opener = [scene, ...[...held.values()].map(({ command }) => command.opens)].find((s) => s === 'weapons' || s === 'radio');
    return opener ?? 'look';
  }

  // ── Mouse -> stick ──
  /**
   * A stick sets a speed, a mouse gives a distance. Add up where the mouse wants to be, and give the
   * stick the average speed over one frame of the game, so that the distance comes out right even
   * when the web page polls much faster. What the game cannot follow is finished later, up to `carry`.
   */
  function follower() {
    const s = {};
    const reset = () => Object.assign(s, {
      askedX: 0, askedY: 0,       // asked for so far
      stepX: 0, stepY: 0, at: 0,  // the latest mouse event: its share, and when it happened
      gap: s.gap ?? 8,            // usual time between mouse events, ms
      givenX: 0, givenY: 0,       // passed on, which the game can only follow so fast
      since: null,                // when the stick left its middle
      going: 0,                   // 0 to 1: how far the game has got up to speed
      trail: [], polled: performance.now(), outX: 0, outY: 0,
    });
    reset();
    return {
      reset,
      move(x, y, at) {
        const since = at - s.at;
        if (since < 1) { s.stepX += x; s.stepY += y; } else {     // <1 ms: one movement in parts
          if (since < 25) s.gap += (since - s.gap) * 0.1;
          Object.assign(s, { stepX: x, stepY: y, at });
        }
        s.askedX += x;
        s.askedY += y;
      },
      /**
       * Stick as fractions of the top speed. `ramp`: ms the game takes to move as fast as the stick says.
       * `still`: the hand has stopped. `carry`: finish this much, ms, instead of dropping what is too fast.
       */
      stick(now, topX, topY, frame, { carry, still = false, smoothing = 0, ramp = 0 } = {}) {
        const elapsed = now - s.polled;
        // A push shorter than a frame of the game could fall between two of them.
        if (still && s.since !== null && now - s.since >= frame && Math.hypot(s.outX, s.outY) > SWEEP) reset();
        if (elapsed > 0) {
          s.polled = now;
          if (ramp) {
            // Until the game is up to speed it does less than the stick says. Ask for the rest again.
            s.going = Math.hypot(s.outX, s.outY) > 0.005 ? Math.min(1, s.going + elapsed / ramp) : 0;
            const lost = ((1 - s.going) * Math.min(elapsed, frame)) / 1000;
            s.askedX += s.outX * topX * lost;
            s.askedY += s.outY * topY * lost;
          }
          // The hand has moved on since the last event: assume it kept going until the next is due.
          const since = now - s.at;
          const ahead = since < s.gap * 1.5 ? Math.min(1, since / s.gap) : 0;
          const x = s.askedX + s.stepX * ahead - s.givenX;
          const y = s.askedY + s.stepY * ahead - s.givenY;
          // Time the game needs for this at full stick. What does not fit now is finished later.
          const timeFor = (dx, dy) => Math.hypot(dx / topX, dy / topY) * 1000;
          const share = Math.min(1, Math.min(elapsed, frame) / (timeFor(x, y) || 1));
          s.givenX += x * share;
          s.givenY += y * share;
          const left = [s.askedX - s.givenX, s.askedY - s.givenY];
          const over = timeFor(...left), limit = carry ?? s.gap + CARRY_MS;
          const keep = Math.min(1, limit / (over || 1));
          s.askedX = s.givenX + left[0] * keep;
          s.askedY = s.givenY + left[1] * keep;

          const { trail } = s;
          trail.push([now, s.givenX, s.givenY]);
          while (trail.length > 2 && trail[1][0] <= now - frame) trail.shift();
          const [from, to] = [trail[0], trail[1] ?? trail[0]];
          const k = to === from ? 0 : Math.min(1, Math.max(0, (now - frame - from[0]) / (to[0] - from[0])));
          const speed = (given, axis, top) => ((given - from[axis] - (to[axis] - from[axis]) * k) / frame) * 1000 / top;
          const old = smoothing ** (elapsed / 8);
          s.outX = s.outX * old + speed(s.givenX, 1, topX) * (1 - old);
          s.outY = s.outY * old + speed(s.givenY, 2, topY) * (1 - old);
          if (carry === undefined && over > limit) {      // faster than the game can turn: all of the stick, now
            const size = Math.hypot(x / topX, y / topY);
            s.outX = x / topX / size;
            s.outY = y / topY / size;
            s.trail = [[now - frame, s.givenX - s.outX * topX * frame / 1000, s.givenY - s.outY * topY * frame / 1000], [now, s.givenX, s.givenY]];
          }
          if (Math.hypot(s.outX, s.outY) < 0.0002) s.since = null; else s.since ??= now;
        }
        return [s.outX, s.outY];
      },
    };
  }
  const turning = follower();     // the camera, in degrees
  const panning = follower();     // the map, in pixels
  const yoke = { x: 0, y: 0 };    // the stick of an aircraft: it stays where the mouse takes it

  let lastRole = 'look';
  /** What the mouse does now. When that changes, movement for the old use is dropped. */
  function currentRole() {
    const role = mouseRole();
    if (role !== lastRole) {
      lastRole = role;
      mouse.dx = mouse.dy = radial.x = radial.y = 0;
      for (const path of [turning, panning]) path.reset();
      yoke.x = yoke.y = 0;
      resetLook();
    }
    return role;
  }
  /** How far the mouse turns the camera here, compared to walking. */
  const lookScale = (aim) => (place === 'foot' ? (aim ? profile.mouse.adsScale : 1) : profile.mouse[`${place}Scale`]);
  function movePath(role, dx, dy, at) {
    if (role === 'pan') panning.move(dx / mouse.countsPerCm * PAN_PER_CM, dy / mouse.countsPerCm * PAN_PER_CM * PAN_TILT, at);
    else if (role === 'yoke') {
      const x = yoke.x + dx / mouse.countsPerCm / YOKE_CM, y = yoke.y + dy / mouse.countsPerCm / YOKE_CM, size = Math.max(1, Math.hypot(x, y));
      Object.assign(yoke, { x: x / size, y: y / size });
    }
    else if (role === 'look' && !addsUp()) {
      const m = profile.mouse;
      const perCount = mouse.degreesPerCount * lookScale(aimingNow);
      turning.move(dx * perCount, dy * perCount * m.vertical * (m.invertY ? -1 : 1), at);
    }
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

  // ── What the game makes of the right stick, measured in the picture ──
  /** 0 to 1 as x goes from one value to another, starting and ending gently. */
  const ease = (x, from, to) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t); };
  // While aiming the camera follows another curve, which gets twice as steep past 60 % of the stick.
  const aimCurve = (stick) => 0.5 * stick ** 2.3 * (1 + ease(stick, 0.6, 1));
  const AIM_VERTICAL = 0.6;       // and up and down are slower still, compared to sideways
  // The game pulls the stick towards level and upright: a direction close to one of those loses most
  // of what it is off by. For each angle of the stick, 0 to 90 degrees, what is left of it.
  const PULLED = Array.from({ length: 91 }, (_, angle) => {
    const x = Math.cos((angle * Math.PI) / 180) * ease(90 - angle, 5, 25);
    const y = Math.sin((angle * Math.PI) / 180) * ease(angle, 4.5, 13.5);
    return { seen: Math.atan2(y, x), size: Math.hypot(x, y) };
  });
  /** The point where a rising list passes a value, as an index with a fraction. */
  const whereIn = (count, valueAt, value) => {
    let low = 0, high = count - 1;
    while (high - low > 1) { const middle = (low + high) >> 1; if (valueAt(middle) < value) low = middle; else high = middle; }
    const from = valueAt(low), to = valueAt(high);
    return low + (to > from ? Math.min(1, Math.max(0, (value - from) / (to - from))) : 0);
  };
  /** How to hold the stick for a speed, given as fractions of the top speeds sideways and up or down. */
  function stickFor(x, y, aim) {
    const speed = Math.hypot(x, y);
    if (speed < 0.0002) return [0, 0];
    const angle = whereIn(91, (i) => PULLED[i].seen, Math.atan2(Math.abs(y), Math.abs(x)));
    const { size } = PULLED[Math.round(angle)];
    const { deadzone, curve } = profile.mouse;
    const share = Math.min(1, speed / size);
    const out = aim ? whereIn(201, (i) => aimCurve(i / 200), share) / 200 : deadzone + (1 - deadzone) * share ** (1 / curve);
    const radians = (angle * Math.PI) / 180;
    return [Math.sign(x) * Math.cos(radians) * out, Math.sign(y) * Math.sin(radians) * out];
  }

  /** A mouse reports at a steady pace while it moves fast. When the next report stays away, the hand has stopped. */
  let pace = 8;
  function notePace(at) {
    const gap = at - look.lastEvent;
    if (gap > 0 && gap < 25) pace += (gap - pace) * 0.2;
  }
  const atRest = (now) => now - look.lastEvent > pace * 1.5 + 4;
  /** Movement is added up in `mouse` until the pad is read, instead of followed by `turning`. */
  const addsUp = () => profile.mouse.lowLatency && !measuring;

  /** Make the camera turn by the same angle per centimetre of mouse as on a PC. */
  function mouseStick(now, aim) {
    const m = profile.mouse;
    const frame = 1000 / m.fps;
    const topX = aim ? m.adsTurn : m.maxTurn;
    const topY = topX * m.verticalTurn * (aim ? AIM_VERTICAL : 1);
    let x, y;
    if (m.lowLatency && !measuring) {
      fastLook(now, aim, frame, topX, topY);
      [x, y] = [look.outX, look.outY];
    } else [x, y] = turning.stick(now, topX, topY, frame, { smoothing: m.smoothing, still: atRest(now) });
    aimingNow = aim;
    return stickFor(x, y, aim);
  }
  function resetLook() {
    Object.assign(look, {
      trail: [], polled: performance.now(), firstMove: null, lastMove: 0, lastEvent: 0, pendingAt: null,
      outX: 0, outY: 0, aiming: false,
    });
  }

  /**
   * Movement keys are all or nothing. On foot that is what we want, but a vehicle would jerk
   * from lock to lock, so there the stick rolls over quickly instead of jumping. Other programs for
   * this game jump: `steerAtOnce` does the same, to compare the two while driving.
   */
  function moveStick(now, on, role) {
    const target = keyStick(on, 'LS');
    if (role === 'yoke' && !target[0] && !target[1]) return [yoke.x, yoke.y];
    if (role === 'pan' && !target[0] && !target[1]) {
      const [x, y] = panning.stick(now, PAN_SPEED, PAN_SPEED, 1000 / profile.mouse.fps, { carry: 400, ramp: PAN_RAMP });
      const size = Math.hypot(x, y);
      if (size < 0.005) return [0, 0];
      const out = PAN_DEADZONE + (1 - PAN_DEADZONE) * Math.min(1, size);
      return [(x / size) * out, (y / size) * out];
    }
    const elapsed = Math.min(now - steering.at, 50);
    steering.at = now;
    const roll = (value, goal) => {
      if (place === 'foot' || outside || (open && open !== 'phone') || profile.mouse.steerAtOnce) return goal;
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
    // How strong, but not what for: only counted, to see in F6 whether any comes.
    playEffect: async (_effect, { duration, strongMagnitude, weakMagnitude } = {}) => {
      if (active && !isTester && duration > 0 && (strongMagnitude > 0 || weakMagnitude > 0)) rumbles += 1;
      return 'complete';
    },
    reset: async () => 'complete',
  };

  /** Right stick, from whatever wants it most. */
  function rightStick(now, role) {
    if (wheel) {
      if (!wheel.pushed) return [0, 0];
      const angle = wheel.target * Math.PI / 4;
      return [Math.sin(angle), -Math.cos(angle)];
    }
    if (role === 'lock' || role === 'weapons') return radialStick(role === 'lock', now);
    if (role === 'radio') return rowStick(now);      // up and down through the rows
    if (role !== 'steps' && !(role === 'look' && addsUp())) mouse.dx = mouse.dy = 0;
    return role === 'look' ? mouseStick(now, aiming()) : [0, 0];
  }

  // Some tasks want a trigger pressed part of the way, and a mouse button is all or nothing. While the
  // stick key is held, a trigger goes down slowly and comes back slowly, so that clicks can keep it in between.
  const squeeze = { LT: 0, RT: 0, at: 0, half: new Set() };
  const TRIM = { Digit7: ['LT', -1], Digit8: ['LT', 1], Digit9: ['RT', -1], Digit0: ['RT', 1] };
  const TRIM_MS = 800;            // from nothing to all the way
  const SQUEEZE_MS = 1250, EASE_MS = 1700;      // all the way down, and back up. Not measured in the game yet
  function squeezeTriggers(on, now) {
    const slow = holding(({ stick }) => stick);
    const elapsed = Math.min(now - squeeze.at, 100);
    squeeze.at = now;
    for (const id of ['LT', 'RT']) {
      const value = squeeze[id];
      const half = holding((command) => command.half === id), going = squeeze.half.has(id);
      squeeze.half[half ? 'add' : 'delete'](id);
      if (half && !on.has(id)) {
        const way = Object.entries(TRIM).reduce((sum, [code, [of, by]]) => sum + (of === id && down.has(code) ? by : 0), 0);
        squeeze[id] = going ? Math.min(1, Math.max(0, value + way * elapsed / TRIM_MS)) : 0.5;
        continue;
      }
      // Part of the way down it goes on slowly even without the stick key: no sudden shot at the end of a task.
      if (on.has(id)) squeeze[id] = slow || value ? Math.min(1, value + elapsed / SQUEEZE_MS) : 1;
      else squeeze[id] = slow ? Math.max(0, value - elapsed / EASE_MS) : 0;
    }
  }

  let pressed = new Set();         // the buttons of the last snapshot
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
    let on, right;
    const role = currentRole();
    if (measuring?.buttons) {
      on = new Set(measuring.buttons);
      right = [measuring.x, measuring.y];
    } else if (calibration) {
      const c = calibrationPad(now);
      on = c.on;
      right = [c.x, 0];
    } else {
      on = activeButtons(now);
      right = rightStick(now, measuring ? 'look' : role);
      const keys = keyStick(on, 'RS');
      if (keys[0] || keys[1]) right = keys;
    }
    pressed = on;
    squeezeTriggers(on, now);
    const only = alone();
    const pad = Object.create(Gamepad.prototype);
    function field(key, value) {
      Object.defineProperty(pad, key, { value, enumerable: true });
    }
    field('id', 'Xbox 360 Controller (XInput STANDARD GAMEPAD)');
    field('index', index);
    field('connected', true);
    field('mapping', 'standard');
    field('timestamp', now);
    const left = moveStick(now, on, role);
    if (left[0] && !left[1]) left[1] = BESIDE;
    else if (left[1] && !left[0]) left[0] = BESIDE;
    field('axes', only ? [0, 0, 0, 0] : [...left, ...right]);
    field('buttons', BUTTONS.map((id) => {
      const value = (only ? null : squeeze[id]) ?? +on.has(id);
      return { pressed: value > 0, touched: value > 0, value };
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
  /**
   * The system hands us Escape as it goes down, but the browser still sees it come up, and leaves the full screen:
   * the Xbox page then puts a warning over the menu of the game. With this it does so only when Escape is held.
   */
  function keepEscape() {
    if (active) navigator.keyboard?.lock?.(['Escape'])?.catch(() => {});        // refused outside the full screen
    else navigator.keyboard?.unlock?.();
  }
  /** Without a mouse to give back there is no event either. */
  function stopCapture(cause = 'the key that stops') {
    wantLock = false;
    gaveBack = cause;
    document.exitPointerLock();
    updateCapture();
  }
  /**
   * For the log of the app, which takes the warnings of the page: what became of Escape, and why the keys were
   * taken or given back. A player does these by hand, so the lines are few.
   */
  const note = (text) => { if (!isTester) console.warn(`[PadBridge] ${text}`); };
  let gaveBack = '';
  let pageButton = null;
  function updateCapture() {
    if (!document.pointerLockElement && wantLock) {
      // The browser gives the mouse back on Escape when the system did not hand us the key. Only F8 is to stop.
      if (active && !isTester && document.hasFocus()) {
        note('the mouse came back while playing, which is Escape: asking for it again');
        escape(true);
        reportCapture('again');
        return;
      }
      wantLock = false;
      gaveBack = 'the window is not in front';
    }
    if (active === wantLock) return;
    active = wantLock;
    note(active ? 'keys and mouse taken' : `keys and mouse given back: ${gaveBack}`);
    rawMouse = false;
    calibration = measuring = null;
    pinned = false;
    open = region = null;
    rumbles = 0;
    forget();
    releaseAll();
    showLayer();
    if (active) announce();
    // The page keeps a button in the corner, over the health of the game. It is of no use without a pointer.
    if (active) {
      pageButton = document.elementFromPoint?.(24, 24)?.closest('button');
      while (pageButton?.parentElement?.offsetHeight < 90) pageButton = pageButton.parentElement;       // and what is behind it
    }
    if (pageButton) pageButton.style.visibility = active ? 'hidden' : '';
    reportCapture(active);
    keepEscape();
    renderHud();
  }
  document.addEventListener('pointerlockchange', updateCapture);
  window.addEventListener('blur', () => { region = null; releaseAll(); });
  // Escape means "pause" or "back" in the game. The main process catches the key for us,
  // because the browser would otherwise use it to release the mouse.
  // `late`: it came by way of the browser, which can tell of one press twice.
  let escaped = -Infinity;
  function escape(late) {
    const now = performance.now();
    if (!active || (late && now - escaped < 150)) return;
    escaped = now;
    if (calibration || measuring) { stopCalibration(); return; }
    if (alone()) { note('Escape while the steps of a key run: nothing is sent'); return; }
    // The system only tells that Escape went down, so where the game wants B held, hold it until that is gone.
    const leaves = open && !outside && exit?.ring;
    const button = open || outside || lifting(now) || working(now) ? 'B' : 'MENU';
    note(`Escape from the ${late ? 'browser' : 'system'}: ${button}${open ? `, ${open} is open` : ''}${outside ? ', pages of the console' : ''}`);
    const wait = open ? startClosing(now, 'B') : 0;
    taps.push({ buttons: [button], until: now + wait + (leaves ? LEAVE_MS : 100), leaves });
    used.key = now;
    setRing(false);
    if (!open) used.phone = -Infinity;
    cached = null;
    showPresses('Escape');
  }
  onEscape(() => escape());

  // ── Input ──
  // Capture phase on window: we see events before the page and hide them from it.
  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, passive: false });
  const isTyping = (el) => el instanceof HTMLElement &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  /**
   * After ten minutes without a key the page asks whether somebody is still there, and ends the stream
   * without an answer. That is a dialog with one button, which any key or click of the player presses.
   */
  function stillHere() {
    const buttons = document.querySelectorAll('[role="dialog"] button');
    if (isTester || buttons.length !== 1) return false;
    buttons[0].click();
    return true;
  }
  // While the settings page waits for a new key, keep our hands off.
  const paused = () => isTester && document.documentElement.dataset.rebinding === '1';
  /** The labels over the game move with the keys. `notch`: one that does not tell when it is let go. */
  function showPresses(notch) {
    pressLabels([...down.keys(), notch].filter(Boolean).map(pictureOf));
    if (notch) setTimeout(showPresses, TAP_MS);
  }
  // Lets the tester show which physical key arrived, bound or not.
  const report = (code) => {
    if (!isTester) { showPresses(down.has(code) ? undefined : code); return; }
    const { id, label } = commandFor(code) ?? {};
    window.dispatchEvent(new CustomEvent('padinput', { detail: { code, action: shortcuts.get(code), id, label } }));
  };

  /** Changes made by hand, for when the picture was read wrong. */
  function correct(nextPlace, nextOpen) {
    if (isTester) { window.setPadLayer(nextOpen ?? nextPlace); return; }
    pinned = !!nextOpen;
    sight.refused = !!open && !nextOpen;             // stay out of what is on screen until it is gone
    sure = true;
    left = null;
    asks = 0;
    used.door = -Infinity;
    change(nextPlace, nextOpen);
  }
  /** What the player picks stands until F, or until Z asks the game. Then it has to be found out again. */
  const choose = (next) => { correct(next, null); byHand = true; sure = false; why = 'initial'; };
  function runAppAction(action) {
    if (action === 'PLACE') {
      // An edition of GTA VI with a number of its own would be left with the keys of the Xbox for good.
      if (guest) { adopted = guest; guest = null; takeFront(true, performance.now()); }
      else if (ring.on) { setRing(false); ring.refused = true; flash('กลับไปใช้เมาส์หมุนกล้อง'); }
      else choose(place === 'foot' ? 'drive' : 'foot');
    }
    if (action === 'FLY') choose(place === 'fly' ? 'foot' : 'fly');
    if (action === 'POINTER') {
      const on = isTester ? shown !== 'menu' : !open;
      correct(place, on ? 'menu' : null);
      flash(on ? 'โหมดเมนู ขยับเมาส์เพื่อเลือก คลิกซ้ายตกลง คลิกขวาย้อนกลับ กด WASD เพื่อกลับไปเล่น' : 'กลับสู่การเล่น');
    }
    if (action === 'PROMPTS') {
      promptMode = promptMode === 'auto' ? 'legend' : promptMode === 'legend' ? null : 'auto';
      syncPrompts();
      flash(promptMode === 'auto' ? 'แสดงปุ่ม PC ทับไอคอน' : promptMode ? 'แสดงแถบเทียบปุ่ม' : 'ซ่อนป้ายปุ่ม PC');
    }
    if (action === 'STEER_MODE') {
      profile.mouse.steerAtOnce = !profile.mouse.steerAtOnce;
      flash(profile.mouse.steerAtOnce ? 'พวงมาลัยหักสุดทันที' : 'พวงมาลัยค่อยๆ หัก');
    }
    if (action === 'OVERLAY') toggleOverlay();
    if (action === 'STATS') { showStats = (showStats + 1) % 3; told = null; syncStats(); }
    if (action === 'CALIBRATE' && !isTester) {
      releaseAll();
      measuring = {};
      syncPrompts();
      if (showOverlay) toggleOverlay();
      measure();
    }
  }
  function stopCalibration() {
    calibration = measuring = null;
    releaseAll();
    syncPrompts();
    flash('ยกเลิกการวัดแล้ว ใช้ค่าเดิม');
  }

  /** What the game offers in the bottom right corner, the first line of it. */

  /** A key, button or wheel notch went down. `ms`: it does not tell when it is let go. */
  function press(code, ms = 0) {
    const now = performance.now();
    if (alone()) return;
    if (ROTATE[code] && holdingStick()) {
      rotateStick(now);
      radial.rotation = ROTATE[code];
      return;
    }
    if (TRIM[code] && holding(({ half }) => half === TRIM[code][0])) return;       // read in squeezeTriggers()
    const command = commandFor(code);
    if (!command) return;
    sight.touched ??= now;
    if (endsRing(command)) setRing(false);
    let wait = 0;
    if (open && closes(command)) wait = startClosing(now, closes(command));
    else if (closing(now) || mustWait(command)) { waiting.push(code); return; }
    if (command.stick && !holdingStick()) {
      radial.x = radial.y = radial.rotation = mouse.dx = mouse.dy = 0;
      flash('ค้างปุ่มนี้ไว้ ใช้เมาส์ชี้มุม หรือกด ← → หมุน แล้วใช้ล้อเมาส์ปรับละเอียด คลิกค้างเพื่อเพิ่มแรงไกทีละนิด');
    }
    // Things the picture will answer; see saw().
    if (command.id === 'HUD') byHand = false;
    if (place === 'foot') { if (!open && command.hold?.includes('Y')) { used.door = now; byHand = false; } }
    else if (command.id === 'VEHICLE' && !isTester) stepOut(now);
    if (command.opens === 'phone') used.phone = now;
    // What this brings up is not the phone, however short ago that was put away.
    else if (!open && (command.steps || command.hold?.some((button) => button === 'Y' || button === 'MENU'))) used.phone = -Infinity;
    if (open || command.opens || command.steps || /^(PAUSE|VEHICLE|MAP)$/.test(command.id)) used.key = now;
    if (command.id === 'MAP') used.map = now;
    if (open && command.hold?.includes('A')) { used.pick = now; used.close = -Infinity; }

    if (inStudio(now)) sight.bareAt = command.hold?.[0] === 'Y' ? now : command.hold?.[0] === 'B' ? 0 : sight.bareAt;
    const does = command.offer && onScreen(command.offer.seen, now) ? command.offer : command.aim && aiming() ? command.aim : command.undo && sight.bars ? command.undo : command;
    const [first] = does.first ? prompts(now) : [];
    // A page that scrolls with the right stick has a list beside it, which the arrows move.
    const scrolls = ms && open === 'menu' && /^(UP|DOWN)$/.test(does.hold?.[0]) && now - sight.scrollAt < 500;
    const hold = first ? [first] : scrolls ? [`RS_${does.hold[0]}`] : does.hold;
    if (does.steps) {
      if (macros.length < 2) macros.push({ steps: does.steps, command });
      if (alone()) { taps = []; steps = []; mouse.dx = mouse.dy = 0; }
    }
    else if (does.slot !== undefined || does.turn) useWheel(does);
    else if (does.tap) taps.push({ command, buttons: does.tap, until: now + TAP_MS });
    else if (!ms) setHeld(code, hold === command.hold ? command : { ...command, hold }, now + wait);
    else if (hold) {
      // Notches of the wheel come faster than the game can tell presses apart: one step each in a
      // list, and a longer press for anything that runs while it is pressed. No more than three wait.
      // A notch back takes away a step that still waits, and ends the press: it has to work at once.
      ms = Math.max(ms, command.least ?? (scrolls ? 150 : 0));                    // about a line
      const back = commandFor({ WheelUp: 'WheelDown', WheelDown: 'WheelUp' }[code]);
      if (back) taps = taps.filter((tap) => tap.command !== back);
      const last = taps.find((tap) => tap.command === command);
      if (command.step || (!command.least && /^(UP|DOWN|LEFT|RIGHT)$/.test(hold[0]))) {
        const undone = steps.findLastIndex(({ button, start }) => !start && back?.hold?.includes(button));
        if (undone >= 0) steps.splice(undone, 1);
        else if (steps.length < 3) steps.push({ button: hold[0] });
      } else if (last) last.until = Math.min(last.until + ms, now + 3 * ms);
      else taps.push({ command, buttons: hold, until: now + ms });
    }
    cached = null;
  }
  function release(code) {
    if (down.delete(code)) showPresses();
    if (radial.rotation && radial.rotation === ROTATE[code]) {
      rotateStick(performance.now());
      radial.rotation = 0;
    }
    const was = held.get(code);
    if (!was) return;
    held.delete(code);
    cached = null;
    const { command, at } = was;
    if (command.stick) {
      if (!holdingStick()) radial.x = radial.y = radial.rotation = mouse.dx = mouse.dy = 0;
      return;
    }
    const until = at + Math.max(MIN_PRESS_MS, command.least ?? 0);
    if (command.hold && performance.now() < until) taps.push({ command, buttons: command.hold, until });
    if (ps && command.hold?.[0] === 'GUIDE') takeFront(outside, performance.now());
  }

  listen('keydown', (e) => {
    if (paused()) return;
    const action = shortcuts.get(e.code);
    if (action === 'TOGGLE' && (active || !isTyping(e.target))) {
      swallow(e);
      if (e.repeat) return;
      if (active) { report(e.code); stopCapture(); } else startCapture();
      return;
    }
    // The button for the key map names its key, and is only there while the mouse is free.
    if (action === 'OVERLAY' && !active && !isTester && !isTyping(e.target)) { swallow(e); if (!e.repeat) toggleOverlay(); return; }
    if (active && e.code === 'Escape') { swallow(e); if (isTester) stopCapture(); else if (!e.repeat) escape(true); return; }
    const caps = e.code === 'CapsLock' ? CAPS_TAP_MS : 0;
    // The tester lights up keys even before capture starts, without blocking the page.
    if (isTester && !active && !e.metaKey && !isTyping(e.target) && !action && !e.repeat) { report(e.code); press(e.code, caps); }
    if (!active && !isTester && !e.repeat && e.code === 'Escape') note('Escape while the keys are not taken: nothing is sent');
    // A key of the game does nothing while the keys are not taken, and the hint that says why is faint over a game.
    // Of any set: what is on the screen is not known then, and it can be a menu.
    if (!active && !isTester && !e.repeat && !e.metaKey && !isTyping(e.target) && (e.code === 'Escape' || Object.values(tables).some((keys) => keys.has(e.code)))) remind();
    if (!active || e.metaKey) return;
    if (!e.repeat && stillHere()) { swallow(e); return; }
    if (calibration || measuring) {
      swallow(e);
      if (e.repeat) return;
      if (calibration && e.code === 'Space') calibrationNext(performance.now());
      else if (action === 'CALIBRATE') stopCalibration();
      return;
    }
    // A menu opened by hand can close without the page knowing: walking means it is gone.
    if (pinned && !e.repeat && tables[place].get(e.code)?.move) { down.set(e.code, performance.now()); correct(place, null); swallow(e); return; }
    swallow(e);
    if (e.repeat || (!action && !commandFor(e.code) && !(ROTATE[e.code] && holdingStick()) && !isTester)) return;
    if (action) runAppAction(action);
    else {
      if (!caps) down.set(e.code, performance.now());
      press(e.code, caps);
    }
    report(e.code);
  });
  listen('keyup', (e) => {
    // macOS drops keyup for keys held together with Cmd, so clear everything.
    if (e.key === 'Meta') releaseAll();
    release(e.code);
    // On a Mac, Caps Lock sends only key-down when it turns on and only key-up when it turns off. In full screen it
    // never stays on, and sends only key-down.
    if (active && isMac && e.code === 'CapsLock') { press(e.code, CAPS_TAP_MS); report(e.code); }
    if (active) swallow(e);
  });
  // Normal mouse events are bundled once per screen frame. Raw ones arrive as the mouse sends
  // them, so use those where the browser has them.
  let rawMouse = false;
  function moved(e) {
    if (!active || measuring || !(e.movementX || e.movementY)) return;
    if (e.type === 'pointerrawupdate') rawMouse = true;
    else if (rawMouse) return;
    if (closing(performance.now()) || alone()) return;
    moves += 1;
    const role = currentRole();
    const choosing = role === 'steps';
    notePace(e.timeStamp);
    look.lastEvent = e.timeStamp;
    // Time the oldest movement waiting for the next real getGamepads read.
    if (showStats === 2 && statsRun && !choosing) {
      look.pendingAt ??= e.getCoalescedEvents?.()[0]?.timeStamp ?? e.timeStamp;
    }
    mouse.dx += e.movementX;
    mouse.dy += e.movementY;
    if (choosing) queueSteps();
    else movePath(role, e.movementX, e.movementY, e.timeStamp);
  }
  listen('pointerrawupdate', (e) => { moved(e); if (active) swallow(e); });
  listen('mousemove', (e) => { moved(e); if (active) swallow(e); });
  listen('mousedown', (e) => {
    const code = `Mouse${e.button}`;
    if (!active) {
      // Tester: clicks on empty space light up too; clicks on controls stay normal clicks.
      if (isTester && !paused() && !e.target.closest('button, input, select, label, summary')) { report(code); press(code); }
      return;
    }
    swallow(e);
    if (stillHere()) return;
    const action = shortcuts.get(code);
    if (calibration || measuring) return;
    if (action === 'TOGGLE') { stopCapture(); return; }
    if (action) runAppAction(action);
    else {
      down.set(code, performance.now());
      press(code);
    }
    report(code);
  });
  listen('mouseup', (e) => {
    release(`Mouse${e.button}`);
    if (active) swallow(e);
  });
  // Smooth scrolling and trackpads send some twenty small events for one roll, not one for each notch.
  // The first of them counts at once, so that the game answers, and after it one for every GLIDE_PX.
  const glide = { way: 0, at: -Infinity, px: 0 };
  function isNotch({ deltaY, wheelDeltaY }) {
    if (!(wheelDeltaY % 120) && wheelDeltaY !== -3 * deltaY) return true;      // 120 is a notch; macOS gives a gliding pixel 3
    const now = performance.now(), way = Math.sign(deltaY);
    glide.px = way !== glide.way || now - glide.at > 100 ? GLIDE_PX : glide.px + Math.abs(deltaY);
    glide.way = way;
    glide.at = now;
    if (glide.px < GLIDE_PX) return false;
    glide.px = 0;
    return true;
  }
  listen('wheel', (e) => {
    if (!active) return;
    swallow(e);
    if (!e.deltaY || !isNotch(e)) return;
    const code = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
    if (calibration || measuring) return;
    if (holdingStick()) {
      turnStick(Math.sign(e.deltaY) * 5);
      return;
    }
    if (!shortcuts.has(code)) press(code, TAP_MS);
    report(code);
  });
  // A click that the page makes itself is not one of the mouse.
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu',
    'pointermove', 'pointerdown', 'pointerup']) {
    listen(type, (e) => { if (active && e.isTrusted) swallow(e); });
  }

  // ── On-page status (play window only; the settings page has its own UI) ──
  let hud, fadeHud;
  let hudTimer;
  const BUTTON_CSS = 'position:fixed;z-index:2147483647;padding:10px 16px;border:0;border-radius:8px;' +
    'font:15px/1.5 system-ui,"Leelawadee UI",Thonburi,sans-serif;color:#fff;cursor:pointer;transition:opacity .3s;';
  /** A button on the page, and a function for how clear it is while the mouse is not on it. */
  function makeButton(onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.addEventListener('click', () => { button.blur(); onClick(); });
    let clear = 1, over = false;
    const draw = () => { button.style.opacity = clear && over ? 1 : clear; };
    button.addEventListener('mouseenter', () => { over = true; draw(); });
    button.addEventListener('mouseleave', () => { over = false; draw(); });
    return [button, (next) => { clear = next; draw(); }];
  }
  /** What only waits for a click is not to hide the game behind it. */
  const seeThrough = () => (peers.size ? 0.3 : 1);
  const keyName = (code) => assets.keys.full[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
  const pictureOf = (code) => assets.keys.pictures[code] ?? keyName(code);
  const keyLabel = (action) => (profile.app[action][0] ? keyName(profile.app[action][0]) : '');
  /** PlayStation: the key that says whose pages are in front, in the set of now. */
  const pagesKey = () => { const code = profile.keys[layers()[0]]?.GUIDE?.[0]; return code ? keyName(code) : ''; };

  function showHud(text, { background = '#33383f', hideAfter = 0, center = false, clear = 1 } = {}) {
    if (isTester || !document.body) return;
    if (!hud) [hud, fadeHud] = makeButton(startCapture);
    hud.style.cssText = `${BUTTON_CSS}max-width:560px;background:${background};` +
      (center ? 'left:50%;top:32px;transform:translateX(-50%)' : 'left:24px;bottom:24px');
    fadeHud(clear);
    hud.textContent = text;
    clearTimeout(hudTimer);
    if (hideAfter) hudTimer = setTimeout(() => { fadeHud(0); hud.style.pointerEvents = 'none'; }, hideAfter);
    const parent = document.fullscreenElement || document.body;
    if (hud.parentNode !== parent) parent.appendChild(hud);
  }
  const stopKeys = () => profile.app.TOGGLE.map((c) => keyName(c)).join(' หรือ ');
  const flash = (text) => showHud(text, { background: '#1c6b3c', hideAfter: 1800 });

  /** Keys to write over the pad's buttons that the game shows. */
  let labelled = '';
  /** What the labels follow: the layers of keys, and a scene, in which a key can be for something else. */
  const labelsFor = () => layers().join() + (overList() ? ' list' : '') + (sight.bars ? ' scene' : '') + (pulls() ? ` pull ${ring.refused}` : '');
  function syncPrompts() {
    if (isTester) return;
    labelled = labelsFor();
    if (!active || !promptMode || outside || calibration || measuring) {
      updatePrompts(null);
      return;
    }
    const labelsOf = (from) => {
      const keys = new Map(), owner = {}, hold = {}, tap = {}, both = new Set(), thrown = new Set(), long = {}, chord = {};
      for (const layer of from) for (const [code, command] of tables[layer]) if (!keys.has(code)) keys.set(code, [layer, command]);
      // A `spare` key does what others are for: to hold it opens what Q or Alt does, by the hand that is there. So it
      // comes last, and is on a label for what is left: to press it, unless that has a key as well, like G to detonate.
      // While aiming, the keys that are for something else then come first: G throws, by holding the button that is cover.
      for (const [code, [layer, command]] of [...keys].sort(([, [, a]], [, [, b]]) => !!a.spare - !!b.spare || (from.includes('scope') && !!b.aim - !!a.aim))) {
        const name = pictureOf(code);
        // To skip a scene is to hold A, and the game only says so once A is down: its label is the key that
        // does it in a scene. Other offers are on buttons that have a key of their own.
        const does = command.offer?.seen === 'cinema' && sight.bars ? command.offer
          : from.includes('scope') && command.aim ? { hold: command.aim.tap ?? command.aim.steps[0][0], long: !!command.aim.steps } : command;          // another command while aiming
        if (command.offer?.seen === 'pull') long.RS_DOWN ??= name;
        // Pressing a button briefly can be another command than holding it, with a key of its own.
        for (const [[button, ...more], into] of [[does.hold ?? [], hold], [does.tap ?? [], tap]]) {
          if (more.length) chord[[button, ...more].sort().join('+')] ??= name;
          if (!button || more.length) continue;
          // The keys of the whole stick, L, go together on one label, a letter each. One with a long name is only for
          // the stick with an arrow, which the game shows for one way of it: pull back to take off.
          if (button.startsWith('LS_') && name.length > 1) { long[button] ??= name; continue; }
          // The pages of the phone each have something else first, where A and B are always the same. What a held
          // key opens has a key for each of its buttons.
          if (command.first && ['phone', 'camera', 'radio', 'markers', 'partner'].includes(from[0])) continue;
          const mark = command.first ? 'first' : button;
          if ((owner[mark] ??= layer) !== layer) continue;
          if (command.spare) tap[mark] ??= name;
          // To press it is still what it is otherwise: cover.
          if (into[mark]) { if (thrown.has(mark)) tap[mark] ??= name; continue; }
          into[mark] = name;
          if (does.long) thrown.add(mark);
          else if (into === hold && !command.least && !command.spare) both.add(mark);
        }
      }
      // The game does not always tell which of the two it wants. Without `least` the key to hold does both.
      for (const button of both) delete tap[button];
      // B in the cinematic camera of a car lets it drive itself, which has a key of its own.
      // Down is still the small map when pressed briefly.
      if (sight.bars) for (const [code, [, { undo }]] of keys) if (undo) {
        const [button] = undo.steps.at(-1)[0];
        const brief = [...keys].find(([, [, { opens, hold: [first] = [] }]]) => opens && first === button);
        hold[button] = pictureOf(code);
        if (brief) tap[button] = pictureOf(brief[0]); else delete tap[button];
      }
      const labels = { ...tap, ...hold, tap, chord };
      if (labels.LS_LEFT && labels.LS_RIGHT) labels.L = ['LS_UP', 'LS_LEFT', 'LS_DOWN', 'LS_RIGHT'].map((way) => labels[way] ?? '').join('');
      for (const way in long) labels[way] ??= long[way];
      if (labels.LS_UP && labels.LS_DOWN) labels.LY = labels.LS_UP + labels.LS_DOWN;
      // The right stick is the mouse, except where that moves something else.
      if (['foot', 'drive', 'fly'].includes(from.at(-1)) || from[0] === 'studio') Object.assign(labels, { R: 'เมาส์', RY: 'เมาส์↕' });
      return labels;
    };
    const labels = labelsOf(layers());
    if (overList()) labels.B = [...tables.map].filter(([, { id }]) => id === 'CLOSE').map(([code]) => pictureOf(code))[0] ?? labels.B;
    // The help box beside it says to use the stick, which is this key as well.
    if (labels.RS_DOWN && pulls()) {
      if (profile.mouse.autoBreakIn && !ring.refused) labels.RS_DOWN = 'เมาส์↓';
      labels.R = labels.RS_DOWN;
    }
    // Up and down on one label. Seeing it is what brings up the keys to zoom, so those are on it from the start.
    const { UP, DOWN } = open && open !== 'phone' ? labels : labelsOf(['scope']);
    if (UP && DOWN) labels.UD = UP === 'ล้อ↑' && DOWN === 'ล้อ↓' ? 'ล้อ↕' : UP + DOWN;
    if (labels.LEFT && labels.RIGHT) labels.LR = (labels.tap.LEFT ?? labels.LEFT) + (labels.tap.RIGHT ?? labels.RIGHT);
    // The messages scroll with the arrows as well as with the right stick.
    if (open === 'phone') labels.RY = labels.UP + labels.DOWN;
    // In a menu it is only the wheel; see press().
    if (open === 'menu' && tables.menu.get('WheelUp')?.hold?.[0] === 'UP') labels.RY = 'ล้อ↕';
    // The EXIT of the map tells the key that leads right into the game, when that key opened the map, and otherwise
    // the one that goes back to the menu. Escape always does that; see onEscape().
    if (open === 'map') labels.B = [...tables.map].filter(([, { id }]) => id === (sight.byKey ? 'CLOSE' : 'LEAVE')).map(([code]) => pictureOf(code))[0] ?? labels.B;
    labels[open ? 'B' : 'MENU'] ??= (open === 'map' && labels.MENU) || pictureOf('Escape');
    if (open === 'menu' && !inStudio()) labels.game = Object.fromEntries(Object.entries({ foot: ['foot'], aim: ['scope', 'foot'], drive: ['drive'], fly: ['fly'] })
      .map(([about, from]) => [about, { MENU: pictureOf('Escape'), ...labelsOf(from) }]));
    updatePrompts(promptMode, labels);
  }

  // ── Key map drawn over the game ──
  const OVERLAY_CSS = `
    :host { position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; }
    :host > div { position: absolute; inset: 0; padding: 3.5vh 3vw 76px; overflow: hidden; background: rgb(16 19 18 / .5); color: #eceff1;
      font: min(15px, 2.1vh)/1.55 system-ui, "Leelawadee UI", Thonburi, sans-serif; columns: 4 18em; column-gap: 2vw; column-fill: auto;
      text-shadow: 0 0 3px #101312, 0 0 3px #101312, 0 0 2px #101312; }
    h2 { margin: 0 0 .3em; font-size: 1.07em; color: #7be3a4; break-after: avoid; }
    ul { margin: 0 0 1em; padding: 0; list-style: none; }
    li { display: flex; gap: .7em; margin-bottom: .25em; break-inside: avoid; }
    b { flex: none; width: 5em; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .25em; text-shadow: none; }
    .on { color: #45d483; }
    .on b > * { scale: .84; }`;

  function buildOverlay() {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    root.adoptedStyleSheets = [sheet];
    overlay = { host, root, rows: [] };
  }
  /** The keys of a command, as the labels over the game have them. Only where the left and the right Shift differ, it tells which. */
  function keysOf(codes) {
    const one = (code) => /^(Shift|Control|Alt)/.test(code) && !['Left', 'Right'].every((side) => codes.includes(code.replace(/Left$|Right$/, side)));
    return [...new Set(codes.map((code) => (one(code) ? keyName(code) : pictureOf(code))))].map((name) => drawKey(name));
  }
  /** Write down what the keys do now. */
  function fillOverlay() {
    if (!overlay) return;
    const page = document.createElement('div');
    overlay.rows = [];
    const list = (title, entries) => {
      const heading = document.createElement('h2');
      heading.textContent = title;
      const ul = document.createElement('ul');
      for (const { codes, label, command } of entries) {
        if (!codes.length) continue;
        const row = document.createElement('li');
        const key = document.createElement('b');
        key.append(...keysOf(codes));
        row.append(key, label);
        ul.append(row);
        if (command) overlay.rows.push({ row, command });
      }
      if (ul.childElementCount) page.append(heading, ul);
    };
    for (const layer of layers()) {
      for (const [title, commands] of Object.entries(assets.commands[layer].groups)) {
        list(title, commands.map((command) => ({ codes: profile.keys[layer][command.id], label: command.label, command })));
      }
    }
    list('โปรแกรม', [{ codes: ['Escape'], label: 'เมนูของเกม หรือย้อนกลับ' }, ...assets.appActions.map(({ id, label }) => ({ codes: profile.app[id], label }))]);
    overlay.root.replaceChildren(page);
  }
  let overlayLayers = '';
  function lightOverlay() {
    if (!showOverlay) return;
    requestAnimationFrame(lightOverlay);
    const now = layers().join();                     // holding a wheel open brings up its own keys
    if (now !== overlayLayers) { overlayLayers = now; fillOverlay(); }
    const on = new Set([...held.values(), ...taps, ...macros].map(({ command }) => command?.id));
    for (const { row, command } of overlay.rows) row.classList.toggle('on', on.has(command.id));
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
      [overlayButton, fadeOverlayButton] = makeButton(toggleOverlay);
      overlayButton.style.cssText = `${BUTTON_CSS}background:#33383f;right:24px;bottom:24px`;
    }
    fadeOverlayButton(seeThrough());
    const key = keyLabel('OVERLAY');
    overlayButton.textContent = `${showOverlay ? 'ซ่อน' : 'แสดง'}ผังปุ่ม${key ? ` (${key})` : ''}`;
    // While playing the mouse is captured, so the button could not be clicked anyway.
    overlayButton.hidden = active;
    if (overlayButton.parentNode !== parent) parent.appendChild(overlayButton);
  }

  /** The hint at full strength for a while: the player pressed a key that it is about. */
  function remind() {
    if (!hud || lost || calibration) return;
    fadeHud(1);
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => { if (!active) fadeHud(seeThrough()); }, 2500);
  }

  function renderHud() {
    renderOverlay();
    syncPrompts();
    if (lost) {
      showHud(`ขาดการเชื่อมต่อกับ ${assets.console} กด F5 เพื่อต่อใหม่`, { background: '#8a4b12', center: true });
    } else if (calibration) {
      const { step, startedAt } = calibration;
      const hint = startedAt ? 'กำลังวัด กด Space เมื่อถึงจุดที่บอก' : STEPS[step].text;
      showHud(`${step + 1}/${STEPS.length}  ${hint}`, { center: true });
    } else if (active) {
      showHud(`${profile.name}: เริ่มแล้ว กด ${stopKeys()} เพื่อหยุด` +
        (keyLabel('OVERLAY') ? ` กด ${keyLabel('OVERLAY')} เพื่อดูผังปุ่ม` : '') +
        (profile.mouse.calibrated || !keyLabel('CALIBRATE') ? '' : ` กด ${keyLabel('CALIBRATE')} เพื่อวัดความเร็วกล้องของเกมนี้`) +
        (ps && !outside && pagesKey() ? ` ถ้าอยู่หน้าของ PS5 กด ${pagesKey()}` : ''),
      { background: '#1c6b3c', hideAfter: 4000 });
    } else {
      showHud(`คลิกที่นี่ หรือกด ${keyLabel('TOGGLE')} เพื่อใช้คีย์บอร์ดและเมาส์ (${profile.name})`, { clear: seeThrough() });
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
          watchStream();
        });
      }
      createDataChannel(label, ...options) {
        const channel = super.createDataChannel(label, ...options);
        // Here the page tells the console how large a picture to send, by the choice in its own settings. One of ours goes in its place.
        if (label === 'control') {
          const send = channel.send.bind(channel);
          channel.send = (data) => {
            if (typeof data !== 'string' || !data.includes('"userRequestedResolutionUpdate"')) return send(data);
            askPicture = () => { if (channel.readyState === 'open') channel.send(data); };
            const { xbox } = profile.picture;
            return send(xbox === 'auto' ? data : JSON.stringify({ message: 'userRequestedResolutionUpdate', resolutionAlias: xbox }));
          };
        }
        if (label === 'message') {
          channel.addEventListener('message', ({ data }) => heard(data));
          channel.addEventListener('close', () => {
            change(place, open, false);
            // When the stream breaks off this can be the only event: the connection state may never change.
            if (peers.delete(this)) { syncStats(); watchStream(); }
          });
        }
        return channel;
      }
      close() {
        super.close();
        if (peers.delete(this)) { syncStats(); watchStream(); }
      }
    };
  }
  /**
   * The console tells the page which app is in front, as "titleinfo". Opening the guide or going
   * Home takes the focus away from the game, so this switches the keys without a look at the picture.
   */
  let frontAt = -Infinity;
  // What an Xbox Series console calls GTA VI in "titleinfo" (read on 31 Dec 2026).
  const GAME_TITLE = '7952987a';
  let guest = null, adopted = null;       // another game in front, and one the player said is GTA VI after all
  function heard(message) {
    if (typeof message !== 'string' || !message.includes('/titleinfo')) return;
    let title;
    try { title = JSON.parse(JSON.parse(message).content); } catch { return; }
    if (typeof title?.focused !== 'boolean') return;
    const now = performance.now();
    // Resuming from Home can send both at once, with the wrong one last. Nobody comes and goes that fast.
    if (title.focused) frontAt = now;
    else if (now - frontAt < 100) return;
    // The sets of keys are for GTA VI. Another game gets those of the Xbox, which have every button of a controller.
    const id = title.focused && typeof title.titleid === 'string' ? title.titleid.toLowerCase() : '';
    const came = id && id !== GAME_TITLE && id !== adopted ? id : null;
    if (active && came && came !== guest) flash(`เกมอื่น: ชุดปุ่ม Xbox${keyLabel('PLACE') ? `  ถ้านี่คือ GTA VI กด ${keyLabel('PLACE')}` : ''}`);
    guest = came;
    takeFront(title.focused && !guest, now);
  }
  function takeFront(front, now) {
    if (front === !outside) return;
    sight.mapAt = sight.mapFrom = now;
    back = -Infinity;
    change(place, null, !front);
    if (active && !guest) flash(`ชุดปุ่ม: ${setName(layers()[0])}${ps && outside && pagesKey() ? `  เข้าเกมแล้วกด ${pagesKey()} อีกครั้ง` : ''}`);
  }

  /** When the connection breaks off, the site often just leaves the picture black. Say what to do. */
  let streamed = false, lost = false;
  let lostTimer;
  function watchStream() {
    clearTimeout(lostTimer);
    if (peers.size) {
      streamed = true;
      lost = false;
    } else if (streamed) {
      lostTimer = setTimeout(() => {
        // Not when the player went back to the list of consoles.
        if (!document.querySelector('video') && !/\/remoteplay\/./.test(location.pathname)) return;
        lost = true;
        if (wantLock) stopCapture('the stream was lost');                 // F5 is a key of the game until then
        renderHud();
      }, LOST_MS);
    }
    if (!active) renderHud();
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
    // The picture of a PlayStation comes from a program on this computer, so that pair says 0 ms and no loss, truly and
    // of no use: the way to the console is what the bridge measured when it connected.
    const inside = ps && ping !== null;
    if (inside) {
      ping = await toConsole().catch(() => null) ?? null;
      if (run !== statsRun) return;
    }
    statsText = '';
    if (ping !== null || inside) {
      if (ping !== null) statsText = `Ping ${ping} ms${inside ? ' (ตอนเชื่อมต่อ)' : ''}`;
      statsColor = ping === null ? '' : ping <= 30 ? GOOD : ping <= 70 ? '#ffd479' : '#ff9a8a';
      if (video) {
        if (video.framesPerSecond) statsText += `   ${Math.round(video.framesPerSecond)} fps`;
        const previous = run.previous;
        if (previous && video.id === previous.id) {
          const lost = Math.max(0, video.packetsLost - previous.packetsLost);
          const received = video.packetsReceived - previous.packetsReceived;
          if (received + lost > 0 && !inside) statsText += `   แพ็กเก็ตหาย ${((100 * lost) / (received + lost)).toFixed(1)}%`;
          if (showStats === 2) statsText += details(video, previous, codec, run);
        }
      }
    }
    statsText = statsText.trim();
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
  /** What the app makes of the game: a state, how sure that is, and what it rests on. */
  function gameState() {
    const now = performance.now(), read = wordsAt(now);
    const settled = { foot: 'ON_FOOT', drive: 'IN_VEHICLE', fly: 'FLYING' }[place];
    const tell = () => {
      if (!active || outside || measuring || calibration) return ['UNKNOWN', 'unknown', 'inactive'];
      if (open) return [open === 'phone' ? 'PHONE' : 'MENU', pinned ? 'manual' : 'high', pinned ? 'manual' : open === 'map' ? 'map' : 'prompts'];
      if (SCENES[read?.cue]) return [SCENES[read.cue], 'high', read.cue];
      if (ring.on) return ['BREAK_IN', 'high', 'ring'];
      if (aiming()) return ['AIMING', 'input', 'aim'];
      if (read?.cue === 'interaction' && place === 'foot') return ['INTERACTION', 'high', 'interaction'];
      if (read?.cue === 'hotwire' && place !== 'foot') return ['HOTWIRE', 'medium', 'hotwire'];
      if (byHand) return [settled, 'manual', 'manual'];
      if (left && now - used.door < 4000) return ['EXITING_VEHICLE', 'pending', 'door'];
      if (place === 'foot' && used.door !== used.out && now - used.door < 5000) return ['ENTERING_VEHICLE', 'pending', 'door'];
      if (now - sight.lookedAt > FRESH_MS) return ['UNKNOWN', 'unknown', 'stale'];
      return sure ? [settled, 'high', why] : ['UNKNOWN', 'unknown', left ? 'door' : why];
    };
    const [state, confidence, reason] = tell();
    return { state, confidence, reason, layer: place, wHeld: !!observer && down.has('KeyW'), rumbleCount: rumbles, text: read, region: region && now - region.at < 45000 ? region.name : null };
  }
  function stateDetails() {
    const { state, confidence, reason, text, region: where } = gameState();
    const levels = { high: 'มั่นใจสูง', medium: 'มั่นใจปานกลาง', manual: 'เลือกเอง', input: 'จากปุ่ม', unknown: 'ยังไม่ทราบ', pending: 'รอยืนยัน' };
    const reasons = {
      initial: 'ข้อมูลยังไม่พอ', stale: 'ไม่มีภาพใหม่', inactive: 'หยุดตรวจชั่วคราว', manual: 'คงไว้จนกด F หรือ Z', door: 'สั่งขึ้นหรือลงรถ', exit: 'สั่งลงรถและแผนที่หาย',
      card: 'ป้ายชื่อรถ', scale: 'มาตรวัดความสูง', aircraft: 'ชื่ออากาศยานตรงกันสองครั้ง', clock: 'มีเวลาแต่ไม่มีป้ายรถ', bars: 'กล้องภาพยนตร์',
      lostMap: 'แผนที่หายต่อเนื่อง', noMap: 'ไม่เห็นแผนที่', noCard: 'ถามเกมแล้วไม่มีป้ายรถ', prompts: 'ป้าย BACK หรือ EXIT', map: 'หน้าแผนที่', menu: 'ข้อความเมนู',
      ring: 'วงแหวนกลางจอ', aim: 'กดเล็ง', scan: 'ข้อมูลรถ', locked: 'รถล็อกอยู่', wasted: 'เสียชีวิต', busted: 'ถูกจับ', interaction: 'มีคำสั่งให้โต้ตอบ', hotwire: 'คำแนะนำต่อสายไฟ',
    };
    const more = [
      profile.mouse.hudOCR && assets.ocrLayout && (text ? `OCR ${text.ms} ms` : 'OCR …'), text?.action ?? text?.vehicle, where && `Xbox · ${where}`, observer,
    ].filter(Boolean);
    return `\n${state} · ${levels[confidence]} · ${reasons[reason]} · คำสั่งสั่น ${rumbles}${more.length ? `\n${more.join('   ')}` : ''}`;
  }
  function renderStats() {
    if (isTester || !document.body) return;
    if (!statsBox) {
      statsBox = document.createElement('div');
      statsBox.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:4px 10px;border-radius:6px;' +
        'background:rgba(0,0,0,.65);font:14px/1.4 system-ui,"Leelawadee UI",Thonburi,sans-serif;' +
        'font-variant-numeric:tabular-nums;white-space:pre;pointer-events:none';
    }
    const mode = !active ? '' : ring.on ? (pulls() ? 'ลากเมาส์ลงค้างไว้' : 'หมุนเมาส์หามุม') : setName(outside ? 'xbox' : open ?? place);
    const text = [mode, statsText].filter(Boolean).join('   ') + (active && showStats === 2 ? stateDetails() : '');
    if (statsBox.textContent !== text) statsBox.textContent = text;
    statsBox.style.color = statsText ? statsColor : '#ffffff';
    // The top edge in the middle: money, stars and notices of the game are on the right. While playing it goes away again, unless the connection is poor.
    // The page of a menu can have a button there, and shows what it is.
    if (mode !== told) {
      const page = active && open && told !== null;
      clearTimeout(tellTimer);
      if (!page) told = mode;
      tellTimer = !page && mode && setTimeout(() => { tellTimer = 0; renderStats(); }, 3000);
    }
    const poor = statsText && statsColor !== GOOD;
    statsBox.hidden = !statsBox.textContent || (showStats === 1 ? active && !tellTimer && !poor : !showStats);
    const parent = document.fullscreenElement || document.body;
    if (statsBox.parentNode !== parent) parent.appendChild(statsBox);
  }

  forget();
  applyProfile(initialProfile);
  onProfile((next) => {
    applyProfile(next);
    for (const peer of peers) tuneReceivers(peer);
    reportCapture(active);
    renderHud();
  });

  document.addEventListener('fullscreenchange', () => { if (active) keepEscape(); renderHud(); renderStats(); });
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
    startCapture,
    setPadLayer(layer) {
      shown = layer;
      if (PLACES.includes(layer)) place = layer;
      releaseAll();
      showLayer();
    },
    hasPendingPadInput: () => pending() || steering.moving,
    activeCommands: () => [...held.values(), ...taps, ...macros].map(({ command }) => command?.id),
  });

  // For the code that watches the picture, which runs outside the page.
  return {
    /** How long to wait between looks at the picture, ms; null when nobody needs to know. */
    watching() {
      if (!active || measuring || calibration) return null;
      if (outside) return ps ? 90 : null;
      const now = performance.now();
      const changing = now - used.key < 3000 || now - used.door < 9000 || now - asked < 1500 || (!sure && !byHand) || now - ring.last < 300;
      return changing || open || wheel || macros.length || aiming() ? 0 : 90;
    },
    saw,
    /** Whether the weapon wheel is, or should be, open. */
    choosing: () => !!wheel || holding(({ opens }) => opens === 'weapons') || macros[0]?.steps.some(([, , scene]) => scene === 'weapons'),
    pressing: () => [...pressed],
    /** What else to look for: the ring of a lock, and words. */
    looksFor: () => ({ ring: looksForRing(), words: active && !outside && !open && !measuring && !calibration && !!assets.ocrLayout && profile.mouse.hudOCR }),
    gameState,
    stopShadow: () => { observer = null; },
    presence: (name) => { region = active && name ? { name, at: performance.now() } : null; renderStats(); },
    measuring: () => !!measuring,
    /** Hold the right stick and buttons; without arguments, the mouse path is in control. */
    hold: (x, y = 0, buttons = []) => { if (measuring) measuring = x === undefined ? {} : { x, y, buttons }; },
    /** Move the mouse path, as mouse counts. */
    move: (dx, dy) => {
      const m = profile.mouse;
      if (measuring) turning.move(dx * mouse.degreesPerCount, dy * mouse.degreesPerCount * m.vertical * (m.invertY ? -1 : 1), performance.now());
    },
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

  return { hold, after, average, turnTime, gameFrames, makeMap, track, speedOf };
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
  const { hold, after, average, turnTime, gameFrames, makeMap, track, speedOf } = cameraEye(pad, video);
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

  // 4. A full turn while aiming.
  say(4);
  await hold([0, 0, ['LT']], 900);
  let turn = null;
  await hold([1, 0, ['LT']], 12000, everyHalfSecond((f) => { turn = turnTime(after(f, 600), base); return turn; }));
  await hold([0], 300);
  const adsTurn = turn ? 360000 / turn : null;

  return { deadzone, curve, maxTurn, adsTurn, fps, error, points };
}

// The page of ours that shows a PlayStation; see src/playstation/page.js.
const isPS = location.protocol === 'file:' && /\/playstation\/index\.html$/.test(location.pathname);
const isSettings = location.protocol === 'file:' && !isPS;
const isXbox = location.protocol === 'https:' && /(^|\.)xbox\.com$/.test(location.hostname);
const isPlay = isXbox || isPS;

let pad;                          // controls returned by installVirtualPad()
let updatePrompts = () => {};
let assets;
if (isSettings || isPlay) {
  assets = ipcRenderer.sendSync('overlay:get');
  pad = contextBridge.executeInMainWorld({
    func: installVirtualPad,
    args: [
      ipcRenderer.sendSync('profile:get'),
      (callback) => { ipcRenderer.on('profile:changed', (_e, profile) => callback(profile)); },
      isSettings,
      (result) => { ipcRenderer.send('calibration:save', result); },
      (on) => { ipcRenderer.send('input:captured', on === 'again' ? on : !!on); },
      (callback) => { ipcRenderer.on('escape:pressed', () => callback()); },
      assets,
      () => { calibrate(); },
      (mode, labels) => updatePrompts(mode, labels),
      (names) => updatePrompts.press?.(names),
      (name) => updatePrompts.key?.(name) ?? name,
      () => ipcRenderer.invoke('ps:ping'),
    ],
  });
}

const playingVideo = () => [...document.querySelectorAll('video')].find((v) => v.videoWidth && !v.paused);

// screen.js and prompts.js are preload scripts of the play window only, and run before this one.
if (isPlay && globalThis.watchScreen) {
  const reader = assets.ocrLayout && { layout: assets.ocrLayout, read: (pixels) => ipcRenderer.invoke('game:ocr', pixels) };
  const shadow = assets.shadow && (async (...sample) => {
    const goOn = await ipcRenderer.invoke('game:shadow', ...sample).catch(() => false);
    if (goOn === false) pad.stopShadow();
    return goOn;
  });
  updatePrompts = globalThis.watchScreen(pad, playingVideo, ipcRenderer.sendSync('keys:get'), reader, shadow, isPS);
  if (assets.presence) ipcRenderer.on('game:presence', (_e, name) => pad.presence(name));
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

// What the PlayStation page needs from the main process, which checks the sender again.
if (isPS) {
  contextBridge.exposeInMainWorld('playstation', {
    consoles: () => ipcRenderer.invoke('ps:consoles'),
    signIn: (fresh) => ipcRenderer.invoke('ps:signin', fresh === true),
    start: (name, fresh) => ipcRenderer.invoke('ps:start', name, fresh === true),
    pin: (digits) => ipcRenderer.invoke('ps:pin', digits),
    setModel: (name, model) => ipcRenderer.invoke('ps:model', name, model),
    offer: (sdp) => ipcRenderer.invoke('ps:offer', sdp),
    input: (axes, buttons) => { ipcRenderer.send('ps:input', axes, buttons); },
    onStatus: (callback) => { ipcRenderer.on('ps:status', (_e, text, over) => callback(text, over)); },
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
    showLog: () => ipcRenderer.invoke('log:show'),
    sendFeedback: (kind, text) => ipcRenderer.invoke('feedback:send', kind, text),
    installBridge: () => ipcRenderer.invoke('ps:install'),
    onInstalling: (callback) => { ipcRenderer.on('ps:installing', (_e, percent) => callback(percent)); },
    onChange: (callback) => { ipcRenderer.on('config:changed', (_e, config) => callback(config)); },
  });
}
