'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const { execFileSync, spawnSync } = require('node:child_process');
const { toChiaki, mediamtxConfig, places, findBridge, padAnswer, consoleList, consoleCard, streamArgs, parseConsole, findConsoles, PORTS, profileOf, endProgram, measuredPing, PICTURE, createBridge } = require('../src/ps');
const { sanitize, changes, PS_MODELS, PICTURES } = require('../src/config');

/** The build changes chiaki-ng with perl. A Windows without it cannot run those lines, and does not build it either. */
const NO_PERL = spawnSync('perl', ['-v']).status !== 0 && 'needs perl';
/** What perl makes of the text. Its Windows build ends lines with \r\n; the connector is built with one that does not. */
const perl = (flags, edit, text) => execFileSync('perl', [flags, edit], { input: text, encoding: 'utf8' }).replaceAll('\r\n', '\n');

// The order of the W3C standard gamepad, as installVirtualPad() in src/preload.js builds it.
const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'VIEW', 'MENU', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'GUIDE'];

/** What chiaki-ng is told when these buttons of the virtual pad are down. */
const sent = (on = [], axes = [0, 0, 0, 0], values = {}) => JSON.parse(toChiaki(axes, BUTTONS.map((id) => values[id] ?? +on.includes(id))));

test('every button of the pad reaches the PlayStation button at the same place', () => {
  // ChiakiControllerButton of chiaki-ng: cross, circle, square, triangle, left, right, up, down, L1, R1, L3, R3, options, create, touchpad, PS.
  const bits = { A: 0, B: 1, X: 2, Y: 3, LEFT: 4, RIGHT: 5, UP: 6, DOWN: 7, LB: 8, RB: 9, LS: 10, RS: 11, MENU: 12, VIEW: 14, GUIDE: 15 };
  for (const id of BUTTONS) {
    if (id === 'LT' || id === 'RT') continue;
    assert.equal(sent([id]).buttons, 1 << bits[id], id);
  }
  assert.equal(sent(['A', 'RB', 'UP']).buttons, 1 | 1 << 9 | 1 << 6);
  assert.deepEqual(sent(), { v: 1, buttons: 0, l2: 0, r2: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
});
test('triggers go as pressure and sticks as far as they are pushed', () => {
  assert.deepEqual(sent(['LT']), { v: 1, buttons: 0, l2: 255, r2: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
  assert.equal(sent([], undefined, { RT: 0.5 }).r2, 128);
  const { lx, ly, rx, ry } = sent([], [-1, 1, 0.5, -0.25]);
  assert.deepEqual([lx, ly, rx, ry], [-32767, 32767, 16384, -8192]);
});
test('whatever the page sends, chiaki-ng gets numbers in range', () => {
  assert.deepEqual(JSON.parse(toChiaki([9, -9, NaN, 'x'], [5, -1, null, 'on', {}, undefined, 7, -3])),
    { v: 1, buttons: 1, l2: 255, r2: 0, lx: 32767, ly: -32767, rx: 0, ry: 0 });
  assert.deepEqual(JSON.parse(toChiaki()), sent());
  assert.deepEqual(JSON.parse(toChiaki('ab', { 0: 1 })), sent());
});

test('the machine to play on is kept, and the keys are the same for both', () => {
  const ps = sanitize({ platform: 'ps' });
  assert.equal(ps.platform, 'ps');
  assert.deepEqual(ps.profiles, sanitize().profiles);
  assert.equal(changes(ps).platform, 'ps');
  assert.equal(sanitize().platform, 'xbox');
  assert.equal(sanitize({ platform: 'switch' }).platform, 'xbox');
  // The console is chosen in the play window each time: an address or a name from an older version is not kept.
  assert.equal(sanitize({ platform: 'ps', ps: { host: '192.168.1.20', name: 'PS5-123' } }).ps, undefined);
});

test('the media server listens on this computer only, and nobody reads or sends without the password', () => {
  const text = mediamtxConfig();
  const addresses = text.split('\n').filter((line) => /Address:/.test(line));
  assert.equal(addresses.length, 3);
  for (const line of addresses) assert.match(line, /: 127\.0\.0\.1:\d+$/, line);
  for (const port of [PORTS.rtsp, PORTS.whep, PORTS.media]) assert.ok(text.includes(`127.0.0.1:${port}`), String(port));
  for (const off of ['api', 'rtmp', 'hls', 'srt', 'moq', 'playback', 'metrics', 'pprof']) assert.match(text, new RegExp(`^${off}: false$`, 'm'), off);
  assert.doesNotMatch(text, /user: any/);
  assert.match(text, /webrtcAllowOrigins: \[\]/);
});

test('the answer of a command of ours in chiaki-ng is its one line, whatever else is printed', () => {
  assert.deepEqual(padAnswer('qt.qpa.plugin: something\nPADBRIDGE {"consoles":[]}\n[I] more\n'), { consoles: [] });
  for (const none of ['', undefined, 'PADBRIDGE not json\n', 'PADBRIDGE []\n', 'PADBRIDGE null\n', 'x PADBRIDGE {"a":1}\n']) assert.deepEqual(padAnswer(none), {}, String(none));
});

test('the consoles to choose from are those of the account, each with where it is now', () => {
  const duid = 'ab'.repeat(32);
  // From PSN, and so from outside: a name becomes an argument of chiaki-ng, and so does the id.
  const account = [{ name: 'PS5-123', duid, remote: true, registered: true, more: 1 }, { name: 'PS5-456', duid, remote: false, registered: false },
    { name: '--passcode=1', duid, remote: true, registered: true }, { name: 'PS5-789', duid: 'xyz', remote: true, registered: true }, null, 'junk'];
  const found = [{ host: '192.168.1.20', name: 'PS5-123', type: 'PS5', awake: false }, { host: '192.168.1.30', name: 'PS4-1', type: 'PS4', awake: true }];
  assert.deepEqual(consoleList(account, found), [
    { name: 'PS5-123', duid, remote: true, registered: true, awake: false, host: '192.168.1.20' },
    { name: 'PS5-456', duid, remote: false, registered: false, awake: null, host: '' },
  ]);
  assert.deepEqual(consoleList(undefined, found), []);
});

// What a console answers to a search on the local network.
const answer = (status, fields) => `HTTP/1.1 ${status}\n${Object.entries(fields).map(([key, value]) => `${key}:${value}`).join('\n')}\n`;
const PS5 = { 'host-id': '0123456789AB', 'host-type': 'PS5', 'host-name': "Somebody's PS5", 'host-request-port': 997 };

test('a console says who it is and whether it is awake, and nothing else on the network counts as one', () => {
  assert.deepEqual(parseConsole(answer('200 Ok', PS5), '192.168.1.20'), { host: '192.168.1.20', name: "Somebody's PS5", type: 'PS5', awake: true });
  assert.equal(parseConsole(answer('620 Server Standby', { ...PS5, 'host-type': 'PS4' }), '192.168.1.20').awake, false);
  for (const junk of [answer('404 Not Found', PS5), answer('200 Ok', { ...PS5, 'host-type': 'TV' }), answer('200 Ok', { 'host-type': 'PS5' }),
    answer('200 Ok', { ...PS5, 'host-name': 'x'.repeat(65) }), answer('200 Ok', { ...PS5, 'host-name': '--passcode=1' }), 'hello', '']) {
    assert.equal(parseConsole(junk, '192.168.1.20'), null, junk);
  }
});

test('the consoles on the network are found without an address', async (t) => {
  // A console of our own on this computer, asleep.
  const fake = dgram.createSocket('udp4');
  t.after(() => { try { fake.close(); } catch { /* closed below */ } });
  await new Promise((done) => { fake.bind(0, '127.0.0.1', done); });
  fake.on('message', (text, from) => {
    if (String(text) === 'SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n') fake.send(answer('620 Server Standby', PS5), from.port, from.address);
  });
  const to = [['127.0.0.1', fake.address().port, '00030010']];
  const from = Date.now();
  assert.deepEqual(await findConsoles({ to, wanted: "Somebody's PS5", ms: 3000 }), [{ host: '127.0.0.1', name: "Somebody's PS5", type: 'PS5', awake: false }]);
  assert.ok(Date.now() - from < 1500, 'no more waiting once the wanted one has answered');
  await new Promise((done) => { fake.close(done); });
  assert.deepEqual(await findConsoles({ to, ms: 150 }), [], 'nobody there');
});

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('each console says what is known of it: on, in rest mode, not answering here, or what the last try came to', () => {
  const card = (one, failed) => consoleCard({ remote: true, registered: true, awake: null, ...one }, failed);
  assert.deepEqual(card({ awake: true }), { tone: 'on', status: 'เปิดอยู่', hint: '', action: 'เริ่มเล่น' });
  assert.deepEqual(card({ awake: false }), { tone: 'rest', status: 'โหมดพัก', hint: 'แอปจะปลุกเครื่องให้เอง', action: 'ปลุกเครื่องแล้วเล่น' });
  assert.match(card({ awake: false, registered: false }).hint, /ปลุก.*ลงทะเบียน/);
  assert.match(card({ awake: true, registered: false }).hint, /ลงทะเบียน/);
  // Nothing tells whether a console that does not answer here is off or somewhere else, so the card claims neither.
  assert.deepEqual([card({}).tone, card({}).status, card({}).action], ['away', 'ไม่พบในเครือข่ายนี้', 'เล่นผ่านอินเทอร์เน็ต']);
  assert.match(card({}).hint, /ปิดอยู่.*ที่อื่น|ที่อื่น.*ปิดอยู่/);
  // A try through PSN is the only thing that tells more, and the card keeps what it came to.
  assert.deepEqual([card({}, 'start').tone, card({}, 'start').status], ['lost', 'ปิดเครื่องหรือออฟไลน์']);
  assert.equal(card({}, 'unreachable').status, 'เชื่อมต่อไม่ได้');
  assert.equal(card({}, 'connect').status, 'เชื่อมต่อไม่สำเร็จ');
  for (const failed of ['start', 'unreachable', 'connect', 'psn']) assert.equal(card({}, failed).action, 'ลองอีกครั้ง', failed);
  // What the console itself says now counts for more than a try that failed.
  assert.equal(card({ awake: true }, 'start').status, 'เปิดอยู่');
  // Remote Play is off on the console: nothing to click, whatever else is known.
  for (const one of [{ remote: false }, { remote: false, awake: true }]) assert.deepEqual([card(one, 'start').status, card(one).action, card(one).tone], ['ยังไม่เปิด Remote Play', '', 'closed']);
  // The page shows these as they are.
  for (const part of ['one.status, one.tone', 'one.hint', 'one.action']) assert.ok(read('src/playstation/page.js').includes(part), part);
});

test('while a console is being reached the page says so by its name and something moves, until a picture or a failure', () => {
  const page = read('src/playstation/page.js'), style = read('src/playstation/style.css'), bridge = read('src/ps.js');
  assert.ok(page.includes('say(`กำลังเชื่อมต่อ ${name} อาจใช้เวลาสักครู่`, true)'));
  // The words and the moving background go together: every say() either keeps the wait or ends it.
  assert.match(page, /classList\.toggle\('waiting', waiting\)/);
  assert.match(page, /api\.onStatus\(\(text, over\) => \(over === 'pin' \? askPin\(text\) : over \? fail\(text\) : say\(text, true\)\)\)/);
  assert.match(read('src/preload.js'), /ipcRenderer\.on\('ps:status', \(_e, text, over\) => callback\(text, over\)\)/);
  // What the bridge says when it has given up ends the wait; a step on the way does not.
  for (const step of [/say\(`กำลังลงทะเบียน [^`]+`\);/, /say\(`กำลังปลุก [^`]+`\);/]) assert.match(bridge, step);
  for (const end of [/say\(why = '[^']+', true\);/, /say\('ระบบส่งภาพ[^']+', true\);/, /say\(why \|\| '[^']+', true\);/]) assert.match(bridge, end);
  // Motion that never stops, and for those who asked for less motion the light only brightens and dims where it is.
  // There and back without an end: a loop that only goes one way would jump to its start.
  for (const layer of ['before', 'after']) assert.match(style, new RegExp(`body:is\\(\\.waiting, \\.failed\\)::${layer} \\{[^}]*animation: drift [\\d.]+s ease-in-out infinite alternate`), layer);
  // The words are in the middle of the window, also when the wait ends in a failure. The light page keeps its own place for them.
  assert.match(style, /\n#status \{[^}]*inset: 50% 0 auto;[^}]*transform: translateY\(-50%\)/);
  assert.match(style, /body\.choosing #status \{[^}]*inset: 40% 0 auto;[^}]*transform: none/);
  // The owner wants the light behind the words and nothing else: no bar, no spinner.
  assert.doesNotMatch(style, /#note::(before|after)/);
  assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{\s*body:is\(\.waiting, \.failed\)::before, body:is\(\.waiting, \.failed\)::after \{ animation: breathe [\d.]+s [^;}]*infinite/);
});

test('the page of consoles says who is signed in, with the picture of the profile when it is on one of Sony\'s hosts', () => {
  const avatar = 'static-resource.np.community.playstation.net/avatar/default/DefaultAvatar.png';
  // PSN still hands out http addresses for avatars: the page asks the same host by https.
  assert.deepEqual(profileOf({ name: ' Player One ', picture: `http://${avatar}` }), { name: 'Player One', picture: `https://${avatar}` });
  // A picture from anywhere else is not asked for. The name alone will do.
  for (const picture of ['https://example.com/a.png', 'https://playstation.net.example.com/a.png', 'https://playstation.net/a.png', 'file:///a.png', 'javascript:0', 'no address', undefined, 7]) {
    assert.deepEqual(profileOf({ name: 'Player One', picture }), { name: 'Player One', picture: '' }, String(picture));
  }
  for (const nobody of [undefined, null, {}, { name: '' }, { name: '  ' }, { name: 7 }]) assert.equal(profileOf(nobody), null);
  assert.equal(profileOf({ name: 'x'.repeat(100) }).name.length, 64);
  // The page may load pictures from those hosts, and from no other place on the internet.
  const html = read('src/playstation/index.html'), page = read('src/playstation/page.js');
  assert.match(html, /img-src 'self' data: blob: https:\/\/\*\.playstation\.net https:\/\/\*\.playstation\.com;/);
  assert.match(html, /<button id="me" popovertarget="account"><img alt="" width="44" height="44"><span><\/span><\/button>/);
  // chiaki-ng answers the name and the address with the list, the bridge hands them on checked, and the page shows them.
  assert.match(read('scripts/chiaki/padbridge.cpp'), /object\["me"\] = QJsonObject\{\{"name", name\}, \{"picture", picture\}\};/);
  assert.match(read('src/ps.js'), /me: profileOf\(answer\.me\)/);
  assert.match(page, /face\.onerror = \(\) => \{ face\.hidden = true; \};/);
});

test('what can be done with the account is a menu under the profile, and signing out ends with the page of Sony open', () => {
  const html = read('src/playstation/index.html'), page = read('src/playstation/page.js'), main = read('src/main.js'), style = read('src/playstation/style.css');
  // The profile is the button. Its menu is a popover: it closes by itself on a choice, a click elsewhere or Escape.
  assert.match(html, /<div id="account" popover>\s*<button id="again" popovertarget="account" popovertargetaction="hide">ค้นหาเครื่องอีกครั้ง<\/button>\s*<button id="signout" popovertarget="account" popovertargetaction="hide">ออกจากระบบ<\/button>\s*<\/div>/);
  assert.doesNotMatch(html, /เปลี่ยนบัญชี|id="other"/);
  assert.match(style, /#me \{[^}]*anchor-name: --me;/);
  assert.match(style, /#account \{[^}]*position-anchor: --me;[^}]*top: anchor\(bottom\);[^}]*right: anchor\(right\);/);
  // Without a profile the button is still there, with words of its own: the menu is the only way to these two.
  assert.match(page, /textContent = who\?\.name \?\? 'บัญชี PlayStation Network';/);
  assert.doesNotMatch(page, /me\.hidden/);
  // Signing out: chiaki-ng forgets the account, Sony's page forgets it, and then that page opens at once (its QR code comes first).
  assert.match(read('scripts/chiaki/padbridge.cpp'), /int signout\(Settings \*settings\)\s*\{\s*settings->SetPsnAuthToken\(""\);\s*settings->SetPsnRefreshToken\(""\);/);
  assert.match(read('src/ps.js'), /signOut: \(\) => ask\(\['signout'\]\)/);
  // Before anything that can fail: a player who chose to sign out is signed out, whatever becomes of the window.
  assert.match(main, /if \(fresh\) \{ await bridge\.signOut\(\); await session\.fromPartition\(PSN_PARTITION\)\.clearStorageData\(\); \}\s*const page = await bridge\.signInPage\(\);/);
  assert.match(page, /'#signout'\)\.onclick = \(\) => signIn\(true\);/);
});

test('a program of the bridge is gone when the bridge stops, also one that takes no SIGTERM as chiaki-ng does', async () => {
  const { spawn } = require('node:child_process');
  const made = [];
  const program = (code, stdin) => { made.push(spawn(process.execPath, ['-e', code], { stdio: [stdin, 'ignore', 'ignore'] })); return made.at(-1); };
  const alive = (child) => new Promise((done) => { child.once('spawn', () => setTimeout(done, 300)); });
  try {
    // chiaki-ng is told by the end of its stdin, and ends by itself: nothing kills it.
    const polite = program("process.on('SIGTERM', () => {}); process.stdin.on('end', () => process.exit(7)).resume();", 'pipe');
    await alive(polite);
    await endProgram(polite, 5000);
    assert.deepEqual([polite.exitCode, polite.signalCode], [7, null]);
    // One that hears nothing is killed after the grace, and the promise is kept only then.
    const deaf = program("process.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000);", 'pipe');
    await alive(deaf);
    const asked = Date.now();
    await endProgram(deaf, 400);
    assert.equal(deaf.signalCode, 'SIGKILL');
    assert.ok(Date.now() - asked >= 350, 'not before the grace was over');
    // MediaMTX has no stdin of ours and ends on the signal.
    const plain = program('setInterval(() => {}, 1000);', 'ignore');
    await alive(plain);
    await endProgram(plain, 5000);
    assert.equal(plain.signalCode, 'SIGTERM');
    // Nothing to end: no promise to wait for.
    assert.equal(endProgram(plain), null);
    assert.equal(endProgram(null), null);
  } finally {
    for (const child of made) child.kill('SIGKILL');            // a test that failed leaves nothing running
  }
  const bridge = read('src/ps.js');
  assert.match(bridge, /ending = Promise\.all\(\[client, server\]\.map\(\(child\) => endProgram\(child\)\)\);/);
  // The next try starts when the programs of the last one are gone, and with them their hold on the ports.
  assert.match(bridge, /if \(fresh\) stop\(\);\s*const mine = stops;\s*await ending;\s*if \(mine !== stops\) return '';/);
  // The list is asked for when the player is choosing: a try that is still on ends there, and is not mistaken for the next one.
  assert.match(bridge, /async consoles\(\) \{\s*if \(!findBridge\(\)\) return \{ problem: MISSING \};\s*stop\(\);/);
  // What a program says after it was told to end is not what the try came to.
  assert.match(bridge, /if \(AWAY\[error\] && child === client\)/);
});

test('a console that wants the login passcode of its user gets it from the player, through the page', () => {
  const cpp = read('scripts/chiaki/padbridge.cpp'), bridge = read('src/ps.js'), page = read('src/playstation/page.js'), html = read('src/playstation/index.html');
  // chiaki-ng would ask in its window, which nobody sees, and wait there for ever. Our file in it asks the app instead.
  assert.match(cpp, /&QmlBackend::sessionPinDialogRequested, &app, \[\] \{ answer\(\{\{"pin", given \? "wrong" : "wanted"\}\}\); \}/);
  assert.match(cpp, /given = true;\s*backend->enterPin\(/);
  // The end of stdin is the word to stop: the console is told, and the program ends whatever comes of that.
  assert.match(cpp, /backend->psnCancel\(false\);\s*else\s*backend->stopSession\(false\);\s*\}\);\s*\/\/[^\n]*\n\s*std::this_thread::sleep_for\(std::chrono::seconds\(\d\)\);\s*end\(0\);/);
  // No window ever shows a frame, which chiaki-ng takes for a crash of Vulkan at its next start, unless told otherwise.
  assert.match(cpp, /void end\(int code\)\n\{\n[^}]*setValue\("settings\/vulkan_startup_pending", false\);[^}]*std::_Exit\(code\);\n\}/);
  // A computer that cannot decode the picture has no session to wait for: chiaki-ng told so before anybody could listen.
  assert.match(cpp, /if\(!backend->qmlSession\(\)\)\n\t\{\n\t\tanswer\(\{\{"error", "session"\}\}\);\n\t\tleave\(1\);\n\t\}/);
  // Both ways to a console are watched: the one through PSN in our file, the one at home by a line in chiaki-ng's main.cpp.
  assert.match(cpp, /\nvoid PadBridgeWatch\(QCoreApplication &app, QmlMainWindow &window\)\n\{/);
  assert.match(cpp, /QmlMainWindow window\(info\);[^\n]*\n\tPadBridgeWatch\(app, window\);/);
  assert.match(read('scripts/chiaki/sources.sh'), /PadBridgeWatch\(app, main_window\)/);
  // The bridge hands the question to the page, and only four digits back to chiaki-ng. They are a secret: never logged, never kept.
  assert.match(bridge, /if \(pin\) say\(pin === 'wrong' \? '[^']+' : '[^']+', 'pin'\);/);
  assert.match(bridge, /pin\(digits\) \{\s*if \(!\/\^\\d\{4\}\$\/\.test\(digits\) \|\| !client\?\.stdin\.writable\) return;\s*client\.stdin\.write\(`\$\{digits\}\\n`\);/);
  // The log tells that the console asked and that an answer went, so a try can be read afterwards. Never the digits.
  assert.match(bridge, /if \(pin\) log\(name, pin === 'wrong' \? '[^']+' : '[^']+'\);/);
  assert.match(bridge, /log\('chiaki', 'a login passcode was handed to the console'\);/);
  // MediaMTX is a program for a command window: Windows would open one over the game.
  assert.match(bridge, /stdio: \[name === 'chiaki' \? 'pipe' : 'ignore', 'pipe', 'pipe'\], windowsHide: true \}\);/);
  assert.doesNotMatch(bridge, /log\([^)]*digits/);
  const main = read('src/main.js');
  assert.match(main, /ipcMain\.handle\('ps:pin', \(e, digits\) => \{ if \(fromPS\(e\)\) bridge\.pin\(String\(digits\)\); \}\);/);
  assert.match(main, /webContents\.send\('ps:status', text, over === 'pin' \? over : over === true\)/);
  assert.match(read('src/preload.js'), /pin: \(digits\) => ipcRenderer\.invoke\('ps:pin', digits\)/);
  assert.match(html, /<form id="pin" hidden>\s*<input id="digits" type="password" inputmode="numeric" pattern="\\d\{4\}" maxlength="4" autocomplete="off" required aria-label="[^"]+">\s*<button>ยืนยัน<\/button>\s*<button type="button" id="leave">กลับไปหน้าเลือกเครื่อง<\/button>\s*<\/form>/);
  assert.match(page, /over === 'pin' \? askPin\(text\) : over \? fail\(text\) : say\(text, true\)/);
  // The form goes when there is something else to say: the picture came, or the try ended.
  assert.match(page, /failed\.hidden = pin\.hidden = true;/);
});

test('the window of chiaki-ng that is never shown is not asked to draw', { skip: NO_PERL }, () => {
  // With nothing to draw on, its pictures wait for ever, and it asks itself to draw again at once: a whole core of the
  // computer for the whole stream. Measured by running it, see docs/experiments.md; here only that the build stops it.
  const sources = read('scripts/chiaki/sources.sh'), window = 'void QmlMainWindow::scheduleUpdate(bool force, UpdateRequestReason reason)\n{\n    first();\n}\n';
  const edit = /perl -0pi -e '([^']+)' "\$WINDOW"/.exec(sources)?.[1];
  assert.ok(edit, 'sources.sh changes the window of chiaki-ng');
  const edited = (text) => perl('-0pe', edit, text);
  assert.equal(edited(window), window.replace('{\n', '{\n    if (qEnvironmentVariableIsSet("PADBRIDGE_NO_WINDOW")) return;   // never shown\n'));
  assert.equal(edited(edited(window)), edited(window));   // the script runs again over sources it has changed before
  // The app says so for every stream, and a player who opens chiaki-ng for its settings has a window that draws.
  assert.match(read('src/ps.js'), /PADBRIDGE_NO_WINDOW: '1'/);
  // A chiaki-ng that has changed there stops the build, instead of giving the core away again unseen.
  assert.match(sources, /grep -q 'PADBRIDGE_NO_WINDOW' "\$WINDOW" \|\| \{ echo "[^"]+" >&2; exit 1; \}/);
});

test('the picture of a PlayStation takes the whole screen when it comes, and the window is as before when the stream is over', () => {
  const main = read('src/main.js');
  // Worked through as the main process does it, with a page that only remembers what it was told.
  const [, body] = /\n(let psScreen = false;[\s\S]*?\n)ipcMain\.handle\('ps:consoles'/.exec(main);
  const told = [];
  const playWindow = { webContents: { async executeJavaScript(code, gesture) { told.push([code, gesture]); } } };
  const { fillScreen, leaveScreen, wait } = new Function('playWindow', `${body}; return { fillScreen, leaveScreen, wait() { psScreen = true; } };`)(playWindow);
  const fill = ['document.documentElement.requestFullscreen()', true], leave = ['document.fullscreenElement && document.exitFullscreen()', true];
  fillScreen();
  assert.deepEqual(told, [], 'no try is on: a picture that is asked for again later changes nothing');
  wait(); fillScreen(); fillScreen();
  // The page fills the screen, not the window: only then does the browser leave Escape to keepEscape(), as on the Xbox
  // page. And it knows by itself how the window was before, so that one already on the whole screen stays there.
  assert.deepEqual(told, [fill], 'once for a try: the picture asked for again after F11 leaves the window alone');
  leaveScreen();
  assert.deepEqual(told, [fill, leave]);
  assert.doesNotMatch(body, /setFullScreen/);
  // Where it happens: a try starts, MediaMTX has a picture to give, the stream ends, the player chooses again.
  assert.match(main, /psScreen = true;\s*return bridge\.start\(/);
  assert.match(main, /if \(answer && playWindow\) \{ .*fillScreen\(\); \}/);
  assert.match(main, /if \(over === true\) leaveScreen\(\);/);
  assert.match(main, /if \(!fromPS\(e\)\) return null;\s*leaveScreen\(\);/);
});

test('the play window of a PlayStation loads what that of Xbox loads, the Thai subtitles too', () => {
  // Worked through as the main process does it, with sessions that only remember what they were given.
  const [loop] = /for \(const file of \['prompts\.js'[\s\S]*?\n    \}/.exec(read('src/main.js'));
  const load = (subtitles) => {
    const given = { xbox: [], ps: [] };
    const session = { fromPartition: (name) => ({ registerPreloadScript: ({ filePath }) => given[name].push(filePath) }) };
    new Function('session', 'subtitles', 'path', '__dirname', 'PLAY_PARTITION', 'PS_PARTITION', loop)(session, subtitles, path, 'src', 'xbox', 'ps');
    return given;
  };
  const all = load({});
  assert.deepEqual(all.ps, all.xbox);
  assert.ok(all.ps.includes(path.join('src', 'subtitles-page.js')));
  // A computer with no reader of text gets no subtitles, on either.
  assert.deepEqual(load(null).ps, [path.join('src', 'prompts.js'), path.join('src', 'screen.js')]);
});

test('the picture of a PlayStation reaches the play window on loopback, also on Windows', () => {
  // A page that may use every address of the computer ties a socket to each, and on Windows none of those gets to
  // 127.0.0.1, where MediaMTX is: no picture ever came. Tied to none, it does. Only for our own page: Xbox is elsewhere.
  assert.match(read('src/main.js'), /\n  if \(ps\) webContents\.setWebRTCIPHandlingPolicy\('default_public_interface_only'\);/);
});

test('the PlayStation pages wear the dark of the PS App, and each window opens in that colour', () => {
  const style = read('src/playstation/style.css'), main = read('src/main.js');
  // Measured from the owner's pictures of the PS App: the page, and the card on it.
  assert.match(style, /body\.choosing \{ background: #121314;/);
  assert.match(style, /#consoles \.play \{[^}]*background: #1c1d1f;/);
  // A window that opened white would flash before the dark page is drawn.
  assert.match(main, /backgroundColor: ps \? '#121314' : '#000000'/);
  assert.match(main, /title: 'ลงชื่อเข้าใช้ PlayStation Network', backgroundColor: '#121314'/);
  // Dark scrollbars with the dark page, and a ring for the button the keyboard is on.
  assert.match(style, /color-scheme: dark/);
  assert.match(style, /button:focus-visible \{[^}]*outline: 2px solid #fff/);
});

test('a try that failed leaves the light where it was, and offers the same console again or the list', () => {
  const page = read('src/playstation/page.js'), style = read('src/playstation/style.css'), bridge = read('src/ps.js'), html = read('src/playstation/index.html');
  // The same light as in the wait, stopped: the rule that stops it comes after every rule that sets the animation.
  assert.match(style, /body\.failed::before, body\.failed::after \{ animation-play-state: paused; \}/);
  assert.ok(style.indexOf('animation-play-state: paused') > style.lastIndexOf('animation: '), 'a later animation would run again');
  assert.match(style, /body\.failed video \{ display: none; \}/);
  // Two buttons under the words, and the words no longer send the player to a key.
  assert.match(html, /<div id="status">\s*<p id="note"><\/p>\s*<p id="failed" hidden><button id="retry">ลองอีกครั้ง<\/button> <button id="back">กลับไปหน้าเลือกเครื่อง<\/button><\/p>\s*<form id="pin" hidden>[\s\S]*?<\/form>\s*<\/div>/);
  for (const line of bridge.split('\n')) if (/[ก-๙]/.test(line)) assert.doesNotMatch(line, /F5/, line.trim().slice(0, 60));
  // The same console again starts from nothing: what is left of the last try ends first, and the page waits for that.
  assert.match(page, /if \(problem\) fail\(problem\); else connect\(\);/);
  assert.match(page, /onclick = \(\) => play\(chosen, true\)/);
  assert.match(page, /onclick = \(\) => location\.reload\(\)/);
  assert.match(read('src/preload.js'), /start: \(name, fresh\) => ipcRenderer\.invoke\('ps:start', name, fresh === true\)/);
  assert.match(read('src/main.js'), /bridge\.start\(String\(name\), fresh === true\)/);
  assert.match(bridge, /start\(name, fresh = false\)/);
  // A try that failed must take its session on PSN away before the program ends: while it is there, PSN makes no new
  // one, and the same console again fails at once. chiaki-ng deletes it when it deletes its own session, so that comes first.
  const cpp = read('scripts/chiaki/padbridge.cpp');
  assert.match(cpp, /void leave\(int code\)\n\{\n\tQCoreApplication::sendPostedEvents\(nullptr, QEvent::DeferredDelete\);\n\tend\(code\);\n\}/);
  assert.match(cpp, /answer\(\{\{"error", error\}\}\);[^}]*\{ leave\(1\); \}, Qt::QueuedConnection\);/);
  // A stream that is over ends the same way, with no window of chiaki-ng taken apart.
  assert.match(cpp, /&QmlBackend::sessionChanged, &app, \[\]\(StreamSession \*session\) \{ if\(!session\) leave\(0\); \}\);/);
});

test('every model of console has its picture, and the player says which one a console is', () => {
  const page = read('src/playstation/page.js'), notice = read('src/playstation/NOTICE');
  assert.deepEqual(PS_MODELS, ['disc', 'digital', 'pro']);
  for (const model of PS_MODELS) {
    // The outline is a curve, so the edge stays sharp at any size; the body is the picture itself inside it.
    assert.match(read(`src/playstation/ps5-${model}.svg`), /^<svg [^>]*viewBox="0 0 \d+ \d+"[^>]*><clipPath id="edge"><path d="M[^"]+"\/><\/clipPath><image [^>]*clip-path="url\(#edge\)"/, model);
    assert.ok(page.includes(`${model}: '`), `the page has a name for ${model}`);
    assert.ok(notice.includes(`ps5-${model}.svg`), model);
  }
  assert.match(page, /`ps5-\$\{model\}\.svg`/);
  assert.match(read('src/playstation/index.html'), /img-src 'self' /);
  // The pictures are Sony's, and the note beside them says so.
  assert.match(notice, /Sony Interactive Entertainment/);
  // Nothing tells the model of a console, so the choice of the player is kept, by the name of the console.
  const kept = sanitize({ psModels: { 'PS5-123': 'pro', 'PS5-456': 'disc', 'PS5-789': 'ps6', ['x'.repeat(65)]: 'pro', constructor: 'digital' } }).psModels;
  assert.deepEqual(kept, { 'PS5-123': 'pro', constructor: 'digital' });
  assert.deepEqual(sanitize().psModels, {});
  assert.deepEqual(sanitize({ psModels: ['pro'] }).psModels, {});
  assert.deepEqual(changes(sanitize({ psModels: { 'PS5-123': 'pro' } })).psModels, { 'PS5-123': 'pro' });
  // A name like "constructor" is not a model that the player chose.
  assert.match(read('src/main.js'), /Object\.hasOwn\(config\.psModels, one\.name\)/);
  assert.match(read('src/main.js'), /ipcMain\.handle\('ps:model'/);
  assert.match(read('src/preload.js'), /setModel: \(name, model\) => ipcRenderer\.invoke\('ps:model', name, model\)/);
});

test('chiaki-ng is asked only for commands that our file in it has, and the build script puts that file in', () => {
  // A console at home is played on straight at its address; one that is elsewhere, through PSN by its id.
  const duid = 'ab'.repeat(32), one = { name: 'PS5-123', duid };
  assert.deepEqual(streamArgs(one, '192.168.1.20'), ['--exit-app-on-stream-exit', 'stream', 'PS5-123', '192.168.1.20']);
  assert.deepEqual(streamArgs(one, ''), ['padbridge', 'stream', duid]);
  const asked = [...new Set([...[...read('src/ps.js').matchAll(/ask\(\['(\w+)'/g)].map(([, command]) => command), streamArgs(one, '')[1]])].sort();
  assert.deepEqual(asked, ['consoles', 'register', 'signin', 'signout', 'stream', 'wake']);
  for (const command of asked) assert.ok(read('scripts/chiaki/padbridge.cpp').includes(`command == "${command}"`), command);
  // The key that wakes a console is a secret of the player: chiaki-ng uses it, and it never comes here.
  assert.doesNotMatch(read('src/ps.js'), /regist_key|user-credential|'defaults'/);
  assert.match(read('scripts/chiaki/sources.sh'), /padbridge\.cpp" "\$CHIAKI\/gui\/src\/padbridge\.cpp"/);
  // The window of chiaki-ng stays away while the play window shows the game.
  assert.match(read('src/ps.js'), /PADBRIDGE_NO_WINDOW/);
  assert.match(read('scripts/chiaki/sources.sh'), /PADBRIDGE_NO_WINDOW/);
});

test('chiaki-ng asks a PS5 for the picture the player chose, at home and through PSN', { skip: NO_PERL }, () => {
  // The page tells the player the rate that is really asked for.
  assert.deepEqual(Object.keys(PICTURE).sort(), PICTURES.ps.map(({ id }) => id).sort());
  for (const { id, name, data } of PICTURES.ps) {
    const [lines, rate] = PICTURE[id].split(' ');
    assert.ok(name.startsWith(`${lines}p`) && data.includes(`(${rate / 1000} Mbit/s)`), id);
  }
  assert.match(read('src/main.js'), /\(\) => config\.profiles\[config\.active\]\.picture\.ps\)/);
  // The build puts the word for it before the first command of chiaki-ng, also over sources it has changed before.
  const sources = read('scripts/chiaki/sources.sh'), edits = [...sources.matchAll(/perl -pi -e '([^']+)' "\$MAIN"/g)].map(([, edit]) => edit);
  const edit = edits.find((text) => text.includes('PadBridgePicture'));
  assert.ok(edit, 'sources.sh reaches the settings of chiaki-ng');
  const main = '\tif(args.length() == 0)\n\t\treturn RunMain();\n\n\tif(args[0] == "padbridge") { one(); }\n\tif(args[0] == "list")\n\tif(args[0] == "stream")\n';
  const lines = perl('-pe', edit, main).split('\n');
  assert.match(lines[3], /^\t\{ extern void PadBridgePicture\(Settings \*\); PadBridgePicture\(&settings\); PadBridgePicture\(&alt_settings\); \}$/);
  assert.deepEqual(lines.toSpliced(3, 1).join('\n'), main);
  assert.match(sources, /grep -q PadBridgePicture "\$MAIN" \|\| perl/);
  // Both ways to a console, and never anything but H.264: the play window shows nothing else.
  const cpp = read('scripts/chiaki/padbridge.cpp');
  assert.match(cpp, /^void PadBridgePicture\(Settings \*settings\)$/m);
  for (const way of ['Local', 'Remote']) for (const what of ['Codec', 'Resolution', 'Bitrate']) assert.ok(cpp.includes(`settings->Set${what}${way}PS5(`), what + way);
});

test('the bridge is the same on a Mac and on Windows', () => {
  const windows = read('.github/workflows/ps-bridge-windows.yml'), mac = read('scripts/ps-bridge.sh');
  for (const recipe of [windows, mac]) assert.match(recipe, /chiaki\/sources\.sh/);
  assert.equal(/MEDIAMTX: (v[\d.]+)/.exec(windows)[1], /MEDIAMTX="(v[\d.]+)"/.exec(mac)[1]);
  // Nobody is told any more that it is for a Mac only.
  for (const file of ['src/ps.js', 'src/settings/settings.js']) assert.doesNotMatch(read(file), /Mac เท่านั้น/, file);
});

test('the sign-in window makes no passkey request that nothing can answer, and says what works instead', () => {
  // Seen with a real account: the request waited until it timed out, and the PS App refused the QR code.
  assert.match(read('src/main.js'), /new WebContentsView\(\{ webPreferences: \{[^}]*disableBlinkFeatures: 'WebAuth'/);
  // The QR code comes first: with a passkey the phone has to sign in anyway, so typing the e-mail here was for nothing.
  assert.match(read('src/main.js'), /loadURL\(`\$\{page\.url\}&elements_visibility=showPSSignInPC`\)/);
  const words = read('src/playstation/signin.html');
  for (const word of ['QR', 'กล้อง', 'Sign In Manually', 'passkey', 'Sign In Using Other Methods']) assert.ok(words.includes(word), word);
  assert.doesNotMatch(words, /<script/);
});

test('the bridge is found where the build script leaves it, and not when a part is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-ps-'));
  try {
    assert.equal(findBridge(dir), null);
    const chiaki = path.join(dir, 'playgta/vendor/chiaki-ng/build/gui/chiaki.app/Contents/MacOS/chiaki');
    const mediamtx = path.join(dir, 'playgta/vendor/mediamtx/mediamtx');
    fs.mkdirSync(path.dirname(chiaki), { recursive: true });
    fs.writeFileSync(chiaki, '');
    assert.equal(findBridge(dir), null, 'without MediaMTX');
    fs.mkdirSync(path.dirname(mediamtx), { recursive: true });
    fs.writeFileSync(mediamtx, '');
    assert.deepEqual(findBridge(dir), { chiaki, mediamtx });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('on Windows the bridge is one folder with both programs in it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-ps-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const chiaki = path.join(dir, 'chiaki.exe'), mediamtx = path.join(dir, 'mediamtx.exe');
  fs.writeFileSync(chiaki, '');
  assert.equal(findBridge(dir), null, 'without MediaMTX');
  fs.writeFileSync(mediamtx, '');
  assert.deepEqual(findBridge(dir), { chiaki, mediamtx });
});

test('the bridge and the logs of chiaki-ng are where each system keeps such things', () => {
  assert.deepEqual(places({}, 'home'), { bridge: path.join('home', 'Library/PadBridge/ps-bridge'), logs: path.join('home', 'Library/Application Support/Chiaki/Chiaki/log') });
  assert.deepEqual(places({ LOCALAPPDATA: 'local', APPDATA: 'roaming' }, 'home'), { bridge: path.join('local', 'PadBridge/ps-bridge'), logs: path.join('roaming', 'Chiaki/Chiaki/log') });
  assert.equal(places({ LOCALAPPDATA: 'local', PADBRIDGE_PS_BRIDGE: 'mine' }, 'home').bridge, 'mine');
});

test('the app starts the programs of the bridge, hands the passcode on and ends them, whatever the system', async (t) => {
  // Node itself under the names of the two programs, with this to do before anything else.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-ps-')), told = path.join(dir, 'told.json'), duid = 'ab'.repeat(32);
  fs.writeFileSync(path.join(dir, 'fake.js'), `
    const fs = require('node:fs'), path = require('node:path');
    const say = (answer) => fs.writeSync(1, 'PADBRIDGE ' + JSON.stringify(answer) + '\\n');
    const [, , command, ...rest] = process.argv, { PADBRIDGE_NO_WINDOW, PADBRIDGE_PICTURE, SDL_AUDIODRIVER, QT_FORCE_STDERR_LOGGING, CHIAKI_STREAM_OUT_URL } = process.env;
    if (/mediamtx/.test(process.argv0)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);   // until it is killed
    if (command === 'consoles') say({ signin: 'https://sony/?', back: 'https://back/', consoles: [{ name: 'PS5-123', duid: '${duid}', remote: true, registered: true }] });
    if (command === 'stream' && fs.existsSync(${JSON.stringify(told)})) { say({ error: 'session' }); process.exit(1); }
    if (command === 'stream') {
      say({ pin: 'wanted' });
      fs.writeSync(2, 'chiaki.gui: Failed initializing OpenGL backend\\nchiaki.gui: nothing to tell\\n');
      const heard = fs.readFileSync(0, 'utf8');                 // until the app ends it
      fs.writeFileSync(${JSON.stringify(told)}, JSON.stringify({ rest, heard, PADBRIDGE_NO_WINDOW, PADBRIDGE_PICTURE, SDL_AUDIODRIVER, QT_FORCE_STDERR_LOGGING, out: CHIAKI_STREAM_OUT_URL }));
    }
    process.exit(0);`);
  // A link needs rights on Windows that a player's account does not have.
  for (const name of ['chiaki.exe', 'mediamtx.exe']) (process.platform === 'win32' ? fs.copyFileSync : fs.symlinkSync)(process.execPath, path.join(dir, name));
  const before = { NODE_OPTIONS: process.env.NODE_OPTIONS, PADBRIDGE_PS_BRIDGE: process.env.PADBRIDGE_PS_BRIDGE };
  Object.assign(process.env, { NODE_OPTIONS: `--require="${path.join(dir, 'fake.js').replaceAll('\\', '/')}"`, PADBRIDGE_PS_BRIDGE: dir });
  const said = [], words = [], logged = [];
  const bridge = createBridge(path.join(dir, 'data'), (_name, line) => logged.push(line), (text, kind) => { words.push(text); said.push(kind); }, () => '1080HQ');
  t.after(async () => {
    await bridge.stop();
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(dir, { recursive: true, maxRetries: 5 });
  });
  const { consoles } = await bridge.consoles();
  assert.deepEqual(consoles.map(({ name, tone }) => [name, tone]), [['PS5-123', 'away']]);
  assert.equal(await bridge.start('PS5-123'), '');
  for (let wait = 0; !said.includes('pin') && wait < 100; wait++) await new Promise((done) => { setTimeout(done, 50); });
  assert.deepEqual(said, ['pin'], 'the page is asked for the passcode');
  bridge.pin('0123');
  await bridge.stop();
  const { out, ...rest } = JSON.parse(fs.readFileSync(told, 'utf8'));
  assert.deepEqual(rest, { rest: [duid], heard: '0123\n', PADBRIDGE_NO_WINDOW: '1', PADBRIDGE_PICTURE: '1080 20000', SDL_AUDIODRIVER: 'dummy', QT_FORCE_STDERR_LOGGING: '1' });
  // A computer that cannot draw ends chiaki-ng at once: the log says why, and Windows shows that only when asked.
  assert.deepEqual(logged.filter((line) => /chiaki\.gui/.test(line)), ['chiaki.gui: Failed initializing OpenGL backend']);
  assert.match(out, /^rtsp:\/\/padbridge:[0-9a-f]{48}@127\.0\.0\.1:8554\/console$/);
  // The second time the computer cannot show the picture: the page says what to do about that, and not that the console is off.
  assert.equal(await bridge.start('PS5-123', true), '');
  for (let wait = 0; !said.includes(true) && wait < 100; wait++) await new Promise((done) => { setTimeout(done, 50); });
  assert.match(words.at(-1), /ไดรเวอร์การ์ดจอ/);
});

test('the way to the console is read from the log of the try that runs, where chiaki-ng wrote what it measured', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-ping-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  assert.equal(measuredPing(dir, 0), null, 'no log yet');
  assert.equal(measuredPing(path.join(dir, 'missing'), 0), null);
  const line = (ms) => `[2027-01-01 13:03:27:256256] [I] Senkusha determined average RTT = ${ms} ms\n`;
  fs.writeFileSync(path.join(dir, 'chiaki_session_2027-01-01_11-02-38-858858.log'), line('48.500'));
  fs.writeFileSync(path.join(dir, 'chiaki_session_2027-01-01_13-02-50-862862.log'), '[2027-01-01 13:03:26:895895] [I] Starting Senkusha\n');
  fs.writeFileSync(path.join(dir, 'other.log'), line('3.000'));
  assert.equal(measuredPing(dir, 0), null, 'the newest try has not measured yet, and an older one says nothing about it');
  fs.appendFileSync(path.join(dir, 'chiaki_session_2027-01-01_13-02-50-862862.log'), line('10.114'));
  assert.equal(measuredPing(dir, 0), 10);
  assert.equal(measuredPing(dir, Date.now() + 60000), null, 'a log from before this try began is not its own');
});
