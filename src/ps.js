'use strict';
// Reaching a PlayStation. chiaki-ng, the open Remote Play client, does the talking; MediaMTX hands its
// picture to the play window as WebRTC. Both are separate programs built by scripts/ps-bridge.sh.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');

const PORTS = { input: 9370, rtsp: 8554, whep: 8889, media: 8189 };
const USER = 'padbridge';
// A name of a console becomes an argument of chiaki-ng: never one that it would read as an option.
const PS_NAME = /^[^-\p{Cc}][^\p{Cc}]{0,63}$/u;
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

/** The answer of one of our commands in chiaki-ng (scripts/chiaki/padbridge.cpp): its one line of JSON, or {} when there is none. */
function padAnswer(stdout) {
  const [, json] = /^PADBRIDGE (.*)$/m.exec(String(stdout ?? '')) ?? [];
  try {
    const answer = JSON.parse(json);
    return answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : {};
  } catch { return {}; }
}

/** Who is signed in, for the page: a name, and the address of the picture only when it is on one of Sony's hosts. */
function profileOf(me) {
  const name = typeof me?.name === 'string' ? me.name.trim().slice(0, 64) : '';
  if (!name) return null;
  try {
    const url = new URL(me.picture);
    url.protocol = 'https:';   // PSN still hands out http addresses for avatars; the same host answers by https
    return { name, picture: url.protocol === 'https:' && /\.playstation\.(net|com)$/.test(url.hostname) ? url.href : '' };
  } catch {
    return { name, picture: '' };
  }
}

/**
 * The consoles to choose from: those of the PSN account, each with where it answered on this network.
 * `awake` is null and `host` empty for one that did not answer. Names and ids come from outside and
 * become arguments of chiaki-ng, so one that is not plainly a name or an id is left out.
 */
function consoleList(account, found) {
  return (Array.isArray(account) ? account : [])
    .filter((one) => typeof one?.name === 'string' && PS_NAME.test(one.name) && /^[0-9a-f]{64}$/.test(one.duid))
    .map(({ name, duid, remote, registered }) => {
      const seen = found.find((here) => here.name === name);
      return { name, duid, remote: remote === true, registered: registered === true, awake: seen ? seen.awake : null, host: seen?.host ?? '' };
    });
}

/**
 * How chiaki-ng is started for a console: straight to its address on this network, or, with no address,
 * through PSN to wherever the console is (our command in chiaki-ng, see scripts/chiaki/padbridge.cpp).
 */
const streamArgs = ({ name, duid }, host) => (host ? ['--exit-app-on-stream-exit', 'stream', name, host] : ['padbridge', 'stream', duid]);

/** Why a console elsewhere could not be played on, for the player; the keys are the errors of our stream command. */
const AWAY = {
  start: 'เครื่องไม่ตอบกลับผ่าน PlayStation Network ตรวจสอบว่าเครื่องเปิดอยู่หรืออยู่ในโหมดพัก และต่ออินเทอร์เน็ตอยู่ แล้วลองอีกครั้ง',
  unreachable: 'เครือข่ายของคอมพิวเตอร์กับของเครื่อง PlayStation เชื่อมต่อกันโดยตรงไม่ได้ ลองเปลี่ยนเครือข่ายหรือเปิด UPnP ที่เราเตอร์ แล้วลองอีกครั้ง',
  connect: 'เชื่อมต่อผ่านอินเทอร์เน็ตไม่สำเร็จ',
  psn: 'เชื่อมต่อ PlayStation Network ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง ถ้ายังไม่ได้ ให้กลับไปหน้าเลือกเครื่อง แล้วออกจากระบบเพื่อลงชื่อเข้าใช้ใหม่',
};

/** What a failed try through PSN says of the console, for its card. Any other failure says only that it failed. */
const LOST = {
  start: ['ปิดเครื่องหรือออฟไลน์', 'เชื่อมต่อเมื่อสักครู่แล้วเครื่องไม่ตอบกลับ ตรวจสอบว่าเครื่องเปิดอยู่หรืออยู่ในโหมดพัก และต่ออินเทอร์เน็ตอยู่'],
  unreachable: ['เชื่อมต่อไม่ได้', 'เครื่องตอบกลับแล้ว แต่เครือข่ายของทั้งสองฝั่งเชื่อมต่อกันโดยตรงไม่ได้'],
};

/**
 * The card of a console in the list, in the player's words: what is known of it, and what a click will do.
 * On and in rest mode are what the console itself answers on this network. One that does not answer may be off,
 * cut off or somewhere else: PSN does not say which. Only a try through PSN tells, and `failed` is what the last one came to.
 */
function consoleCard({ remote, registered, awake }, failed) {
  const first = registered ? '' : 'ครั้งแรกแอปจะลงทะเบียนเครื่องให้เอง';
  if (!remote) return { tone: 'closed', status: 'ยังไม่เปิด Remote Play', hint: 'เปิดได้ที่ Settings > System > Remote Play บนเครื่อง PS5', action: '' };
  if (awake) return { tone: 'on', status: 'เปิดอยู่', hint: first, action: 'เริ่มเล่น' };
  if (awake === false) return { tone: 'rest', status: 'โหมดพัก', hint: registered ? 'แอปจะปลุกเครื่องให้เอง' : 'แอปจะปลุกเครื่องให้เอง และลงทะเบียนให้ในครั้งแรก', action: 'ปลุกเครื่องแล้วเล่น' };
  if (!failed) return { tone: 'away', status: 'ไม่พบในเครือข่ายนี้', hint: 'เครื่องอาจปิดอยู่หรืออยู่ที่อื่น แอปจะลองเชื่อมต่อผ่านอินเทอร์เน็ต', action: 'เล่นผ่านอินเทอร์เน็ต' };
  const [status, hint] = LOST[failed] ?? ['เชื่อมต่อไม่สำเร็จ', 'เชื่อมต่อผ่านอินเทอร์เน็ตเมื่อสักครู่ไม่สำเร็จ'];
  return { tone: 'lost', status, hint, action: 'ลองอีกครั้ง' };
}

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

// Where chiaki-ng keeps the log of each try, written line by line. What it prints is held back until it ends.
const LOGS = path.join(os.homedir(), 'Library/Application Support/Chiaki/Chiaki/log');
/**
 * Round trip to the console in ms, as chiaki-ng measured it when the try that began at `from` connected; null
 * until then. The newest log is that try's: the time is in the name. Only the number leaves the log.
 */
function measuredPing(dir, from) {
  try {
    const file = path.join(dir, fs.readdirSync(dir).filter((name) => /^chiaki_session_.*\.log$/.test(name)).sort().pop());
    if (fs.statSync(file).mtimeMs < from) return null;
    // It is measured before the picture starts, so near the top: a log that never gets there is not read to its end.
    const fd = fs.openSync(file, 'r'), top = Buffer.alloc(1 << 18);
    const text = top.toString('latin1', 0, fs.readSync(fd, top));
    fs.closeSync(fd);
    const found = /average RTT = ([\d.]+) ms/.exec(text);
    return found ? Math.round(+found[1]) : null;
  } catch { return null; }                                      // no log, or none yet
}

/**
 * The number that wakes the console called `name`, or '' when there is none: from the settings of chiaki-ng
 * as `defaults export` prints them, where the key of a registration is text of hex digits filled up with zeros.
 */
function wakeCredential(settings, name) {
  const text = String(settings ?? '');
  const plain = (xml) => xml.replace(/&(lt|gt|amp);/g, (_, code) => ({ lt: '<', gt: '>', amp: '&' })[code]);
  for (const [, index, nickname] of text.matchAll(/<key>registered_hosts\.(\d+)\.server_nickname<\/key>\s*<string>([^<]*)<\/string>/g)) {
    if (plain(nickname) !== name) continue;
    const [, data = ''] = new RegExp(`<key>registered_hosts\\.${index}\\.rp_regist_key</key>\\s*<data>([^<]*)</data>`).exec(text) ?? [];
    const hex = Buffer.from(data, 'base64').toString('latin1').replace(/\0.*$/s, '');
    return /^[0-9a-f]{1,16}$/i.test(hex) ? BigInt(`0x${hex}`).toString() : '';
  }
  return '';
}

/** Tells a console that is asleep to wake up. Only a computer it is registered with has the `credential`. */
function wake({ host, type }, credential, port = SEARCH[type === 'PS4' ? 1 : 0][0]) {
  const socket = dgram.createSocket('udp4');
  socket.on('error', () => {});                                 // no network: it stays asleep, and the player is told
  socket.send(`WAKEUP * HTTP/1.1\nclient-type:vr\nauth-type:R\nmodel:w\napp-type:r\nuser-credential:${credential}\ndevice-discovery-protocol-version:${SEARCH[type === 'PS4' ? 1 : 0][1]}\n`,
    port, host, () => socket.close());
}

/**
 * Ends a program of the bridge. The promise is kept when it is gone; null when there is nothing to end.
 * chiaki-ng takes no SIGTERM once SDL is up, so it is told by the end of its stdin (scripts/chiaki/padbridge.cpp)
 * and leaves the console and PSN in order. What is still there after `grace` ms is killed.
 */
function endProgram(child, grace = 8000) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return null;
  return new Promise((done) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), grace);
    child.once('exit', () => { clearTimeout(timer); done(); });
    if (child.stdin) child.stdin.end(); else child.kill();
  });
}

/**
 * Runs the two programs for one play window. `say` gets what the player should know, in Thai.
 * shortcut: fixed ports, so only one PadBridge can play on a PlayStation at a time; pick free ports when that is needed.
 */
function createBridge(dir, log, say) {
  const MISSING = () => (process.platform === 'darwin' ? 'ยังไม่ได้ติดตั้งตัวเชื่อม PlayStation ในเครื่องนี้ ดูวิธีติดตั้งใน README' : 'ตอนนี้เล่น PlayStation ได้บน Mac เท่านั้น');
  let server = null, client = null, socket = null, secret = '', why = '', wanted = false, starting = null, ending = null;
  let began = 0, ping = null;               // when chiaki-ng was started, and what it measured to the console since
  // The consoles of the account as last asked: the play window only names one of these.
  let known = [], signIn = null;
  // What the last try through PSN came to, by the id of the console, and the id of the one being reached that way now.
  const lost = new Map();
  let reaching = '', stops = 0;
  // chiaki-ng keeps its settings where macOS keeps those of every program.
  const SETTINGS = 'com.chiaki.Chiaki';
  /** The number that wakes a console. Read when it is needed, and never kept or written down: it is a secret of the player. */
  const credential = (name) => new Promise((done) => {
    execFile('defaults', ['export', SETTINGS, '-'], (_err, stdout) => done(wakeCredential(stdout, name)));
  });
  /**
   * One of our commands in chiaki-ng. What it prints besides its answer is not kept: it is not ours to write down.
   * QT_QPA_PLATFORM: it must not show in the Dock for this.
   */
  const ask = (args, input = '') => new Promise((done) => {
    const found = findBridge();
    if (!found) { done({}); return; }
    const child = execFile(found.chiaki, ['padbridge', ...args], { env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' }, timeout: 120000 },
      (_err, stdout) => done(padAnswer(stdout)));
    child.stdin.on('error', () => {});                          // it ended before it read: its answer says so
    child.stdin.end(input);
  });
  const run = (name, file, args, env) => {
    // chiaki-ng is spoken to by its stdin: the login passcode of a console, and its end as the word to stop.
    const child = spawn(file, args, { env: { ...process.env, ...env }, stdio: [name === 'chiaki' ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    child.stdin?.on('error', () => {});                         // it ended first
    for (const out of [child.stdout, child.stderr]) {
      out.setEncoding('utf8').on('data', (text) => {
        for (const line of text.split('\n')) {
          if (/StreamOut|NetInput|\[E\]|\[W\]|ERR|WAR|error/i.test(line)) log(name, line);
          if (/session uses HEVC/.test(line)) say(why = 'PlayStation ส่งภาพแบบ HEVC ซึ่งแอปยังแสดงไม่ได้', true);
          if (/No configuration found/.test(line)) why = 'PlayStation เครื่องนี้ยังไม่ได้ลงทะเบียนกับคอมพิวเตอร์ กลับไปหน้าเลือกเครื่องแล้วเลือกเครื่องนี้อีกครั้ง';
          const { error, pin } = padAnswer(line);
          // Of the program of this try only: one that was told to end says so as a failure.
          if (AWAY[error] && child === client) { why = AWAY[error]; if (reaching) lost.set(reaching, error); }
          // chiaki-ng would ask in its window, which nobody sees. The page asks, and pin() takes the answer back.
          // The log says that it was asked, so that a try can be read afterwards; what was typed is in no log.
          if (pin) log(name, pin === 'wrong' ? 'the console did not take the login passcode' : 'the console asks for the login passcode');
          if (pin) say(pin === 'wrong' ? 'รหัสผ่านไม่ถูกต้อง ใส่รหัสผ่านเข้าสู่ระบบ PS5 ของผู้ใช้นี้อีกครั้ง' : 'ใส่รหัสผ่านเข้าสู่ระบบ PS5 ของผู้ใช้นี้ (ตัวเลข 4 หลัก)', 'pin');
        }
      });
    }
    child.on('error', (err) => log(name, `not started: ${err.message}`));
    return child;
  };
  /** Ends both programs. The promise is kept when they are gone, and with them their hold on the ports. */
  function stop() {
    wanted = false;
    stops++;
    ending = Promise.all([client, server].map((child) => endProgram(child)));
    socket?.close();
    server = client = socket = null;
    return ending;
  }
  /** Starts what is not running, for the console the player chose. Says why not, or nothing when both are up. */
  async function begin(name) {
    const found = findBridge();
    if (!found) return MISSING();
    if (server && client) return '';
    const chosen = known.find((one) => one.name === name);
    if (!chosen) return 'ไม่พบเครื่องนี้ในรายการ กลับไปหน้าเลือกเครื่องแล้วเลือกอีกครั้ง';
    wanted = true;
    reaching = chosen.awake === null ? chosen.duid : '';
    lost.delete(chosen.duid);
    let host = '';
    // Not on this network: chiaki-ng finds the way through PSN, wakes the console and registers for the session itself.
    if (chosen.awake !== null) {
      if (!chosen.registered) {
        say(`กำลังลงทะเบียน ${name} กับคอมพิวเตอร์เครื่องนี้ ครั้งแรกอาจใช้เวลาสักครู่`);
        if ((await ask(['register', chosen.duid])).name !== name) return `ลงทะเบียน ${name} ไม่สำเร็จ ตรวจสอบว่าเครื่องเปิดอยู่หรืออยู่ในโหมดพัก และต่ออินเทอร์เน็ตอยู่ แล้วลองอีกครั้ง`;
        chosen.registered = true;
      }
      // Where it is now: it may have gone to sleep or got another address since the list was made.
      const here = async () => (await findConsoles({ wanted: name })).find((one) => one.name === name);
      let seen = await here();
      if (!seen) return `ไม่พบ ${name} ในเครือข่ายนี้ ตรวจสอบว่าเครื่องอยู่ในเครือข่ายเดียวกับคอมพิวเตอร์ แล้วลองอีกครั้ง`;
      const key = seen.awake ? '' : await credential(name);
      // Asked again every time: one packet can get lost, and a PS5 takes about 10 s to wake up.
      for (let tries = 0; key && wanted && !seen.awake && tries < 20; tries++) {
        if (!tries) say(`กำลังปลุก ${name} จากโหมดพัก`);
        wake(seen, key);
        await new Promise((done) => { setTimeout(done, 2000); });
        seen = await here() ?? seen;
      }
      if (!seen.awake) return `ปลุก ${name} จากโหมดพักไม่สำเร็จ กดปุ่ม PS ที่จอยเพื่อเปิดเครื่อง แล้วลองอีกครั้ง`;
      ({ host } = seen);
    }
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
        say('ระบบส่งภาพ (MediaMTX) หยุดทำงาน อาจมีโปรแกรมอื่นใช้พอร์ตเดียวกันอยู่ ดูไฟล์บันทึกปัญหา แล้วลองอีกครั้ง', true);
      });
    }
    if (!client) {
      why = '';
      // The play window shows H.264 only, and chiaki-ng asks a PS5 for HEVC until its settings say otherwise.
      for (const key of ['codec_local_ps5', 'codec_remote_ps5']) await new Promise((done) => { execFile('defaults', ['write', SETTINGS, `settings.${key}`, 'h264'], done); });
      // Over the internet chiaki-ng asks for 720p, which is soft on a full screen: 1080p, unless its settings hold a choice.
      const far = [SETTINGS, 'settings.resolution_remote_ps5'];
      await new Promise((done) => { execFile('defaults', ['read', ...far], (unset) => { if (unset) execFile('defaults', ['write', ...far, '1080p'], done); else done(); }); });
      if (!wanted || client) return '';
      // SDL_AUDIODRIVER: the play window plays the sound, so chiaki-ng must not play it as well.
      began = Date.now();
      ping = null;
      const mine = client = run('chiaki', found.chiaki, streamArgs(chosen, host), {
        CHIAKI_NET_INPUT_PORT: String(PORTS.input), SDL_AUDIODRIVER: 'dummy', PADBRIDGE_NO_WINDOW: '1',
        CHIAKI_STREAM_OUT_URL: `rtsp://${USER}:${secret}@127.0.0.1:${PORTS.rtsp}/console`,
      });
      mine.on('exit', (code) => {
        if (client !== mine) return;
        client = null;
        log('chiaki', `ended ${code}`);
        say(why || 'การเชื่อมต่อกับ PlayStation หลุด ตรวจสอบว่าเครื่องยังเปิดอยู่ แล้วลองอีกครั้ง', true);
      });
    }
    socket ??= dgram.createSocket('udp4');
    return '';
  }
  return {
    stop,
    /** Round trip to the console in ms, once chiaki-ng has measured it for the try that runs; null before. */
    ping: () => (client ? ping ??= measuredPing(LOGS, began) : null),
    /**
     * One at a time: a try asked for before this one has started, or was given up, first. With `fresh`, what is left
     * of the last try ends first: a program of it may still run, with nowhere to send the picture. Either way the
     * programs that were told to end are gone before new ones start, and with them their hold on the ports.
     */
    start(name, fresh = false) {
      const before = starting;
      starting = (async () => {
        await before;
        if (fresh) stop();
        const mine = stops;
        await ending;
        if (mine !== stops) return '';                          // stopped again meanwhile: the window was closed
        return begin(name);
      })().catch((err) => { log('bridge', `not started: ${err.message}`); return 'เริ่มเชื่อมต่อ PlayStation ไม่ได้ ดูไฟล์บันทึกปัญหา แล้วลองอีกครั้ง'; });
      return starting;
    },
    /**
     * For the play window: the consoles of the PSN account, or that the player has to sign in first.
     * `problem` says in Thai why there is no list. Ids and addresses stay here.
     */
    async consoles() {
      if (!findBridge()) return { problem: MISSING() };
      stop();                                                   // the player is choosing: a try that is still on is over
      const [answer, found] = await Promise.all([ask(['consoles']), findConsoles()]);
      signIn = typeof answer.signin === 'string' && typeof answer.back === 'string' ? { url: answer.signin, back: answer.back } : signIn;
      if (!Array.isArray(answer.consoles)) return answer.error ? { problem: 'เชื่อมต่อ PlayStation Network ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง หรือลงชื่อเข้าใช้ใหม่' } : { signedOut: true };
      known = consoleList(answer.consoles, found);
      return { consoles: known.map((one) => ({ name: one.name, ...consoleCard(one, lost.get(one.duid)) })), me: profileOf(answer.me) };
    },
    /** Where the player signs in to PSN and the address Sony sends the browser to afterwards, as chiaki-ng gives them. */
    async signInPage() {
      signIn ??= await ask(['consoles']).then(({ signin, back }) => (typeof signin === 'string' && typeof back === 'string' ? { url: signin, back } : null));
      return signIn;
    },
    /** Hands chiaki-ng the address Sony sent the browser to: it holds the code that chiaki-ng changes for the tokens it keeps. */
    signedIn: async (address) => (await ask(['signin'], `${address}\n`)).ok === true,
    /** chiaki-ng forgets who is signed in. */
    signOut: () => ask(['signout']),
    /** The login passcode the console asked for, as the player typed it. Handed on and nothing else: it is theirs. */
    pin(digits) {
      if (!/^\d{4}$/.test(digits) || !client?.stdin.writable) return;
      client.stdin.write(`${digits}\n`);
      log('chiaki', 'a login passcode was handed to the console');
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

module.exports = { measuredPing, PORTS, toChiaki, mediamtxConfig, findBridge, padAnswer, profileOf, consoleList, consoleCard, streamArgs, parseConsole, findConsoles, wakeCredential, wake, endProgram, createBridge };
