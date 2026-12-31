'use strict';
// The play window for a PlayStation. The picture comes from chiaki-ng through MediaMTX as WebRTC, and
// the state of the virtual pad goes back to chiaki-ng. To the rest of PadBridge this page is what the
// Xbox page is: a <video> to read, and somebody who calls navigator.getGamepads().
const api = window.playstation;
const video = document.querySelector('video');
const note = document.querySelector('#note');
const WAITING = 'กำลังรอภาพจาก PlayStation';
const say = (text) => { note.textContent = text; };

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
    if (['failed', 'disconnected', 'closed'].includes(mine.connectionState)) { say(WAITING); retry(); }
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
// The pictures there are, and the name of each on its card. Nothing says which model a console is: the player does.
const MODELS = { disc: 'มีช่องใส่แผ่น', digital: 'Digital Edition', pro: 'Pro' };
const element = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
/** Plays on the console the player chose. */
async function play(name) {
  pick.hidden = true;
  document.body.classList.remove('choosing');   // dark from here on, for the picture
  say(WAITING);
  const problem = await api.start(name);
  if (problem) say(problem); else connect();
}

/** The player signs in to PlayStation Network in a window of Sony's page. With `fresh`, as somebody else. */
async function signIn(fresh) {
  pick.hidden = signin.hidden = true;
  say('ลงชื่อเข้าใช้ PlayStation Network ในหน้าต่างที่เปิดขึ้น');
  if (await api.signIn(fresh)) { choose(); return; }
  say('ยังไม่ได้ลงชื่อเข้าใช้ PlayStation Network');
  signin.hidden = false;
}

/** The consoles of the account to choose from. Signing in comes first when nobody is signed in. */
async function choose() {
  pick.hidden = signin.hidden = true;
  say('กำลังหาเครื่อง PlayStation ของบัญชีนี้');
  const { consoles, signedOut, problem } = await api.consoles();
  if (signedOut) { signIn(false); return; }
  if (!consoles) { say(problem); signin.hidden = false; return; }
  say(consoles.length ? '' : 'บัญชีนี้ยังไม่มี PS5 ลงชื่อเข้าใช้ที่เครื่อง PS5 ด้วยบัญชีเดียวกันก่อน');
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
  pick.hidden = false;
  list.querySelector('button:enabled')?.focus();
}

document.querySelector('#again').onclick = choose;
document.querySelector('#other').onclick = () => signIn(true);
signin.onclick = () => signIn(false);
api.onStatus(say);
choose();
