'use strict';
// What the player writes on the page แจ้งปัญหา, sent to PadBridge's own server (server/subtitles.mjs keeps it).

/** Sends it, and tells whether it arrived. `system` is the computer's kind, such as win32 10.0.19045 x64. */
async function sendFeedback(fetch, server, { kind, text, version, system }) {
  try {
    const answer = await fetch(`${server}/feedback`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, text, version, system }), signal: AbortSignal.timeout(10000),
    });
    return answer.ok;
  } catch { return false; }
}

module.exports = { sendFeedback };
