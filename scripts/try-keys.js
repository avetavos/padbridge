'use strict';
// Presses real keys into the app while it plays in full screen, and asks the system what they did to it.
//   npx electron scripts/try-keys.js
// It takes the keyboard, the mouse and the screen for half a minute: where somebody works, ask first.
// GitHub does it on a Windows and on a Mac, see .github/workflows/keys.yml.
const { app, BrowserWindow, session } = require('electron');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'padbridge-keys-'));
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
let failures = 0;
const check = (name, ok, more = '') => { if (!ok) failures += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${more && ` | ${more}`}`); };

// ── Another program, whose keys are as real to the system as those of a keyboard ──
const WINDOWS = {
  F8: [0x77, 0x42], F11: [0x7A, 0x57], Escape: [0x1B, 1], Tab: [9, 0x0F], KeyW: [0x57, 0x11], KeyB: [0x42, 0x30],
  CapsLock: [0x14, 0x3A], NumLock: [0x90, 0x45, 1], ShiftLeft: [0xA0, 0x2A], ControlLeft: [0xA2, 0x1D], AltLeft: [0xA4, 0x38], MetaLeft: [0x5B, 0x5B, 1],
};
const MAC = { F8: 100, F11: 103, Escape: 53, Tab: 48, KeyW: 13, KeyQ: 12, KeyH: 4, Space: 49, CapsLock: 57, ControlLeft: 59, MetaLeft: 55, ArrowLeft: 123 };
// It also watches the keys as a voice chat does, and keeps B to itself as a program that remaps keys does.
const USER32 = `Add-Type -Namespace W -Name K -UsingNamespace System.Threading -MemberDefinition '
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr more);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint process);
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint what, uint size, uint[] data, uint keep);
delegate System.IntPtr Proc(int code, System.IntPtr message, System.IntPtr data);
[DllImport("user32.dll")] static extern System.IntPtr SetWindowsHookEx(int id, Proc proc, System.IntPtr module, uint thread);
[DllImport("user32.dll")] static extern System.IntPtr CallNextHookEx(System.IntPtr hook, int code, System.IntPtr message, System.IntPtr data);
[DllImport("user32.dll")] static extern int GetMessage(byte[] message, System.IntPtr window, uint first, uint last);
[DllImport("kernel32.dll")] static extern System.IntPtr GetModuleHandle(string name);
public static int Heard;
static Proc watch = (code, message, data) => { Heard++; return Marshal.ReadInt32(data) == 0x42 ? (System.IntPtr)1 : CallNextHookEx(System.IntPtr.Zero, code, message, data); };
public static void Watch() { new Thread(() => { SetWindowsHookEx(13, watch, GetModuleHandle(null), 0); var message = new byte[64]; while (GetMessage(message, System.IntPtr.Zero, 0, 0) > 0) { } }) { IsBackground = true }.Start(); }'; [W.K]::Watch()`.replaceAll('\n', ' ');
const HANDS = `
#include <ApplicationServices/ApplicationServices.h>
#include <IOKit/hidsystem/IOHIDLib.h>
#include <IOKit/hidsystem/IOHIDParameter.h>
extern int CGSMainConnectionID(void);
extern CGError CGSGetGlobalHotKeyOperatingMode(int, int *);
int main(void) {
  char what[16]; int n; CGEventFlags flags = 0; io_connect_t keyboard = 0;
  IOServiceOpen(IOServiceGetMatchingService(0, IOServiceMatching("IOHIDSystem")), mach_task_self(), kIOHIDParamConnectType, &keyboard);
  while (scanf("%15s %d", what, &n) == 2) {
    int answer = 0;
    if (*what == 'd' || *what == 'u') {
      CGEventFlags flag = n == 55 ? kCGEventFlagMaskCommand : n == 59 ? kCGEventFlagMaskControl : n == 57 ? kCGEventFlagMaskAlphaShift : 0;
      flags = *what == 'd' ? flags | flag : flags & ~flag;
      CGEventRef key = CGEventCreateKeyboardEvent(NULL, n, *what == 'd');
      CGEventSetFlags(key, flags | (n == 123 ? kCGEventFlagMaskNumericPad | kCGEventFlagMaskSecondaryFn : 0));
      CGEventPost(kCGHIDEventTap, key); CFRelease(key);
    } else if (*what == 'c') {                           // Caps Lock as its key leaves it, or what it is now for n < 0
      bool on = n; if (n >= 0) IOHIDSetModifierLockState(keyboard, kIOHIDCapsLockState, on);
      IOHIDGetModifierLockState(keyboard, kIOHIDCapsLockState, &on); answer = on;
    } else if (*what == 'm') CGSGetGlobalHotKeyOperatingMode(CGSMainConnectionID(), &answer);
    else if (*what == 'p') answer = CGPreflightPostEventAccess();
    else if (*what == 'f') { ProcessSerialNumber front; pid_t pid = 0; GetFrontProcess(&front); GetProcessPID(&front, &pid); answer = pid; }
    printf("%d\\n", answer); fflush(stdout);
  }
}`;

function startHands() {
  const windows = process.platform === 'win32', file = path.join(home, 'hands');
  if (!windows) {
    fs.writeFileSync(`${file}.c`, HANDS);
    execFileSync('clang', ['-w', '-o', file, `${file}.c`, '-framework', 'ApplicationServices', '-framework', 'IOKit'], { stdio: 'inherit' });
  }
  const other = windows ? spawn('powershell.exe', ['-NoProfile', '-Command', '-'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }) : spawn(file, { stdio: ['pipe', 'pipe', 'inherit'] });
  const asked = [];
  let text = '';
  other.stdout.setEncoding('utf8').on('data', (more) => {
    const lines = (text + more).split(/\r?\n/);
    text = lines.pop();
    for (const line of lines) if (/^-?\d+$/.test(line)) asked.shift()?.(Number(line));
  });
  const ask = (line) => new Promise((done) => { asked.push(done); other.stdin.write(`${line}\n`); });
  if (windows) other.stdin.write(`${USER32}\n$p = [uint32]0; $s = [uint32[]](8, 0)\n`);
  const key = (code, up) => windows
    ? ask(`[W.K]::keybd_event(${WINDOWS[code][0]}, ${WINDOWS[code][1]}, ${(WINDOWS[code][2] ?? 0) + (up ? 2 : 0)}, [UIntPtr]::Zero); 0`)
    : ask(`${up ? 'u' : 'd'} ${MAC[code]}`);
  return {
    windows, stop: () => other.kill(),
    down: (code) => key(code), up: (code) => key(code, true),
    front: () => ask(windows ? '[void][W.K]::GetWindowThreadProcessId([W.K]::GetForegroundWindow(), [ref]$p); $p' : 'front 0'),
    // A program learns of the light when it starts: an older one that is not in front would tell what it was then.
    light: async (name = 'CapsLock') => windows ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `[Console]::${name === 'NumLock' ? 'NumberLock' : name}`], { encoding: 'utf8', windowsHide: true }).trim() === 'True' : !!await ask('caps -1'),
    heard: () => ask('[W.K]::Heard'),
    held: async (code) => !!await ask(`[int]([W.K]::GetAsyncKeyState(${WINDOWS[code][0]}) -lt 0)`),
    /**
     * On Windows what five presses of Shift bring: 4 is the shortcut, 8 the question. Those of a program do not count
     * for it, so the setting is all there is to see. On a Mac: 1 when its shortcuts are off.
     */
    mode: () => ask(windows ? '[void][W.K]::SystemParametersInfo(0x3A, 8, $s, 0); $s[1]' : 'mode 0'),
    allowed: () => windows ? 1 : ask('post 0'),
    lock: () => ask('caps 1'), unlock: () => ask('caps 0'),
  };
}

// ── The app, with a page that stands for the one of the Xbox ──
app.setPath('userData', home);
process.env.PADBRIDGE_SUBS_RELAY = 'none';      // or each try asks the real server for its list
app.whenReady().then(() => {
  const page = '<!doctype html><title>play</title><body style="margin:0;background:#123"><script>pressed = []; setInterval(() => { const pad = navigator.getGamepads().find(Boolean), now = pad ? [...pad.buttons.flatMap((one, i) => one.pressed ? [i] : []), ...(pad.axes[1] < -.5 ? ["ahead"] : [])].join("+") : ""; if (now !== (pressed.at(-1) ?? "")) pressed.push(now); }, 4)</script>';
  session.fromPartition('persist:xbox').protocol.handle('https', () => new Response(page, { headers: { 'content-type': 'text/html' } }));
});
process.argv.push('--play');
require('../src/main.js');

async function play() {
  const hands = startHands();
  let win;
  for (let n = 0; n < 100 && !win; n++) { await wait(100); win = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('xbox.com') && !one.webContents.isLoading()); }
  const js = (code) => win.webContents.executeJavaScript(code, true);
  check('keys of another program are let in', await hands.allowed());
  const tap = async (code, ms = 80) => { await hands.down(code); await wait(ms); await hands.up(code); };
  const locked = () => js('!!document.pointerLockElement');
  const inFront = async () => await hands.front() === process.pid;
  /** In front, filling the screen by the page or by F11, and with the keys taken. Each try starts from here. */
  const ready = async (full = 'page') => {
    if (!await inFront()) { if (hands.windows) { await tap('Escape'); win.minimize(); win.restore(); } app.focus({ steal: true }); win.focus(); await wait(700); }
    if (full === 'page' && !await js('!!document.fullscreenElement')) { await js('document.documentElement.requestFullscreen()'); await wait(1500); }
    for (let n = 0; n < 3 && !await locked(); n++) { await tap('F8'); await wait(900); }
    if (!await locked() || !win.isFullScreen() || !await inFront()) check('the game has the keys', false, `mouse ${await locked()}, full ${win.isFullScreen()}, in front ${await inFront()}`);
    await js('pressed.splice(0)');
  };
  /** Presses what is given, and tells whether the game stayed in front and which buttons of the pad went down. */
  const tried = async (name, keys, buttons, full) => {
    await ready(full);
    const there = BrowserWindow.getAllWindows().length;
    await keys();
    await wait(900);
    const seen = await js('pressed.splice(0)').catch(() => []), front = await inFront(), mouse = front && await locked();
    const came = !buttons || seen.some((now) => buttons.split('+').every((one) => now.split('+').includes(one)));
    check(name, front && mouse && win.isVisible() && there === BrowserWindow.getAllWindows().length && came,
      `in front ${front}, mouse ${mouse}, buttons ${seen.filter(Boolean).join(', ') || 'none'}`);
  };
  const together = (...codes) => async () => { for (const code of codes) { await hands.down(code); await wait(90); } for (const code of codes.reverse()) { await hands.up(code); await wait(60); } };
  const before = await hands.mode();

  // Caps Lock is Focus: both sticks pressed, 10 and 11. Escape is the menu of the game, 9.
  if (hands.windows) {
    await tried('Caps Lock is for the game', () => tap('CapsLock', 300), '10+11');
    check('its light is off after it', !await hands.light());
    if (await hands.light()) await tap('CapsLock');
    await tried('Num Lock changes nothing', () => tap('NumLock'));
    const numbers = await hands.light('NumLock');
    await tap('NumLock');
    check('its light is as it was', numbers === await hands.light('NumLock'));
    await tried('the Windows key opens nothing', () => tap('MetaLeft'));
    await tried('Ctrl and Escape is the menu of the game', together('ControlLeft', 'Escape'), '9');
    await tried('Alt and Tab, the partner and the weapons, stay here', together('AltLeft', 'Tab'), '15');
    await ready();
    await hands.down('ShiftLeft'); await wait(100);
    await tap('F8'); await wait(300);                     // stopped with a key down, which comes up outside
    await hands.up('ShiftLeft'); await wait(100);
    check('a key held at the end is not stuck', !await hands.held('ShiftLeft'));
    await hands.down('ShiftLeft'); await wait(100);
    await tap('F8'); await wait(600);                     // started with a key down, which comes up inside
    await hands.up('ShiftLeft'); await wait(100);
    check('a key held at the start is not stuck', !await hands.held('ShiftLeft'));
  } else {
    // A key that is only pretended does not turn the light on, so both are done as a keyboard does them.
    for (const time of ['first', 'second']) {
      await tried(`Caps Lock is for the game, the ${time} time`, async () => { await hands.lock(); await hands.down('CapsLock'); }, '10+11');
      check('its light is off after it', !await hands.light());
      await hands.unlock(); await hands.up('CapsLock');
    }
    await tried('Ctrl and an arrow stay on this desktop', together('ControlLeft', 'ArrowLeft'));
    // macOS has a shortcut for these two, and the browser leaves it what it has one for.
    await tried('Ctrl and Space are crouching and jumping', together('ControlLeft', 'Space'), '0+1');
    await tried('Cmd does not stop who walks', async () => {
      await hands.down('KeyW'); await wait(100); await tap('MetaLeft'); await wait(100);
      check('W is still down after it', await js('pressed.at(-1)') === 'ahead');
      await hands.up('KeyW');
    });
    await tried('Cmd and Tab stay here', together('MetaLeft', 'Tab'));
    await tried('Cmd and H hide nothing', together('MetaLeft', 'KeyH'));
  }
  const heard = hands.windows && await hands.heard();
  await tried('W walks', () => tap('KeyW'), 'ahead');
  if (hands.windows) {
    check('a program that watches the keys goes on doing so', await hands.heard() === heard + 2, `${await hands.heard() - heard} heard`);
    await tap('KeyB'); await wait(300);
    const seen = (await js('pressed.splice(0)')).filter(Boolean);
    check('a key another program keeps is not for the game', !seen.length, `buttons ${seen.join(', ') || 'none'}`);
  }
  await tried('Escape is the menu of the game', () => tap('Escape'), '9');
  await ready();
  check('the system keeps its shortcuts to itself', hands.windows ? !(await hands.mode() & 4) : await hands.mode() === 1);

  await tap('F8'); await wait(600);
  check('F8 gives the keys back', !await locked() && await hands.mode() === before, `mouse ${await locked()}, shortcuts ${await hands.mode()}, before ${before}`);
  if (hands.windows) {
    await tap('CapsLock');
    check('then Caps Lock is that of the system', await hands.light());
    await tap('CapsLock');
  } else {
    await hands.lock();
    await tap('F8'); await wait(900);
    const during = await hands.light();
    await tap('F8'); await wait(600);
    check('a light that was on before is on again after', !during && await hands.light());
    await hands.unlock();
  }
  // Filled by F11 the browser refuses to leave Escape to the page.
  await js('document.exitFullscreen()'); await wait(1500);
  await tap('F11'); await wait(1500);
  await tried('Escape in a screen filled by F11', () => tap('Escape'), '9', 'window');
  await tap('F11'); await wait(1500);
  check('F11 leaves the full screen, and the system has its keys', !win.isFullScreen() && await hands.mode() === before, `full ${win.isFullScreen()}, shortcuts ${await hands.mode()}`);
  if (!hands.windows) await tried('Cmd and Q quit nothing', together('MetaLeft', 'KeyQ'));
  await ready();
  win.close(); await wait(1000);
  check('a window that closes gives the keys back', await hands.mode() === before, `shortcuts ${await hands.mode()}`);
  hands.stop();
}

function end() {
  if (failures) console.log(fs.readFileSync(path.join(home, 'remote-play.log'), 'utf8'));
  console.log(`${failures} failed`);
  app.exit(failures ? 1 : 0);
}
process.on('uncaughtException', (err) => check('no error in the app', false, err.stack));
app.on('will-quit', () => { check('the app is still there', false); end(); });
app.whenReady().then(play).catch((err) => check('the try itself', false, err.stack)).then(end);
setTimeout(() => { console.log('took too long'); app.exit(1); }, 120000).unref();
