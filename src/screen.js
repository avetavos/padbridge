'use strict';

// Works out from the picture what the game is showing. All positions are those in a 1080p picture.
// Runs in a worker where it can, so the functions here must not use anything but each other.

/**
 * How well a drawing fits at (x, y), give or take `reach` pixels: 1 is perfect. In `rows`, # is lit, - is
 * the dark outline and . can be anything. How bright it all is, or in front of what, makes no difference.
 */
function likeness(grey, width, rows, x, y, { from = 0, to = rows[0].length, reach = 1 } = {}) {
  let best = 0;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      let n = 0, lit = 0, sum = 0, squares = 0, bright = 0;
      rows.forEach((row, j) => {
        for (let i = from; i < to; i++) {
          const v = grey[(y + dy + j) * width + x + dx + i];
          if (row[i] === '.' || v === undefined) continue;
          n += 1; sum += v; squares += v * v;
          if (row[i] === '#') { lit += 1; bright += v; }
        }
      });
      const spread = (squares - (sum * sum) / n) * lit * (1 - lit / n);
      if (spread > 0) best = Math.max(best, (bright - (sum * lit) / n) / Math.sqrt(spread));
    }
  }
  return best;
}

/**
 * The game shows its small map in vehicles, with a card naming the vehicle when you get in.
 * Looks for both in the bottom-left corner: `grey` is 640 x 480 brightness values, at the
 * size they have in a 1080p picture. The map is known by its frame, a thin bright line around
 * a box. `known` is where the frame was before; the game's settings can move and resize it.
 */
function findHud(grey, known) {
  const W = 640, H = 480, BESIDE = 5, OVER = 3;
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

  // Icons sit on the frame and can hide most of one side, so three will do. On a bright street two can
  // fade; then the player's arrow has to be there too: white, on a dark disc, always at the same spot.
  const hasArrow = ({ x, y, w, h }) => {
    const i = Math.round(y + (h * 130) / 167) * W + Math.round(x + w / 2), r = Math.round((h * 7) / 167);
    return grey[i] > 160 && [i - r, i + r, i - r * W, i + r * W].every((at) => grey[at] < 90);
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
  if (!map) return { map: false, clock: false, card: false, panel: false, air: false, route: false };

  // The rest is read at places given from the map's top-left corner, at its default size.
  const unit = map.h / 167;
  const bins = new Uint32Array(256);
  /**
   * Bright lettering in an area: how much of it that is, what is behind it, where its middle is, 0 to 1,
   * and `rows`, how many lit pixels there are in each row.
   */
  const lettering = (x, y, w, h) => {
    const left = Math.max(0, Math.round(map.x + x * unit)), top = Math.max(0, Math.round(map.y + y * unit));
    const right = Math.min(W, Math.ceil(map.x + (x + w) * unit)), bottom = Math.min(H, Math.ceil(map.y + (y + h) * unit));
    if (right <= left || bottom <= top) return { share: 0, behind: 255, middle: 0, rows: [] };
    bins.fill(0);
    for (let j = top; j < bottom; j++) for (let i = j * W + left, end = j * W + right; i < end; i++) bins[grey[i]]++;
    const n = (right - left) * (bottom - top);
    let behind = 0;
    for (let count = bins[0]; count <= n / 2;) count += bins[++behind];                // the median
    let lit = 0, sum = 0;
    const rows = [];
    for (let j = top; j < bottom; j++) {
      const before = lit;
      for (let i = left; i < right; i++) if (grey[j * W + i] > behind + 60) { lit += 1; sum += i; }
      rows.push(lit - before);
    }
    return { share: lit / n, behind, middle: lit ? (sum / lit - left) / (right - left) : 0, rows };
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
  // "9:08 am" is there when the player asked for the map. The m is always at the same place.
  const M = [
    '.---------.------.',
    '-.##.###..-####..-',
    '-################-',
    '-###.--.###.--.##-',
    '-##.----##.----##-',
    '-##.----##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '-##.--.-##--.--##-',
    '.---....---...---.',
  ];
  const clock = Math.abs(unit - 1) < 0.02
    ? likeness(grey, W, M, map.x + 262, map.y + 18, { reach: 2 }) > 0.6
    : [218, 234, 250, 266].every((x) => lettering(x, 11, 16, 18).share > 0.055);     // all along: an icon can be as bright
  // On the way to a destination the top left corner says how far it is, "444 ft" or "0.14 mi": white, and three
  // letters wide at least. What else lights up there, the icon without a route or a blip, is narrower (1080p).
  const route = [10, 26, 42].every((x) => lettering(x, 11, 16, 18).share > 0.055);
  // The card sits on top of the map: lines of white text, 28 apart, right in the middle of a dark panel,
  // and under them a strip with two icons and nothing else. Dim, the icons hardly count; lit green, as on a
  // boat or in a plane, they are 0.084 of the strip at most. The name of a district and the next turn go
  // between card and map. `panel`: something like it, `card`: the lines are where they belong, with nothing
  // between them.
  let panel = false, card = false;
  for (const up of [0, -48, -73, -121]) {
    const { share, behind, middle, rows } = lettering(2, up - 120, 296, 70);
    if (share < 0.03 || share > 0.22 || behind > 74 || Math.abs(middle - 0.5) > 0.02
      || lettering(20, up - 44, 260, 32).share > 0.12 || smooth(20, up - 44, 260, 32) < 0.7) continue;
    panel = true;
    const part = (from, to) => rows.slice(Math.round(from * unit), Math.round(to * unit));
    const empty = (...at) => part(...at).filter((n) => n > 1).length < 2;
    // Over the first line only the dots of a letter such as Ü, 8 lit pixels in a row (1080p). A line of text has 39 or more.
    const over = part(5, 12).every((n) => n <= 12 * unit);
    const line = (...at) => part(...at).every((n) => n > 0);
    if (line(43, 58) && empty(61, 70) && empty(33, 40) && over && (line(15, 30) || empty(15, 30))) card = true;
  }
  // In the air a scale of short level lines runs down the middle of the map, 16 apart. It moves as the
  // nose goes up and down, and the player's arrow hides part of it.
  const middle = Math.round(map.x + map.w / 2), gap = 15.9 * unit;
  const tick = (y) => {
    let on = 0;
    for (let x = middle - 6; x <= middle + 6; x++) {
      const v = Math.max(grey[y * W + x], grey[(y + 1) * W + x]);
      if (v - grey[(y - 4) * W + x] > 20 && v - grey[(y + 5) * W + x] > 20) on += 1;
    }
    return on >= 10;
  };
  let air = false;
  for (let start = 8; start < 8 + gap && !air; start++) {
    let on = 0, n = 0;
    for (let y = start; y < 160 * unit; y += gap) {
      if (Math.abs(y - 130 * unit) < 18 * unit || map.y + y + 6 >= H) continue;
      n += 1;
      if (tick(Math.round(map.y + y))) on += 1;
    }
    air = on >= n - 1;
  }
  return { map: true, clock, card, panel, air, route, at: map };
}

/**
 * Everything that has to be closed again (pause menu, map, phone, lists) says so in the same spot:
 * "BACK", "EXIT", "CLOSE MENU" (a list over the map) or "NO" (to a question) and a round B. A shop that does not
 * let the player out yet, in a mission, ends with "SELECT" and a round A instead. A PlayStation draws its circle
 * where an Xbox has the B, a little further right. `grey` is 50 x 16 values, half size, from x 1782, y 1022.
 */
function findExit(grey) {
  // Rows 1-14, columns 3-49.
  const EXIT = [
    '....................................-######....',
    '.......--------.-----------.........#########-.',
    '.......#####.#.-##-##-#####-......-###########-',
    '......-#####-##-##-##-#####-.....-####.#######.',
    '......-##---.####.-##--.#.-.......####-..-#####',
    '......-####..-###-.##-..##........####-##-#####',
    '......-####..-###..##-..##.......#####----#####',
    '......-##---.-###-.##-..##........####-##..####',
    '......-##-...####.-##-..##........####-..-#####',
    '......-####.-##-##-##-..##.......-####.#######.',
    '......-#####.#.-##-##-..##.........###########.',
    '.......--------.------.---..........#########-.',
    '.....................................######.-..',
  ];
  const BACK = [
    '..--..----..-------------..',
    '-####-.-##-.-.###--##.-##-.',
    '-#####-.-##-.-#####-##.##.-',
    '-##-##--.##-..##-##-##.##..',
    '-##.##--###-.##-..-####.-..',
    '-####.--####-.##-..-#####-.',
    '-##-##--#.##-.##----##.##-.',
    '-##-##..####-.##-##-##.##..',
    '-##.##-#####..##.##-##..#.-',
    '-#####-##--##-####.-##.-##-',
    '..--------.----------.-----',
  ];
  const MENU = [
    '-...-----------.----------.',
    '#-...#-.####-#..-#.-##-.#.-',
    '#.--##-.####-##--#.-##-.#.-',
    '##.###-.#.---##.-#.-##-.#.-',
    '######-.###.-###.#.-##-.#.-',
    '#.#.##-.###.-#####.-##-.#.-',
    '#..-##-.#.---##.##.-##-.#.-',
    '#.--##-.#.---##-##.-##-.#.-',
    '#..-##-.#...-##-.#.-##..#.-',
    '#..-##-.####-##--..-.####-.',
    '.-.--.--...--..-.--.--..-..',
  ];
  // shortcut: a longer word that ends in NO reads as one too; look left of it if the game ever has one.
  const NO = [
    '.............-...--..---...',
    '............-##.-##--###.-.',
    '............-##--##-.###..-',
    '............-##.-##-##-.#.-',
    '............-###.##-##-.##-',
    '............-######-##-.##-',
    '............-##.###-##-.##-',
    '............-##-###-##-.##-',
    '............-##--##-.#..#.-',
    '............-##-..#-.####-.',
    '.............-.-.-...-..-..',
  ];
  // The end of it: the S and the first E are outside.
  const SELECT = [
    '-----..-----..---..------..',
    '###-##-.-####.-.###.-#####-',
    '##.-##-.-####.-##.##-.####-',
    '#.--##-.-##---.##-.#.-.#.-.',
    '##.-##-.-####..##-..-..#.-.',
    '##.-##-.-####..##-.....#.-.',
    '#.--##-.-##---.##---...#.-.',
    '#.--##---##--..##-.#...#.-.',
    '#..-##..-##...-##.##...#.-.',
    '###-####-####.-.###.-..#.-.',
    '...--....--...-.--.--..-.-.',
  ];
  // The disc without its letter.
  const DISC = EXIT.map((row, y) => (y > 2 && y < 10 ? `${row.slice(0, 37)}.......${row.slice(44)}` : row));
  // The circle of a PlayStation: a thin dark ring on a white disc (1080p recording of a PS5, 1 Jan 2027).
  const CIRCLE = [
    '.....................................#####.....',
    '...................................########....',
    '..................................##.----.##...',
    '.................................##.-....-.##..',
    '.................................##-.####.-.#..',
    '.................................#.-######..##.',
    '.................................#.-######.-##.',
    '.................................#.-######..##.',
    '.................................##-.####.-.#..',
    '.................................##.-....-.##..',
    '..................................##.----.##...',
    '...................................########....',
    '....................................######.....',
  ];
  const like = (rows, y, part) => likeness(grey, 50, rows, 3, y, part);
  if (like(SELECT, 2) > 0.72 && like(DISC, 1, { from: 33 }) > 0.6) return true;
  // shortcut: SELECT alone with the cross of a PlayStation is not read, no picture of that yet; add its disc here when there is one.
  return Math.max(like(EXIT, 1, { to: 30 }), like(BACK, 2), like(MENU, 2), like(NO, 2)) > 0.72 && Math.max(like(EXIT, 1, { from: 33 }), like(CIRCLE, 1, { from: 33 })) > 0.6;
}

/**
 * The weapon wheel: eight boxes, clockwise from the top. The chosen one has a white frame, and those
 * with nothing in them show only the blurred world. `grey` is 400 x 345 values, half size, from x 560, y 180.
 */
function findSlot(grey) {
  const W = 400;
  const boxes = [[200, 37], [315, 92], [345, 173], [315, 254], [200, 309], [85, 254], [55, 173], [85, 92]];
  let slot = null, filled = 0;
  boxes.forEach(([cx, cy], n) => {
    /** Average along one side of the box, wherever it is brightest within 2 px. */
    const side = (dx, dy) => {
      let best = 0;
      for (let k = -2; k <= 2; k++) {
        let sum = 0;
        const reach = dx ? 26 : 42;
        for (let i = -reach; i <= reach; i++) sum += dx ? grey[(cy + i) * W + cx + dx + k] : grey[(cy + dy + k) * W + cx + i];
        best = Math.max(best, sum / (2 * reach + 1));
      }
      return best;
    };
    if (Math.min(side(48, 0), side(-48, 0), side(0, 32), side(0, -32)) > 205) slot = n;
    let edges = 0;
    for (let y = cy - 25; y < cy + 13; y++) for (let x = cx - 39; x < cx + 39; x++) if (Math.abs(grey[y * W + x + 1] - grey[y * W + x]) > 20) edges += 1;
    // A knife has 1.6%, an empty place none.
    if (edges > 38 * 78 * 0.01) filled |= 1 << n;
  });
  return { slot, filled };
}

/**
 * The ring of a lock, for the right stick: a marker with lettering that moves inside a shaded arc. A crosshair
 * or a button alone is not one. Gives the middle of the marker and whether it only goes down, or null. `data` is the middle of the picture as RGBA, 96 x 96, at the size of a 900p picture.
 */
function findRing(data) {
  const around = Array.from({ length: 16 }, (_, i) => [Math.cos(i * Math.PI / 8), Math.sin(i * Math.PI / 8)]);
  const pixel = (x, y) => (Math.round(y) * 96 + Math.round(x)) * 4;
  const arc = (cx, cy) => around.filter(([dx, dy]) => {
    const at = (radius) => pixel(cx + radius * dx, cy + radius * dy);
    const i = at(31), green = data[i + 1];
    // Muted purple, before it fills with pink near the right angle and with white elsewhere. With a dark outline.
    return green >= 55 && data[i] >= green + (green > 225 ? -6 : 6) && data[i + 2] >= green - 6 && green - Math.min(...[36, 37, 38].map((radius) => data[at(radius) + 1])) > 18;
  }).length >= 6;
  if (!arc(51.5, 51.5) && !arc(47.5, 47.5)) return null;       // not quite in the middle, depending on the size

  // The marker: a bright disc with dark lettering and a dark border, anywhere the stick can push it.
  let n = 0, left = 0, top = 0;
  for (let y = 29; y <= 71; y += 2) {
    for (let x = 29; x <= 71; x += 2) {
      if (data[pixel(x, y - 9)] < 175 || data[pixel(x, y + 9)] < 175) continue;
      let bright = 0, border = 0, ink = 0;
      for (const [dx, dy] of around) {
        const i = pixel(x + 9 * dx, y + 9 * dy);
        if (data[i] >= 175 && data[i + 1] >= 100 && data[i + 2] >= 135) {
          bright += 1;
          if (data[i] - data[pixel(x + 14 * dx, y + 14 * dy)] > 50) border += 1;
        }
        if (data[pixel(x + 4 * dx, y + 4 * dy)] < 110) ink += 1;
      }
      if (bright >= 13 && border >= 10 && ink >= 3) { n += 1; left += x; top += y; }
    }
  }
  if (!n) return null;
  // For the stick straight down only the lower half is lit. The other ring fills from the top: one side at a time.
  const lit = (angle, far = 0) => {
    let sum = 0;
    for (const turn of [-0.07, 0, 0.07]) for (const radius of [30 + far, 32 + far, 34 + far]) sum += data[pixel(49 + radius * Math.cos(angle + turn), 49.5 + radius * Math.sin(angle + turn)) + 1];
    return sum / 9;
  };
  // The edge of a roof behind it can do that too. But a lit half is 80 and 0.3 of what is behind it, at least.
  const faint = (angle) => lit(angle) < 60 + 0.3 * lit(angle, 11);
  const half = lit(0.25) - lit(-0.25) > 14 && lit(Math.PI - 0.25) - lit(Math.PI + 0.25) > 14 && (faint(-0.25) || faint(Math.PI + 0.25));
  return { x: left / n, y: top / n, half };
}

// ── Looking ──
// Parts of the picture that are read, and where they go on the canvas they are read from.
const PARTS = [
  { from: [0, 600, 640, 480], to: [0, 0, 640, 480] },           // small map and card
  { from: [1782, 1022, 100, 32], to: [0, 480, 50, 16] },        // BACK or EXIT
  { from: [792, 34, 168, 32], to: [224, 480, 168, 32] },        // the tabs left of the middle: "MAP" is one of them
  { from: [0, 0, 1920, 1080], to: [120, 480, 32, 18] },         // the whole picture
  // Just outside and inside of where the cinematic camera has its black bars. The small map and the
  // prompts can be on the lower one, but not at its very bottom. `exact`: do not blend with what is around.
  { from: [0, 8, 1920, 36], to: [160, 480, 64, 2], exact: true },
  { from: [0, 72, 1920, 40], to: [160, 484, 64, 2], exact: true },
  { from: [0, 964, 1920, 40], to: [160, 488, 64, 2], exact: true },
  { from: [0, 1062, 1920, 16], to: [160, 492, 64, 2], exact: true },
];

/**
 * Makes the function that reads one frame. `job`: { width, height, known, wheel, down, prompts }, where `down`
 * are the pad's buttons that are pressed. It calls
 * `follow` with the pad's buttons that were on screen before, `marks`, as soon as it knows where they are
 * now. `about` is the kind of vehicle when the game shows its controls. Only when asked for: `ring` looks for
 * the ring of a lock, `everywhere` for new buttons in the whole picture instead of a quarter, `found` for those that
 * another reader saw, which was given `sweep`: that one only goes through the picture, a quarter at a time, `ocr` gives the parts with words as `pixels`, laid out as in recognition.js, and
 * `shadow` a small copy of the whole picture as `shadowPixels`. `ps`: the stream is of a PlayStation, whose buttons the matcher is made for then.
 */
function createScan(parts, matcher, ps) {
  const context = (width, height) => {
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) :
      Object.assign(document.createElement('canvas'), { width, height });
    const paint = canvas.getContext('2d', { willReadFrequently: true });
    paint.imageSmoothingQuality = 'medium';
    return paint;
  };
  /**
   * Two ways to get at the picture. `take` is given a frame. `read` gives parts of it on a sheet of w x h, each
   * `{ from, to, exact }`, `from` in a 1080p picture. `area` is a part of the picture at 720p.
   */
  function byCanvas() {
    let whole, small, u, v;
    const sheets = {};
    const read = (w, h, list) => {
      const paint = sheets[`${w} ${h}`] ??= context(w, h);
      if (list.length > 1) paint.clearRect(0, 0, w, h);
      for (const { from: [x, y, width, height], to, exact } of list) {
        paint.imageSmoothingEnabled = !exact;
        paint.drawImage(whole.canvas, x * u, y * v, width * u, height * v, ...to);
      }
      return paint.getImageData(0, 0, w, h).data;
    };
    return {
      read, parts: () => read(640, 512, parts),
      // Every draw from a video frame converts all of it again, so do that once and cut the parts from the copy.
      take(video, width, height) {
        if (whole?.canvas.width !== width || whole.canvas.height !== height) whole = context(width, height);
        u = width / 1920; v = height / 1080;
        whole.drawImage(video, 0, 0, width, height);
        return true;
      },
      area(x, y, w, h) {
        small ??= context(1280, 256);
        small.drawImage(whole.canvas, x * 1.5 * u, y * 1.5 * v, w * 1.5 * u, h * 1.5 * v, 0, 0, w, h);
        return small.getImageData(0, 0, w, h).data;
      },
    };
  }
  /**
   * A second time over the small picture: where no button can begin, alpha becomes 1 of 255. The same questions as in
   * `matchPrompts()`, all points of all drawings, with a little room for rounding. Gives null until the driver is ready.
   */
  function byRules(gl, build, { points, fits, long, discs, shapes, ps }) {
    const many = shapes.length / 3, soon = gl.getExtension('KHR_parallel_shader_compile');
    const rules = build(`#version 300 es
      precision highp float; precision highp int;
      uniform sampler2D small, points, discs, fits; uniform vec3 shapes[${many}]; out vec4 color;
      ivec2 here;
      float grey(int x, int y) { return floor(texelFetch(small, here + ivec2(x, y), 0).g * 255.0 + 0.5); }
      bool edge(int y, float inside, bool washed) {
        return abs(grey(1, y) - inside) < inside * 0.3 + 0.01
          && min(grey(-1, y), grey(-2, y)) < inside * (washed ? 0.92 : inside < 130.0 && grey(-4, y) > inside ? 0.72 : 0.65) + 0.01;
      }
      float between(vec2 at) {
        ivec2 i = ivec2(floor(at));
        vec2 u = at - vec2(i);
        return mix(mix(grey(i.x, i.y), grey(i.x + 1, i.y), u.x), mix(grey(i.x, i.y + 1), grey(i.x + 1, i.y + 1), u.x), u.y);
      }
      // The first look of closer().
      bool near(int row, float n, float scale, float cap, float least) {
        for (int k = 0; k < 9; k++) {
          vec2 off = vec2(k % 3 - 1, k / 3 - 1);
          float sum = 0.0, squares = 0.0, dots = 0.0;
          for (int i = 0; i < int(n); i++) {
            vec4 p = texelFetch(fits, ivec2(i, row), 0);
            float v = min(cap, between(off + p.xy * scale)) - 128.0;
            sum += v; squares += v * v; dots += v * p.z;
          }
          if (dots > least * sqrt(max(1.0, squares - sum * sum / n))) return true;
        }
        return false;
      }
      bool drawn(float light) {
        for (int row = 0; row < ${many}; row++) {
          vec3 one = shapes[row];
          ${ps ? 'if (one.z > 0.5 && light < 199.0) continue;' : ''}
          bool pale = light < 130.0 ? grey(-4, 0) > light : one.z > 1.5 && light > 200.0 && grey(-4, 0) > 0.41 * light - 0.01;
          float wrong = 0.0;
          bool like = true;
          for (int i = 0; i < int(one.x); i++) {
            vec4 p = texelFetch(points, ivec2(i, row), 0);
            if (pale && one.z > 0.0 && p.z == 0.0) continue;
            float low = p.z * light - 0.01, high = (pale && p.z == 0.0 ? 0.85 : p.w) * light + 0.01;
            int x = int(p.x), y = int(p.y);
            float v = grey(x, y); if (v >= low && v <= high) continue;
            v = grey(x - 1, y); if (v >= low && v <= high) continue;
            v = grey(x + 1, y); if (v >= low && v <= high) continue;
            v = grey(x, y - 1); if (v >= low && v <= high) continue;
            v = grey(x, y + 1); if (v >= low && v <= high) continue;
            wrong += 1.0;
            if (wrong > 2.01 + float(i) * one.y) { like = false; break; }
          }
          if (like && near(row, one.x, pale ? 1.0 : 1.06, pale && one.z == 0.0 ? light * 1.1 : 255.0, pale ? 0.48 : 0.58)) return true;
        }
        return false;
      }
      bool disc(float light) {
        for (int size = 15; size <= 23; size++) {
          float other = grey(size - 2, 0);
          if (abs(other - light) > (min(other, light) > 150.0 ? 75.0 : 30.0) || light - grey(size, 0) < 24.0) continue;
          float lo = 255.0, hi = 0.0, lights = 0.0;
          bool like = true;
          for (int i = 0; i < 16; i++) {
            vec4 p = texelFetch(discs, ivec2(2 * i, size - 15), 0);
            float value = grey(int(p.x), int(p.y));
            lo = min(lo, value); hi = max(hi, value);
            if (lo < 43.0 || hi - lo > hi * 0.42 + 0.01) { like = false; break; }
            float beside = grey(int(p.z), int(p.w));
            if (beside > value) { vec4 q = texelFetch(discs, ivec2(2 * i + 1, size - 15), 0); beside = grey(int(q.x), int(q.y)); }
            if (value - beside <= 20.0) lights += 1.0;
            if (lights > 4.0) { like = false; break; }
          }
          if (like) return true;
        }
        return false;
      }
      bool maybe() {
        if (here.x < 4) return true;
        vec3 c = floor(texelFetch(small, here, 0).rgb * 255.0 + 0.5);
        float light = c.g, before = grey(-1, 0), inside = grey(1, 0);
        bool washed = light - before < 25.0 && light - grey(-2, 0) < 25.0 && !(inside > 199.0 && light < 0.6 * inside + 0.01 && before < 0.92 * light + 0.01);
        if (light < 50.0 || (washed && !(light < 130.0 && before < 0.92 * light + 0.01 && grey(-4, 0) > 1.6 * light - 0.01))) return false;
        bool pink = c.g > 180.0 && c.r > c.b && c.b > c.g && c.r - c.g < 70.0;
        if (abs(c.r - c.g) + abs(c.b - c.g) > 40.0 && !pink) return false;
        // A PlayStation has no letters on discs, less white at the edge of one, and arrows with a white arm: as in matchPrompts().
        ${ps ? '' : 'if (disc(light)) return true;'}
        return inside > light * ${ps ? '0.7' : '0.9'} - 0.01 && edge(0, inside, washed) && edge(-1, inside, washed) && edge(1, inside, washed) && drawn(${ps ? 'max(light, inside)' : 'inside'});
      }
      void main() { here = ivec2(gl_FragCoord.xy); color = vec4(texelFetch(small, here, 0).rgb, maybe() ? 1.0 : 1.0 / 255.0); }`);
    const texture = (unit, ...picture) => {
      const made = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, made);
      gl.texImage2D(gl.TEXTURE_2D, 0, ...picture);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      return made;
    };
    const small = texture(1, gl.RGBA8, 1280, 1232, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    texture(2, gl.RGBA32F, long, many, 0, gl.RGBA, gl.FLOAT, points);
    texture(3, gl.RGBA32F, 32, 9, 0, gl.RGBA, gl.FLOAT, discs);
    texture(4, gl.RGBA32F, long, many, 0, gl.RGBA, gl.FLOAT, fits);
    gl.activeTexture(gl.TEXTURE0);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    let ready = false;
    return () => {
      if (!ready) {
        // Asking for more than whether it is done would wait for it, which can be seconds the first time.
        if (soon && !gl.getProgramParameter(rules, soon.COMPLETION_STATUS_KHR)) return null;
        if (!gl.getProgramParameter(rules, gl.LINK_STATUS)) return null;
        gl.useProgram(rules);
        ['small', 'points', 'discs', 'fits'].forEach((name, i) => gl.uniform1i(gl.getUniformLocation(rules, name), i + 1));
        gl.uniform3fv(gl.getUniformLocation(rules, 'shapes'), shapes);
        gl.uniform4f(gl.getUniformLocation(rules, 'part'), 0, 0, 1, 1);
        ready = true;
        return null;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      return (width, height) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.useProgram(rules);
        gl.viewport(0, 0, width, height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
    };
  }
  /** The graphics card makes the picture small before it is fetched, all at once: that takes a third of the time. */
  function byCard(sieve) {
    const gl = typeof OffscreenCanvas === 'function' && new OffscreenCanvas(1280, 1232).getContext('webgl2', { antialias: false, depth: false });
    // Without a card the processor can play one. `failIfMajorPerformanceCaveat` let SwiftShader through on Windows, so it goes by name.
    const name = gl && gl.getExtension('WEBGL_debug_renderer_info');
    if (!gl || /SwiftShader|llvmpipe|softpipe|Basic Render/i.test(name ? gl.getParameter(name.UNMASKED_RENDERER_WEBGL) : '')) return null;
    const build = (fragment) => {
      const made = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, `#version 300 es
        uniform vec4 part; out vec2 at;
        void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); at = part.xy + p * part.zw; gl_Position = vec4(p * 2.0 - 1.0, 0, 1); }`], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(made, shader);
      }
      gl.linkProgram(made);
      return made;
    };
    // The average of what goes into a pixel, or just what is in the middle of it. Less than half as small takes one
    // sample, as a canvas does: the average of more is too soft for the letters of RB in a 720p stream.
    const program = build(`#version 300 es
      precision highp float;
      uniform sampler2D picture; uniform vec2 pixel; uniform ivec2 steps; in vec2 at; out vec4 color;
      void main() {
        if (steps.x == 0) { color = texelFetch(picture, ivec2(at * vec2(textureSize(picture, 0))), 0); return; }
        for (int j = 0; j < steps.y; j++) for (int i = 0; i < steps.x; i++) color += texture(picture, at + ((vec2(i, j) + 0.5) / vec2(steps) - 0.5) * pixel);
        color /= float(steps.x * steps.y);
      }`);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    const [part, pixel, steps] = ['part', 'pixel', 'steps'].map((name) => gl.getUniformLocation(program, name));
    const sift = sieve && byRules(gl, build, sieve);
    const sheet = new Uint8Array(1280 * 1232 * 4);
    const everything = [{ from: [0, 0, 1920, 1080], to: [0, 0, 1280, 720] }, ...parts.map(({ to: [x, y, w, h], ...more }) => ({ ...more, to: [x, y + 720, w, h] }))];
    let u, v;
    const read = (width, height, list, out = new Uint8Array(width * height * 4), rules = false) => {
      const finish = rules && sift && sift();
      gl.useProgram(program);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const { from: [x, y, w, h], to, exact } of list) {
        gl.viewport(...to);
        gl.uniform4f(part, x / 1920, y / 1080, w / 1920, h / 1080);
        gl.uniform2f(pixel, w / 1920 / to[2], h / 1080 / to[3]);
        gl.uniform2i(steps, exact ? 0 : Math.max(1, Math.floor((w * u) / to[2] + 0.01)), Math.max(1, Math.floor((h * v) / to[3] + 0.01)));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (finish) finish(width, height);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return out;
    };
    const area = (x, y, w, h) => {
      const out = new Uint8Array(w * h * 4);
      for (let row = 0; row < h; row++) out.set(sheet.subarray(4 * ((y + row) * 1280 + x), 4 * ((y + row) * 1280 + x + w)), 4 * row * w);
      return out;
    };
    return {
      read, area, parts: () => area(0, 720, 640, 512),
      // With `only`, [x, y, w, h] in a 720p picture, just that part: waiting for all of it takes most of the time.
      take(video, width, height, only, rules = false) {
        u = width / 1920; v = height / 1080;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        if (!only) read(1280, 1232, everything, sheet);
        else {
          const [x, y, w, h] = only;
          const part = read(w, h, [{ from: [x * 1.5, y * 1.5, w * 1.5, h * 1.5], to: [0, 0, w, h] }], undefined, rules);
          for (let row = 0; row < h; row++) sheet.set(part.subarray(4 * row * w, 4 * (row + 1) * w), 4 * ((y + row) * 1280 + x));
        }
        return !gl.isContextLost() && !gl.getError();           // the driver can restart, and take it all with it
      },
    };
  }
  const matchPrompts = matcher(ps);
  let picture = byCard(matchPrompts.sieve) ?? byCanvas();
  const grey = new Uint8Array(640 * 512);
  let wheel, corner = [], marks = [], band = 0, lately = [], ids = 0;
  /** Where a part `2 * reach` wide begins, with `at` in the middle if there is room. */
  const around = (at, size, reach) => 2 * Math.round(Math.min(size - 2 * reach, Math.max(0, at - reach)) / 2);
  const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // Something light behind a round one makes it look up to 21 wide instead of 18, but one that is down has 14 to 15.
  const less = ({ button, size }, old) => size < old.size * 0.9 && (size < 16 || !/^[ABXY]$/.test(button));
  /** What has not really moved stays exactly where it was. A disc that is down is smaller, all at once: its label is not. */
  const steady = (hit, old) => (old ? {
    ...hit, ...(apart(hit, old) < 1 && { x: old.x, y: old.y }), ...(less(hit, old) && { size: old.size, wide: old.wide, down: true }),
  } : hit);
  const toGrey = (data, out) => { for (let i = 0; i < out.length; i++) out[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]; };
  const cut = (x, y, w, h) => Uint8Array.from({ length: w * h }, (_, i) => grey[(y + Math.floor(i / w)) * 640 + x + i % w]);

  return (video, { width, height, known, wheel: wantWheel, down = [], prompts, everywhere, ring, ocr, shadow, only, sweep, found: elsewhere, at = {} }, follow) => {
    let part, rows;
    const next = () => { band = (band + 180) % 720; return [0, band, 1280, Math.min(212, 720 - band)]; };
    if (sweep) {
      rows = Array.from({ length: sweep }, next);
      part = sweep > 1 ? [0, 0, 1280, 720] : rows[0];
    }
    if (only) {
      const xs = only.map(({ x }) => around(x, 1280, 72)), ys = only.map(({ y }) => around(y, 720, 72));
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      part = [x, y, Math.max(...xs) + 144 - x, Math.max(...ys) + 144 - y];
    }
    if (!picture.take(video, width, height, part, !!sweep)) (picture = byCanvas()).take(video, width, height);

    /** The pad's buttons in a part of the picture. Places are those in a 720p picture, whatever the size of the stream. */
    const search = (x, y, w, h, known = []) => {
      return matchPrompts(picture.area(x, y, w, h), w, h, known.map((mark) => ({ ...mark, x: mark.x - x, y: mark.y - y, pressed: mark.down || down.includes(mark.button) })))
        .map((hit) => ({ ...hit, x: hit.x + x, y: hit.y + y }));
    };
    if (sweep) return { hits: rows.flatMap((row) => search(...row)) };
    /** Where one is now: close to where it was, then further around. */
    const again = (mark) => {
      for (const reach of [24, 72]) {
        const [hit] = search(around(mark.x, 1280, reach), around(mark.y, 720, reach), 2 * reach, 2 * reach, [mark])
          .filter(({ button }) => button === mark.button).sort((a, b) => apart(a, mark) - apart(b, mark));
        if (hit) return { ...steady(hit, mark), id: mark.id, times: mark.times + 1, missed: 0 };
      }
      return { ...mark, missed: mark.missed + 1 };            // one picture can be too blurred to read
    };
    // Some move with what they belong to, and their labels have to keep up. So they come before everything else.
    const found = (only ?? marks.map((mark) => ({ ...mark, ...at[mark.id] }))).map(again).filter(({ missed }) => missed < 3);
    if (only) return { marks: found.filter(({ missed }) => !missed) };
    // The stick in the ring of a lock blinks in pinks in which its letter cannot be read. The ring tells where it is.
    let lock = null;
    if (ring) {
      const side = 115.2, wide = (side * height * 1920) / 1080 / width;                 // square, whatever the shape of the picture
      lock = findRing(picture.read(96, 96, [{ from: [(1920 - wide) / 2, (1080 - side) / 2, wide, side], to: [0, 0, 96, 96] }]));
    }
    if (lock) {
      const is = ({ button, x, y }) => /^R(S_DOWN)?$/.test(button) && Math.hypot(x - 640, y - 360) < 30;
      const old = found.find(is);
      if (!old || old.missed) {
        if (old) found.splice(found.indexOf(old), 1);
        // 96 across are 76.8 in a 720p picture.
        found.push({ button: 'R', x: 640 + (lock.x - 48) * 0.8, y: 360 + (lock.y - 48) * 0.8, size: 17, wide: 17, id: old?.id ?? (ids += 1), times: 2, missed: 0 });
      }
    }
    // The page with the controls has View here, and over the controller what they are for: the width tells.
    let about;
    if (found.some(({ button, x, y }) => button === 'VIEW' && Math.hypot(x - 664, y - 176) < 4)) {
      const data = picture.area(740, 128, 250, 19), lit = [];
      for (let i = 0; i < 250 * 19; i++) if (data[4 * i + 1] > 190) lit.push(i % 250);
      const wide = Math.max(...lit) - Math.min(...lit) + 1;
      about = { 188: 'drive', 64: 'drive', 76: 'fly', 55: 'aim' }[[188, 64, 76, 55].find((w) => Math.abs(wide - w) < 2)];    // land and water, bicycle, aircraft, aiming
    }
    if (found.length) follow({ marks: [...corner, ...found.filter(({ times }) => times > 1)], about });

    const data = picture.parts();
    toGrey(data, grey);
    const seen = { ui: null, map: false, clock: false, card: false, panel: false, air: false, route: false, bars: false, blank: false };

    const all = cut(120, 480, 32, 18);
    seen.blank = Math.max(...all) - Math.min(...all) < 12;
    const [above, top, bottom, below] = [480, 484, 488, 492].map((y) => cut(160, y, 64, 2).sort());
    // In a dark scene the picture next to the bars is as black as they are, so there is no telling: null.
    if (above[121] < 4 && below[121] < 4) seen.bars = top[64] + bottom[64] > 16 || top[120] + bottom[120] > 40 ? true : null;

    if (findExit(cut(0, 480, 50, 16))) {
      // The active tab is written in pink. MAP is 42 px wide at 1080p, at 808 among three tabs and at 912 among
      // four: the story adds one later, and the row stays in the middle. BRIEF beside it is 61 wide, and the tab
      // of the two of them reaches to the left edge of what is looked at.
      let pink = 0, first = 168, last = -1;
      for (let x = 0; x < 168; x++) {
        let lit = 0;
        for (let y = 480; y < 512; y++) {
          const i = (y * 640 + 224 + x) * 4;
          if (data[i] > 190 && data[i] - data[i + 1] > 55 && data[i + 2] - data[i + 1] > 10) lit += 1;
        }
        pink += lit;
        if (lit > 1) { first = Math.min(first, x); last = x; }
      }
      const wide = last - first + 1;
      seen.ui = pink > 52 * 32 * 0.08 && first > 4 && wide > 34 && wide < 50 ? 'map' : 'list';
    } else if (!seen.blank) Object.assign(seen, findHud(grey.subarray(0, 640 * 480), known));
    // The way to a destination is a line on the small map, pink in a mission, and then the dot where it ends. Shops and
    // people are as pink, but with a drawing inside that leaves 3 to 5 px around it (1080p), and the line is 9 to 13
    // wide. `way`: 'line' where squares of 5 points, 2 px apart, are pink all over: 0 or 1 of them end in a shop and up
    // to 4 in the dot, and up to 55 and 273 in the lines of two drives. 'pink': anything else of that colour.
    if (seen.map) {
      const { x, y, w, h } = seen.at, step = w / 150, side = new Uint8Array(151);
      // That line can cross the place of the distance and is as bright, but not white: 18 points at most, and 76 or more in
      // the distances of 37 pictures, of the 864 there.
      if (seen.route) {
        let white = 0;
        for (let j = 11; j < 29; j++) {
          for (let i = 10; i < 58; i++) {
            const at = (Math.round(y + j * step / 2) * 640 + Math.round(x + i * step / 2)) * 4, green = data[at + 1];
            if (green > 170 && Math.abs(data[at] - green) < 40 && Math.abs(data[at + 2] - green) < 40) white += 1;
          }
        }
        seen.route = white > 40;
      }
      const columns = Int32Array.from({ length: 150 }, (_, i) => Math.round(x + i * step) * 4);
      let pink = 0, thick = 0;
      for (let j = 0; j * step < h; j++) {
        const row = Math.round(y + j * step) * 640 * 4;
        for (let i = 0, corner = 0; i < 150; i++) {
          const at = row + columns[i], red = data[at], up = side[i + 1];
          if (red > 200 && red - data[at + 1] > 60 && data[at + 2] - data[at + 1] > 15 && red - data[at + 2] > 20) {
            side[i + 1] = 1 + Math.min(side[i], up, corner);               // of the largest pink square that ends here
            pink += 1;
            if (side[i + 1] > 4) thick += 1;
          } else side[i + 1] = 0;
          corner = up;
        }
      }
      if (pink > 10) seen.way = thick > 10 ? 'line' : 'pink';
    }

    if (wantWheel) {
      wheel ??= new Uint8Array(400 * 345);
      toGrey(picture.read(400, 345, [{ from: [560, 180, 800, 690], to: [0, 0, 400, 345] }]), wheel);
      Object.assign(seen, findSlot(wheel));
    }
    if (prompts) {
      // With some room above and to the left, for a ring or the word "hold" beside a button at the edge.
      // The last line can name what a button is held for, and shows it held from the start.
      const last = (button) => ({ button, x: 1244, y: 690, size: 17, wide: 17 });
      const held = down.filter((button) => !/^([ABXY]|MENU)$/.test(button)).map(last);
      // A round one that is down is told by hardly more than its disc, and LT looks like that as well. So only where the
      // game is known to show one from the start: the sign to skip a scene, on the black bar, comes up when A is down.
      const skip = seen.bars !== false && down.includes('A') ? [last('A')] : [];
      corner = search(988, 464, 292, 256, [...corner, ...held, ...skip]).filter(({ x, y }) => x >= 1040 && y >= 480)
        .map((hit) => steady(hit, corner.find((old) => old.button === hit.button && apart(old, hit) < 3)))
        .sort((a, b) => (Math.abs(a.y - b.y) > 6 ? a.y - b.y : a.x - b.x));
      // The list of the game ends at 1244. One further in floats on something in the world.
      seen.hits = corner.filter(({ button, x }) => /^[ABXY]$/.test(button) && x > 1200);
      if (seen.hits[0]) seen.hits[0].first = true;
      if (corner.some(({ button }) => button === 'UD')) seen.zoom = true;
      if (corner.some(({ button }) => button === 'RY')) seen.scroll = true;
      // Swimming, the game offers RESET (View) and DIVE (RB) together.
      if (['VIEW', 'RB'].every((id) => corner.some(({ button }) => button === id))) seen.water = true;
      // At a workout LIFT, or LOWER, has both triggers side by side, over the B to stop.
      const rt = corner.find(({ button }) => button === 'RT');
      const beside = ({ button, x, y }) => (button === 'LT' && Math.abs(y - rt.y) < 4 && rt.x - x > 0 && rt.x - x < 40) || (button === 'B' && y > rt.y + 20);
      if (rt && corner.filter(beside).length === 2) seen.lift = true;
      // A lift: the left stick goes up and down, over the B to leave it.
      if (['LY', 'B'].every((id) => corner.some(({ button }) => button === id))) seen.stick = true;
      // The Photo Studio alone has both whole sticks in that column: MOVE and ANGLE.
      const [left, right] = ['L', 'R'].map((stick) => corner.find(({ button }) => button === stick));
      if (left && right && Math.abs(left.x - right.x) < 4 && right.y > left.y) seen.studio = true;
      seen.marks = [...corner];
      const fresh = (hit, among) => among.every((other) => apart(hit, other) > 10);
      // The help text is one line in the middle, and can name a button that is down already too. What looks like
      // a button there is one. When the text changes, all that was there before is gone.
      const inHelp = ({ x, y }) => x >= 240 && x < 1040 && Math.abs(y - 690) < 10;
      // The tutorial draws "Hold LT to aim" as down with nobody holding it, so with time to spare look for those too.
      const low = everywhere ? ['LT', 'RT', 'LB', 'RB'] : [...held.map(({ button }) => button), ...lately];
      const help = search(200, 666, 880, 48, [...new Set(low)].map((button) => ({ button, x: 640, y: 690, size: 17, wide: 17, along: 400 }))).filter(inHelp);
      lately = help.filter((hit) => hit.down).map(({ button }) => button);
      marks = [];
      for (const mark of found) {
        if (!fresh(mark, seen.marks) || (mark.missed && help.length && inHelp(mark))) continue;
        marks.push(mark);
        if (mark.times > 1) seen.marks.push(mark);            // something seen only once may be nothing
      }
      // So are the two for the bottles and the one for the other page, while the weapon wheel is open.
      const ofWheel = wantWheel ? [...search(36, 666, 132, 48), ...search(520, 22, 240, 48)] : [];
      for (const hit of [...help, ...ofWheel]) {
        if (!fresh(hit, seen.marks)) continue;
        marks = [...marks.filter((mark) => apart(hit, mark) > 10), { ...hit, id: ids += 1, times: 2, missed: 0 }];
        seen.marks.push(hit);
      }
      // New ones can be anywhere but on the small map: look in one part of the picture after another, or in all if there is time.
      const onMap = ({ x, y }) => seen.map && Math.abs(1.5 * x - seen.at.x - seen.at.w / 2) < seen.at.w / 2 && Math.abs(1.5 * y - 600 - seen.at.y - seen.at.h / 2) < seen.at.h / 2;
      const unknown = (hit) => fresh(hit, seen.marks) && fresh(hit, marks) && !onMap(hit);
      for (let left = elsewhere ? 0 : everywhere ? 4 : 1; left--;) {
        for (const hit of search(...next())) if (unknown(hit)) marks.push({ ...hit, id: ids += 1, times: 1, missed: 0 });
      }
      // The other reader saw these a moment ago. Here as well makes twice.
      for (const hit of elsewhere ?? []) {
        const mark = unknown(hit) && again({ ...hit, id: ids += 1, times: 1, missed: 0 });
        if (!mark || mark.missed || !unknown(mark)) continue;
        // It can be one that moved too fast to be followed: 25 px in each of the three pictures it may be missed in, at 720p.
        const other = (old) => !(old.missed && old.button === mark.button && apart(old, mark) < 150);
        marks = marks.filter(other);
        seen.marks = seen.marks.filter(other);
        marks.push(mark);
        seen.marks.push(mark);
      }
      // A car without its key: the stick to pull back, in the middle of the screen.
      if (seen.marks.some(({ button, x, y }) => button === 'RS_DOWN' && Math.hypot(x - 642, y - 362) < 30)) seen.pull = true;
      if (lock?.half) seen.pull = true;            // its arrow can be missed
      seen.loose = marks.length > 0;
      seen.about = about;
    }
    if (ring) seen.breakIn = !!lock;
    if (ocr) {
      const list = [];
      for (const [name, { left, top, x, y, w, h }] of Object.entries(ocr.regions)) {
        if (name !== 'card') list.push({ from: [left * 1.5, top * 1.5, w * 1.5, h * 1.5], to: [x, y, w, h] });
        else if (seen.panel) list.push({ from: [seen.at.x, 600 + seen.at.y - 1.25 * seen.at.h, seen.at.w, 1.2 * seen.at.h], to: [x, y, w, h] });
      }
      seen.pixels = Uint8ClampedArray.from(picture.read(ocr.width, ocr.height, list));
    }
    if (shadow && !seen.blank) {
      try {
        seen.shadowPixels = Uint8ClampedArray.from(picture.read(512, 288, [{ from: [0, 0, 1920, 1080], to: [0, 0, 512, 288] }]));
      } catch { /* the game can be read without it */ }
    }
    return seen;
  };
}

// The sandboxed preload cannot import a local worker file from the Xbox origin.
// Bundle just our own functions. No page code or user data.
function createWorker(matcher, ps) {
  const source = `
    'use strict';
    ${likeness}
    ${findHud}
    ${findExit}
    ${findSlot}
    ${findRing}
    const scan = (${createScan})(${JSON.stringify(PARTS)}, ${matcher}, ${!!ps});
    self.onmessage = ({ data: { frame, job } }) => {
      try {
        const seen = scan(frame, job, (early) => self.postMessage({ early }));
        self.postMessage(seen, [seen.pixels, seen.shadowPixels].filter(Boolean).map(({ buffer }) => buffer));
      } finally { frame.close(); }
    };
    self.postMessage('ready');
  `;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try { return new Worker(url); }
  finally { URL.revokeObjectURL(url); }
}

function createReader(matcher, ps) {
  if (typeof VideoFrame !== 'function' || typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
    return createScan(PARTS, matcher, ps);
  }
  let worker, fallback, retried = false;
  return async (video, job, follow) => {
    if (fallback) return job.only || job.sweep ? undefined : fallback(video, job, follow);        // here, that would hold up the whole picture
    let timer, frame, timedOut = false;
    try {
      const starting = !worker;
      worker ??= createWorker(matcher, ps);
      frame = new VideoFrame(video);
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(); }, 1000);
        worker.onerror = worker.onmessageerror = reject;
        const send = () => {
          worker.onmessage = ({ data }) => (data.early ? follow(data.early) : resolve(data));
          try { worker.postMessage({ frame, job }, [frame]); } catch (err) { reject(err); }
        };
        // A blocked worker only says so later. Until it has started, the frame stays here, to be given back.
        if (starting) worker.onmessage = send; else send();
      });
    } catch {
      frame?.close();
      worker?.terminate();
      worker = null;
      // A suspended tab can miss the deadline once. Recreate a stalled worker
      // once, but never keep retrying blocked workers or unsupported transfers.
      if (timedOut && !retried) {
        retried = true;
        return undefined;
      }
      fallback = createScan(PARTS, matcher, ps);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Picks the moments worth comparing with what a model in the cloud says: when it is not clear where the player
 * is, and shortly after. The answer only tells whether to go on; it never reaches the page, the keys or the pad.
 */
function createShadowSampler(pad, report) {
  let pending = false, next = 0, until = -Infinity;
  const unclear = (state) => ['UNKNOWN', 'ENTERING_VEHICLE', 'EXITING_VEHICLE'].includes(state);
  const clear = (state) => ['ON_FOOT', 'IN_VEHICLE', 'FLYING'].includes(state);
  return {
    prepare(now, sameStream) {
      if (!sameStream) until = -Infinity;
      if (!report || pending || now < next) return undefined;
      const { state, reason, wHeld } = pad.gameState();
      // A stream that has just started looks unclear too, whatever it shows. Wait until somebody plays.
      if (state === 'UNKNOWN' && (reason === 'stale' || (reason === 'initial' && !wHeld))) return undefined;
      if (unclear(state)) until = now + 1200;
      else if (now > until || !clear(state)) return undefined;
      next = now + 500;
      return { wHeld };
    },
    async submit(pixels, { wHeld }, stream) {
      pending = true;
      try {
        // What this picture made of it, with W as it was when the picture was taken.
        const { state, layer, reason } = pad.gameState();
        if (!unclear(state) && !clear(state)) return;
        if (await report(pixels, { state, layer, reason, wHeld }, stream) === false) report = null;
      } catch { report = null; } finally { pending = false; }
    },
  };
}

/**
 * Looks at frames as they arrive: every one while something is changing, fewer otherwise, as told by
 * `pad.watching()`. `keys` is the text of keys.svg. Returns the function that sets which labels go over the
 * game's prompts; its `press` tells which keys are down. `recognition` reads words, `{ layout, read }`, and
 * `reportShadow` takes pictures to compare with; without them neither is done. `ps`: the stream is of a PlayStation.
 */
function watchScreen(pad, playingVideo, keys, recognition, reportShadow, ps) {
  const { createMatcher, createLabels } = globalThis.padPrompts;
  const read = createReader(createMatcher, ps), [chase, sweep] = [1, 2].map(() => typeof Worker === 'function' && createReader(createMatcher, ps));
  const label = createLabels(keys);
  let known = { x: 33, y: 284, w: 300, h: 167 };                // where the small map is by default
  let mode = null, labels = null;
  let video = null, busy = false, last = -Infinity, loose = false;
  // The marks on the screen. Where those that belong to something in the world were last, by their id, and when.
  let marks = [], about, places = {}, chasing = false;
  let sweeping = false, swept = -Infinity, found = [];          // buttons that may be new, for the next whole picture
  let rows = 1, eager = false, took = Infinity;                 // how many quarters to go through at once; one is new; ms for the last whole picture
  const shadow = reportShadow && createShadowSampler(pad, reportShadow);
  let source = {}, stream = 0;                                 // counts up when the picture comes from elsewhere
  let words = null, reading = false, nextRead = 0;

  /** Reading words takes longer than a picture lasts. Nothing waits for it: they count for the pictures after it. */
  async function readWords(pixels, sampled, of) {
    reading = true;
    nextRead = sampled + 450;
    let result;
    try { result = await recognition.read(pixels); } catch { /* no words, then */ }
    reading = false;
    const ms = Math.round(performance.now() - sampled);
    if (of === stream) words = result && ms <= 600 ? { ...result, sampled, ms } : null;
  }

  /** Puts the labels where a picture from `now` has them, or a later one that was read sooner. */
  function place(from, next, now) {
    const before = places;
    places = {};
    marks = next.map((mark) => {
      if (!mark.id) return mark;
      const old = before[mark.id];
      if (old && (old.now > now || mark.missed)) { places[mark.id] = old; return { ...mark, x: old.x, y: old.y }; }
      const moved = old && Math.hypot(old.x - mark.x, old.y - mark.y) >= 1 ? now : old?.moved;
      places[mark.id] = { x: mark.x, y: mark.y, now, moved };
      return mark;
    });
    label(labels, from, marks, about);
  }
  /** Reading a whole picture takes longer than it lasts. Meanwhile this only looks where the moving ones went. */
  async function keepUp() {
    const now = performance.now(), from = video, { videoWidth: width, videoHeight: height } = from;
    const only = marks.filter(({ id }) => now - places[id]?.moved < 500);
    if (!chase || chasing || !only.length || mode !== 'auto' || document.hidden || pad.watching() === null) return;
    chasing = true;
    try {
      const seen = await chase(from, { width, height, only, down: pad.pressing() }, () => {});
      if (seen && from === video && mode === 'auto' && pad.watching() !== null) place(from, marks.map((mark) => seen.marks.find(({ id }) => id === mark.id) ?? { ...mark, missed: 1 }), now);
    } catch { /* the whole picture has them as well */ } finally { chasing = false; }
  }

  /** Going through the picture for new buttons takes as long as all the rest. So that is done next to it, without an end. */
  async function lookAround() {
    if (!sweep || sweeping || mode !== 'auto' || document.hidden || pad.watching() === null) return;
    sweeping = true;
    const from = video, { videoWidth: width, videoHeight: height } = from, start = performance.now();
    try {
      const seen = await sweep(from, { width, height, sweep: rows }, () => {});
      if (seen && from === video && from.videoWidth === width) {
        swept = performance.now();
        found.push(...seen.hits);
        eager ||= seen.hits.some((hit) => marks.every((mark) => Math.hypot(hit.x - mark.x, hit.y - mark.y) > 10));
        // All of it within one picture of the game, 33 ms. A quarter takes about a third of that.
        rows = swept - start < (rows > 1 ? 33 : 12) ? 4 : 1;
      }
    } catch { /* then the whole picture is gone through as well */ } finally { sweeping = false; }
    if (eager) look();
  }

  async function look() {
    let wait = pad.watching();
    const idle = wait > 0;
    // A label has to keep up with what it is on, and a new one to come at once. Else a quarter of the time is enough.
    if (wait) wait = loose || eager ? 0 : Math.min(wait, 4 * took);
    const now = performance.now();
    if (busy || wait === null || now - last < wait || document.hidden) return;
    busy = true;
    eager = false;
    last = now;
    const from = video, { videoWidth: width, videoHeight: height, srcObject } = video;
    const same = source.from === from && source.srcObject === srcObject && source.width === width;
    if (!same) { source = { from, srcObject, width }; stream += 1; words = null; }
    try {
      // The stream can change, or the player stop, during a read. An old picture is worse than none.
      const late = () => from !== video || from.videoWidth !== width || from.srcObject !== srcObject || document.hidden || pad.watching() === null || performance.now() - now > 250;
      const follow = (seen) => { if (mode === 'auto' && !late()) { about = seen.about; place(from, seen.marks, now); } };
      const also = pad.looksFor();
      const ocr = also.words && !reading && now >= nextRead ? recognition?.layout : undefined;
      const sample = srcObject?.active && srcObject.getVideoTracks().length ? shadow?.prepare(now, same) : undefined;
      const seen = await read(from, { width, height, known, wheel: pad.choosing(), down: pad.pressing(), prompts: true, everywhere: idle, found: now - swept < 500 ? found.splice(0) : undefined, ring: also.ring, ocr, shadow: !!sample, at: places }, follow);
      took = performance.now() - now;
      if (!seen || late()) return;
      if (seen.at) known = seen.at;
      follow(seen);
      loose = mode === 'auto' && (seen.loose || seen.marks.some(({ ring }) => ring));       // a ring can start to fill up
      const { pixels, shadowPixels } = seen;
      for (const own of ['at', 'marks', 'loose', 'about', 'pixels', 'shadowPixels']) delete seen[own];
      if (words && now - words.sampled <= 850) seen.text = words;
      pad.saw(seen);
      if (pixels) readWords(pixels, now, stream);
      if (shadowPixels) shadow.submit(shadowPixels, sample, stream);
    } catch {
      last = now + 1000;          // a protected stream can disallow reading
    } finally {
      busy = false;
    }
  }
  let came = -Infinity;                                        // when the last picture did
  const all = () => { look(); keepUp(); lookAround(); };
  function frame() {
    if (!video) return;
    const of = video;
    of.requestVideoFrameCallback(() => { if (of === video) { came = performance.now(); frame(); } });
    all();
  }
  // A PlayStation sends no picture while nothing moves on it. The last one can come during a read, and that read can be of a
  // page that was still fading in: what stands on the screen is looked at all the same, as often as an idle game is.
  setInterval(() => { if (video && performance.now() - came >= 100) all(); }, 100);
  setInterval(() => {
    const next = playingVideo() ?? null;
    if (next === video) return;
    video = next;
    frame();
  }, 500);

  const show = (nextMode, nextLabels) => {
    const goesOn = mode === 'auto' && nextMode === 'auto';
    mode = nextMode;
    labels = nextLabels;
    if (!goesOn) label(mode === 'legend' ? labels : null);      // the next picture gets the new labels
  };
  return Object.assign(show, { press: label.press, key: label.key });
}

if (typeof process !== 'undefined' && process.type === 'renderer') globalThis.watchScreen = watchScreen;
else module.exports = { findHud, findExit, findSlot, findRing, createScan, PARTS, watchScreen };
