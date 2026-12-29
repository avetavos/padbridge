'use strict';

// Only these display strings may leave the main process. Xbox status text
// can also contain names, messages, or unrelated activity.
const regions = [
  'Key Lento', 'Leonida Keys', 'Vice City', 'Grassrivers', 'Port Gellhorn',
  'Ambrosia', 'Mount Kalaga', 'Mount Kalaga National Park',
];
const title = /^(?:grand theft auto|gta) (?:vi|6)$/i;
const sensor = /^sensor\.[a-z0-9_]{1,248}$/;

/** Read the selected Home Assistant Xbox entities once, for display only. */
function createPresence(env, fetchImpl = globalThis.fetch) {
  const { PADBRIDGE_HA_URL: url, PADBRIDGE_HA_TOKEN: token, PADBRIDGE_HA_TITLE: playing,
    PADBRIDGE_HA_STATUS: status, PADBRIDGE_HA_INGAME: inGame } = env ?? {};
  if (!/^https?:\/\//i.test(url) || !token || /\s/.test(token) || !sensor.test(playing) || !sensor.test(status) ||
      playing === status || (inGame !== undefined && !/^binary_sensor\.[a-z0-9_]{1,241}$/.test(inGame))) return null;
  let base;
  try { base = new URL(url); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.href !== base.origin + '/' || !(base.protocol === 'https:' || (local && base.protocol === 'http:'))) return null;

  return async () => {
    const signal = AbortSignal.timeout(3000);
    async function read(id) {
      const response = await fetchImpl(`${base.origin}/api/states/${id}`, {
        headers: { Authorization: `Bearer ${token}` }, redirect: 'error', cache: 'no-store', signal,
      });
      if (!response.ok) return null;
      const data = await response.json();
      if (data.entity_id !== id || typeof data.state !== 'string') return null;
      return data.state.trim();
    }
    try {
      const [game, text, active] = await Promise.all([read(playing), read(status), inGame && read(inGame)]);
      if (!title.test(game) || (inGame && active !== 'on') || !text) return null;
      const activity = text.toLowerCase().replace(/^(?:grand theft auto|gta) (?:vi|6)\s*[-–—:]\s*/, '');
      if (!activity || /^(?:unknown|unavailable|offline|away|off)\b/.test(activity)) return null;
      return regions.find((name) => activity === 'exploring ' + name.toLowerCase()) ?? 'GTA VI';
    } catch {
      return null;
    }
  };
}

module.exports = { createPresence };
