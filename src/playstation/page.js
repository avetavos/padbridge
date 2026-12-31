'use strict';
// The play window for a PlayStation. The picture comes from chiaki-ng through MediaMTX as WebRTC, and
// the state of the virtual pad goes back to chiaki-ng. To the rest of PadBridge this page is what the
// Xbox page is: a <video> to read, and somebody who calls navigator.getGamepads().
const api = window.playstation;
const video = document.querySelector('video');
const note = document.querySelector('#note');
const WAITING = 'กำลังรอภาพจาก PlayStation ถ้าเครื่องพักอยู่จะใช้เวลาสักครู่';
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

api.onStatus(say);
api.start().then((problem) => {
  if (problem) { say(problem); return; }
  say(WAITING);
  connect();
});
