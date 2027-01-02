'use strict';

/** Every control on the virtual controller, in display order. */
const BUTTONS = [
  { id: 'A', label: 'A' }, { id: 'B', label: 'B' }, { id: 'X', label: 'X' }, { id: 'Y', label: 'Y' },
  { id: 'LB', label: 'LB' }, { id: 'RB', label: 'RB' }, { id: 'LT', label: 'LT' }, { id: 'RT', label: 'RT' },
  { id: 'LS_UP', label: 'ก้านซ้ายขึ้น' }, { id: 'LS_DOWN', label: 'ก้านซ้ายลง' },
  { id: 'LS_LEFT', label: 'ก้านซ้ายไปซ้าย' }, { id: 'LS_RIGHT', label: 'ก้านซ้ายไปขวา' }, { id: 'LS', label: 'กดก้านซ้าย' },
  { id: 'RS_UP', label: 'ก้านขวาขึ้น' }, { id: 'RS_DOWN', label: 'ก้านขวาลง' },
  { id: 'RS_LEFT', label: 'ก้านขวาไปซ้าย' }, { id: 'RS_RIGHT', label: 'ก้านขวาไปขวา' }, { id: 'RS', label: 'กดก้านขวา' },
  { id: 'UP', label: 'D-pad ขึ้น' }, { id: 'DOWN', label: 'D-pad ลง' }, { id: 'LEFT', label: 'D-pad ซ้าย' }, { id: 'RIGHT', label: 'D-pad ขวา' },
  { id: 'VIEW', label: 'View' }, { id: 'MENU', label: 'Menu' }, { id: 'GUIDE', label: 'Xbox' },
];

/** Shortcuts for PadBridge itself; the same in every situation. */
const APP_ACTIONS = [
  { id: 'TOGGLE', label: 'เริ่ม / หยุด', keys: ['F8'] },
  // Not the key left of 1, which changes the language on a Thai Windows.
  { id: 'OVERLAY', label: 'แสดง / ซ่อนผังปุ่ม', keys: ['F10'] },
  { id: 'PLACE', label: 'แก้เอง: เดินเท้า / รถ', keys: ['F1'] },
  { id: 'FLY', label: 'แก้เอง: เครื่องบิน', keys: ['F2'] },
  { id: 'POINTER', label: 'แก้เอง: เมนู', keys: ['F3'] },
  { id: 'PROMPTS', label: 'ป้ายปุ่ม PC บนภาพ / แถบเทียบปุ่ม / ปิด', keys: ['F4'] },
  { id: 'STATS', label: 'แสดง / ซ่อน ping และสถานะเกม', keys: ['F6'] },
  { id: 'CALIBRATE', label: 'วัดความเร็วกล้อง', keys: ['F7'] },
  { id: 'STEER_MODE', label: 'สลับพวงมาลัย: หักสุดทันที / ค่อยๆ หัก', keys: ['BracketRight'] },
];

/**
 * What the player can do, by situation. Keys are those of GTA V on PC wherever it has the command, but one for
 * each: the label over the game shows that one. In lists the mouse points and clicks as well. In play the left
 * hand stays at W A S D and the right one on the mouse.
 * what a command presses follows the Default control scheme of GTA VI on Xbox.
 *
 *   hold    buttons pressed while the key is down
 *   least   keep them down at least this long, ms: a shorter press means something else to the game
 *   tap     buttons pressed for a moment, however long the key is down
 *   step    a notch of the mouse wheel is one short press of its own, as in a list
 *   steps   buttons pressed in sequence, [buttons, ms, scene]: move on early once that is on screen
 *   alone   nothing else reaches the game until those steps are done
 *   aim     used instead while aiming
 *   undo    used instead while the cinematic camera is on
 *   offer   used instead while the game shows `seen`
 *   half    a trigger held half way; the numbers above the letters adjust it
 *   first   press what the game offers first in the bottom right corner, if anything
 *   slot    pick this slot of the weapon wheel, clockwise from the top;  turn: go this many further
 *   move    walking and driving: a key held while the situation changes goes on with its new meaning
 *   opens   what is on screen while the key is down; those keys then come first
 *   ps      what it does on a PlayStation instead, whose pad to touch is a button more
 *
 * `when` tells the player what brings a set of keys up.
 */
const cmd = (id, label, keys, does) => ({ id, label, keys, ...does });
const W = 'KeyW', A = 'KeyA', S = 'KeyS', D = 'KeyD';
const SHIFT = ['ShiftLeft'], CTRL = ['ControlLeft'];
// Holding a direction of the D-pad opens something else than tapping it.
const DPAD_HOLD = 450;
// In the cinematic camera the game offers to drive by itself, but not until the engine is running.
const AUTO_DRIVE = [[['RT'], 150, 'autodrive'], [[], 3500, 'autodrive'], [['B'], 1500]];

const MOVING = [
  cmd('FOCUS', 'Focus', ['CapsLock'], { hold: ['LS', 'RS'] }),
  cmd('LOOK_BACK', 'มองหลัง / ซูมตอนเล็ง', ['KeyC'], { hold: ['RS'] }),
  // On a PlayStation the game has the map where an Xbox has this, and shows no button for it on any page of its scheme.
  cmd('CAMERA', 'เปลี่ยนมุมกล้อง (Xbox เท่านั้น)', ['KeyV'], { hold: ['VIEW'], ps: { hold: [] } }),
  cmd('STICK', 'บิดหรือหมุนของด้วยเมาส์ในมินิเกม (ค้าง)', ['KeyJ'], { stick: true }),
  cmd('HALF_LT', 'เบรกหรือเล็งเบาๆ (ค้าง, 7 ลด 8 เพิ่ม)', ['KeyU'], { half: 'LT' }), cmd('HALF_RT', 'เร่งหรือยิงเบาๆ (ค้าง, 9 ลด 0 เพิ่ม)', ['KeyO'], { half: 'RT' }),
];
const ITEMS = [
  cmd('WEAPONS', 'วงล้ออาวุธ (แตะ = เก็บปืน)', ['Tab'], { hold: ['LB'], opens: 'weapons' }),
  cmd('HEAL', 'กินยา', ['KeyB'], { steps: [[['LB'], 700, 'weapons'], [['LB', 'X'], 100], [['LB'], 100]] }),
  cmd('ARMOR', 'ใช้ขวดหัวใจทอง', ['KeyY'], { steps: [[['LB'], 700, 'weapons'], [['LB', 'Y'], 100], [['LB'], 100]] }),
];
const PARTNER = [
  cmd('PARTNER', 'สั่งคู่หู', ['AltLeft'], { hold: ['RIGHT'], least: DPAD_HOLD, opens: 'partner' }),
  cmd('SWITCH', 'สลับ Jason / Lucia', ['F5'], { steps: [[['RIGHT'], DPAD_HOLD], [['RIGHT', 'RB'], 120], [['RIGHT'], 80]] }),
];
const SYSTEM = [
  // An Xbox has no button for the map. A PlayStation has: its pad to touch, which is sent for View.
  cmd('MAP', 'แผนที่', ['KeyM'], { steps: [[['MENU'], 100], [[], 1500, 'menu'], [['A'], 100], [[], 2500, 'map']], alone: true, ps: { hold: ['VIEW'] } }),
  cmd('PAUSE', 'เมนูของเกม (Esc เปิดได้เสมอ)', [], { hold: ['MENU'] }),
  cmd('GUIDE', 'ปุ่ม Xbox (PlayStation: ชุดปุ่มหน้าเครื่อง)', ['F9'], { hold: ['GUIDE'] }),
  // For whatever the game or the console asks when PadBridge does not know that something is open.
  cmd('CONFIRM', 'ตกลง', ['Enter'], { hold: ['A'] }),
  cmd('CANCEL', 'ย้อนกลับ', ['Backspace'], { hold: ['B'] }),
];
const RADIO = [
  cmd('RADIO', 'วิทยุและเมนูรถ', ['KeyQ'], { hold: ['LEFT'], least: DPAD_HOLD, opens: 'radio' }),
  cmd('RADIO_NEXT', 'สถานีถัดไป', ['WheelDown'], { steps: [[['LEFT'], DPAD_HOLD], [['LEFT', 'RB'], 100], [['LEFT'], 80]] }),
  cmd('RADIO_PREV', 'สถานีก่อนหน้า', ['WheelUp'], { steps: [[['LEFT'], DPAD_HOLD], [['LEFT', 'LB'], 100], [['LEFT'], 80]] }),
];
const slot = (n, label, ...keys) => cmd(`SLOT${n}`, label, keys, { slot: n });

const COMMANDS = {
  foot: {
    name: 'เดินเท้า',
    when: 'ใช้ตอนเดินเท้า ว่ายน้ำ และร่มชูชีพ',
    groups: {
      เคลื่อนที่: [
        cmd('FORWARD', 'เดินหน้า', [W], { hold: ['LS_UP'], move: true }), cmd('BACK', 'ถอยหลัง / งัดประตูรถ (ค้าง)', [S], { hold: ['LS_DOWN'], move: true, offer: { seen: 'pull', hold: ['RS_DOWN'] } }),
        cmd('LEFT', 'ซ้าย', [A], { hold: ['LS_LEFT'], move: true }), cmd('RIGHT', 'ขวา', [D], { hold: ['LS_RIGHT'], move: true }),
        cmd('SPRINT', 'วิ่ง', SHIFT, { hold: ['LS'] }),
        cmd('JUMP', 'กระโดด / ปีน / หลบ', ['Space'], { hold: ['A'] }),
        cmd('CROUCH', 'ย่อ (ค้าง = พัก) / ดำน้ำ', CTRL, { hold: ['B'], offer: { seen: 'water', hold: ['RB'] } }),
        cmd('COVER', 'เข้าที่กำบัง / ดำน้ำ', ['KeyQ'], { hold: ['RB'] }),
        cmd('VEHICLE', 'ขึ้นยานพาหนะ', ['KeyF'], { hold: ['Y'] }),
        cmd('INTERACT', 'โต้ตอบ', ['KeyE'], { hold: ['Y'], first: true }),
      ],
      ต่อสู้: [
        cmd('AIM', 'เล็ง / คุยกับคน', ['Mouse2'], { hold: ['LT'] }),
        cmd('FIRE', 'ยิง / จับ', ['Mouse0'], { hold: ['RT'] }),
        cmd('RELOAD', 'รีโหลด / ต่อย', ['KeyR'], { hold: ['X'] }),
        cmd('THROW', 'จุดระเบิด / ปาระเบิดตอนเล็ง', ['KeyG'], { tap: ['RIGHT'], aim: { steps: [[['RB'], 500]] } }),
        cmd('SHOULDER', 'สลับไหล่ตอนเล็ง', ['KeyX'], { aim: { tap: ['LEFT'] } }),
      ],
      อาวุธและไอเทม: [
        ...ITEMS,
        cmd('NEXT', 'อาวุธถัดไป', ['WheelDown'], { turn: 1 }),
        cmd('PREV', 'อาวุธก่อนหน้า', ['WheelUp'], { turn: -1 }),
        // The numbers of GTA V's weapon types. The four kinds of long gun share the two places there are.
        slot(2, 'มือเปล่า', 'Digit1'), slot(5, 'อาวุธประชิด', 'Digit2'), slot(6, 'ปืนยาว 1', 'Digit3'), slot(4, 'ปืนยาว 2', 'Digit4'),
        slot(7, 'ระเบิด', 'Digit5'), slot(0, 'ปืนพก 1', 'Digit6'), slot(1, 'ปืนพก 2', 'Digit7'), slot(3, 'กล้องส่องทางไกล', 'Digit0'),
      ],
      'กล้อง มือถือ เมนู': [
        ...MOVING,
        cmd('PHONE', 'มือถือ (ค้าง = สแกน WAiNK)', ['KeyT'], { hold: ['UP'], opens: 'phone' }),
        cmd('HUD', 'แผนที่ย่อและเวลา (ค้าง = นำทางด่วน)', ['KeyZ'], { hold: ['DOWN'], opens: 'markers' }),
        cmd('RADIO', 'วิทยุหูฟัง', ['ArrowLeft'], { hold: ['LEFT'], opens: 'radio' }),
        cmd('DPAD_RIGHT', 'จุดระเบิด (ค้าง = สั่งคู่หู)', ['ArrowRight'], { hold: ['RIGHT'], opens: 'partner', spare: true }),
        ...PARTNER, ...SYSTEM,
      ],
    },
  },
  drive: {
    name: 'รถและเรือ',
    when: 'สลับให้เองเมื่อขึ้นรถ มอเตอร์ไซค์ จักรยาน สกูตเตอร์ หรือเรือ',
    groups: {
      ขับขี่: [
        cmd('GAS', 'เร่ง', [W], { hold: ['RT'], move: true }), cmd('BRAKE', 'เบรก / ถอย / ต่อสายสตาร์ทรถ (ค้าง)', [S], { hold: ['LT'], move: true, offer: { seen: 'pull', hold: ['RS_DOWN'] } }),
        cmd('LEFT', 'เลี้ยวซ้าย', [A], { hold: ['LS_LEFT'], move: true }), cmd('RIGHT', 'เลี้ยวขวา', [D], { hold: ['LS_RIGHT'], move: true }),
        cmd('LEAN_FORWARD', 'โน้มไปหน้า / แขนรถยก', SHIFT, { hold: ['LS_UP'] }), cmd('LEAN_BACK', 'โน้มไปหลัง / แขนรถยก', CTRL, { hold: ['LS_DOWN'] }),
        cmd('HANDBRAKE', 'เบรกมือ / ปั่นเร็ว', ['Space'], { hold: ['A'] }),
        cmd('VEHICLE', 'ลงยานพาหนะ', ['KeyF'], { hold: ['Y'] }),
        cmd('HORN', 'แตร / ไนตรัส', ['KeyE'], { hold: ['LS'] }),
        cmd('LIGHTS', 'ไฟหน้า', ['KeyH'], { tap: ['B'] }),
        cmd('SIGNAL_LEFT', 'ไฟเลี้ยวซ้าย (ค้าง = เมนูรถ)', ['ArrowLeft'], { hold: ['LEFT'], opens: 'radio', spare: true }), cmd('SIGNAL_RIGHT', 'ไฟเลี้ยวขวา (ค้าง = สั่งคู่หู)', ['ArrowRight'], { hold: ['RIGHT'], opens: 'partner', spare: true }),
        cmd('CINEMATIC', 'เปิด / ปิดกล้องภาพยนตร์', ['KeyR'], { steps: [[['DOWN'], DPAD_HOLD], [['DOWN', 'MENU'], 120], [['DOWN'], 80]], undo: { steps: [[['DOWN'], 900]] } }),
        cmd('AUTO_DRIVE', 'เริ่ม / หยุดขับอัตโนมัติไปจุดหมาย', ['KeyN'], { steps: [[['DOWN'], DPAD_HOLD], [['DOWN', 'MENU'], 120], [[], 1500, 'cinema'], ...AUTO_DRIVE], undo: { steps: AUTO_DRIVE } }),
      ],
      ต่อสู้: [
        cmd('FIRE', 'ยิงจากรถ', ['Mouse0'], { hold: ['RB'] }),
        cmd('DRAW', 'ชัก / เก็บปืน', ['Mouse2'], { tap: ['LB'] }),
        cmd('DUCK', 'ก้มหลบ', ['KeyX'], { hold: ['B'], least: 500 }),
        cmd('MELEE', 'ฟาดประตู / ถีบ', ['KeyG'], { hold: ['X'] }),
        ...ITEMS,
      ],
      วิทยุ: RADIO,
      'กล้อง มือถือ เมนู': [
        ...MOVING,
        cmd('PHONE', 'มือถือ (ค้าง = โต้ตอบ)', ['KeyT'], { hold: ['UP'], opens: 'phone' }),
        cmd('HUD', 'น้ำมันและสภาพรถ (ค้าง = นำทางด่วน)', ['KeyZ'], { hold: ['DOWN'], opens: 'markers' }),
        ...PARTNER, ...SYSTEM,
      ],
    },
  },
  fly: {
    name: 'เครื่องบิน',
    when: 'สลับให้เองเมื่อขึ้นเครื่องบินหรือเฮลิคอปเตอร์',
    groups: {
      บังคับเครื่อง: [
        cmd('GAS', 'เพิ่มกำลัง', [W], { hold: ['RT'], move: true }), cmd('BRAKE', 'ลดกำลัง', [S], { hold: ['LT'], move: true }),
        cmd('LEFT', 'หันหัวซ้าย', [A], { hold: ['X'], move: true }), cmd('RIGHT', 'หันหัวขวา', [D], { hold: ['B'], move: true }),
        cmd('PITCH_DOWN', 'กดหัวลง', ['ArrowUp'], { hold: ['LS_UP'] }), cmd('PITCH_UP', 'เชิดหัวขึ้น', ['ArrowDown'], { hold: ['LS_DOWN'] }),
        cmd('ROLL_LEFT', 'เอียงซ้าย', ['ArrowLeft'], { hold: ['LS_LEFT'] }), cmd('ROLL_RIGHT', 'เอียงขวา', ['ArrowRight'], { hold: ['LS_RIGHT'] }),
        cmd('MOUSE_FLY', 'ค้างแล้วบังคับด้วยเมาส์', ['Mouse0'], { yoke: true }),
        cmd('GEAR', 'เก็บ / กางล้อ', ['KeyG'], { hold: ['LS'] }),
        cmd('VEHICLE', 'ลงจากเครื่อง', ['KeyF'], { hold: ['Y'] }),
      ],
      // A scene is skipped by holding A, which no key is for in a plane: there the key that fires does it.
      ต่อสู้: [cmd('FIRE', 'ยิง / ข้ามฉากเนื้อเรื่อง (ค้าง)', ['Space'], { hold: ['RB'], offer: { seen: 'cinema', hold: ['A'] } }), ...ITEMS],
      วิทยุ: RADIO,
      'กล้อง มือถือ เมนู': [
        ...MOVING,
        cmd('PHONE', 'มือถือ', ['KeyT'], { hold: ['UP'], opens: 'phone' }),
        cmd('HUD', 'น้ำมันและสภาพเครื่อง (ค้าง = นำทางด่วน)', ['KeyZ'], { hold: ['DOWN'], opens: 'markers' }),
        ...PARTNER, ...SYSTEM,
      ],
    },
  },
  menu: {
    name: 'เมนู',
    when: 'สลับให้เองเมื่อเกมเปิดเมนู ร้านค้า หรือรายการให้เลือก ขยับเมาส์เพื่อเลื่อนได้',
    groups: {
      เมนูและรายการ: [
        cmd('UP', 'ขึ้น', [W, 'WheelUp'], { hold: ['UP'] }), cmd('DOWN', 'ลง', [S, 'WheelDown'], { hold: ['DOWN'] }),
        cmd('LEFT', 'ซ้าย / ลดค่า', [A], { hold: ['LEFT'] }), cmd('RIGHT', 'ขวา / เพิ่มค่า', [D], { hold: ['RIGHT'] }),
        cmd('SELECT', 'เลือก', ['Enter', 'Mouse0'], { hold: ['A'] }),
        cmd('BACK', 'ย้อนกลับ', ['Backspace', 'Mouse2'], { hold: ['B'] }),
        cmd('OPTION', 'คำสั่งเสริม 1 เช่น RESTORE DEFAULT', ['Space', 'Mouse1'], { hold: ['X'] }), cmd('OPTION2', 'คำสั่งเสริม 2 เช่น RESTORE ALL', ['KeyF'], { hold: ['Y'] }),
        cmd('PREV_TAB', 'แท็บก่อนหน้า', ['KeyQ'], { hold: ['LB'] }), cmd('NEXT_TAB', 'แท็บถัดไป', ['KeyE'], { hold: ['RB'] }),
        cmd('RT', 'คำสั่งเสริม 3', ['PageUp'], { hold: ['RT'] }), cmd('LT', 'คำสั่งเสริม 4', ['PageDown'], { hold: ['LT'] }),
        // As on the map, which has lists over it with the same two commands.
        cmd('RS', 'คำสั่งเสริม 5 เช่น PAUSE PREVIEW', ['KeyV'], { hold: ['RS'] }), cmd('LS', 'คำสั่งเสริม 6', ['KeyC'], { hold: ['LS'] }),
        cmd('STICK', 'เลื่อนหรือหมุนด้วยเมาส์ (ค้าง)', ['KeyJ'], { stick: true }),
        cmd('PAUSE', 'ปิดเมนู', ['KeyP'], { hold: ['MENU'] }), cmd('GUIDE', 'ปุ่ม Xbox (PlayStation: ชุดปุ่มหน้าเครื่อง)', ['F9'], { hold: ['GUIDE'] }),
      ],
    },
  },
  map: {
    name: 'แผนที่',
    when: 'สลับให้เองเมื่อเปิดแผนที่ใหญ่ ขยับเมาส์เพื่อเลื่อนแผนที่',
    groups: {
      แผนที่: [
        cmd('FORWARD', 'เลื่อนขึ้น', [W], { hold: ['LS_UP'] }), cmd('BACK', 'เลื่อนลง', [S], { hold: ['LS_DOWN'] }),
        cmd('LEFT', 'เลื่อนซ้าย', [A], { hold: ['LS_LEFT'] }), cmd('RIGHT', 'เลื่อนขวา', [D], { hold: ['LS_RIGHT'] }),
        cmd('ZOOM_IN', 'ซูมเข้า', ['WheelUp'], { hold: ['RT'], least: 150 }), cmd('ZOOM_OUT', 'ซูมออก', ['WheelDown'], { hold: ['LT'], least: 150 }),
        cmd('SELECT', 'ตั้ง / ลบจุดหมาย', ['Mouse0', 'Enter'], { hold: ['A'] }),
        cmd('MARKER', 'ปักหมุด', ['Mouse1', 'Space'], { hold: ['X'] }),
        cmd('INVITE', 'ชวน Lucia หรือ Jason', ['KeyF'], { hold: ['Y'] }),
        cmd('PREV_FILTER', 'หมวดก่อนหน้า', ['ArrowUp'], { hold: ['UP'] }), cmd('NEXT_FILTER', 'หมวดถัดไป', ['ArrowDown'], { hold: ['DOWN'] }),
        cmd('PREV_PLACE', 'ที่ก่อนหน้าในหมวด', ['ArrowLeft'], { hold: ['LEFT'] }), cmd('NEXT_PLACE', 'ที่ถัดไปในหมวด', ['ArrowRight'], { hold: ['RIGHT'] }),
        cmd('RECENTER', 'กลับมาที่ตัวละคร', ['KeyC'], { hold: ['LS'] }), cmd('VIEW', 'มุมมอง 2D / 3D', ['KeyV'], { hold: ['RS'] }),
        cmd('PREV_TAB', 'แท็บก่อนหน้า', ['KeyQ'], { hold: ['LB'] }), cmd('NEXT_TAB', 'แท็บถัดไป', ['KeyE'], { hold: ['RB'] }),
        // B is on no button of the mouse, so that a stray click does not leave the map. Escape sends it too; see onEscape() in preload.js.
        cmd('LEAVE', 'ย้อนกลับหนึ่งขั้น เช่นกลับไปเมนูที่เปิดแผนที่', ['Backspace'], { hold: ['B'] }),
        cmd('CLOSE', 'ปิดแผนที่ กลับเข้าเกม / ปิดรายการบนแผนที่', ['KeyM'], { hold: ['MENU'], ps: { hold: ['B'] } }), cmd('GUIDE', 'ปุ่ม Xbox (PlayStation: ชุดปุ่มหน้าเครื่อง)', ['F9'], { hold: ['GUIDE'] }),
      ],
    },
  },
  // Outside the game: Home, the guide, the store, other apps, and the pages of a PlayStation. Everything a controller has.
  xbox: {
    name: 'Xbox',
    when: 'สลับให้เองเมื่อออกจากเกมไปหน้า Home, Guide, Store หรือแอปอื่น บน PlayStation กด F9 เพื่อสลับเอง ขยับเมาส์เพื่อเลื่อนได้',
    groups: {
      เลื่อนและเลือก: [
        cmd('UP', 'ขึ้น', ['ArrowUp', 'WheelUp'], { hold: ['UP'] }), cmd('DOWN', 'ลง', ['ArrowDown', 'WheelDown'], { hold: ['DOWN'] }),
        cmd('LEFT', 'ซ้าย', ['ArrowLeft'], { hold: ['LEFT'] }), cmd('RIGHT', 'ขวา', ['ArrowRight'], { hold: ['RIGHT'] }),
        cmd('SELECT', 'เลือก', ['Enter', 'Mouse0'], { hold: ['A'] }),
        cmd('BACK', 'ย้อนกลับ', ['Backspace', 'Mouse2'], { hold: ['B'] }),
        cmd('X', 'ปุ่ม X', ['Space', 'Mouse1'], { hold: ['X'] }), cmd('Y', 'ปุ่ม Y', ['KeyF'], { hold: ['Y'] }),
        cmd('LB', 'แท็บก่อนหน้า (LB)', ['KeyQ'], { hold: ['LB'] }), cmd('RB', 'แท็บถัดไป (RB)', ['KeyE'], { hold: ['RB'] }),
        cmd('RT', 'ปุ่ม RT', ['PageUp'], { hold: ['RT'] }), cmd('LT', 'ปุ่ม LT', ['PageDown'], { hold: ['LT'] }),
        cmd('VIEW', 'ปุ่ม View', ['KeyV'], { hold: ['VIEW'] }), cmd('MENU', 'ปุ่ม Menu (ตัวเลือก)', ['KeyM'], { hold: ['MENU'] }),
        cmd('GUIDE', 'ปุ่ม Xbox: Guide (PlayStation: ชุดปุ่มของเกม)', ['F9'], { hold: ['GUIDE'] }),
      ],
      ก้านจอย: [
        cmd('LS_UP', 'ก้านซ้ายขึ้น', [W], { hold: ['LS_UP'] }), cmd('LS_DOWN', 'ก้านซ้ายลง', [S], { hold: ['LS_DOWN'] }),
        cmd('LS_LEFT', 'ก้านซ้ายไปซ้าย', [A], { hold: ['LS_LEFT'] }), cmd('LS_RIGHT', 'ก้านซ้ายไปขวา', [D], { hold: ['LS_RIGHT'] }),
        cmd('LS', 'กดก้านซ้าย', SHIFT, { hold: ['LS'] }), cmd('RS', 'กดก้านขวา', CTRL, { hold: ['RS'] }),
        cmd('RS_UP', 'ก้านขวาขึ้น', ['KeyI'], { hold: ['RS_UP'] }), cmd('RS_DOWN', 'ก้านขวาลง', ['KeyK'], { hold: ['RS_DOWN'] }),
        cmd('RS_LEFT', 'ก้านขวาไปซ้าย', ['KeyJ'], { hold: ['RS_LEFT'] }), cmd('RS_RIGHT', 'ก้านขวาไปขวา', ['KeyL'], { hold: ['RS_RIGHT'] }),
        cmd('STICK', 'ดันก้านขวาค้างด้วยเมาส์', ['KeyT'], { stick: true }),
      ],
    },
  },
  // The rest is laid over the keys of the place the player is in.
  phone: {
    name: 'มือถือ',
    when: 'สลับให้เองตอนเปิดมือถือในเกม ปุ่มเดินและขับยังใช้ได้',
    groups: {
      มือถือ: [
        cmd('UP', 'ขึ้น', ['ArrowUp'], { hold: ['UP'] }), cmd('DOWN', 'ลง', ['ArrowDown'], { hold: ['DOWN'] }),
        cmd('LEFT', 'ซ้าย', ['ArrowLeft'], { hold: ['LEFT'] }), cmd('RIGHT', 'ขวา', ['ArrowRight'], { hold: ['RIGHT'] }),
        cmd('SELECT', 'เลือก', ['Enter', 'Mouse0'], { hold: ['A'] }), cmd('BACK', 'ย้อนกลับ', ['Backspace', 'Mouse2'], { hold: ['B'] }),
        cmd('OPTION', 'คำสั่งเสริม 1', ['Space', 'Mouse1'], { hold: ['X'] }), cmd('OPTION2', 'คำสั่งเสริม 2', ['KeyF'], { hold: ['Y'] }),
      ],
    },
  },
  weapons: {
    name: 'วงล้ออาวุธ',
    when: 'ชี้อาวุธด้วยเมาส์แล้วปล่อยปุ่ม',
    groups: {
      วงล้ออาวุธ: [
        cmd('HEAL', 'กินยา', ['KeyR'], { hold: ['X'] }), cmd('ARMOR', 'ใช้ขวดหัวใจทอง', ['KeyF'], { hold: ['Y'] }),
        cmd('ITEMS', 'อาวุธ / ไอเทม', ['KeyE'], { hold: ['RB'] }),
        cmd('USE', 'แต่งปืน / ใช้ไอเทม', ['Mouse0'], { hold: ['A'] }), cmd('DROP', 'ทิ้ง', ['Backspace'], { hold: ['B'] }),
        cmd('DETAILS', 'รายละเอียด', ['Mouse1'], { hold: ['RS'] }),
        // As the mouse wheel of GTA V there: the other guns of the slot under the pointer.
        cmd('NEXT_GUN', 'ปืนถัดไปในช่อง', ['WheelDown'], { hold: ['RT'], step: true }), cmd('PREV_GUN', 'ปืนก่อนหน้าในช่อง', ['WheelUp'], { hold: ['LT'], step: true }),
      ],
    },
  },
  radio: {
    name: 'เมนูรถ',
    when: 'เลื่อนเมาส์ขึ้นลงเพื่อเปลี่ยนแถว',
    groups: {
      วิทยุและเมนูรถ: [
        cmd('NEXT', 'ถัดไป', [D, 'WheelDown'], { tap: ['RB'] }), cmd('PREV', 'ก่อนหน้า', [A, 'WheelUp'], { tap: ['LB'] }),
        cmd('USE', 'เปิด / ปิด', ['Mouse0'], { hold: ['A'] }), cmd('DETAILS', 'รายละเอียดรถ', ['Mouse1'], { hold: ['RS'] }),
      ],
    },
  },
  markers: {
    name: 'นำทางด่วน',
    when: 'หันกล้องหาหมุดด้วยเมาส์',
    groups: {
      นำทางด่วน: [
        cmd('SET', 'ตั้งเป็นจุดหมาย', ['Mouse0'], { hold: ['RS'] }),
        cmd('NEXT', 'หมุดชุดถัดไป', ['WheelDown'], { tap: ['RB'] }), cmd('PREV', 'หมุดชุดก่อนหน้า', ['WheelUp'], { tap: ['LB'] }),
        cmd('DISTANCE', 'ระยะกล้อง 1 / 2 / 3', ['KeyV'], { hold: ['X'] }), cmd('ON_MAP', 'ดูบนแผนที่', ['KeyM'], { hold: ['VIEW'] }), cmd('CINEMATIC', 'กล้องภาพยนตร์', ['KeyR'], { hold: ['MENU'] }),
      ],
    },
  },
  scope: {
    name: 'ส่องกล้อง',
    when: 'สลับให้เองตอนเล็ง หรือเมื่อเกมขึ้นคำว่า ZOOM เช่นกล้องส่องทางไกล ปุ่มอื่นทำงานเหมือนเดิม',
    groups: {
      ส่องกล้อง: [
        cmd('ZOOM_IN', 'ซูมเข้า', ['WheelUp'], { hold: ['UP'], least: 150 }), cmd('ZOOM_OUT', 'ซูมออก', ['WheelDown'], { hold: ['DOWN'], least: 150 }),
      ],
    },
  },
  camera: {
    name: 'กล้องมือถือ',
    when: 'สลับให้เองเมื่อเปิดกล้องในมือถือ ปุ่มอื่นเหมือนในมือถือ',
    groups: {
      กล้องมือถือ: [
        cmd('SHOOT', 'ถ่ายรูป', ['Mouse0'], { hold: ['RT'] }),
      ],
    },
  },
  studio: {
    name: 'ถ่ายภาพ',
    when: 'สลับให้เองใน Photo Studio ปุ่มอื่นเหมือนในเมนู',
    groups: {
      กล้อง: [
        cmd('FORWARD', 'เลื่อนไปหน้า', [W], { hold: ['LS_UP'] }), cmd('BACK', 'เลื่อนไปหลัง', [S], { hold: ['LS_DOWN'] }),
        cmd('LEFT', 'เลื่อนไปซ้าย', [A], { hold: ['LS_LEFT'] }), cmd('RIGHT', 'เลื่อนไปขวา', [D], { hold: ['LS_RIGHT'] }),
        cmd('ZOOM_IN', 'ซูมเข้า', ['WheelUp'], { hold: ['RT'], least: 150 }), cmd('ZOOM_OUT', 'ซูมออก', ['WheelDown'], { hold: ['LT'], least: 150 }),
      ],
      รายการ: [
        cmd('UP', 'ขึ้น', ['ArrowUp'], { hold: ['UP'] }), cmd('DOWN', 'ลง', ['ArrowDown'], { hold: ['DOWN'] }),
        cmd('LESS', 'ลดค่า', ['ArrowLeft'], { hold: ['LEFT'] }), cmd('MORE', 'เพิ่มค่า', ['ArrowRight'], { hold: ['RIGHT'] }),
      ],
    },
  },
  workout: {
    name: 'ออกกำลังกาย',
    when: 'สลับให้เองเมื่อเกมให้ยกน้ำหนัก ปุ่มเมาส์จะไม่ยกน้ำหนัก',
    groups: {
      ออกกำลังกาย: [
        // The same way round as in menus, which some of these screens are read as.
        cmd('RT', 'ยก / ลดน้ำหนัก (ไกขวา)', ['PageUp'], { hold: ['RT'] }), cmd('LT', 'ยก / ลดน้ำหนัก (ไกซ้าย)', ['PageDown'], { hold: ['LT'] }),
        cmd('STOP', 'วางน้ำหนัก / เลิก', ['Backspace'], { hold: ['B'] }),
      ],
    },
  },
  partner: {
    name: 'คู่หู',
    when: 'ปุ่มคำสั่งเปลี่ยนตามสถานการณ์ในเกม',
    groups: {
      สั่งคู่หู: [
        cmd('SWITCH', 'สลับ Jason / Lucia', ['Mouse0'], { hold: ['RB'] }),
        cmd('Y', 'คำสั่งคู่หู 1', ['KeyF'], { hold: ['Y'] }), cmd('X', 'คำสั่งคู่หู 2', ['KeyR'], { hold: ['X'] }),
        cmd('A', 'คำสั่งคู่หู 3', ['Space'], { hold: ['A'] }), cmd('B', 'คำสั่งคู่หู 4', ['KeyX'], { hold: ['B'] }),
      ],
    },
  },
};
/** Every command of a situation, in one list. */
const commandsOf = (layer) => Object.values(COMMANDS[layer].groups).flat();
/** The sets of keys as the page of a console gets them: on a PlayStation a command with `ps` does that. */
const commandsFor = (console) => (console !== 'PlayStation' ? COMMANDS : Object.fromEntries(Object.entries(COMMANDS).map(([set, { groups, ...rest }]) =>
  [set, { ...rest, groups: Object.fromEntries(Object.entries(groups).map(([name, list]) => [name, list.map(({ id, label, keys, ps, ...does }) => ({ id, label, keys, ...(ps ?? does) }))])) }])));
const LAYERS = Object.keys(COMMANDS);

// deadzone..fps describe how the game turns the camera, measured with Look Sensitivity 14, Response
// Curve Standard and right deadzone 0. In-game calibration replaces them with the player's own, but
// for `verticalTurn`: up and down are always that much slower than sideways.
const MOUSE = {
  dpi: 800, cm360: 20, vertical: 1, adsScale: 0.8, driveScale: 1, flyScale: 1, invertY: false, smoothing: 0, lowLatency: false, uncoalesced: false, steerAtOnce: false,
  autoBreakIn: true, hudOCR: false, thaiSubs: false,
  deadzone: 0, maxTurn: 218, curve: 3, adsTurn: 148, verticalTurn: 0.65, fps: 30, calibrated: false,
};
/**
 * How large a picture the console sends, as the player reads it in the settings: `gives` says what comes of it, `data`
 * what it takes of the internet. For the Xbox these are the sizes its own page offers for Remote Play, by the ids that
 * page sends to the console, with Microsoft's figures of data (read from the page on 2 Jan 2027). 'auto' leaves the
 * choice to that page.
 */
const PICTURES = {
  xbox: [
    { id: 'auto', name: 'อัตโนมัติ', gives: 'หน้าเว็บของ Xbox เลือกให้ บนคอมพิวเตอร์คือภาพที่ละเอียดที่สุดที่เครื่องส่งได้' },
    { id: '1440', name: '1440p', gives: 'คมที่สุด ของไกลและตัวหนังสือเล็กชัด เฉพาะ Xbox Series X กับ S เน็ตต้องนิ่ง', data: 'ราว 14 GB ต่อชั่วโมง (31 Mbit/s)' },
    { id: '1080HQ', name: '1080p คุณภาพสูง', gives: 'คมเต็มจอ Full HD และภาพแตกน้อยตอนขับเร็ว', data: 'ราว 9 GB ต่อชั่วโมง (20 Mbit/s)' },
    { id: '1080', name: '1080p', gives: 'คมเต็มจอ Full HD แต่ภาพแตกเป็นช่องได้ตอนขับเร็วหรือระเบิด', data: 'ราว 7 GB ต่อชั่วโมง (16 Mbit/s)' },
    { id: '720HQ', name: '720p คุณภาพสูง', gives: 'ภาพนุ่มลงเมื่อเต็มจอ แต่ข้อมูลน้อย จึงค้างและกระตุกยากกว่า เหมาะกับ Wi-Fi หรือคอมรุ่นเก่า', data: 'ราว 5 GB ต่อชั่วโมง (11 Mbit/s)' },
    { id: '720', name: '720p', gives: 'สำหรับเน็ตช้า ภาพแตกง่ายและตัวหนังสือเล็กอ่านยาก', data: 'ราว 3 GB ต่อชั่วโมง (7 Mbit/s)' },
  ],
  // What each asks for is PICTURE in src/ps.js. A PS5 sends no more than 1080p to Remote Play.
  ps: [
    { id: '1080HQ', name: '1080p คุณภาพสูง', gives: 'คมเต็มจอ Full HD และภาพแตกน้อยตอนขับเร็ว เน็ตต้องนิ่งทั้งฝั่งเครื่องและฝั่งคอม', data: 'ราว 9 GB ต่อชั่วโมง (20 Mbit/s)' },
    { id: '1080', name: '1080p', gives: 'คมเต็มจอ Full HD แต่ภาพแตกเป็นช่องได้ตอนขับเร็วหรือระเบิด', data: 'ราว 7 GB ต่อชั่วโมง (15 Mbit/s)' },
    { id: '720', name: '720p', gives: 'ภาพนุ่มลงเมื่อเต็มจอ แต่ข้อมูลน้อยและคอมทำงานเบา จึงค้างและกระตุกยากกว่า', data: 'ราว 4.5 GB ต่อชั่วโมง (10 Mbit/s)' },
  ],
};
/** Ready choices for a player who would rather not weigh sizes. Each one sets every console. */
const PICTURE_PRESETS = {
  smooth: { name: 'เน้นความลื่นไหล', gives: 'ภาพ 720p ข้อมูลน้อยและคอมทำงานเบา จึงค้างและกระตุกยากกว่า แลกกับภาพที่นุ่มลงเมื่อเต็มจอ', xbox: '720HQ', ps: '720' },
  sharp: { name: 'เน้นความสวยงาม', gives: 'ภาพละเอียดที่สุดที่เครื่องส่งได้ ต้องใช้เน็ตนิ่งและคอมที่ไหว ถ้าภาพกระตุกให้เลือกอีกแบบ', xbox: '1440', ps: '1080HQ' },
};
const LIMITS = {
  driveScale: [0.25, 3], flyScale: [0.25, 3],
  dpi: [100, 12800], cm360: [4, 100], vertical: [0.3, 3], adsScale: [0.2, 2], smoothing: [0, 0.8],
  deadzone: [0, 0.5], maxTurn: [40, 1500], curve: [0.5, 4], adsTurn: [10, 1500], verticalTurn: [0.2, 3], fps: [20, 120],
};

// Escape is used by PadBridge itself; the others don't give reliable key-up events.
const RESERVED = ['Escape', 'MetaLeft', 'MetaRight'];
const MAX_PER_ACTION = 4;
// From 4 on saved keys belong to commands, not to buttons: older ones no longer fit. 5: Enter confirms on foot and in a vehicle.
const KEPT = 4, REV = 5;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isValidCode = (c) => typeof c === 'string' && /^[A-Za-z0-9]{1,32}$/.test(c) && !RESERVED.includes(c);

/** Fill a set of commands from user input, then defaults, using every code at most once. */
function fillKeys(commands, given, used) {
  const out = Object.fromEntries(commands.map(({ id }) => [id, []]));
  const take = (id, codes) => {
    for (const code of codes) {
      if (out[id].length >= MAX_PER_ACTION) break;
      if (!isValidCode(code) || used.has(code)) continue;
      used.add(code);
      out[id].push(code);
    }
  };
  for (const { id } of commands) if (Array.isArray(given[id])) take(id, given[id]);
  for (const { id, keys } of commands) if (!Array.isArray(given[id])) take(id, keys);
  return out;
}

function sanitizeProfile(input) {
  const src = isObject(input) ? input : {};
  const rev = Number.isInteger(src.rev) ? src.rev : 1;
  const given = rev >= KEPT && isObject(src.keys) ? src.keys : {};
  // A profile saved before Enter confirmed there has that command without a key, as it was then: it takes Enter, if that is free.
  const saved = (id) => { const own = isObject(given[id]) ? given[id] : {}; return rev < 5 && own.CONFIRM?.length === 0 ? { ...own, CONFIRM: undefined } : own; };

  const app = rev >= KEPT && isObject(src.app) ? { ...src.app } : {};
  // Without a toggle there is no way to start capturing.
  if (!Array.isArray(app.TOGGLE) || !app.TOGGLE.some(isValidCode)) delete app.TOGGLE;
  // A shortcut added by an update must not take a key the user already bound to a command.
  const taken = LAYERS.flatMap((id) => (isObject(given[id]) ? Object.values(given[id]).flat() : []));
  for (const { id, keys } of APP_ACTIONS) {
    if (id !== 'TOGGLE' && !Array.isArray(app[id])) app[id] = keys.filter((c) => !taken.includes(c));
  }
  const appUsed = new Set();
  const appKeys = fillKeys(APP_ACTIONS, app, appUsed);
  const keys = Object.fromEntries(LAYERS.map((id) => [id, fillKeys(commandsOf(id), saved(id), new Set(appUsed))]));

  let m = isObject(src.mouse) ? src.mouse : {};
  // Before revision 2, without a calibration, the rest was tuned by eye against other numbers.
  if (rev < 2 && !m.calibrated) m = { dpi: m.dpi, invertY: m.invertY };
  const mouse = { ...MOUSE };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (['verticalTurn', 'adsTurn'].includes(key) && rev < KEPT) continue;   // used to be measured, badly
    if (Number.isFinite(m[key])) mouse[key] = Math.min(max, Math.max(min, m[key]));
  }
  for (const key of ['invertY', 'calibrated', 'lowLatency', 'uncoalesced', 'steerAtOnce', 'autoBreakIn', 'hudOCR', 'thaiSubs']) if (typeof m[key] === 'boolean') mouse[key] = m[key];

  const chosen = isObject(src.picture) ? src.picture : {};
  const picture = Object.fromEntries(Object.entries({ xbox: 'auto', ps: '1080' }).map(([console, usual]) =>
    [console, PICTURES[console].find(({ id }) => id === chosen[console])?.id ?? usual]));

  return { name: 'GTA VI', rev: REV, app: appKeys, keys, mouse, picture };
}

// The models of PlayStation that have a picture. Neither PSN nor the console says which one it is, so the player does.
const PS_MODELS = ['disc', 'digital', 'pro'];

/**
 * Turn untrusted input (disk, import, IPC) into a complete, conflict-free config. The file still
 * has room for several games, as in 1.3.0, but GTA VI is the only one left.
 */
function sanitize(input) {
  const given = isObject(input) && isObject(input.profiles) ? input.profiles : {};
  const models = isObject(input) && isObject(input.psModels) ? input.psModels : {};
  return {
    version: 2, active: 'gta6', profiles: { gta6: sanitizeProfile(given.gta6) },
    // The console to play on. The keys and the mouse are the same for both.
    platform: input?.platform === 'ps' ? 'ps' : 'xbox',
    // Which picture goes with a PlayStation, by its name; one that is not here has the first model.
    psModels: Object.fromEntries(Object.entries(models).filter(([name, model]) => name.length <= 64 && PS_MODELS.indexOf(model) > 0).slice(0, 32)),
  };
}

/** What goes into the file: only what the player changed, so that better defaults of a later version reach everybody. */
function changes(config) {
  const { app, keys, mouse, ...rest } = config.profiles.gta6, plain = sanitize().profiles.gta6;
  const own = (mine, its) => Object.fromEntries(Object.entries(mine).filter(([id, value]) => String(value) !== String(its[id])));
  const gta6 = { ...rest, app: own(app, plain.app), keys: Object.fromEntries(LAYERS.map((id) => [id, own(keys[id], plain.keys[id])])), mouse: own(mouse, plain.mouse) };
  return { ...config, profiles: { gta6 } };
}

module.exports = { BUTTONS, APP_ACTIONS, COMMANDS, LAYERS, commandsOf, commandsFor, LIMITS, PICTURES, PICTURE_PRESETS, RESERVED, MAX_PER_ACTION, PS_MODELS, sanitize, changes };
