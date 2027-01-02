'use strict';
// The play window for a PlayStation. The picture comes from chiaki-ng through MediaMTX as WebRTC, and
// the state of the virtual pad goes back to chiaki-ng. To the rest of PadBridge this page is what the
// Xbox page is: a <video> to read, and somebody who calls navigator.getGamepads().
const api = window.playstation;
const video = document.querySelector('video');
const note = document.querySelector('#note'), failed = document.querySelector('#failed');
const pin = document.querySelector('#pin'), digits = pin.querySelector('#digits');
const WAITING = 'กำลังรอภาพจาก PlayStation';
/** Words for the player. While something is on its way the background moves (style.css), so that the window never looks stuck. */
const say = (text, waiting = false) => {
  note.textContent = text;
  // In this order, and at once: the light of a try that failed goes on from where it stopped.
  document.body.classList.toggle('waiting', waiting);
  document.body.classList.remove('failed');
  failed.hidden = pin.hidden = true;
};

let peer = null, again;
function retry() {
  clearTimeout(again);
  again = setTimeout(connect, 1500);
}
/** One WHEP session. There is nothing to get until chiaki-ng has a picture, so this is asked again until there is. */
async function connect() {
  peer?.close();
  const mine = peer = new RTCPeerConnection();
  const stream = new MediaStream();
  for (const kind of ['video', 'audio']) mine.addTransceiver(kind, { direction: 'recvonly' });
  mine.ontrack = ({ track }) => { stream.addTrack(track); video.srcObject = stream; };
  mine.onconnectionstatechange = () => {
    if (mine !== peer) return;
    if (mine.connectionState === 'connected') say('');
    if (['failed', 'disconnected', 'closed'].includes(mine.connectionState)) { say(WAITING, true); retry(); }
  };
  await mine.setLocalDescription(await mine.createOffer());
  // The offer must carry the addresses: wait for them, but not for long.
  await new Promise((done) => {
    if (mine.iceGatheringState === 'complete') done();
    mine.onicegatheringstatechange = () => { if (mine.iceGatheringState === 'complete') done(); };
    setTimeout(done, 2000);
  });
  const answer = await api.offer(mine.localDescription.sdp).catch(() => null);
  if (mine !== peer) return;
  if (answer) await mine.setRemoteDescription({ type: 'answer', sdp: answer });
  else retry();
}

// Every pad of the standard layout counts, so a real controller works beside the keyboard.
let sent = '', sentAt = 0;
setInterval(() => {
  const axes = [0, 0, 0, 0], buttons = new Array(17).fill(0);
  for (const pad of navigator.getGamepads()) {
    if (pad?.mapping !== 'standard') continue;
    pad.axes.slice(0, 4).forEach((value, i) => { if (Math.abs(value) > Math.abs(axes[i])) axes[i] = value; });
    pad.buttons.slice(0, 17).forEach(({ value }, i) => { if (value > buttons[i]) buttons[i] = value; });
  }
  // On a change, and often enough besides: chiaki-ng lets every button go after 500 ms of silence.
  const state = `${axes}|${buttons}`, now = performance.now();
  if (state === sent && now - sentAt < 100) return;
  sent = state;
  sentAt = now;
  api.input(axes, buttons);
}, 4);

const pick = document.querySelector('#pick'), list = document.querySelector('#consoles'), signin = document.querySelector('#signin');
const me = document.querySelector('#me'), face = me.querySelector('img');
face.onerror = () => { face.hidden = true; };   // the name alone will do
// The pictures there are, and the name of each on its card. Nothing says which model a console is: the player does.
const MODELS = { disc: 'รุ่นใส่แผ่น', digital: 'รุ่นดิจิทัล', pro: 'PS5 Pro' };
const element = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
let chosen = '';
/** Plays on the console the player chose. With `fresh`, after a try that failed. */
async function play(name, fresh = false) {
  chosen = name;
  pick.hidden = true;
  document.body.classList.remove('choosing');   // dark from here on, for the picture
  say(`กำลังเชื่อมต่อ ${name} อาจใช้เวลาสักครู่`, true);
  const problem = await api.start(name, fresh);
  if (problem) fail(problem); else connect();
}

/** The end of a try. The light stops where it was, and the player says what comes next: the same console again, or the list. */
function fail(text) {
  if (document.body.classList.contains('choosing')) return;   // no try is on: the list says what the last one came to
  clearTimeout(again);                                         // nothing more to ask the media server for
  peer?.close();
  peer = null;
  note.textContent = text;
  document.body.classList.add('failed');
  document.body.classList.remove('waiting');
  pin.hidden = true;
  failed.hidden = false;
  failed.querySelector('#retry').focus();
}

/** The console wants the login passcode of its user before it shows anything. It goes to the console and is kept nowhere. */
function askPin(text) {
  say(text, true);
  pin.hidden = false;
  digits.value = '';
  digits.focus();
}
pin.onsubmit = (event) => {
  event.preventDefault();
  api.pin(digits.value);
  say('กำลังตรวจสอบรหัสผ่าน', true);
};

/** The player signs in to PlayStation Network in a window of Sony's page. With `fresh`, as somebody else. */
async function signIn(fresh) {
  pick.hidden = signin.hidden = true;
  say('ลงชื่อเข้าใช้ PlayStation Network ในหน้าต่างที่เปิดขึ้นมา');
  if (await api.signIn(fresh)) { choose(); return; }
  say('ยังไม่ได้ลงชื่อเข้าใช้ PlayStation Network');
  signin.hidden = false;
}

/** The consoles of the account to choose from. Signing in comes first when nobody is signed in. */
async function choose() {
  pick.hidden = signin.hidden = true;
  say('กำลังค้นหาเครื่อง PlayStation ของบัญชีนี้');
  const { consoles, signedOut, problem, me: who } = await api.consoles();
  if (signedOut) { signIn(false); return; }
  if (!consoles) { say(problem); signin.hidden = false; return; }
  say(consoles.length ? '' : 'ไม่พบเครื่อง PS5 ในบัญชีนี้ ลงชื่อเข้าใช้บนเครื่อง PS5 ด้วยบัญชีเดียวกันก่อน แล้วค้นหาเครื่องอีกครั้งจากเมนูที่โปรไฟล์');
  list.replaceChildren(...consoles.map((one) => {
    // What is known of the console and what a click will do, in words the app made (consoleCard() in src/ps.js).
    const card = element('div', ''), button = element('button', '', 'play'), picture = element('img', ''), chip = element('button', '', 'model');
    let model = one.model;
    const show = () => { picture.src = `ps5-${model}.svg`; chip.textContent = MODELS[model]; };
    show();
    picture.alt = '';
    chip.title = 'เปลี่ยนรูปให้ตรงกับรุ่นของเครื่อง';
    chip.onclick = () => {
      const all = Object.keys(MODELS);
      model = all[(all.indexOf(model) + 1) % all.length];
      show();
      api.setModel(one.name, model);
    };
    button.append(picture, element('b', one.name), element('small', one.status, one.tone));
    if (one.hint) button.append(element('span', one.hint));
    if (one.action) button.append(element('em', one.action));
    button.disabled = !one.action;
    button.onclick = () => play(one.name);
    card.append(button, chip);
    return card;
  }));
  // Who is signed in, as the PS App has it on its first page: the picture comes straight from Sony (see the policy of the page).
  // The button opens the menu of the account, so it is there without a profile too.
  me.querySelector('span').textContent = who?.name ?? 'บัญชี PlayStation Network';
  face.hidden = !who?.picture;
  if (who?.picture) face.src = who.picture;
  pick.hidden = false;
  list.querySelector('button:enabled')?.focus();
}

document.querySelector('#again').onclick = choose;
document.querySelector('#signout').onclick = () => signIn(true);   // signed out first, then Sony's page at once
signin.onclick = () => signIn(false);
failed.querySelector('#retry').onclick = () => play(chosen, true);
failed.querySelector('#back').onclick = pin.querySelector('#leave').onclick = () => location.reload();   // as F5 does: the list is asked for again
// A step on the way keeps the wait; what the app says when it has given up ends it.
api.onStatus((text, over) => (over === 'pin' ? askPin(text) : over ? fail(text) : say(text, true)));
choose();
