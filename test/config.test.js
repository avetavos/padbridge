'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { COMMANDS, LAYERS, changes, commandsOf, sanitize, PICTURES, PICTURE_PRESETS } = require('../src/config');

/** What the app makes of a saved GTA VI profile. */
const read = (profile) => sanitize({ profiles: { gta6: { rev: 4, ...profile } } }).profiles.gta6;

test('Enter confirms on foot and in a vehicle too, also for a profile saved before it did', () => {
  const fresh = sanitize().profiles.gta6;
  for (const layer of ['foot', 'drive', 'fly']) assert.deepEqual(fresh.keys[layer].CONFIRM, ['Enter'], layer);
  const old = read({ keys: { foot: { CONFIRM: [], JUMP: ['KeyN'] }, drive: { CONFIRM: [] } } });       // revision 4, as it was saved
  assert.deepEqual([old.keys.foot.CONFIRM, old.keys.drive.CONFIRM, old.keys.foot.JUMP], [['Enter'], ['Enter'], ['KeyN']]);
  assert.deepEqual(read({ keys: { foot: { CONFIRM: [], JUMP: ['Enter'] } } }).keys.foot.CONFIRM, [], 'not when the player gave Enter to something else');
  const emptied = sanitize({ profiles: { gta6: { ...old, keys: { ...old.keys, foot: { ...old.keys.foot, CONFIRM: [] } } } } }).profiles.gta6;
  assert.deepEqual(emptied.keys.foot.CONFIRM, [], 'taken away after that, it stays away');
});

test('every command has a key or is done by another one, and no key is used twice in a situation', () => {
  const p = sanitize().profiles.gta6;
  for (const layer of LAYERS) {
    // Escape opens the menu of the game.
    for (const [id, codes] of Object.entries(p.keys[layer])) assert.ok(codes.length || (['foot', 'drive', 'fly'].includes(layer) && id === 'PAUSE'), `${layer} ${id}`);
    const codes = [...Object.values(p.keys[layer]), ...Object.values(p.app)].flat();
    assert.deepEqual(codes.filter((c, i) => codes.indexOf(c) !== i), []);
    const ids = commandsOf(layer).map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length);
  }
});
test('any button the game can show on a page has a key there', () => {
  // On the map INVITE LUCIA is Y.
  for (const layer of ['menu', 'map', 'xbox']) {
    const held = commandsOf(layer).flatMap(({ hold = [], tap = [] }) => [...hold, ...tap]);
    const missing = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'UP', 'DOWN', 'LEFT', 'RIGHT'].filter((button) => !held.includes(button));
    assert.deepEqual(missing, [], layer);
  }
  // B on the map is not on the mouse: a stray click must not close it.
  const leaves = commandsOf('map').filter(({ hold = [] }) => hold.includes('B') || hold.includes('MENU')).flatMap(({ keys }) => keys);
  assert.deepEqual(leaves.filter((code) => /^(Mouse|Wheel)/.test(code)), []);
});
test('every command does something PadBridge knows', () => {
  const { BUTTONS } = require('../src/config');
  const buttons = BUTTONS.map(({ id }) => id);
  const pressed = ({ hold = [], tap = [], steps = [] }) => [...hold, ...tap, ...steps.flatMap(([on]) => on)];
  for (const layer of LAYERS) {
    for (const command of commandsOf(layer)) {
      const all = [command, command.aim ?? {}, command.undo ?? {}].flatMap(pressed);
      assert.ok(all.every((id) => buttons.includes(id)), command.id);
      assert.ok(all.length || ['slot', 'turn', 'stick', 'yoke', 'half'].some((what) => what in command), command.id);
      if (command.opens) assert.ok(command.opens in COMMANDS, command.id);
    }
  }
  assert.deepEqual(buttons.filter((id) => !commandsOf('xbox').some((command) => pressed(command).includes(id))), [], 'outside the game, everything a controller has');
});
test('the preset survives sanitizing unchanged', () => {
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(sanitize()))), sanitize());
});
test('only what the player changed is saved, so that better defaults of a later version reach everybody', () => {
  const plain = changes(sanitize()).profiles.gta6;
  assert.deepEqual([...Object.values(plain.keys), plain.app, plain.mouse].flatMap(Object.keys), []);
  const mine = sanitize(), { gta6 } = mine.profiles;
  gta6.mouse.dpi = 1600;
  gta6.app.STATS = ['F11'];
  gta6.keys.foot.JUMP = [...gta6.keys.foot.RELOAD];                 // takes the key of another command
  gta6.keys.foot.RELOAD = [];
  const saved = JSON.parse(JSON.stringify(changes(sanitize(mine)))), { keys, app, mouse } = saved.profiles.gta6;
  assert.deepEqual({ keys: keys.foot, app, mouse }, { keys: { JUMP: ['KeyR'], RELOAD: [] }, app: { STATS: ['F11'] }, mouse: { dpi: 1600 } });
  assert.deepEqual(sanitize(saved), sanitize(mine), 'and it is read back as it was');
});
test('garbage falls back to defaults', () => {
  for (const bad of [null, 5, 'x', [], { profiles: 3 }, { profiles: { gta6: { rev: 4, keys: 1, mouse: 'no', app: [] } }, active: 'toString' }]) {
    assert.deepEqual(sanitize(bad), sanitize());
  }
});
test('duplicates, reserved and invalid codes are dropped', () => {
  const { foot } = read({ keys: { foot: { JUMP: ['Numpad0', 'Escape', '<b>', 7, 'F8'], RELOAD: ['Numpad0', 'KeyO'] } } }).keys;
  assert.deepEqual(foot.JUMP, ['Numpad0']);
  assert.deepEqual(foot.RELOAD, ['KeyO']);
});
test('a command can be left without a key, but the toggle cannot', () => {
  const p = read({ keys: { drive: { HORN: [] } }, app: { TOGGLE: [] } });
  assert.deepEqual(p.keys.drive.HORN, []);
  assert.deepEqual(p.app.TOGGLE, ['F8']);
});
test('mouse values are clamped', () => {
  const { mouse } = read({ mouse: { cm360: 999, smoothing: -1, dpi: NaN } });
  assert.deepEqual([mouse.cm360, mouse.smoothing, mouse.dpi], [100, 0, 800]);
});
test('the mouse can be set twice as fast as the 8 cm for a turn that it stopped at, and no faster', () => {
  assert.equal(read({ mouse: { cm360: 4 } }).mouse.cm360, 4);
  assert.equal(read({ mouse: { cm360: 1 } }).mouse.cm360, 4);
});
test('automatic Break In detection is on until the player turns it off, and stays off in a saved profile', () => {
  for (const autoBreakIn of [undefined, 'false', 0, null, {}]) {
    assert.equal(read({ mouse: { autoBreakIn } }).mouse.autoBreakIn, true);
  }
  const profile = read({ mouse: { autoBreakIn: false } });
  assert.equal(read(JSON.parse(JSON.stringify(profile))).mouse.autoBreakIn, false);
});
test('the size of the picture is one of those the page of Xbox knows, and the page decides until the player does', () => {
  assert.equal(read({}).picture.xbox, 'auto');
  for (const { id } of PICTURES.xbox) assert.equal(read({ picture: { xbox: id } }).picture.xbox, id);
  for (const picture of [undefined, null, 'x', { xbox: '4320' }, { xbox: 1080 }, { xbox: 'toString' }]) assert.equal(read({ picture }).picture.xbox, 'auto');
  const saved = JSON.parse(JSON.stringify(changes({ ...sanitize(), profiles: { gta6: read({ picture: { xbox: '720HQ' } }) } })));
  assert.equal(sanitize(saved).profiles.gta6.picture.xbox, '720HQ');
  // A PlayStation has no page that decides: 1080p, as Sony's own app asks for.
  assert.equal(read({}).picture.ps, '1080');
  for (const { id } of PICTURES.ps) assert.deepEqual(read({ picture: { ps: id } }).picture, { xbox: 'auto', ps: id });
  for (const ps of [undefined, 'auto', '1440', 720]) assert.equal(read({ picture: { ps } }).picture.ps, '1080');
  // The page has a place for the sizes of every console: without one it would not open at all.
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/settings/index.html'), 'utf8');
  for (const console of Object.keys(PICTURES)) assert.match(page, new RegExp(`<fieldset data-console="${console}">`));
  // What each one gives is told beside it, and each of the two ready choices sets every console to a size of its own.
  for (const { id, name, gives, data } of Object.values(PICTURES).flat()) assert.ok(name && gives.length > 20 && (id === 'auto' || /GB .*Mbit\/s/.test(data)), id);
  assert.deepEqual(Object.keys(PICTURE_PRESETS), ['smooth', 'sharp']);
  for (const { name, gives, ...sizes } of Object.values(PICTURE_PRESETS)) {
    assert.ok(name && gives);
    assert.deepEqual(Object.keys(sizes), Object.keys(PICTURES));
    for (const [console, size] of Object.entries(sizes)) assert.ok(PICTURES[console].some(({ id }) => id === size), `${console} ${size}`);
  }
});
test('new shortcuts never steal a key the user already bound', () => {
  const p = read({ keys: { map: { MARKER: ['F3'] } } });
  assert.deepEqual(p.keys.map.MARKER, ['F3']);
  assert.deepEqual(p.app.POINTER, []);
});
test('from an older version the keys start over, and what is known about the mouse stays', () => {
  const mouse = { dpi: 1600, cm360: 30, vertical: 1.2, adsScale: 1.35, smoothing: 0.4, lowLatency: true, maxTurn: 240, curve: 1.5, calibrated: true };
  const badly = { adsTurn: 90, verticalTurn: 3 };                 // what older versions got wrong
  const config = sanitize({ active: 'cod', profiles: { cod: { foot: { A: ['KeyN'] } }, gta6: { rev: 3, foot: { A: ['KeyU'] }, app: { POINTER: ['KeyN'] }, mouse: { ...mouse, ...badly } } } });
  assert.deepEqual(Object.keys(config.profiles), ['gta6']);
  const { keys, app, mouse: kept } = config.profiles.gta6;
  const preset = sanitize().profiles.gta6;
  assert.deepEqual([keys, app], [preset.keys, preset.app]);
  assert.deepEqual(kept, { ...preset.mouse, ...mouse });
  // Before revision 2 the numbers were tuned by eye against another engine.
  const { mouse: old } = read({ rev: 1, mouse: { ...mouse, calibrated: false } });
  assert.deepEqual([old.dpi, old.vertical, old.smoothing, old.maxTurn, old.curve], [1600, 1, 0, 218, 3]);
});
test('custom keys and mouse options survive export and import', () => {
  const p = read({ app: { POINTER: ['KeyO'] }, keys: { foot: { JUMP: ['KeyU'] } }, mouse: { lowLatency: true, uncoalesced: true } });
  assert.deepEqual(p.app.POINTER, ['KeyO']);
  assert.deepEqual(p.keys.foot.JUMP, ['KeyU']);
  assert.equal(p.mouse.lowLatency, true);
  assert.equal(p.mouse.uncoalesced, true);
  assert.deepEqual(read(p), p);
  assert.equal(read({ mouse: { uncoalesced: 'true' } }).mouse.uncoalesced, false);
});

test('what GTA V has too is on the key it has there', () => {
  // The keys of GTA V on a PC: github.com/citizenfx/fivem-docs, content/docs/game-references/controls.md
  const V = {
    foot: {
      FORWARD: 'KeyW', BACK: 'KeyS', LEFT: 'KeyA', RIGHT: 'KeyD', SPRINT: 'ShiftLeft', JUMP: 'Space', CROUCH: 'ControlLeft', COVER: 'KeyQ',
      VEHICLE: 'KeyF', INTERACT: 'KeyE', AIM: 'Mouse2', FIRE: 'Mouse0', RELOAD: 'KeyR', THROW: 'KeyG', WEAPONS: 'Tab', NEXT: 'WheelDown', PREV: 'WheelUp',
      SLOT2: 'Digit1', SLOT5: 'Digit2', SLOT0: 'Digit6', FOCUS: 'CapsLock', LOOK_BACK: 'KeyC', CAMERA: 'KeyV', HUD: 'KeyZ', PARTNER: 'AltLeft', SWITCH: 'F5',
    },
    drive: {
      GAS: 'KeyW', BRAKE: 'KeyS', LEFT: 'KeyA', RIGHT: 'KeyD', LEAN_FORWARD: 'ShiftLeft', LEAN_BACK: 'ControlLeft', HANDBRAKE: 'Space', VEHICLE: 'KeyF', HORN: 'KeyE',
      LIGHTS: 'KeyH', CINEMATIC: 'KeyR', FIRE: 'Mouse0', DRAW: 'Mouse2', DUCK: 'KeyX', RADIO: 'KeyQ', RADIO_NEXT: 'WheelDown', RADIO_PREV: 'WheelUp', LOOK_BACK: 'KeyC', CAMERA: 'KeyV',
    },
    fly: { GAS: 'KeyW', BRAKE: 'KeyS', LEFT: 'KeyA', RIGHT: 'KeyD', MOUSE_FLY: 'Mouse0', GEAR: 'KeyG', VEHICLE: 'KeyF' },
    menu: {
      SELECT: 'Enter', BACK: 'Backspace', OPTION: 'Space',
      PREV_TAB: 'KeyQ', NEXT_TAB: 'KeyE', RT: 'PageUp', LT: 'PageDown', PAUSE: 'KeyP',
    },
    phone: { UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight', SELECT: 'Enter', BACK: 'Backspace', OPTION: 'Space' },
  };
  const { keys } = sanitize().profiles.gta6;
  for (const [layer, wanted] of Object.entries(V)) assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((id) => [id, keys[layer][id]?.[0]])), wanted, layer);
});

test('the phone is on T everywhere in play, and the middle button of the mouse is free', () => {
  const { keys } = sanitize().profiles.gta6;
  for (const layer of ['foot', 'drive', 'fly']) {
    assert.deepEqual(keys[layer].PHONE, ['KeyT'], layer);
    assert.deepEqual(keys[layer].STICK, ['KeyJ'], layer);
    assert.ok(!Object.values(keys[layer]).flat().includes('Mouse1'), layer);
  }
});

test('one key for a command: in play that is all, in lists the mouse points and clicks as well', () => {
  const lists = ['menu', 'map', 'xbox', 'phone', 'radio'];
  const { keys, app } = sanitize().profiles.gta6;
  for (const [id, codes] of Object.entries(app)) assert.equal(codes.length, 1, `${id}: ${codes}`);
  for (const [layer, commands] of Object.entries(keys)) {
    for (const [id, codes] of Object.entries(commands)) {
      const mouse = codes.filter((code) => /^(Mouse|Wheel)/.test(code));
      assert.ok(codes.length - mouse.length <= 1 && codes.length <= (lists.includes(layer) ? 2 : 1), `${layer} ${id}: ${codes}`);
    }
  }
});

test('in play the left hand stays at W A S D and the right one on the mouse', () => {
  const near = /^(Key[QWERTASDFGZXCVBY]|Digit[1-6]|Tab|CapsLock|ShiftLeft|ControlLeft|AltLeft|Space|Mouse\d|Wheel\w+)$/;
  // What nobody does in a hurry, and what a hand has to leave W A S D for in GTA V too.
  const calm = ['STICK', 'SWITCH', 'MAP', 'GUIDE', 'CANCEL', 'CONFIRM', 'HALF_LT', 'HALF_RT', 'RADIO', 'DPAD_RIGHT', 'SIGNAL_LEFT', 'SIGNAL_RIGHT', 'LIGHTS', 'AUTO_DRIVE',
    'SLOT1', 'SLOT3', 'PITCH_DOWN', 'PITCH_UP', 'ROLL_LEFT', 'ROLL_RIGHT'];
  const { keys } = sanitize().profiles.gta6;
  for (const layer of ['foot', 'drive', 'fly']) {
    for (const [id, codes] of Object.entries(keys[layer])) if (!calm.includes(id)) for (const code of codes) assert.match(code, near, `${layer} ${id}`);
  }
});
