'use strict';
/*
 * Just enough of GTA VI to play against. It reads the pad 30 times a second, and what it shows reaches
 * the player 190 ms later, as over a real connection. Times were measured in the real game.
 */
const DELAY = 190;
const NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

/** `vehicle`: what F gets into. `destination`: one is set, so the small map stays on screen on foot. */
function startGame(world, { place = 'foot', vehicle = 'car', destination = false, scene = false, idle = false, filled = 0b10001111 } = {}) {
  const game = {
    place, vehicle, destination,
    screen: null,              // what is open: 'pause', 'map', 'page', 'phone' or 'shop'
    weapon: 2, wheel: false,
    done: [],                  // what the player got done, in order
    blank: false,
    scene: scene || idle,      // the cinematic camera, or a story scene
    idle,                      // it came by itself while nobody was playing, and goes at the first button
    near: false,               // close to the destination, where the cinematic camera shows the small map too
    route: false,              // on the way there: the map shows how far it is
    compass: false,            // with the compass on it does not: there is the line, and 'pink' once only the dot is left
    touch: false,              // a PlayStation: the pad to touch opens the map, with no menu behind it
  };
  const later = [];
  const at = (ms, fn) => later.push([world.now + ms, fn]);
  const hud = { map: place !== 'foot' || destination, clock: -Infinity, card: -Infinity };
  let open = null;             // what the picture shows as open
  let before = new Set(), since = {}, moving = null, hidden = -Infinity;
  const pictures = [];

  function go(screen, ms) {
    game.screen = screen;
    open = null;                                // one page goes before the next one comes
    if (screen !== null) at(ms, () => { if (game.screen === screen) open = screen; });
  }
  game.go = go;
  /** A tap on Down brings up the small map with the time, and in a vehicle its card. Another one hides them. */
  game.ask = () => {
    if (world.now < hud.clock) { hud.clock = hud.card = -Infinity; return; }
    hud.clock = world.now + 8200;
    if (game.place !== 'foot') hud.card = world.now + 8000;
  };
  function arrive(next) {
    game.place = next;
    hud.map = next !== 'foot' || game.destination;
    if (next === 'foot') hud.card = -Infinity; else at(250, game.ask);
    moving = null;
  }
  game.arrive = arrive;
  /** Where a route ends the game can stop the car and take the player out by itself. A card that is up stays. */
  game.park = (ms) => { game.route = false; at(ms, () => { game.place = 'foot'; }); };
  function door() {
    if (moving) return;
    if (game.place === 'foot') {
      if (!game.vehicle) return;
      moving = 'in';
      at(4750, () => { if (moving === 'in') { game.done.push(`in ${game.vehicle}`); arrive(game.vehicle); } });
    } else {
      moving = 'out';
      const ms = game.braking ?? 0;              // stops first
      if (!game.destination) at(ms + 300, () => { if (moving === 'out') { hud.map = false; hud.clock = hud.card = -Infinity; } });
      at(ms + 2000, () => { if (moving === 'out') { game.done.push('out'); arrive('foot'); } });
    }
  }

  function frame() {
    const { axes, buttons } = world.pad();
    const on = new Set(NAMES.filter((_, i) => buttons[i].pressed));
    const pressed = (id) => on.has(id) && !before.has(id);
    const tapped = (id) => !on.has(id) && before.has(id) && world.now - since[id] < 400;
    for (const id of on) if (!before.has(id)) since[id] = world.now;
    // Moving through a list throws away a B that comes in the same moment. See TURN_MS.
    if (['UP', 'DOWN', 'LEFT', 'RIGHT'].some((id) => on.has(id))) game.turnedAt = world.now;
    const leaves = pressed('B') && !(world.now - game.turnedAt < 40);
    if (game.idle && (on.size || axes.some((v) => Math.abs(v) > 0.1))) game.scene = game.idle = false;
    if (game.screen === null) {
      if (on.has('RT') && game.place !== 'foot') game.engine = true;
      // Down and Menu together: the cinematic camera. In there, holding B lets the car drive itself.
      if (pressed('MENU') && on.has('DOWN') && game.place !== 'foot') game.scene = true;
      else if (pressed('MENU')) { game.done.push('pause'); go('pause', 260); }
      if (pressed('VIEW') && game.touch) { game.done.push('map'); game.direct = true; go('map', 630); }
      if (game.scene && game.engine && on.has('B') && !game.turned && world.now - since.B > 1200) {
        game.turned = true;
        game.auto = !game.auto;
        game.done.push(`auto drive ${game.auto ? 'on' : 'off'}`);
      }
      if (!on.has('B')) game.turned = false;
      if (tapped('UP')) { game.done.push('phone'); go('phone', 1200); }
      if (tapped('DOWN')) { game.done.push('ask'); at(200, game.ask); }
      if (pressed('Y') && !on.has('LB')) door();
      // Both sticks: Focus. It hides the small map, and lasts until they are pressed again.
      if (on.has('LS') && on.has('RS') && !(before.has('LS') && before.has('RS'))) game.focus = !game.focus;
      const was = game.wheel;
      game.wheel = on.has('LB') && world.now - since.LB > 150;
      if (game.wheel) {
        if (!was) game.pointed = game.weapon;
        const [x, y] = axes.slice(2);
        if (Math.hypot(x, y) > 0.6) game.pointed = (Math.round(Math.atan2(x, -y) / (Math.PI / 4)) + 8) % 8;
        for (const id of ['X', 'Y']) if (pressed(id)) game.done.push(`wheel ${id}`);
        // The triggers go through the guns of the slot under the pointer.
        for (const [id, way] of [['RT', 'next'], ['LT', 'previous']]) if (pressed(id)) game.done.push(`${way} gun`);
      } else if (was) {
        // The wheel fades for a moment, with the place of the weapon that was in hand still lit.
        game.fading = { slot: game.weapon, until: world.now + 150 };
        game.weapon = game.pointed;
        game.done.push(`weapon ${game.weapon}`);
      }
    } else if (open) {
      const back = { pause: null, map: game.direct ? null : 'pause', list: 'map', page: 'pause', phone: null, shop: null }[game.screen];
      if (game.screen === 'counter') {                              // a shop that is only left by holding B
        if (on.has('B') && world.now - since.B > 800) { game.done.push('left'); go(null); }
      } else if (leaves) { game.done.push('back'); go(back, 230); }
      else if (pressed('MENU') && game.screen !== 'phone' && !game.touch) { game.done.push('close'); go(null); }        // not known of a PlayStation
      else if (pressed('A') && game.screen === 'pause') { game.done.push('map'); game.direct = false; go('map', 630); }
      else for (const id of ['A', 'X', 'UP', 'DOWN', 'LEFT', 'RIGHT']) if (pressed(id)) game.done.push(id);
    }
    game.axes = axes;
    game.on = [...on];
    before = on;
  }
  function picture() {
    const { now } = world;
    if (game.blank) return { ui: null, map: false, clock: false, card: false, air: false, bars: false, blank: true };
    // While the way out is down it is drawn smaller, and no longer reads as one.
    const exit = open === 'counter' && { button: 'B', x: 1244, y: 691, ring: true, down: before.has('B') };
    // With the weights up, the way to put them down looks like the way out of a menu.
    const ui = game.studio === 'hidden' ? null : open === 'map' ? 'map' : (open && !exit?.down) || game.weights === 'up' || game.crane ? 'list' : null;
    const behind = (open && open !== 'phone') || game.scene || !!game.focus;
    const map = (!behind || game.near) && (hud.map || now < hud.clock || !!game.parachute);
    if (!map || ui) hidden = now;                // the map fades in, and what is written on it can be read a little later
    return {
      ui, map: map && !ui, clock: map && !ui && now < hud.clock, card: map && !behind && now < hud.card, air: map && !ui && (game.place === 'heli' || !!game.parachute),
      route: map && !ui && !game.compass && !!game.route && now - hidden > 200,
      way: (map && !ui && (game.route ? (game.route === 'pink' ? 'pink' : 'line') : game.shops && 'pink')) || undefined,
      bars: game.scene, blank: false, zoom: !!game.scope, water: !!game.water, pull: !!game.hotwire && !game.pulled, breakIn: !!(game.hotwire || game.lock), studio: game.studio === 'shown', lift: !!game.weights, stick: !!game.crane, scroll: !!game.scrolls, hits: exit ? [exit] : game.lock ? [{ button: 'R', x: 642, y: 362 }] : game.scene && game.engine && !game.auto ? [{ button: 'B' }] : [], ...(!game.wheel && now < game.fading?.until ? { slot: game.fading.slot, filled } : {}), ...(game.wheel && !behind ? (now - since.LB > (game.slotsAt ?? 0) ? { slot: game.pointed, filled } : { slot: null, filled: 0 }) : game.glare != null && before.has('LB') ? { slot: game.glare, filled } : {}),
    };
  }

  let nextFrame = world.now, nextLook = world.now, looked = -Infinity;
  /** What the game does up to now. */
  game.run = () => {
    while (later.length && Math.min(...later.map(([when]) => when)) <= world.now) {
      later.sort((a, b) => a[0] - b[0]);
      later.shift()[1]();
    }
    if (world.now < nextFrame) return;
    frame();
    pictures.push([world.now, picture()]);
    nextFrame += 1000 / 30;
  };
  game.picture = picture;
  /** Let time pass: the game and the picture go on, and `each` runs every 4 ms. */
  game.wait = (ms, each = () => {}) => {
    for (let t = 0; t < ms; t += 4) {
      world.advance(4);
      const { now } = world;
      game.run();
      if (now >= nextLook) {
        nextLook += 1000 / 60;
        while (pictures.length > 1 && pictures[1][0] <= now - DELAY) pictures.shift();
        const pause = world.api.watching();
        if (pictures.length && pictures[0][0] <= now - DELAY && pause !== null && now - looked >= pause) {
          looked = now;
          const seen = { ...pictures[0][1] };
          if (!world.api.looksFor().ring) delete seen.breakIn;         // it is not looked at then
          world.api.saw(seen);
        }
      }
      each(now);
    }
  };
  game.now = () => world.now;
  game.tap = (code, ms = 80) => { world.down(code); game.wait(ms); world.up(code); };
  /** What W does now: the quickest way to tell which keys count. */
  game.keys = () => {
    world.down('KeyW');
    const on = world.using().join();
    world.up('KeyW');
    game.wait(60);
    return { LY: 'foot', RT: 'vehicle', UP: 'menu' }[on] ?? on;
  };
  /** How long until W does `what`. */
  game.until = (what, limit = 20000) => { const from = world.now; while (game.keys() !== what) if (world.now - from > limit) return Infinity; return world.now - from; };
  return game;
}

module.exports = { startGame };
