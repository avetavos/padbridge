'use strict';
// Reaching a PlayStation. chiaki-ng, the open Remote Play client, does the talking; MediaMTX hands its
// picture to the play window as WebRTC. Both are separate programs built by scripts/ps-bridge.sh.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { PS_NAME } = require('./config');

const PORTS = { input: 9370, rtsp: 8554, whep: 8889, media: 8189 };
const USER = 'padbridge';
// Bit of ChiakiControllerButton for each button of the W3C standard gamepad, in its order: A is cross,
// VIEW is the touchpad as a button. LT and RT go as pressure, not as bits.
const BITS = [0, 1, 2, 3, 8, 9, null, null, 14, 12, 10, 11, 6, 7, 4, 5, 15];

/** The packet of chiaki-ng's network input, from the axes and button values of a gamepad. */
function toChiaki(axes, buttons) {
  const part = (list, i, low) => { const v = Array.isArray(list) ? list[i] : 0; return typeof v === 'number' && v === v ? Math.max(low, Math.min(1, v)) : 0; };
  const stick = (i) => Math.round(part(axes, i, -1) * 32767);
  const squeeze = (i) => Math.round(part(buttons, i, 0) * 255);
  let mask = 0;
  BITS.forEach((bit, i) => { if (bit !== null && part(buttons, i, 0) > 0) mask |= 1 << bit; });
  return JSON.stringify({ v: 1, buttons: mask, l2: squeeze(6), r2: squeeze(7), lx: stick(0), ly: stick(1), rx: stick(2), ry: stick(3) });
}

/** Loopback only, one user for sending and reading. Its password comes by environment, never from this file. */
const mediamtxConfig = () => `logLevel: warn
authMethod: internal
authInternalUsers:
  - user: ${USER}
    pass: sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
    ips: ['127.0.0.1', '::1']
    permissions:
      - action: publish
        path: console
      - action: read
        path: console
api: false
metrics: false
pprof: false
playback: false
rtmp: false
hls: false
srt: false
moq: false
rtsp: true
rtspAddress: 127.0.0.1:${PORTS.rtsp}
rtspTransports: [tcp]
rtspEncryption: 'no'
webrtc: true
webrtcAddress: 127.0.0.1:${PORTS.whep}
webrtcLocalUDPAddress: 127.0.0.1:${PORTS.media}
webrtcAllowOrigins: []
webrtcIPsFromInterfaces: false
webrtcAdditionalHosts: [127.0.0.1]
paths:
  console: {}
`;

const bridgeDir = () => process.env.PADBRIDGE_PS_BRIDGE || path.join(os.homedir(), 'Library/PadBridge/ps-bridge');

/** The two programs, where scripts/ps-bridge.sh leaves them; null when one is missing. */
function findBridge(dir = bridgeDir()) {
  const gui = path.join(dir, 'playgta/vendor/chiaki-ng/build/gui');
  const mediamtx = path.join(dir, 'playgta/vendor/mediamtx/mediamtx');
  try {
    const app = fs.readdirSync(gui).find((name) => name.endsWith('.app'));
    const bin = path.join(gui, app, 'Contents/MacOS');
    const chiaki = path.join(bin, fs.readdirSync(bin)[0]);
    return fs.existsSync(mediamtx) ? { chiaki, mediamtx } : null;
  } catch { return null; }
}

/** The consoles registered in chiaki-ng, from what its `list` command prints. */
const hostNames = (text) => [...String(text).matchAll(/^Host: (.*?) ?$/gm)].map(([, name]) => name).filter((name) => PS_NAME.test(name));

// A console answers a search on the local network: a PS5 on port 9302, a PS4 on 987.
const SEARCH = [[9302, '00030010'], [987, '00020020']];

/** What a console answers to a search, or null. Anything on the network can answer, so only these few plain fields count. */
function parseConsole(text, host) {
  const [, status] = /^HTTP\/1\.1 (200|620) /.exec(text) ?? [];
  const field = (key) => new RegExp(`^${key}:(.*)$`, 'm').exec(text)?.[1].trim() ?? '';
  const name = field('host-name'), type = field('host-type');
  return status && PS_NAME.test(name) && /^PS[45]$/.test(type) ? { host, name, type, awake: status === '200' } : null;
}

/** Where a search goes: every network this computer is on. */
function everywhere() {
  const to = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const { family, internal, address, netmask } of list ?? []) {
      if (family !== 'IPv4' || internal) continue;
      const mask = netmask.split('.');
      to.add(address.split('.').map((part, i) => part | (~mask[i] & 255)).join('.'));
    }
  }
  return [...to].flatMap((address) => SEARCH.map(([port, version]) => [address, port, version]));
}

/** The consoles that answer within `ms`, each once. No more waiting once the one called `wanted` has answered. */
function findConsoles({ wanted = '', ms = 1500, to = everywhere() } = {}) {
  return new Promise((done) => {
    const found = new Map();
    const socket = dgram.createSocket('udp4');
    let timer, over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* never opened */ }
      done([...found.values()]);
    };
    socket.on('error', end);                                      // no network: nothing found
    socket.on('message', (data, { address }) => {
      const one = parseConsole(data.toString('utf8', 0, 1024), address);
      if (!one) return;
      found.set(address, one);
      if (one.name === wanted) end();
    });
    socket.bind(() => {
      if (over) return;
      socket.setBroadcast(true);
      for (const [address, port, version] of to) socket.send(`SRCH * HTTP/1.1\ndevice-discovery-protocol-version:${version}\n`, port, address, () => {});
      timer = setTimeout(end, ms);
    });
  });
}

/**
 * The console to play on and its address, from what is registered in chiaki-ng and what answered on the
 * network; `why` says in Thai what is in the way. With one console registered there is nothing to type in.
 */
function pickConsole({ host, name }, names, found) {
  if (!name && names.length !== 1) {
    const near = found[0] ? `พบ ${found[0].name} ในเครือข่าย แต่` : '';
    return { why: names.length ? 'ลงทะเบียน PlayStation ไว้หลายเครื่อง เลือกชื่อเครื่องที่หน้าแรกของ PadBridge'
      : `${near}ยังไม่ได้ลงทะเบียน PlayStation กด "เปิด chiaki-ng" ที่หน้าแรกของ PadBridge แล้วลงทะเบียนเครื่องก่อน` };
  }
  name ||= names[0];
  const seen = found.find((one) => one.name === name);
  if (seen && !seen.awake) return { name, why: `${name} พักอยู่ กดปุ่ม PS ที่จอยเพื่อเปิดเครื่องก่อน` };
  // The address the console answered from wins: one typed in long ago may be out of date.
  if (!seen && !host) return { name, why: `ไม่พบ ${name} ในเครือข่ายนี้ ตรวจว่าเครื่องเปิดอยู่และต่อเครือข่ายเดียวกับคอมพิวเตอร์ หรือใส่ IP ของเครื่องที่หน้าแรกของ PadBridge` };
  return { name, host: seen?.host ?? host, seen: !!seen, why: '' };
}

/**
 * Runs the two programs for one play window. `say` gets what the player should know, in Thai.
 * shortcut: fixed ports, so only one PadBridge can play on a PlayStation at a time; pick free ports when that is needed.
 */
function createBridge(dir, log, say) {
  let server = null, client = null, gui = null, socket = null, secret = '', why = '', wanted = false, starting = null;
  /** Names of the registered consoles; none when chiaki-ng is not there. QT_QPA_PLATFORM: it must not show in the Dock for this. */
  const names = () => new Promise((done) => {
    const found = findBridge();
    if (!found) done([]);
    else execFile(found.chiaki, ['list'], { env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' }, timeout: 10000 }, (_err, stdout) => done(hostNames(stdout)));
  });
  /** What is registered, and the console to play on as pickConsole() says. chiaki-ng is not asked when the player chose the name. */
  async function pick(given, always) {
    const registered = given.name && !always ? [] : await names();
    const found = await findConsoles({ wanted: given.name || (registered.length === 1 ? registered[0] : '') });
    return { registered, ...pickConsole(given, registered, found) };
  }
  const run = (name, file, args, env) => {
    const child = spawn(file, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const out of [child.stdout, child.stderr]) {
      out.setEncoding('utf8').on('data', (text) => {
        for (const line of text.split('\n')) {
          if (/StreamOut|NetInput|\[E\]|\[W\]|ERR|WAR|error/i.test(line)) log(name, line);
          if (/session uses HEVC/.test(line)) say(why = 'PlayStation ส่งภาพแบบ HEVC ซึ่งแสดงไม่ได้ เปิด chiaki-ng จากหน้าแรกของ PadBridge แล้วตั้ง Video Codec ของ PS5 เป็น H264');
          if (/No configuration found/.test(line)) why = 'ไม่พบเครื่องชื่อนี้ใน chiaki-ng ตรวจชื่อเครื่องที่หน้าแรกของ PadBridge';
        }
      });
    }
    child.on('error', (err) => log(name, `not started: ${err.message}`));
    return child;
  };
  function stop() {
    wanted = false;
    for (const child of [client, server]) child?.kill();
    socket?.close();
    server = client = socket = null;
  }
  /** Starts what is not running. Says why not, or nothing when both are up. */
  async function begin(given) {
    const found = findBridge();
    if (!found) return process.platform === 'darwin' ? 'ยังไม่มีตัวเชื่อม PlayStation ในเครื่องนี้ ดูวิธีติดตั้งใน README' : 'ตอนนี้ต่อ PlayStation ได้บน Mac เท่านั้น';
    if (server && client) return '';
    wanted = true;
    const { host, name, why: problem } = await pick(given);
    if (problem) return `${problem} แล้วกด F5`;
    if (!wanted) return '';                                     // the window was closed meanwhile
    if (!server) {
      secret = crypto.randomBytes(24).toString('hex');
      // In a folder of its own: MediaMTX watches the folder of this file, and gives up when there is
      // a socket in it, as Electron keeps one in the folder of the app's data.
      const configFile = path.join(dir, 'mediamtx.yml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(configFile, mediamtxConfig());
      const mine = server = run('mediamtx', found.mediamtx, [configFile], { MTX_AUTHINTERNALUSERS_0_PASS: secret });
      mine.on('exit', (code) => {
        if (server !== mine) return;
        server = null;
        log('mediamtx', `ended ${code}`);
        say('ตัวส่งภาพ (MediaMTX) หยุดทำงาน อาจมีโปรแกรมอื่นใช้พอร์ตเดียวกันอยู่ ดูไฟล์บันทึกปัญหา แล้วกด F5 เพื่อลองใหม่');
      });
    }
    if (!client) {
      why = '';
      // SDL_AUDIODRIVER: the play window plays the sound, so chiaki-ng must not play it as well.
      const mine = client = run('chiaki', found.chiaki, ['--exit-app-on-stream-exit', 'stream', name, host], {
        CHIAKI_NET_INPUT_PORT: String(PORTS.input), SDL_AUDIODRIVER: 'dummy',
        CHIAKI_STREAM_OUT_URL: `rtsp://${USER}:${secret}@127.0.0.1:${PORTS.rtsp}/console`,
      });
      mine.on('exit', (code) => {
        if (client !== mine) return;
        client = null;
        log('chiaki', `ended ${code}`);
        say(why || 'chiaki-ng หยุดเชื่อมต่อกับ PlayStation แล้ว ตรวจว่าเครื่องเปิดอยู่และ IP ถูกต้อง แล้วกด F5 เพื่อต่อใหม่');
      });
    }
    socket ??= dgram.createSocket('udp4');
    return '';
  }
  return {
    stop,
    /** One at a time: the page asks again when it is loaded again. */
    start(given) {
      starting ??= begin(given).finally(() => { starting = null; });
      return starting;
    },
    /** For the first page: the registered names to pick from, and whether a game can start or what is in the way. */
    async look(given) {
      if (!findBridge()) return { names: [], state: '' };
      const { registered, name, host, seen, why: problem } = await pick(given, true);
      return { names: registered, state: problem || (seen ? `พบ ${name} เปิดอยู่ พร้อมเล่น` : `ไม่พบ ${name} ในเครือข่ายนี้ จะต่อไปที่ ${host} ตามที่ใส่ไว้`) };
    },
    /** chiaki-ng's own window, to register a console or change its settings. */
    open() {
      const found = findBridge();
      if (!found || gui) return !!found;
      // It stays open when PadBridge is closed: the player may be in the middle of registering.
      gui = spawn(found.chiaki, [], { detached: true, stdio: 'ignore' });
      gui.on('error', () => { gui = null; }).on('exit', () => { gui = null; }).unref();
      return true;
    },
    /** The state of the pad. chiaki-ng lets every button go when it hears nothing for half a second. */
    input(axes, buttons) { if (client) socket?.send(toChiaki(axes, buttons), PORTS.input, '127.0.0.1'); },
    /** WHEP: the play window's offer for the answer of MediaMTX; null while there is no picture to give. */
    async offer(fetch, sdp) {
      if (!server || typeof sdp !== 'string') return null;
      const reply = await fetch(`http://127.0.0.1:${PORTS.whep}/console/whep`, {
        method: 'POST', body: sdp,
        headers: { 'content-type': 'application/sdp', authorization: `Basic ${Buffer.from(`${USER}:${secret}`).toString('base64')}` },
      }).catch(() => null);
      return reply?.status === 201 ? reply.text() : null;
    },
  };
}

module.exports = { PORTS, toChiaki, mediamtxConfig, findBridge, hostNames, parseConsole, findConsoles, pickConsole, createBridge };
