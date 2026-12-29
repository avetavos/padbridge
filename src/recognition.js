'use strict';

// One Vision request per sample. Source coordinates are relative to 720p,
// destination coordinates also define where each word is allowed to count.
// Leave gutters between regions so adjacent commands don't join together.
const layout = {
  width: 896, height: 576,
  regions: {
    prompt: { left: 280, top: 280, x: 0, y: 0, w: 896, h: 280 },
    card:   { x: 0, y: 296, w: 240, h: 160 }, // relative to the detected map
    menu:   { left: 960, top: 448, x: 256, y: 296, w: 320, h: 272 },
    header: { left: 0, top: 0, x: 592, y: 296, w: 304, h: 88 },
    hint:   { left: 0, top: 184, x: 592, y: 400, w: 304, h: 100 },
  },
};

// Both rows of a vehicle card must match. Don't forward arbitrary OCR text
// (subtitles, names, signs) to the Xbox page, even for the F6 overlay.
const aircraft = {
  BOTTCHER: ['DUSTER', '015A', '020', 'BUZZARD'],
  BUCKINGHAM: ['MAVERICK', 'POLICE MAVERICK', 'SHAMAL', 'SUPERVOLITO', 'SWIFT', 'VOLATUS', 'VALKYRIE'],
  DECKER: ['CRAKE'],
  HAUNERS: ['P 996 LAZER', 'CARGOBOB'],
  LAPWING: ['300 H', 'MALLARD', 'KYLE S MALLARD', 'MAMMATUS', 'NIMBUS', 'STREAMER 216 C'],
  MAMMOTH: ['DODO'],
  NAGASAKI: ['SEA SPARROW'],
};
const vehicles = { ...aircraft, MAIBATSU: ['PENUMBRA FF'], VAPID: ['LOWLINE', 'MONTAGNE XL', 'RIATA'],
  IMPONTE: ['PHOENIX'], FATHOM: ['FR36'] };

function classify(lines) {
  const rows = { prompt: [], card: [], menu: [], header: [], hint: [] };
  for (const line of lines) {
    if (!(line.confidence >= 0.8)) continue;
    const cx = line.x * layout.width, cy = line.y * layout.height;
    const name = line.text.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]+/g, ' ').trim();
    for (const [region, { x, y, w, h }] of Object.entries(layout.regions)) {
      if (cx >= x && cx < x + w && cy >= y && cy < y + h) {
        rows[region].push({ name, x: cx - x, y: cy - y });
        break;
      }
    }
  }
  const header = rows.header.map((r) => r.name);
  const menu = rows.menu.map((r) => r.name.replace(/ [ABXYO]$/, ''));
  const prompt = rows.prompt.map((r) => r.name.replace(/^[ABXYO] /, ''));
  if ((header.includes('HELP') && header.includes('BASICS')) ||
      (header.includes('PROGRESS STATS') && header.includes('GENERAL')) ||
      (header.includes('SERVICES') && header.includes('RESPRAY')) ||
      (menu.includes('KEEP CURRENT') && menu.includes('FIND ANOTHER')) ||
      (menu.includes('SELECT') && menu.includes('EXIT') && menu.includes('REMINDERS'))) return { cue: 'menu' };
  if (menu.includes('CLOSE MENU') && (menu.includes('ADD MARKER') || menu.includes('SET DESTINATION'))) return { cue: 'map' };
  if (['ACCESS', 'SECURITY', 'TRACKER'].every((word) => menu.includes(word))) {
    return { cue: menu.includes('LOCKED') ? 'locked' : 'scan' };
  }
  if (menu.includes('ASPHALT HANDLING') && menu.includes('OFF ROAD HANDLING')) return { cue: 'scan' };
  for (const cue of ['WASTED', 'BUSTED']) {
    if (rows.prompt.some((r) => r.name === cue && Math.abs(r.x - 360) < 150 && r.y < 175)) return { cue: cue.toLowerCase() };
  }
  const action = ['SLIM JIM', 'CLONE KEY', 'SMASH WINDOW', 'BREAK IN'].find((word) => prompt.includes(word));
  if (action) return { cue: 'interaction', action };
  const hint = rows.hint.map((r) => r.name).join(' ');
  const result = /\bHOTWIRE THE VEHICLE\b/.test(hint) ? { cue: 'hotwire' } : {};
  for (const make of rows.card) {
    if (!Object.hasOwn(vehicles, make.name) || Math.abs(make.x - 120) > 35) continue;
    const model = rows.card.find((r) => r.y > make.y + 6 && r.y < make.y + 42 && Math.abs(r.x - make.x) < 30 &&
      vehicles[make.name].includes(r.name.replace(/^\d{2} /, '')));
    if (model) {
      result.vehicle = make.name + ' ' + model.name.replace(/^\d{2} /, '').replace('KYLE S ', "KYLE'S ");
      result.aircraft = Object.hasOwn(aircraft, make.name);
      break;
    }
  }
  return result;
}

// The renderer never gets access to Vision, OCR strings or a general-purpose
// recognition API. Accept just the one fixed crop and never queue behind it.
function createRecognizer(nativeOCR) {
  let busy = false, next = 0;
  return async (pixels) => {
    if (busy || performance.now() < next || !(pixels instanceof Uint8ClampedArray) ||
        pixels.byteLength !== layout.width * layout.height * 4) return null;
    busy = true;
    next = performance.now() + 300;
    try {
      return classify(await nativeOCR.recognize(
        Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), layout.width, layout.height));
    } catch {
      return null;
    } finally {
      busy = false;
    }
  };
}

module.exports = { layout, classify, createRecognizer };
