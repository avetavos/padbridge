'use strict';
// Tries the two programs of the bridge on a Windows that has no PlayStation: our commands in chiaki-ng, and the way of
// the picture from the patch of playgta to a page. Run by .github/workflows/ps-bridge-windows.yml before players get them.
// BRIDGE is the folder of the bridge, TOOLS that of playgta's test program, FFMPEG an ffmpeg.exe that makes the film.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const path = require('node:path');

const { BRIDGE, TOOLS, FFMPEG } = process.env;
const WINDOWS = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`;
const SETTINGS = 'HKCU\\Software\\Chiaki\\Chiaki', HERE = process.cwd();
const lines = [];
let failures = 0;
const say = (text) => { lines.push(text); fs.writeFileSync('result.txt', `${lines.join('\n')}\n`); };
const check = (name, ok, detail = '') => { if (!ok) failures++; say(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` | ${detail}` : ''}`); };
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const some = (text) => text.replace(/duid=\w+/g, 'duid=…').split(/\r?\n/).filter(Boolean).slice(-12).join('\n       ').slice(0, 2500);

/** Runs a program to its end, or for `limit` ms. Only Windows itself is on its PATH: what is missing in the folder shows. */
const run = (file, args, { env = {}, input, limit = 25000, during, hide = true } = {}) => new Promise((done) => {
  const began = Date.now(), own = { ...process.env, ...env };
  for (const key of Object.keys(own)) if (/^path$/i.test(key)) delete own[key];
  const child = spawn(file, args, { windowsHide: hide, env: { ...own, PATH: `${WINDOWS}${env.MORE ? `;${env.MORE}` : ''}` } });
  let out = '', killed = false;
  for (const pipe of [child.stdout, child.stderr]) pipe.setEncoding('utf8').on('data', (text) => { out += text; });
  child.stdin.on('error', () => {});
  if (input !== undefined) child.stdin.end(input);
  const timer = setTimeout(() => { killed = true; child.kill(); }, limit);
  child.on('error', (err) => { clearTimeout(timer); done({ out: err.message, code: null, ms: 0 }); });
  child.on('close', (code) => { clearTimeout(timer); done({ out, code: killed ? 'killed' : code, ms: Date.now() - began }); });
  during?.(child);
});
const reg = (...args) => run('reg.exe', args, { input: '' });
const setting = async (name) => /REG_\w+\s+(.*?)\s*$/m.exec((await reg('query', `${SETTINGS}\\settings`, '/v', name)).out)?.[1];

/** The newest log of chiaki-ng: the lines that say what happened. */
const LOGS = path.join(process.env.APPDATA, 'Chiaki', 'Chiaki', 'log');
const written = () => {
  const newest = fs.existsSync(LOGS) ? fs.readdirSync(LOGS).map((name) => path.join(LOGS, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] : null;
  return newest ? `${path.basename(newest)}:\n       ${some(fs.readFileSync(newest, 'utf8').split(/\r?\n/).filter((line) => !/\[D\]|\[V\]/.test(line)).join('\n'))}` : 'no log';
};

async function commands() {
  const ask = async (args, { input = '', dir = BRIDGE, env } = {}) => {
    const ended = await run(path.join(dir, 'chiaki.exe'), ['padbridge', ...args], { input, env: { QT_QPA_PLATFORM: 'offscreen', SDL_AUDIODRIVER: 'dummy', ...env } });
    const line = /^PADBRIDGE (.*?)\r?$/m.exec(ended.out)?.[1];
    return { ...ended, answer: line ? JSON.parse(line) : null, tells: `code ${ended.code}, ${ended.ms} ms${line ? '' : `, said:\n       ${some(ended.out)}`}` };
  };
  let one = await ask(['consoles']);
  check('consoles, signed out: where to sign in, and no list', /^https:/.test(one.answer?.signin) && /^https:/.test(one.answer?.back) && !one.answer.consoles, one.tells);
  if (!one.answer) return;
  check('the picture is H.264', [await setting('codec_local_ps5'), await setting('codec_remote_ps5')].join() === 'h264,h264');
  // The size the player chose, for a console at home and one elsewhere. Without a word for it nothing changes.
  const sizes = async () => [await setting('resolution_local_ps5'), await setting('resolution_remote_ps5'), Number(await setting('bitrate_local_ps5')), Number(await setting('bitrate_remote_ps5'))].join();
  for (const [word, asked] of [['720 10000', '720p,720p,10000,10000'], ['1080 20000', '1080p,1080p,20000,20000'], [undefined, '1080p,1080p,20000,20000']]) {
    one = await run(path.join(BRIDGE, 'chiaki.exe'), ['stream', 'PS5-999', '127.0.0.1'], { input: '', env: { QT_QPA_PLATFORM: 'offscreen', SDL_AUDIODRIVER: 'dummy', ...(word && { PADBRIDGE_PICTURE: word }) } });
    const set = await sizes();
    check(`a stream asks for the picture the player chose: ${word ?? 'no word, as it was'}`, set === asked && one.code === 1, `${set}, code ${one.code}`);
  }
  one = await ask(['signin'], { input: '\n' });
  check('signin without a code', one.answer?.error === 'code', one.tells);
  one = await ask(['signout']);
  check('signout', one.answer?.ok === true, one.tells);
  one = await ask(['wake', 'PS5-123', '127.0.0.1']);
  check('wake, a console that is not registered', one.answer?.error === 'wake', one.tells);

  // A console that does not exist, as chiaki-ng writes one down. Its key is 12345678, and nothing real.
  const bytes = (text) => Buffer.from(`@ByteArray(${text})`, 'utf16le').toString('hex');
  const host = `${SETTINGS}\\registered_hosts\\1`;
  await reg('add', `${SETTINGS}\\registered_hosts`, '/v', 'size', '/t', 'REG_DWORD', '/d', '1', '/f');
  for (const [name, type, value] of [['target', 'REG_DWORD', '1000100'], ['server_nickname', 'REG_SZ', 'PS5-123'], ['rp_key_type', 'REG_DWORD', '2'],
    ['server_mac', 'REG_BINARY', bytes('\x02\x11\x22\x33\x44\x55')], ['rp_regist_key', 'REG_BINARY', bytes(`12345678${'\0'.repeat(8)}`)], ['rp_key', 'REG_BINARY', bytes('\x11'.repeat(16))]]) {
    await reg('add', host, '/v', name, '/t', type, '/d', value, '/f');
  }
  const console = dgram.createSocket('udp4'), heard = [];
  console.on('message', (message) => heard.push(message.toString()));
  await new Promise((done) => { console.bind(9302, '127.0.0.1', done); });
  one = await ask(['wake', 'PS5-123', '127.0.0.1']);
  await wait(300);
  check('wake, a registered console hears it with the number of its key', one.answer?.ok === true && /^WAKEUP \* HTTP/.test(heard[0]) && /user-credential:305419896\b/.test(heard[0]), `${one.tells}, heard ${heard.length}: ${JSON.stringify(heard[0] ?? '').slice(0, 160)}`);
  console.close();

  // Streams as the app starts them: no window, the sound to nobody, spoken to by stdin.
  const stream = (args, options) => run(path.join(BRIDGE, 'chiaki.exe'), args, { ...options, env: { QT_FORCE_STDERR_LOGGING: '1', SDL_AUDIODRIVER: 'dummy', PADBRIDGE_NO_WINDOW: '1', CHIAKI_NET_INPUT_PORT: '9370', CHIAKI_STREAM_OUT_URL: 'rtsp://padbridge:nobody@127.0.0.1:8599/console' } });
  const home = (name, address) => ['--exit-app-on-stream-exit', 'stream', name, address];
  one = await stream(home('PS5-999', '127.0.0.1'));
  check('stream, a console that is not registered', /No configuration found/.test(one.out) && one.code === 1, `code ${one.code}, ${one.ms} ms`);
  one = await stream(['padbridge', 'stream', 'ab'.repeat(32)]);
  check('stream through PSN, signed out', /"error":"psn"/.test(one.out), `code ${one.code}, ${one.ms} ms`);
  // chiaki-ng must not take our streams for crashes of Vulkan: that would turn it to OpenGL for good.
  const drawing = async () => { const pending = await setting('vulkan_startup_pending'), renderer = await setting('render_backend'); return { kept: pending !== 'true' && !renderer, tells: `Vulkan pending ${pending}, renderer ${renderer}` }; };
  const ended = async (name, ok) => { const { kept, tells } = await drawing(); check(name, ok && kept, `code ${one.code}, ${one.ms} ms, ${tells}${ok && kept ? '' : `\n       said: ${some(one.out)}\n       ${written()}`}`); };
  // The computers of GitHub have nothing that decodes a picture.
  one = await stream(home('PS5-123', '127.0.0.1'));
  await ended('stream, a computer that cannot decode the picture: it says so and ends', /"error":"session"/.test(one.out) && one.code === 1 && one.ms < 15000);
  await reg('add', `${SETTINGS}\\settings`, '/v', 'hw_decoder', '/d', '', '/f');   // the processor decodes
  one = await stream(home('PS5-123', '127.0.0.1'));
  await ended('stream, a console that refuses: the try ends by itself', one.code === 0 && !/"error"/.test(one.out));
  one = await stream(home('PS5-123', '192.0.2.1'), { during: (child) => setTimeout(() => child.stdin.end(), 4000) });
  await ended('stream, a console that never answers: the end of stdin ends it', one.code === 0 && one.ms > 4000 && one.ms < 11000);
  // Its window is never shown, and must not be drawn for nobody: that took a whole core for as long as a stream ran.
  let used;
  await stream(home('PS5-123', '192.0.2.1'), { during: async (child) => {
    await wait(3000);
    const asked = `$p = Get-Process -Id ${child.pid}; $a = $p.TotalProcessorTime; Start-Sleep 4; $p.Refresh(); ($p.TotalProcessorTime - $a).TotalMilliseconds / 40`;
    used = parseFloat((await run('powershell.exe', ['-NoProfile', '-Command', asked], { input: '' })).out);
    child.stdin.end();
  } });
  check('stream, no picture yet: chiaki-ng leaves the processor alone', used < 20, `${used}% of a core`);
  // Many players here have a name in Thai letters, and the folder of the bridge is in theirs.
  const thai = path.join(HERE, 'ผู้เล่น คนหนึ่ง', 'ps-bridge');
  fs.cpSync(BRIDGE, thai, { recursive: true });
  one = await ask(['consoles'], { dir: thai });
  check('from a folder with a Thai name', /^https:/.test(one.answer?.signin), one.tells);
}

async function picture() {
  const secret = crypto.randomBytes(24).toString('hex'), user = 'padbridge';
  fs.mkdirSync('mtx', { recursive: true });
  const config = path.join(HERE, 'mtx', 'mediamtx.yml');
  fs.writeFileSync(config, `logLevel: info
authMethod: internal
authInternalUsers:
  - user: ${user}
    pass: ${secret}
    ips: ['127.0.0.1', '::1']
    permissions:
      - { action: publish, path: console }
      - { action: read, path: console }
rtmp: false
hls: false
srt: false
moq: false
rtspAddress: 127.0.0.1:8554
rtspTransports: [tcp]
webrtcAddress: 127.0.0.1:8889
webrtcLocalUDPAddress: 127.0.0.1:8189
webrtcAllowOrigins: []
webrtcIPsFromInterfaces: false
webrtcAdditionalHosts: [127.0.0.1]
paths:
  console: {}
`);
  // A PlayStation cuts a frame into about 80 slices: here one for every 45 blocks.
  const film = path.join(HERE, 'mtx', 'film.h264');
  const made = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=60', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-bf', '0', '-g', '120', '-x264-params', 'slice-max-mbs=45', '-pix_fmt', 'yuv420p', '-f', 'h264', film], { input: '' });
  if (made.code !== 0) { check('a film to send', false, some(made.out)); return; }
  let server, sender;
  const served = run(path.join(BRIDGE, 'mediamtx.exe'), [config], { input: '', limit: 60000, during: (child) => { server = child; } });
  await wait(1000);
  const sent = run(path.join(TOOLS, 'streamout_test.exe'), ['publish', `rtsp://${user}:${secret}@127.0.0.1:8554/console`, film, '40'], { input: '', limit: 45000, env: { MORE: BRIDGE }, during: (child) => { sender = child; } });
  const win = new BrowserWindow({ width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
  // As the play window does: without it the browser ties its sockets to the network cards, and none gets to 127.0.0.1.
  win.webContents.setWebRTCIPHandlingPolicy('default_public_interface_only');
  await win.loadFile(path.join(__dirname, 'try-bridge.html'));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const began = Date.now(), authorization = `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;
  let answer = null, tells = 'MediaMTX gave none', reached = false;
  while (!answer && Date.now() - began < 8000) {
    const reply = await fetch('http://127.0.0.1:8889/console/whep', { method: 'POST', body: await js('offer()'), headers: { 'content-type': 'application/sdp', authorization } }).catch(() => null);
    answer = reply?.status === 201 ? await reply.text() : (await wait(300), null);
  }
  if (answer) {
    await js(`take(${JSON.stringify(answer)})`);
    for (let n = 0; n < 20 && (await js('peer.connectionState')) !== 'connected'; n++) await wait(200);
    await wait(1000);
    const first = await js('numbers()');
    await wait(3000);
    const last = await js('numbers()'), fps = (last.frames - first.frames) / 3;
    tells = `${last.state}, ${last.size}, ${fps.toFixed(1)} frames a second, sound packets ${last.sound - first.sound}, lost ${last.lost}`;
    reached = last.state === 'connected' && last.size === '1280x720' && fps > 20 && last.sound > first.sound;
    fs.writeFileSync('picture.png', (await win.webContents.capturePage()).toPNG());
  }
  check('the picture and the sound reach a page', reached, tells);
  server.kill(); sender.kill();
  const [a, b] = await Promise.all([served, sent]);
  if (!reached) { say(`       MediaMTX: ${some(a.out)}`); say(`       sender: code ${b.code}, ${some(b.out)}`); }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const began = Date.now();
  // It signs out, and writes its own console where chiaki-ng keeps the real ones: never where somebody plays.
  if ((await reg('query', SETTINGS)).code === 0) { check('nobody uses chiaki-ng on this computer', false, 'their sign-in and consoles would be lost'); app.exit(1); return; }
  const guard = (name, job) => job().catch((err) => check(name, false, err.stack));
  await Promise.all([guard('commands', commands), guard('picture', picture)]);
  say(`${failures} failed, ${Math.round((Date.now() - began) / 1000)} s`);
  app.exit(failures ? 1 : 0);
});
