'use strict';

/**
 * Finds the pad's buttons in what the game shows, wherever they are. L and R are the whole stick, LS and RS
 * its press, LY and RY one with arrows up and down, LS_DOWN and RS_DOWN a stick with an arrow under its
 * letter: pull it back. The game puts a ring around a button to be held,
 * which fills up meanwhile, or writes "hold" in front of it: `ring`, `held` from 0 to 1, and `said`, missing
 * where that is outside the picture. `known`: the buttons that were here in the picture before. While one is
 * down, `down`, it can only be told by that, or by being in a line of text: `along`, how far it may be to
 * either side. `pressed`: the player holds it, so its letter need not be readable. For pictures at 720p. Self-contained: it also runs in a worker.
 * `ps`: the picture is of a PlayStation, which draws its own buttons. They are told under the names of an Xbox: A is the cross.
 */
function createMatcher(ps) {
  // How dark the letters are, 0 to 9, on a grid across the middle 44% of the disc.
  const letters = {
    A: '00288200 00499500 01677720 03844840 16955971 28977883 48422485 34100133',
    B: '16666510 18877971 18500681 18755961 28867961 18500383 18611493 18988861',
    X: '27510473 15832861 02777820 00399400 00399400 01787720 15843861 38611583',
    Y: '37611474 15843761 02777830 00489510 00278300 00167200 00168200 00146200',
    L: '00241000 01482000 01591000 01591000 01591000 01592000 01592000 11596553',
    R: '13333210 27999961 27622683 27610584 27867972 27879820 27625830 27612771',
    MENU: '66666666 00000000 22222222 99999999 33333333 00000000 55555555 88888888',
  };
  // The signs of a PlayStation reach further out on their disc than a letter does: those are drawings, below.
  const masks = Object.entries(ps ? {} : letters).map(([button, rows]) => {
    const ink = [...rows.replaceAll(' ', '')].map(Number), mean = ink.reduce((a, b) => a + b) / ink.length;
    const norm = Math.hypot(...ink.map((v) => v - mean));
    return { button, weights: ink.map((v) => (mean - v) / norm) };
  });
  // Points that follow one another are far apart: most places are ruled out by the first few.
  const ring = Array.from({ length: 16 }, (_, i) => [Math.cos(i * 5 * Math.PI / 8), Math.sin(i * 5 * Math.PI / 8)]);

  // The others, as large as in a 720p picture. # is lit, - is the dark outline or a letter, + is the grey of
  // the arrows that are not meant, and . can be anything.
  const arrows = (lit) => {
    const arm = (name) => (lit.includes(name) ? '#' : '+').repeat(5);
    const side = (name) => (lit.includes(name) ? '######' : '++++++');
    return [
      ...Array(5).fill(`......-${arm('UP')}-......`), `------.${arm('UP')}.------`,
      ...Array(5).fill(`-${side('LEFT').slice(1)}.+++++.${side('RIGHT').slice(1)}-`),
      `------.${arm('DOWN')}.------`, ...Array(5).fill(`......-${arm('DOWN')}-......`),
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
    VIEW: [
      '......--.....--......', '....--.#######..-....', '...--###########.-...', '...-#############.-..', '..-##---------####.-.', '.-.#..#######.-####-.',
      '.-##..##......-.###-.', '.-##..#---------.##.-', '-.##...-#######.-##.-', '-.##...-#######.-##.-', '-.##...-#######.-##.-', '.-##.-.-#######.-##.-',
      '.-###..-#######.-##-.', '.-.###.-#######.-##-.', '..-####---------.#.-.', '...-#############.-..', '...--###########.-...', '....--.#######..-....',
      '......--.....--......',
    ],
    RY: [
      '.....----...----.....', '....--.###.##..--....', '...-..###.-.###.--...', '..-.####.---.###.--..', '.--#####.....####.--.', '.-######....######.-.',
      '-.#####.----.#####.--', '-.#####.-.#.-.#####--', '-.#####.-.#.-.#####.-', '-.#####.-----######.-', '-.#####.-.--.######.-', '-.#####.-..-.######--',
      '-.#####.-.#.-.#####--', '--#####..###..####.--', '.-.###############--.', '.--.####----.####.--.', '..--.###.--.####.--..', '..---.####.###.----..',
      '....---..###..---....', '.....-----------.....',
    ],
    LY: [
      '........-------.......', '......---....----.....', '....---.#######.---...', '...--.####.-.###.---..', '..--.####.---.###.--..', '..--#####.....####.--.',
      '.--######.#########.--', '.-.######-.########.--', '.-.######-.#########.-', '--.######-.#########.-', '--.######-.#########.-', '--.######-.#########.-',
      '.-.######-.#########.-', '.-.######--...######--', '.--######.....#####.--', '.--.###############--.', '..--.####----.####.--.', '...--####.--.####.--..',
      '....--.####.###.---...', '.....---..###..---....', '......-----------.....',
    ],
    // Only the L, the arrow under it and what is lit around them. With all of the disc, any disc would fit.
    LS_DOWN: [
      '......................', '......................', '.........####.........', '......................', '........####..........', '........####..........',
      '......................', '.......#.-.#..........', '.......#.-.#..........', '-.##...#.-.#......##..', '-.##...#.-.#......##..', '-.##...#.-.#......##..',
      '-.##...#.-.#..........', '.......#.-............', '......................', '........######........', '......##.----.##......', '.......##.--.##.......',
      '........##..##........', '......................', '......................',
    ],
    // The same with the arrow over it: push the stick, to hit the ball at mini golf.
    LS_UP: [
      '.......................', '.........####..........', '.......##.--.##........', '......##..--..##.......', '.......#.----.#........', '........######.........',
      '.......#.-.#...........', '-.###..#.-.##....###...', '-.###..#.-.##....###...', '-.###..#.-.##....###...', '-.###..#.-.##....###...', '-.###..#.-.##....###...',
      '.......#.-.##..........', '.......#.-----.#.......', '.......#.......#.......', '........######.........', '........######.........', '........######.........',
      '.........####..........', '.......................', '.......................',
    ],
    // The same of the right stick: pull it back to start a car without its key.
    RS_DOWN: [
      '......................', '......................', '......................', '.........####.........', '......................', '........####..........',
      '......................', '.......#.---..#.......', '.......#.-...-.#......', '.-.##..#.-...-.#..##..', '.-.##..#.----..#..##..', '.-.##..#.-..-..#..##..',
      '.-.##..#.-...-..#.##..', '.......#.-...-..#.....', '......................', '......##......##......', '......##..---..#......', '.......##..-..##......',
      '......................', '......................', '......................',
    ],
    UP: arrows('UP'), DOWN: arrows('DOWN'), LEFT: arrows('LEFT'), RIGHT: arrows('RIGHT'), UD: arrows('UP DOWN'), LR: arrows('LEFT RIGHT'),
  };
  // A PlayStation, as large as in the corner of a 720p picture. From 1080p recordings of a PS5 (1 Jan 2027), but for
  // Y and LS: the triangle is drawn after the other three signs, and L3 is put together from the letters of the others.
  // Both fit the real ones seen since. Of the arrows only the arm that is meant is white, the others are grey in a dark
  // outline. The one that shows down was seen: the other three are that one, turned.
  const playstation = {
    A: [
      '.......--------......', '.....--........-.....', '....-...######..--...', '...-..#########...-..', '..-..############.-..', '.-..#...#####...#..-.',
      '.-.##.--.###.--.##.-.', '-..###.--.#.--.####.-', '-.#####.--.--.#####.-', '-.######.----######.-', '-.######.---.######.-', '-.#####.-----.#####.-',
      '-.####.--...--.####.-', '-..##.--.###.--.###.-', '.-.##.-.#####.-.##..-', '.-..#..#######..#..-.', '..-..###########..-..', '...-..#########..-...',
      '....-...#####...-....', '.....--........-.....', '.......--------......',
    ],
    B: [
      '......---------......', '.....-.........-.....', '...--..######...-....', '..-..##########..-...', '.-..###..---..##..-..', '.-.##.--------.##..-.',
      '-..##---.....--.##.-.', '-.##.--.#####.--##..-', '-.##--.#######--.##.-', '-.#.--########.-.##.-', '-.#.--########.-.##.-', '-.#.--########.-.##.-',
      '-.##--.######.--.#..-', '-.##.--.####.--.##..-', '-..##.--....---###.-.', '.-.###.------..##..-.', '..-.####.....###..-..', '..-...#########..-...',
      '...--...#####...-....', '.....-........--.....', '......--------.......',
    ],
    X: [
      '......---------......', '.....-.........-.....', '....-...######..--...', '...-..##########..-..', '..-...............-..', '.-..#.----------##.-.',
      '.-.##-----------.#..-', '-..##--.#####.--.##.-', '-.###--.######--.##.-', '-.###--#######--.##.-', '-.###--#######--.##.-', '-.###--#######--.##.-',
      '-.###--#######--.##.-', '-..##--.......--.##.-', '.-.##-----------##..-', '.-..#.---------.##.-.', '..-..###########...-.', '...-..#########...-..',
      '....-...#####...--...', '.....--.......--.....', '.......-------.......',
    ],
    Y: [
      '.......--------......', '.....--........-.....', '....-...######..--...', '...-..###...###...-..', '..-..####.-.#####.-..', '.-..####.---.####..-.',
      '.-.####.--.--.####.-.', '-..####.--.--.#####.-', '-.####.--.#.--.####.-', '-.####.-.###.-.####.-', '-.###.--.###.--.###.-', '-.###.-.#####.-.###.-',
      '-.##.--.......--.##.-', '-..#.-----------.##.-', '.-.#.............#..-', '.-..#############..-.', '..-..###########..-..', '...-..#########..-...',
      '....-...#####...-....', '.....--........-.....', '.......--------......',
    ],
    LB: [
      '..------------------.', '.-.###############..-', '.-.################.-', '.-####..#####..####.-', '.-####.-.##.---####.-', '.-####--.##.---.###.-',
      '.-####.-.##..--.###.-', '.-####.-.####--.###.-', '.-####.-.####--.###.-', '.-####.-.####--####.-', '.-.###.--....--####.-', '.-.###.----..--###.-.',
      '..-.###.....######.-.', '...-.###########..-..', '...--...........--...', '.....-----------.....',
    ],
    RB: [
      '..------------------.', '.-.................--', '.-#################.-', '.-#################.-', '-.###.-....###...##.-', '-.###------.#.--.##.-',
      '-.###--...-..---.##.-', '-.###--...-...--.##.-', '-.###------.##.-.##.-', '-.###-----.###.-.##.-', '.-###--..--###.-.##.-', '.-.##--.#--.##.-.##.-',
      '.-.##..##.-.##.-.#.-.', '..-..#####.####.#.-..', '...-...########..-...', '....---........--....', '.......--------......',
    ],
    LT: [
      '......---------.....', '...---.........--...', '..-..##########..-..', '.-..############..-.', '.-.##############.-.', '-.##########...###.-',
      '-.#.-.#####.---.##.-', '-.#.-.####.-----.#.-', '-.#.-.####.-.#.-.#.-', '-.#.-.########.-.#.-', '-.#.-.#######.--##.-', '-.#.-.######.--.##.-',
      '-.#.--..###.--..##.-', '-.#.-----..-----.#.-', '-.#..............#.-', '-.################.-', '-.################.-', '-.################.-',
      '-.################.-', '--................-.', '..----------------..',
    ],
    // R2 from the page of the control scheme (1 Jan 2027). The one before was put together from L2 and the letter of R1,
    // and the real one fell just short of it: 0.86 within, where 0.87 is asked.
    RT: [
      '......---------......', '....--.........--....', '...-..#########..-...', '..-.#############.-..', '.-.###############.-.', '.-.###############.-.',
      '-.#.----.###.---.##.-', '-..------.#.-----.#.-', '-..--...--#.-...-.#.-', '-..--...--#..##.-.#.-', '-..------.####.--.#.-', '-..-----.####.--.##.-',
      '-..--..--###.--..##.-', '-..--.#--.#.----..#.-', '-.#..##.-...-----...-', '-.#################.-', '-.#################.-', '-.#################.-',
      '-.#################.-', '-..................-.', '.------------------..',
    ],
    LS: [
      '......-------.......', '....--.......--.....', '...-..########.--...', '..-.###########..-..', '..-.############.-..', '.-.#....###....##.-.',
      '-.#.-.####.----.##-.', '-.#.-.#####.---.##.-', '-.#.-.#####.---.##.-', '-##.-.#####.---.##.-', '-##.-.######..--.#.-', '-.#.-.#####...--.#.-',
      '-.#.--...#.-----.#.-', '-...-----.#.---.#.-.', '.-.#.....###...##.-.', '..-.############.-..', '..-..##########.-...', '...--..######..-....',
      '.....-.......--.....', '......-------.......',
    ],
    RS: [
      '......-------.......', '....--.......--.....', '...-..########.--...', '..-.###########..-..', '..-.############.-..', '.-.#....###....##.-.',
      '-.#.----...----.##-.', '-.#.--.--...---.##.-', '-.#.-...-.##---###.-', '-##.-----.##---.##.-', '-##.----.###..--##.-', '-.#.-..-.#..##--.#.-',
      '-.#.-.#--..-----##.-', '-.....#.....---.#.-.', '.-.##########.###.-.', '..-.############.-..', '..-..##########.-...', '...--..######..-....',
      '.....-.......--.....', '......-------.......',
    ],
    // The left stick pulled back, as TAKE OFF has it: an arrow under the L, which is moved up for it. The middle of 34
    // pictures of a sea plane on the water, at 720p (1 Jan 2027).
    LS_DOWN: [
      '......---....--.......', '.....-...#####..-.....', '...--.##########.--...', '..--.############.--..', '..-.##############.-..', '.-.################.-.',
      '.-.#####...########.-.', '-.######.-.#########..', '-.######.-.#########.-', '-.######.-.#########.-', '-.######.-.#########.-', '-.######.-.#########.-',
      '-.######.-.#########.-', '-.######.-....######..', '.-######......#####.-.', '.-.######....######.-.', '..-.####.----.####.-..', '..-..###..--.####.--..',
      '...--.###...####.--...', '....--..######..--....', '......--.....---......',
    ],
    VIEW: [
      '......-----------....', '.-----...........---.', '-...#############...-', '-.#################.-', '-.#################-.', '.-.###############.-.',
      '.-.###############.-.', '.-.###############.-.', '.-.###############.-.', '.-.###############-..', '..-.#############.-..', '..-...............-..',
      '...---------------...',
    ],
    UP: [
      '.......-####........', '.......-####........', '.......-####........', '.......-###.........', '...-.....#..........', '------.......-------',
      '-.....-.....--....--', '..++++.-....-.++++--', '..++++.-...--.++++--', '..+++.--..----.++.--', '-------.----.-------', '-----...-.---.-----.',
      '.........+..-.......', '........+++.-.......', '........+++.-.......', '........+++.-.......', '......--....-.......', '.......------.......',
    ],
    DOWN: [
      '.......------.......', '.......-....--......', '.........+++........', '.........+++.-......', '.........+++.-......', '.......-..+.-.......',
      '.-----.---.-...-----', '-------.----.-------', '--.++.----..--.+++.-', '--++++.--...-.++++.-', '--++++.-....-.++++.-', '--....--.....-.....-',
      '-------.......------', '.........-#.....-...', '........-###........', '.......-####........', '.......-####........', '.......-####........',
    ],
    LEFT: [
      '......------.......', '......-------......', '........++.--......', '........+++--......', '........+++--......', '........++.--......',
      '......--..--.......', '.......----.-------', '-###.....----.....-', '-####.....---.+++.-', '-#####.....-.++++.-', '-####......--.+++.-',
      '........---..-...--', '.......-..--..--.-.', '........++.-.......', '........+++--......', '.....--.+++--......', '........+++--......',
      '......-....--......', '......-------......',
    ],
    RIGHT: [
      '......-------.....', '......--....-.....', '......--+++.-.....', '......--+++.--....', '......--+++.-.....', '.........++.-.....',
      '.-.--..--..-......', '--...-..---.......', '..+++.--......####', '..++++.-.....#####', '.............-####', '-.....----.....###',
      '-------.----......', '.......--..--.....', '......--.++.-.....', '......--+++.-.....', '......--+++.-.....', '......--.++.-.....',
      '......-------.....', '.......------.....',
    ],
    // Up and down both white, to zoom: the middle of 38 pictures of it in binoculars (1 Jan 2027). All around it is black
    // there, so its outline is put where that of the others was seen: right around a grey arm.
    UD: [
      '........####........', '........####........', '........####........', '.........###........', '..........#.........', '-------.......------',
      '..+++.--.....-..++.-', '..++++.-....-.+++++.', '..+++++-....-.+++++.', '..++++.-....-.+++++.', '-.....-......-.....-', '.-----........-----.',
      '........-##.........', '.......-####........', '.......-####........', '.......-####........', '........-###........',
    ],
    // Options, which pauses: a slanted white bar under three thin lines. At 720p the stream blurs those into one grey, =.
    // The middle of 23 pictures of the page of the control scheme (1 Jan 2027).
    MENU: [
      '...------.', '....====.-', '.-.======-', '.--=====.-', '.-.======-', '.--=====.-',
      '.-.======-', '..-.===..-', '..--.....-', '..-.####.-', '..-.####.-', '.-.#####.-',
      '.-.#####.-', '.-.#####.-', '...#####.-', '-.#####...', '-.#####.-.', '-..####.-.',
      '--..##..-.', '.......-..', '...----...',
    ],
  };
  const shapes = Object.entries(ps ? playstation : drawings).map(([button, rows]) => {
    // The search starts from a lit point with the outline to its left, in the middle of the left edge.
    const starts = rows.flatMap((row, y) => { const [edge] = row.match(/^\.*-\.?[#+]/) ?? ['']; return edge ? [{ x: edge.length - 1, y }] : []; });
    const edges = Object.values(Object.groupBy(starts, ({ x }) => x)).sort((a, b) => a[0].x - b[0].x);
    // The wide top of a stick is three rows, and one can be lost between two of the picture: what is under it is higher.
    const edge = edges[0].length > 3 ? edges[0] : edges.reduce((best, other) => (other.length > best.length ? other : best));
    const from = edge[edge.length >> 1];
    const level = { '#': 1, '=': 0.65, '+': 0.41, '-': 0 }, base = level[rows[from.y][from.x]];
    // Points that follow one another are far apart, so that a few of them are enough to rule a place out.
    const points = rows.flatMap((row, y) => [...row].flatMap((c, x) => (c === '.' ? [] : [{ x: x - from.x, y: y - from.y, want: level[c] }])))
      .map((p, i) => [(i * 0.618034) % 1, p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
    const n = points.length;
    // Not the outline, which takes on what is behind the button: what is lit, and a letter between lit points.
    // Of an arrow of a PlayStation: all but its white arm, which any white dot is like. The grey arms in their outlines tell.
    const cross = !!ps && /^(UP|DOWN|LEFT|RIGHT|UD)$/.test(button);
    const inside = points.map(({ x, y, want }) => { const row = rows[y + from.y], at = x + from.x; return cross ? want < 1 : want > 0 || (row.slice(0, at).includes('#') && row.slice(at).includes('#')); });
    const weigh = (levels) => {
      const mean = levels.reduce((sum, level) => sum + level, 0) / n;
      return { want: Float32Array.from(levels, (level) => level - mean), spread: Math.hypot(...levels.map((level) => level - mean)) };
    };
    const reach = (side) => [Math.floor(1.12 * Math.min(...points.map((p) => p[side]))) - 2, Math.ceil(1.12 * Math.max(...points.map((p) => p[side]))) + 2];
    return {
      button, n, inside, across: reach('x'), along: reach('y'), xs: Int16Array.from(points, (p) => p.x), ys: Int16Array.from(points, (p) => p.y),
      least: Float32Array.from(points, ({ want }) => 0.72 * want / base), most: Float32Array.from(points, ({ want }) => (want ? 1.35 * want : 0.45 * Math.max(base, 0.6)) / base),
      up: weigh(points.map(({ want }) => want)), down: weigh(points.map(({ want }) => Math.ceil(want))),       // an arrow that is down is all white
      // Every letter on a disc is somewhat like a stick with arrows, 5% wrong, and to look closer takes long. That one has 1%.
      slack: /^(RY|LY|RS_DOWN|LS_DOWN|LS_UP)$/.test(button) ? 0.03 : 0.1,
      // On a PlayStation most of a drawing is white, as any disc or dot is: what is `inside` has to fit too. The pad to touch has nothing there.
      told: !!ps && button !== 'VIEW', cross,
      arrow: /^(UP|DOWN|LEFT|RIGHT|UD|LR)$/.test(button), bright: button === 'LR', lit: points.filter(({ want }) => want === 1), x: (rows[0].length - 1) / 2 - from.x, y: (rows.length - 1) / 2 - from.y, size: rows.length, wide: rows[0].length,
    };
  });

  // Green approximates luminance for gray buttons.
  function matchPrompts(rgba, width, height, known = []) {
    const matches = [];
    const grey = new Uint8Array(width * height);
    for (let i = 0; i < grey.length; i++) grey[i] = rgba[4 * i + 1];
    const gray = (x, y) => grey[y * width + x];
    // The stick in the ring of a lock, at the right angle: it pulses, 253 216 233 to 253 194 216.
    const pink = (i) => rgba[i + 1] > 180 && rgba[i] > rgba[i + 2] && rgba[i + 2] > rgba[i + 1] && rgba[i] - rgba[i + 1] < 70;
    const tint = (i) => Math.abs(rgba[i] - rgba[i + 1]) + Math.abs(rgba[i + 2] - rgba[i + 1]);
    function sample(x, y) {
      const i = Math.floor(x), j = Math.floor(y);
      const u = x - i, v = y - j;
      return (1 - v) * ((1 - u) * gray(i, j) + u * gray(i + 1, j)) +
        v * ((1 - u) * gray(i, j + 1) + u * gray(i + 1, j + 1));
    }

    const grid = new Float32Array(64);
    function classify(x, y, size, only, aside = 0, cap = 255) {
      let sum = 0, squares = 0;
      for (let i = 0; i < grid.length; i++) {
        const value = Math.min(cap, sample(x + aside + (i % 8 - 3.5) * size / 18, y + ((i >> 3) - 3.5) * size / 18));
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
      // An upright line can resemble an L, and the lines of the menu button are thin. Where the same button just
      // was, 0.8 will do: of 16,000 places without one, 4 at most come to that.
      if (score < ({ L: 0.93, MENU: 0.78 }[button] ?? (only ? 0.8 : 0.87)) || (only && button !== only)) return;
      // Letters are black, 0.49 of the disc at most when the stream washes them out. Wires that cross in a fence are 0.67.
      if (!only && button !== 'MENU') { const by = [...grid].sort((a, b) => a - b); if (by[3] > by[60] * 0.58) return; }
      // So little is asked of the menu button that a lamp or a railing can do. Its disc has no colour: 10 at most, a violet lamp 25.
      // Nor has one in two shades, unlike the sign of a restaurant on the small map.
      if ((button === 'MENU' || cap < 255) && ring.filter(([dx, dy]) => tint(4 * (Math.round(y + dy * size * 0.39) * width + Math.round(x + dx * size * 0.39))) > 17).length >= 8) return;
      add({ button, x, y, size, wide: size, score });
    }

    /** 0 when there is no disc. How bright to take it at most: what is behind someone is drawn 187 instead of 250, and then all of it is as if behind them. */
    function isDisc(x, y, size, known) {
      let lo = 255, hi = 0, light = 0;
      for (const [dx, dy] of ring) {
        const value = gray(Math.round(x + dx * size * 0.39), Math.round(y + dy * size * 0.39));
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
        if (lo < 43 || hi - lo > hi * 0.42) return 0;
        if (known) continue;
        let out = gray(Math.round(x + dx * size * 0.56), Math.round(y + dy * size * 0.56));
        // Brighter than the button: the land of the map behind a grey one. Its thin outline is just inside of there.
        if (out > value) out = gray(Math.round(x + dx * size * 0.5), Math.round(y + dy * size * 0.5));
        if (value - out <= 20 && ++light > 4) return 0;
      }
      return hi > 200 && hi - lo > 45 ? lo : 255;
    }

    /** How well a drawing fits from (left, top): the best of `best` and the places around it, `step` apart, in some sizes. */
    function closer({ n, xs, ys }, { want, spread }, left, top, best, scales, step, reach = 1, cap = 255) {
      const { dx: cx, dy: cy } = best;
      for (const scale of scales) {
        for (let dx = cx - reach * step; dx <= cx + reach * step; dx += step) {
          for (let dy = cy - reach * step; dy <= cy + reach * step; dy += step) {
            let sum = 0, squares = 0, dot = 0;
            for (let j = 0; j < n; j++) {
              const x = left + dx + xs[j] * scale, y = top + dy + ys[j] * scale, i = x | 0, k = y | 0, u = x - i, at = k * width + i;
              const value = Math.min(cap, (1 - y + k) * ((1 - u) * grey[at] + u * grey[at + 1]) + (y - k) * ((1 - u) * grey[at + width] + u * grey[at + width + 1]));
              sum += value; squares += value * value; dot += value * want[j];
            }
            const score = dot / (spread * Math.sqrt(Math.max(1, squares - sum * sum / n)));     // 1: where it is all the same, rounding is not a fit
            if (score > best.score) best = { score, scale, dx, dy };
          }
        }
      }
      return best;
    }
    const none = { score: 0, scale: 1, dx: 0, dy: 0 };
    /** How well what is inside of the outline fits there. */
    function filling({ n, xs, ys, least, inside }, left, top, scale) {
      let count = 0, v1 = 0, v2 = 0, w1 = 0, w2 = 0, dot = 0;
      for (let i = 0; i < n; i++) {
        if (!inside[i]) continue;
        const v = sample(left + xs[i] * scale, top + ys[i] * scale), w = least[i];
        count += 1; v1 += v; v2 += v * v; w1 += w; w2 += w * w; dot += v * w;
      }
      return (dot - v1 * w1 / count) / Math.sqrt(Math.max(1, (v2 - v1 * v1 / count) * (w2 - w1 * w1 / count)));
    }

    /**
     * Whether one of the other buttons has its left edge here. Most places are ruled out by a few points,
     * give or take a pixel. For the rest, find the exact place and size.
     */
    function shape(left, top, light, washed) {
      for (const drawing of shapes) {
        const { button, n, across, along, xs, ys, least, most, up, arrow, lit, x, y, size, wide, slack, told, cross } = drawing;
        if (left + across[0] < 0 || left + across[1] >= width || top + along[0] < 0 || top + along[1] >= height) continue;
        // The arm of an arrow of a PlayStation is white: the shelves of a gun shop, half as bright, were as like one as the arrow itself.
        if (cross && light < 200) continue;
        const at = top * width + left;
        // A grey button on something brighter, as on the sea of the map: its thin outline takes on some of that.
        // So does that of the arrow to both sides, when what is behind is brighter than its grey arms: FILTER in the camera of the phone.
        const pale = light < 130 ? grey[at - 4] > light : drawing.bright && light > 200 && grey[at - 4] > 0.41 * light;
        // A road on the map is twice as bright as the button, and would count for more than the drawing itself.
        const cap = pale && !arrow ? light * 1.1 : 255;
        if (drawing.width !== width) Object.assign(drawing, { width, offsets: Int32Array.from(xs, (x, i) => Math.round(ys[i] * 1.06) * width + Math.round(x * 1.06)) });
        const { offsets } = drawing;
        let wrong = 0, i = 0;
        // Most of the time goes here, so it is all written out.
        for (; i < n; i++) {
          if (pale && arrow && !least[i]) continue;             // the outline can be missing there
          const k = at + offsets[i], low = least[i] * light, high = pale && !least[i] ? 0.85 * light : most[i] * light;
          let v = grey[k];
          if (v >= low && v <= high) continue;
          v = grey[k - 1]; if (v >= low && v <= high) continue;
          v = grey[k + 1]; if (v >= low && v <= high) continue;
          v = grey[k - width]; if (v >= low && v <= high) continue;
          v = grey[k + width]; if (v >= low && v <= high) continue;
          if (++wrong > 2 + i * slack) break;
        }
        if (i < n) continue;
        let best = closer(drawing, up, left, top, none, [pale ? 1 : 1.06], 1, 1, cap);
        if (best.score < (pale ? 0.5 : 0.6)) continue;
        best = closer(drawing, up, left, top, best, [0.96, 1, 1.12], 0.5, 1, cap);
        const { score, scale, dx, dy } = closer(drawing, up, left, top, best, [best.scale], 0.5, 1, cap);
        const cx = left + dx + x * scale, cy = top + dy + y * scale, middle = 4 * (Math.round(cy) * width + Math.round(cx));
        // The whole stick, R, is not unlike the one with arrows. The stick pulled back is 0.99 in a recording, L without
        // the arrow 0.83, and black text on white 0.89 at most. And buttons have no colour, unlike a small square on a map.
        // The right one comes to 0.988, and the slots in the posts of a gun shop to 0.947.
        // One this dark is in a dark corner and comes to 0.89. The bars before the window of a shop come to 0.81.
        // Left and right together are 0.94, and two of the dots that count the pages of a panel 0.79.
        const stick = button === 'LS' || button === 'RS';
        // An arrow on something brighter, with its outline missing on some sides, fits to 0.65 at least. What is inside of
        // the outline then comes to 0.995, and things that are not an arrow to 0.973.
        // On bright land it is 0.98 at least, and in the m of a large "am" 0.87.
        // The leg of a 4 in the money, on a wall as grey as the other arms, comes to 0.78 with 0.952 inside.
        // The arrow to both sides comes to 0.798 there.
        // Of a grey stick on a road of the map it is 0.70 at least, and of things in the scene 0.51 at most.
        const inner = pale && (arrow || stick) && score > 0.6 ? filling(drawing, left + dx, top + dy, scale) : 0;
        if (score < (pale && light > 200 ? 0.76 : inner > (stick ? 0.6 : 0.985) ? 0.6 : pale && (stick || (washed && inner < 0.95)) ? Infinity : { RY: 0.93, LY: 0.93, LS_DOWN: 0.94, LS_UP: 0.94, RS_DOWN: 0.982 }[button] ?? (light < 80 ? 0.85 : button === 'LR' && !pale ? 0.87 : pale ? (arrow && inner < 0.965 ? 0.8 : 0.74) : 0.77)) || (tint(middle) > 40 && !cross)) continue;      // the arrows of a PlayStation show what is behind in their middle
        // The lit arm is white: 7 more blue than red at most in the stream. The dot of a place on the map: 26.
        const blue = ({ x: px, y: py }) => { const k = 4 * (Math.round(top + dy + py * scale) * width + Math.round(left + dx + px * scale)); return rgba[k + 2] - rgba[k]; };
        if (arrow && lit.reduce((sum, point) => sum + blue(point), 0) > 16 * lit.length) continue;
        // A grey one has no colour either, 15 at most. White squares in the shade and a branch before a wall: 28 and 33.
        if (pale) {
          let colour = 0, count = 0;
          for (let j = 0; j < n; j++) if (drawing.inside[j]) { colour += tint(4 * (Math.round(top + dy + ys[j] * scale) * width + Math.round(left + dx + xs[j] * scale))); count += 1; }
          if (colour > 21 * count) continue;
        }
        // These are looked at far more closely than a letter on a disc, so they win from one.
        // A PlayStation draws more white than ink, and any white disc or dot is most of a drawing: what is `inside` has to
        // fit too. In a recording of 556 pictures that was 0.88 at least for a button and all of it 0.94; another sign on
        // the same disc came to 0.87 and 0.91, and the corner of a QR code to 0.81 and 0.88. The grey arms of an arrow
        // came to 0.73 and all of it to 0.93; bright things in 3,124 pictures of the game to 0.60 and 0.90. The pad to
        // touch, which has nothing inside, came to 0.98, and white boxes in the phone to 0.954.
        // shortcut: the triangle is drawn, not taken from a picture, so less is asked of it. One page of the game had it since (0.96 and 0.98); ask as much once it is seen to pass in play.
        const sign = told ? filling(drawing, left + dx, top + dy, scale) : score;
        if (ps) {
          const [within, whole] = cross ? [0.65, 0.915] : button === 'Y' ? [0.75, 0.85] : button === 'VIEW' ? [0, 0.965] : [0.87, 0.92];
          // On something bright, as the arm of a man in a fight, the thin outline is lost and all of it fits less: 0.897 and 0.905
          // for the square to press there, with 0.92 and 0.94 inside (two pictures at 720p, 1 Jan 2027). What is inside then tells alone.
          const bare = /^[ABX]$/.test(button) && sign >= 0.91 && score >= 0.88;
          if ((sign < within || score < whole) && !bare) continue;
        }
        add({ button, x: cx, y: cy, size: size * scale, wide: wide * scale, score: (cross ? score : sign) + 1 });
      }
    }
    function hold({ x, y, wide }) {
      const around = ring.map(([dx, dy]) => [x + dx * 12.6, y + dy * 12.6, x + dx * 15, y + dy * 15])
        .filter(([, , u, v]) => u >= 0 && v >= 0 && u < width - 1 && v < height - 1);
      const brighter = around.filter(([a, b, u, v]) => sample(a, b) > sample(u, v) + 15).length;
      const filled = () => {
        let lit = 0;                                          // grey, 105 to 125, turns white
        for (let i = 0; i < 64; i++) lit += sample(x + 12.6 * Math.cos(i * Math.PI / 32), y + 12.6 * Math.sin(i * Math.PI / 32)) > 180;
        return lit / 64;
      };
      // The l and the d of "hold" are the only tall letters this far apart.
      const row = Math.round(y) - 5, end = Math.round(x - wide / 2) - 4;
      const lit = (i) => gray(i, row) > gray(i, row - 4) + 40;
      const run = (from, on) => { let i = from; while (from - i < 12 && lit(i) === on) i--; return from - i; };
      const said = () => { const space = run(end, false), stem = run(end - space, true), gap = run(end - space - stem, false); return space < 7 && stem < 4 && gap > 7 && gap < 10; };
      const told = {};
      if (around.length > 9) told.ring = brighter > around.length * 0.85;
      if (around.length === ring.length) told.held = filled();
      if (end >= 36 && row >= 4) told.said = said();
      return told;
    }
    /** Whether the button cannot be used: the game draws it grey, 103 instead of 250 at 720p. */
    function greyed({ x, y, size, wide }) {
      // Only the middle of it, where what is behind does not show.
      for (let v = Math.round(y - size * 0.3); v <= y + size * 0.3; v++) {
        for (let u = Math.round(x - wide * 0.3); u <= x + wide * 0.3; u++) if (Math.max(gray(u, v), rgba[4 * (v * width + u)]) > 176) return false;     // or pink, in a lock
      }
      return true;
    }
    /** Of several matches in one place, keep the best. Buttons do not overlap. */
    function add(match) {
      const { x, y, size, wide, score } = match;
      const index = matches.findIndex((m) => Math.abs(m.x - x) < (m.wide + wide) * 0.4 && Math.abs(m.y - y) < (m.size + size) * 0.4);
      if (index >= 0 && matches[index].score >= score) return;
      matches[index < 0 ? matches.length : index] = match;
    }

    // Start at a left edge and reject unlikely diameters before testing the full ring.
    for (let y = 8; y < height - 8; y++) {
      for (let left = 2; left < width - 15; left++) {
        const at = width * y + left, light = grey[at];
        // Between two pixels the outline of a grey button takes on so much of bright land that it is hardly darker.
        // And the left edge of a trigger, half of it outline, is hardly brighter than the outline: what is right of it tells.
        const washed = light - grey[at - 1] < 25 && light - grey[at - 2] < 25 && !(grey[at + 1] > 200 && light < 0.6 * grey[at + 1] && grey[at - 1] < 0.92 * light);
        if (rgba[4 * at + 3] === 1) continue;                 // the graphics card has ruled it out, see `sieve`
        if (light < 50 || (washed && !(light < 130 && grey[at - 1] < 0.92 * light && grey[at - 4] > 1.6 * light)) || (tint(4 * at) > 40 && !pink(4 * at))) continue;
        // The others have an upright left edge, or nearly so: lit, with the dark outline beside it, for three rows.
        const inside = grey[at + 1];
        const edge = (k) => Math.abs(grey[k + 1] - inside) < inside * 0.3 && Math.min(grey[k - 1], grey[k - 2]) < inside * (washed ? 0.92 : inside < 130 && grey[k - 4] > inside ? 0.72 : 0.65);
        // On a PlayStation a sign can be so close to the edge of its disc that the white between them is one pixel and a half.
        if (inside > light * (ps ? 0.7 : 0.9) && edge(at) && edge(at - width) && edge(at + width)) shape(left, y, ps ? Math.max(light, inside) : inside, washed);
        // They are 17 to 21 wide. The player on the small map is an arrow on a disc too, not unlike an A, but of 11.
        for (let size = 15; masks.length && size <= 23 && left + size < width; size++) {
          const right = left + size - 2;
          const other = grey[at + size - 2];
          if (Math.abs(other - light) > (Math.min(other, light) > 150 ? 75 : 30) || light - grey[at + size] < 24) continue;
          const x = (left + right) / 2;
          const margin = Math.ceil(size * 0.56);
          if (x < margin || x >= width - margin || y < margin || y >= height - margin) continue;
          const cap = isDisc(x, y, size);
          if (!cap) continue;
          for (const dy of [0, 0.5, -0.5]) {
            classify(x, y + dy, size, undefined, 0, cap);
            classify(x, y + dy, size, 'L', -1, cap);               // its letter can be left of the middle
          }
        }
      }
    }
    // While a button is down it is drawn at 86%, with pale letters and hardly an outline, and an arrow is all
    // white. That is too little to go by anywhere but where the button just was.
    for (const { button, x, y, size, wide, along, pressed } of known) {
      // The stick pulled back has not been seen down, and so little is drawn of it that a B close by would do.
      if (/^(L|R)S_(UP|DOWN)$/.test(button)) continue;
      const drawing = shapes.find((shape) => shape.button === button), room = 0.55 * Math.max(size, wide) + 13;
      if (Math.min(x, y, width - 1 - x, height - 1 - y) < room || matches.some((m) => m.button === button || (!along && Math.hypot(m.x - x, m.y - y) < 12))) continue;
      if (!drawing) {                                         // a disc of 14 or so, told by its letter
        for (let small = 14; small < 17; small++) {
          for (let v = Math.round(y) - 12; v <= y + 12; v++) for (let u = Math.round(x) - 12; u <= x + 12; u++) if (isDisc(u, v, small, true)) classify(u, v, small, button);
        }
        // The stream can wash the pale letter out: a B in a gun shop came to 0.62.
        const there = (small) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => isDisc(Math.round(x) + dx, Math.round(y) + dy, small)));
        if (pressed && !matches.some((m) => Math.hypot(m.x - x, m.y - y) < 12) && [14, 15].some(there)) matches.push({ button, x, y, size: 14, wide: 14, down: true });
        continue;
      }
      const left = x - drawing.x * 0.86, top = y - drawing.y * 0.86;
      let best = none;
      if (along) {
        for (let dx = Math.max(-along, room - x); dx <= Math.min(along, width - 1 - x - room); dx += 2) {
          const at = closer(drawing, drawing.down, left, top, { ...none, dx }, [0.86], 1, 0);
          if (at.score > best.score) best = at;
        }
      } else best = closer(drawing, drawing.down, left, top, none, [0.86], 2, 6);
      best = closer(drawing, drawing.down, left, top, best, [0.84, 0.88, 0.92], 1);
      best = closer(drawing, drawing.down, left, top, best, [best.scale], 0.5);
      if (best.score < (along ? 0.8 : 0.65)) continue;        // in 3,300 pictures 0.86 or more, and 0.77 at most for anything else
      matches.push({ button, x: left + best.dx + drawing.x * best.scale, y: top + best.dy + drawing.y * best.scale, size, wide, down: true });
    }
    return matches.map(({ score, ...match }) => ({ ...match, dim: greyed(match), ...hold(match) }));
  }
  /**
   * For the graphics card, which asks the first questions of `matchPrompts` at every pixel at once: the points of the
   * drawings, `across` and `down` from the left edge with the least and the most light there,
   * the same with what `closer` wants of them, and those around a disc.
   * It may let through too much, but never too little: whatever is left is looked at here as if nothing had been.
   */
  const long = Math.max(...shapes.map(({ n }) => n)), points = new Float32Array(4 * long * shapes.length), fits = points.slice(), discs = new Float32Array(4 * 32 * 9);
  shapes.forEach(({ n, xs, ys, least, most, up }, row) => {
    for (let i = 0; i < n; i++) fits.set([xs[i], ys[i], up.want[i] / up.spread, 0], 4 * (row * long + i));
    for (let i = 0; i < n; i++) points.set([Math.round(xs[i] * 1.06), Math.round(ys[i] * 1.06), least[i], most[i]], 4 * (row * long + i));
  });
  for (let size = 15; size <= 23; size++) {
    const x = size / 2 - 1;
    ring.forEach(([dx, dy], i) => {
      const at = (far) => [Math.round(x + dx * size * far), Math.round(dy * size * far)];
      discs.set([...at(0.39), ...at(0.56), ...at(0.5), 0, 0], 4 * ((size - 15) * 32 + 2 * i));
    });
  }
  matchPrompts.sieve = { points, fits, long, discs, shapes: shapes.flatMap(({ n, slack, arrow, bright }) => [n, slack, bright ? 2 : arrow ? 1 : 0]), ps: !!ps };
  return matchPrompts;
}

/**
 * Writes the player's keys over those buttons. Only the labels cross the bridge from the page;
 * video pixels stay here, outside it. `file`: the text of keys.svg, with a picture for each key.
 */
function createLabels(file) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;color:white;' +
    'font:600 14px/1.3 system-ui,sans-serif;text-align:center;overflow:hidden';
  let previous = '', shown = [], down = new Set();
  const lifted = new Map();                                   // when a key last came up

  // Read once. From then on every label is a copy, sharp at any size, and one that moves is not made again.
  const sheet = file && new DOMParser().parseFromString(file, 'image/svg+xml').documentElement;
  const keys = new Map(Array.from(sheet?.children ?? [], (key) => [key.id, key]));
  const pictures = new Map();
  /** The picture of a key, and how wide it is for its height; null without one. A few letters go side by side. */
  function picture(name) {
    if (pictures.has(name)) return pictures.get(name);
    const parts = (keys.has(name) ? [name] : [...name]).map((part) => keys.get(part)?.cloneNode(true));
    let made = null;
    if (parts.every(Boolean)) {
      const svg = sheet.cloneNode(false);
      let wide = 0;
      for (const part of parts) {
        part.removeAttribute('id');
        part.setAttribute('x', wide);
        part.setAttribute('y', 0);
        wide += Number(part.getAttribute('width'));
        svg.append(part);
      }
      svg.setAttribute('viewBox', `0 0 ${wide} 28`);
      svg.style.cssText = 'display:block;width:100%;height:100%';
      made = { svg, shape: wide / 28 };
    }
    pictures.set(name, made);
    return made;
  }
  /** A white key, as in the prompts of GTA V on PC. */
  function capOf(name) {
    const cap = document.createElement('div'), drawn = picture(name);
    cap.style.cssText = 'height:100%;border-radius:8%;background:#f7f7f7;color:#111;white-space:nowrap;' +
      'font:700 1em system-ui,sans-serif;transition:scale 60ms';
    if (drawn) cap.append(drawn.svg.cloneNode(true));
    else cap.textContent = name;
    return cap;
  }
  /** The label for one. What is behind it shows as an edge around one to be held. */
  function make(name) {
    const node = document.createElement('kbd'), cap = capOf(name);
    node.style.cssText = 'position:absolute;left:0;top:0;box-sizing:border-box;border-radius:8%;will-change:translate';
    node.ariaLabel = name;
    node.append(cap);
    box.append(node);
    return { name, node, cap };
  }
  /**
   * A key goes in while the player presses it, and when the game shows its button going in, `low`. But the
   * picture of the player's own press comes late, and by then the key can be up again. The label of the
   * whole stick, L, has four keys.
   */
  function sink({ name, button, cap, low }) {
    const own = button === 'L' ? [...name] : [name], now = performance.now();
    const echo = own.some((key) => now - lifted.get(key) < 400);
    cap.style.scale = own.some((key) => down.has(key)) || (low && !echo) ? 0.84 : 1;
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
    shown = [];
    previous = text;
  }

  /** `hits` are places in a 720p picture. `about`: what the page of controls is about, see screen.js. */
  function draw(video, hits, labels, about = 'foot') {
    const { videoWidth: w, videoHeight: h } = video;
    const rect = video.getBoundingClientRect();
    let sx = rect.width / w, sy = rect.height / h;
    const fit = getComputedStyle(video).objectFit;
    if (fit === 'contain' || fit === 'cover') sx = sy = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    const x0 = rect.left + (rect.width - w * sx) / 2;
    const y0 = rect.top + (rect.height - h * sy) / 2;
    const unit = sy * h / 720;
    // Every key is as big as any other, whatever the button under it: a bigger one looks more important.
    // 24 in a 720p picture goes over the biggest button of the game, 22 by 21.
    const side = Math.max(17, Math.round(24 * unit));
    const next = [], middle = [];
    // The pages of the pause menu, with LB and RB at the top, tell how to play. What a button does in the
    // game is not what it does in a menu, but for those at the top and the bottom. Shops have tabs as well, and
    // buttons of their own in the last column, at 1248: the text of the pause menu ends at 1222.
    const page = ['LB', 'RB'].every((tab) => hits.some(({ button, y }) => button === tab && y < 90));
    for (const { x, y, button, first, ring, held = 0, said, dim = false, down: low = false } of hits) {
      const set = (page && y > 90 && y < 660 && x < 1236 && labels.game?.[about]) || labels;
      // Two to press together are one key, when there is one that does it: its label goes over both.
      let chord;
      const other = set.chord && hits.find((hit) => hit.button !== button && Math.abs(hit.y - y) < 4 && Math.abs(hit.x - x) < 40 && (chord = set.chord[[button, hit.button].sort().join('+')]));
      if (other) {
        if (other.x < x) continue;
        middle.push([x0 + ((x + other.x) / 2 + 0.5) * sx * w / 1280, y0 + (y + 0.5) * unit]);
        next.push({ name: chord, button, side, wide: Math.round((other.x - x) * sx * w / 1280), edge: 0, held: 0, dim, low });
        continue;
      }
      // One key does whatever the game offers first; see `first` in config.js. But to skip a scene, which is to hold A,
      // is only offered once A is down: that takes the key of A itself.
      const name = (first && !(ring && button === 'A' && set.A) && labels.first) || (!ring && !said && set.tap?.[button]) || set[button];
      if (!name) continue;
      // One to hold has an edge around the key, over the ring of the game, which is 28 wide whatever the button.
      const edge = ring ? Math.round(2.5 * unit) : 0;
      middle.push([x0 + (x + 0.5) * sx * w / 1280, y0 + (y + 0.5) * unit]);
      next.push({ name, button, side, wide: 0, edge, held, dim, low });
    }
    // Buttons to press together stand side by side, no further apart than a key is wide. Their keys get smaller,
    // each as much as the other, and stay `gap` apart; but no smaller than can still be read.
    const gap = Math.max(2, Math.round(3 * unit)), least = Math.round(side * 0.6), close = [];
    for (let i = 0; i < next.length; i++) {
      for (let j = i + 1; j < next.length; j++) {
        const a = next[i], b = next[j];
        const room = Math.round(Math.max(Math.abs(middle[i][0] - middle[j][0]) - (a.wide + b.wide) / 2, Math.abs(middle[i][1] - middle[j][1]))) - a.edge - b.edge - gap;
        if (room >= side) continue;
        close.push([a, b]);
        a.side = b.side = Math.max(least, Math.min(a.side, b.side, room));
      }
    }
    for (let even = false; !even;) {
      even = true;
      for (const [a, b] of close) if (a.side !== b.side) { a.side = b.side = Math.min(a.side, b.side); even = false; }
    }
    next.forEach((key, i) => { key.left = Math.round(middle[i][0] - (key.side + key.wide) / 2); key.top = Math.round(middle[i][1] - key.side / 2); });
    const id = innerWidth + JSON.stringify(next);
    if (previous === id) return;
    previous = id;
    const free = shown;
    shown = next.map(({ name, button, left, top, side, wide, edge, held, dim, low }) => {
      const at = free.findIndex((key) => key.name === name);
      const key = { ...(at < 0 ? make(name) : free.splice(at, 1)[0]), button, low };
      Object.assign(key.node.style, {
        translate: `${left - edge}px ${top - edge}px`, width: `${side + wide + 2 * edge}px`, height: `${side + 2 * edge}px`, padding: `${edge}px`,
        background: edge ? `conic-gradient(#fff ${held}turn,#777 0)` : 'none', boxShadow: edge ? '0 0 0 1px #000a' : 'none',
        filter: dim ? 'brightness(.42)' : 'none',          // white becomes the grey of the game's button
      });
      key.cap.style.boxShadow = edge ? `0 0 0 ${edge * 0.35}px #111` : '0 0 0 1px #0008';
      if (!picture(name)) Object.assign(key.cap.style, { lineHeight: `${side}px`, fontSize: `${Math.min(0.58, 2 / name.length) * side}px` });
      sink(key);
      return key;
    });
    for (const { node } of free) node.remove();
  }

  function label(labels, video, hits, about) {
    if (!labels || hits?.length === 0) {
      if (!previous) return;
      previous = '';
      shown = [];
      box.replaceChildren();
      box.remove();
      return;
    }
    mount();
    if (hits) draw(video, hits, labels, about);
    else legend(labels);
  }
  /** `names`: the keys that are down now. */
  label.press = (names) => {
    const now = performance.now(), before = down;
    down = new Set(names);
    for (const key of before) if (!down.has(key)) lifted.set(key, now);
    shown.forEach(sink);
  };
  /** One key for the key map, as high as a line of its text and as wide as its picture. */
  label.key = (name) => {
    const cap = capOf(name), shape = picture(name)?.shape;
    Object.assign(cap.style, { height: '1.5em', lineHeight: 1.5, boxShadow: '0 0 0 1px #0008' }, shape ? { width: `${Math.max(1, shape) * 1.5}em` } : { padding: '0 .3em' });
    cap.ariaLabel = name;
    return cap;
  };
  return label;
}

if (typeof process !== 'undefined' && process.type === 'renderer') globalThis.padPrompts = { createMatcher, createLabels };
else module.exports = { matchPrompts: createMatcher(), createMatcher, createLabels };
