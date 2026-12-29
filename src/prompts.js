'use strict';

/**
 * Finds the pad's buttons in what the game shows, wherever they are: the round ones, the shoulder buttons,
 * the presses of a stick and the four arrows. For pictures at 720p.
 * `sure`: good enough also where anything can be on screen, not just prompts. Self-contained: it also runs in a worker.
 */
function createMatcher() {
  // Generic letter strokes, sampled across the middle 44% of the disc.
  const letters = {
    A: ['...##...', '..####..', '..####..', '.##..##.', '.##..##.', '.######.', '##....##', '##....##'],
    B: ['.#####..', '.##..##.', '.##..##.', '.#####..', '.#####..', '.##..##.', '.##..##.', '.#####..'],
    X: ['##....##', '.##..##.', '..####..', '...##...', '...##...', '..####..', '.##..##.', '##....##'],
    Y: ['##....##', '.##..##.', '..####..', '...##...', '...##...', '...##...', '...##...', '...##...'],
    L: ['..##....', '..##....', '..##....', '..##....', '..##....', '..##....', '..##....', '..#####.'],
    R: ['.#####..', '.######.', '.##..##.', '.##..##.', '.#####..', '.##.##..', '.##..##.', '.##..##.'],
    MENU: ['########', '........', '........', '########', '........', '........', '########', '........'],
  };
  const masks = Object.entries(letters).map(([button, rows]) => {
    const bits = [...rows.join('')].map((c) => Number(c === '#'));
    const mean = bits.reduce((a, b) => a + b) / bits.length;
    const norm = Math.sqrt(bits.length * mean * (1 - mean));
    return { button, weights: bits.map((v) => (mean - v) / norm) };
  });
  // Points that follow one another are far apart: most places are ruled out by the first few.
  const ring = Array.from({ length: 16 }, (_, i) => [Math.cos(i * 5 * Math.PI / 8), Math.sin(i * 5 * Math.PI / 8)]);

  // The others, as large as in a 720p picture. # is lit, - is the dark outline or a letter, + is the grey of
  // the arrows that are not meant, and . can be anything.
  const arrows = (lit) => {
    const arm = (name) => (name === lit ? '#' : '+').repeat(5);
    const side = (name) => (name === lit ? '######' : '++++++');
    return [
      ...Array(5).fill(`......-${arm('UP')}-......`), '------.+++++.------',
      ...Array(5).fill(`-${side('LEFT').slice(1)}.+++++.${side('RIGHT').slice(1)}-`),
      '------.+++++.------', ...Array(5).fill(`......-${arm('DOWN')}-......`),
    ];
  };
  const drawings = {
    LB: [
      '......----...........', '....---.##########-..', '..--..############.-.', '..-##-.####----.###-.', '.-.##..####-.#.-###.-', '.-.##..####-...-###.-',
      '.-.##..####-...-###.-', '.-###..####-.##-.##.-', '.-###.-...#-...-.##.-', '--###.---.#----.###.-', '-.#################.-',
    ],
    RB: [
      '..--.......---.......', '..-##########.--.....', '.-.############..-...', '.-##----.#.----.##-..', '-.##-.#.-#.-##..##-..', '-###-.#.-#.-..-.##.-.',
      '-.##----.#.-..-.##.-.', '-.##-.#-##.-###-###-.', '..##-.#..#.-...-###-.', '..##-.##-..---.####..', '..#################..',
    ],
    LT: [
      '-################-', '.################-', '.################-', '.###.########.###-', '.##.-###.------##-', '-##.-####..-...##-', '-##.-######-.####-',
      '-##.-######-.####-', '-##.-######-.####-', '-##.-######-.####-', '-##.-######-.####-', '.##.----.##-.###..', '.###.....##.####.-', '.##############.-.',
      '.##############-..', '.############..-..', '-###########..-...',
    ],
    RT: [
      '-################.', '-################-', '-################-', '-##.#.##########.-', '-##-----#.------#-', '-##-...-.#..-....-', '-##-.##-.###-.##.-',
      '-##--..-.###-.##.-', '-##----.####-.##.-', '-##-..-.####-.##.-', '-##-.#.-####-.##.-', '-##-.#.-.###-.##.-', '-.#.###..###.####-', '.-###############-',
      '.-.##############-', '..-.#############-', '...--############.',
    ],
    LS: [
      '.......-----........', '......-.###.-.......', '.......-.#.-........', '........---.........', '--................-.', '-#################.-', '.##################-',
      '-######.-#########.-', '...-###.-######...-.', '...-###.-######.....', '...-###.-######.....', '...-###.-######.....', '...-###.-######.....', '...-###.----.##.....',
      '...-###......##.....', '...-###########.....', '...-###########.....',
    ],
    RS: [
      '.......-----........', '......-.###.-.......', '.......-.#.-........', '........---.........', '--................-.', '-.################.-', '-##################-',
      '-######----.#######-', '..--###--..--##...-.', '...-.##-.##.-##.-...', '...-.##-.#.--##.-...', '...-.##-----.##.-...', '...-.##-..-.###.-...', '...-.##-.#.-###.-...',
      '...-.##-.##--##.-...', '...-.##..##...#.-...', '...-.##########.-...',
    ],
    UP: arrows('UP'), DOWN: arrows('DOWN'), LEFT: arrows('LEFT'), RIGHT: arrows('RIGHT'),
  };
  const shapes = Object.entries(drawings).map(([button, rows]) => {
    // The search starts from a lit point with the outline to its left, in the middle of the left edge.
    const starts = rows.flatMap((row, y) => { const [edge] = row.match(/^\.*-\.?[#+]/) ?? ['']; return edge ? [{ x: edge.length - 1, y }] : []; });
    const least = Math.min(...starts.map(({ x }) => x)), outer = starts.filter(({ x }) => x === least);
    const from = outer[outer.length >> 1];
    const level = { '#': 1, '+': 0.41, '-': 0 }, base = level[rows[from.y][from.x]];
    // Points that follow one another are far apart, so that a few of them are enough to rule a place out.
    const points = rows.flatMap((row, y) => [...row].flatMap((c, x) => (c === '.' ? [] : [{ x: x - from.x, y: y - from.y, want: level[c] }])))
      .map((p, i) => [(i * 0.618034) % 1, p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
    const n = points.length, mean = points.reduce((sum, p) => sum + p.want, 0) / n;
    const reach = 2 + Math.ceil(1.14 * Math.max(...points.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))));
    return {
      button, n, reach, xs: Int16Array.from(points, (p) => p.x), ys: Int16Array.from(points, (p) => p.y),
      least: Float32Array.from(points, ({ want }) => 0.72 * want / base), most: Float32Array.from(points, ({ want }) => (want ? 1.35 * want : 0.45 * Math.max(base, 0.6)) / base),
      want: Float32Array.from(points, ({ want }) => want - mean), spread: Math.sqrt(points.reduce((sum, p) => sum + (p.want - mean) ** 2, 0)),
      x: (rows[0].length - 1) / 2 - from.x, y: (rows.length - 1) / 2 - from.y, size: rows.length, wide: rows[0].length,
    };
  });

  // Green approximates luminance for gray buttons.
  function matchPrompts(rgba, width, height) {
    const matches = [];
    const grey = new Uint8Array(width * height);
    for (let i = 0; i < grey.length; i++) grey[i] = rgba[4 * i + 1];
    const gray = (x, y) => grey[y * width + x];
    function sample(x, y) {
      const i = Math.floor(x), j = Math.floor(y);
      const u = x - i, v = y - j;
      return (1 - v) * ((1 - u) * gray(i, j) + u * gray(i + 1, j)) +
        v * ((1 - u) * gray(i, j + 1) + u * gray(i + 1, j + 1));
    }

    const grid = new Float32Array(64);
    function classify(x, y, size) {
      let sum = 0, squares = 0;
      for (let i = 0; i < grid.length; i++) {
        const value = sample(x + (i % 8 - 3.5) * size / 18, y + ((i >> 3) - 3.5) * size / 18);
        grid[i] = value;
        sum += value;
        squares += value * value;
      }
      const norm = Math.sqrt(Math.max(0, squares - sum * sum / grid.length));
      if (norm < 8 * 9) return;
      // Normalized correlation makes the match insensitive to brightness changes.
      let score = 0, button;
      for (const mask of masks) {
        let dot = 0;
        for (let i = 0; i < grid.length; i++) dot += grid[i] * mask.weights[i];
        if (dot / norm > score) {
          score = dot / norm;
          button = mask.button;
        }
      }
      // A narrow vertical mark can resemble a Y or an L, so require a clearer match.
      if (score < ({ Y: 0.66, L: 0.85, R: 0.85, MENU: 0.75 }[button] ?? 0.56)) return;
      add({ button, x, y, size, wide: size, score, sure: score > (button === 'A' ? 0.62 : 0.72) });
    }

    function isDisc(x, y, size) {
      let lo = 255, hi = 0, light = 0;
      for (const [dx, dy] of ring) {
        const value = gray(Math.round(x + dx * size * 0.39), Math.round(y + dy * size * 0.39));
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
        if (lo < 43 || hi - lo > hi * 0.42) return false;
        if (value - gray(Math.round(x + dx * size * 0.56), Math.round(y + dy * size * 0.56)) <= 20 && ++light > 4) return false;
      }
      return true;
    }

    /**
     * Whether one of the other buttons has its left edge here. Most places are ruled out by a few points,
     * give or take a pixel. For the rest, find the exact place and size.
     */
    function shape(left, top, light) {
      for (const { button, n, reach, xs, ys, least, most, want, spread, x, y, size, wide } of shapes) {
        if (left < reach || left + reach >= width || top < reach || top + reach >= height) continue;
        const at = top * width + left;
        const fits = (scale) => {
          let wrong = 0;
          for (let i = 0; i < n; i++) {
            const k = at + Math.round(ys[i] * scale) * width + Math.round(xs[i] * scale), low = least[i] * light, high = most[i] * light;
            const fit = (v) => v >= low && v <= high;
            if (!fit(grey[k]) && !fit(grey[k - 1]) && !fit(grey[k + 1]) && !fit(grey[k - width]) && !fit(grey[k + width]) && ++wrong > 2 + i * 0.1) return false;
          }
          return true;
        };
        if (!fits(1) && !fits(1.12)) continue;
        const likeness = (scale, dx, dy) => {
          let sum = 0, squares = 0, dot = 0;
          for (let i = 0; i < n; i++) {
            const value = sample(left + dx + xs[i] * scale, top + dy + ys[i] * scale);
            sum += value; squares += value * value; dot += value * want[i];
          }
          return dot / (spread * Math.sqrt(squares - sum * sum / n));
        };
        if (Math.max(likeness(1, 0, 0), likeness(1.12, 0, 0)) < 0.3) continue;
        let best = { score: 0, scale: 1, dx: 0, dy: 0 };
        const near = (scales, step, { dx: cx, dy: cy } = best) => {
          for (const scale of scales) {
            for (const dx of [cx - step, cx, cx + step]) {
              for (const dy of [cy - step, cy, cy + step]) {
                const score = likeness(scale, dx, dy);
                if (score > best.score) best = { score, scale, dx, dy };
              }
            }
          }
        };
        near([0.96, 1, 1.06, 1.12], 1);
        near([best.scale], 0.5);
        const { score, scale, dx, dy } = best;
        // These are looked at far more closely than a letter on a disc, so they win from one.
        if (score > 0.85) add({ button, x: left + dx + x * scale, y: top + dy + y * scale, size: size * scale, wide: wide * scale, score: score + 1, sure: true });
      }
    }
    /** Of several matches in one place, keep the best. */
    function add(match) {
      const { x, y, size, score } = match;
      const index = matches.findIndex((m) => Math.abs(m.x - x) < size / 2 && Math.abs(m.y - y) < size / 2);
      if (index >= 0 && matches[index].score >= score) return;
      matches[index < 0 ? matches.length : index] = match;
    }

    // Start at a left edge and reject unlikely diameters before testing the full ring.
    for (let y = 6; y < height - 6; y++) {
      for (let left = 2; left < width - 11; left++) {
        const base = 4 * (width * y + left);
        const light = rgba[base + 1];
        if (light < 50 || light - Math.min(rgba[base - 3], rgba[base - 7]) < 25 ||
            Math.abs(rgba[base] - light) + Math.abs(rgba[base + 2] - light) > 40) continue;
        // The others have an upright left edge, or nearly so: lit, with the dark outline beside it, for three rows.
        const inside = gray(left + 1, y), at = y * width + left;
        const edge = (k) => Math.abs(grey[k + 1] - inside) < inside * 0.3 && Math.min(grey[k - 1], grey[k - 2]) < inside * 0.65;
        if (inside >= light && edge(at) && edge(at - width) && edge(at + width)) shape(left, y, inside);
        for (let size = 11; size <= 28 && left + size < width; size++) {
          const right = left + size - 2;
          if (Math.abs(gray(right, y) - light) > 30 || light - gray(right + 2, y) < 24) continue;
          const x = (left + right) / 2;
          const margin = Math.ceil(size * 0.56);
          if (x < margin || x >= width - margin || y < margin || y >= height - margin || !isDisc(x, y, size)) continue;
          classify(x, y, size);
          classify(x, y + 0.5, size);
          classify(x, y - 0.5, size);
        }
      }
    }
    return matches.map(({ score, ...match }) => match);
  }
  return matchPrompts;
}

/**
 * Writes the player's keys over those buttons. Only the labels cross the bridge from the page;
 * video pixels stay here, outside it.
 */
function createLabels() {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;color:white;' +
    'font:600 14px/1.3 system-ui,sans-serif;text-align:center;overflow:hidden';
  let previous = '';

  // Drawn like the keys in the prompts of GTA V on PC: flat, white and black. The part of the mouse to use is filled.
  const MOUSE = 'M12 2a7 7 0 0 1 7 7v6a7 7 0 0 1-14 0V9a7 7 0 0 1 7-7Z', BUTTONS = 'M5 10h14M12 2v8', WHEEL = 'M12 4.5v4';
  const PRESS = {
    M1: ['M12 2v8H5V9a7 7 0 0 1 7-7Z'], M2: ['M12 2v8h7V9a7 7 0 0 0-7-7Z'], M3: ['M10 4h4v5h-4Z'],
    'ล้อ↑': ['M10 4h4v5h-4Z', 'M22 11l3.5-6 3.5 6Z'], 'ล้อ↓': ['M10 4h4v5h-4Z', 'M22 13l3.5 6 3.5-6Z'],
    'เมาส์': ['M2 8l-6 4 6 4Z', 'M22 8l6 4-6 4Z'],
  };
  function mouse(name) {
    const make = (tag, attributes) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      return node;
    };
    const [x, w] = name === 'เมาส์' ? [-5, 34] : name.startsWith('ล้อ') ? [4, 26] : [3, 18];
    const svg = make('svg', { viewBox: `${x} 0 ${w} 24`, style: 'display:block;height:86%;margin:auto;position:relative;top:7%' });
    svg.append(make('path', { d: MOUSE + BUTTONS + WHEEL, fill: 'none', stroke: '#111', 'stroke-width': 1.8 }), make('path', { d: PRESS[name].join(''), fill: '#111' }));
    return svg;
  }

  function mount() {
    const parent = document.fullscreenElement || document.body;
    if (parent && box.parentNode !== parent) parent.appendChild(box);
  }

  function legend(labels) {
    const text = ['A', 'B', 'X', 'Y'].filter((button) => labels[button]).map((button) => button + '  ' + labels[button]).join('     ');
    if (previous === text) return;
    const line = document.createElement('div');
    line.style.cssText = 'position:absolute;top:12px;left:12px;padding:6px 10px;border-radius:6px;' +
      'white-space:pre;background:#10151ee6';
    line.textContent = text;
    box.replaceChildren(line);
    previous = text;
  }

  /** `hits` are places in a 720p picture. */
  function draw(video, hits, labels) {
    const { videoWidth: w, videoHeight: h } = video;
    const rect = video.getBoundingClientRect();
    let sx = rect.width / w, sy = rect.height / h;
    const fit = getComputedStyle(video).objectFit;
    if (fit === 'contain' || fit === 'cover') sx = sy = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    const x0 = rect.left + (rect.width - w * sx) / 2;
    const y0 = rect.top + (rect.height - h * sy) / 2;
    const keys = [];
    for (const { x, y, size, wide, button, first } of hits) {
      // One key does whatever the game offers first; see `first` in config.js.
      const name = (first && labels.first) || labels[button];
      if (!name) continue;
      const d = Math.max(17, Math.round((size + 4) * sy * h / 720));
      const least = Math.max(d, Math.round((wide + 4) * sx * w / 1280));
      const left = Math.round(x0 + (x + 0.5) * sx * w / 1280);
      const top = Math.round(y0 + (y + 0.5) * sy * h / 720 - d / 2);
      keys.push({ left, top, d, least, name });
    }
    const id = innerWidth + JSON.stringify(keys);
    if (previous === id) return;
    previous = id;
    // There is a word on both sides of a button, so the key goes right over it and hardly any wider.
    box.replaceChildren(...keys.map(({ left, top, d, least, name }) => {
      const key = document.createElement('kbd');
      const font = Math.min(0.58, (/^[A-Z]{4}$/.test(name) ? 1.8 : 2.3) / name.length) * d;
      key.style.cssText = `position:absolute;box-sizing:border-box;border-radius:${(d * 0.1).toFixed(1)}px;padding:0 2px;white-space:nowrap;transform:translateX(-50%);` +
        'background:#f7f7f7;color:#111;box-shadow:0 0 0 1px #0008;' +
        `left:${left}px;top:${top}px;min-width:${least}px;height:${d}px;font:700 ${font.toFixed(1)}px/${d}px system-ui,sans-serif`;
      if (PRESS[name]) {
        key.ariaLabel = name;
        key.append(mouse(name));
      } else key.textContent = name;
      return key;
    }));
  }

  return (labels, video, hits) => {
    if (!labels || hits?.length === 0) {
      if (!previous) return;
      previous = '';
      box.replaceChildren();
      box.remove();
      return;
    }
    mount();
    if (hits) draw(video, hits, labels);
    else legend(labels);
  };
}

if (typeof process !== 'undefined' && process.type === 'renderer') globalThis.padPrompts = { createMatcher, createLabels };
else module.exports = { matchPrompts: createMatcher(), createMatcher, createLabels };
