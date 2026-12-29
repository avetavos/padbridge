'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPresence } = require('../src/presence');

const env = {
  PADBRIDGE_HA_URL: 'https://ha.example.test:8123/',
  PADBRIDGE_HA_TOKEN: 'dummy.token',
  PADBRIDGE_HA_TITLE: 'sensor.me_now_playing',
  PADBRIDGE_HA_STATUS: 'sensor.me_status',
};
const withGame = { ...env, PADBRIDGE_HA_INGAME: 'binary_sensor.me_in_game' };
function mockFetch({ game = 'Grand Theft Auto VI', text = 'Grand Theft Auto VI - Exploring Key Lento',
  active = 'on', calls = [] } = {}) {
  const states = { 'sensor.me_now_playing': game, 'sensor.me_status': text, 'binary_sensor.me_in_game': active };
  return async (url, options) => {
    calls.push({ url, ...options });
    const id = url.split('/').pop();
    return Response.json({ entity_id: id, state: states[id], attributes: { friendly_name: 'private' } });
  };
}

test('presence is disabled without complete, validated opt-in', () => {
  const calls = [];
  const create = (config) => createPresence(config, mockFetch({ calls }));
  assert.equal(create({}), null);
  for (const key of Object.keys(env)) assert.equal(create({ ...env, [key]: undefined }), null);
  for (const url of ['http://ha.local:8123', 'http://localhost.example.test', 'ftp://localhost',
    'https://user:pass@localhost', 'https://ha.local/api', 'https://ha.local/?key=oops', 'wrong']) {
    assert.equal(create({ ...env, PADBRIDGE_HA_URL: url }), null);
  }
  for (const url of ['http://localhost:8123', 'http://127.0.0.1', 'http://[::1]']) {
    assert.equal(typeof create({ ...env, PADBRIDGE_HA_URL: url }), 'function');
  }
  assert.equal(create({ ...env, PADBRIDGE_HA_TITLE: 'sensor.me/../../other' }), null);
  assert.equal(create({ ...env, PADBRIDGE_HA_STATUS: 'sensor.me_status?x' }), null);
  assert.equal(create({ ...env, PADBRIDGE_HA_STATUS: env.PADBRIDGE_HA_TITLE }), null);
  assert.equal(create({ ...env, PADBRIDGE_HA_INGAME: 'sensor.me_active' }), null);
  assert.equal(create({ ...env, PADBRIDGE_HA_TOKEN: 'bad\r\nheader' }), null);
  assert.deepEqual(calls, []);
});

test('reads only selected entities on demand with a shared deadline and no redirects', async () => {
  const calls = [];
  const read = createPresence(env, mockFetch({ calls }));
  assert.equal(calls.length, 0);
  assert.equal(await read(), 'Key Lento');
  assert.deepEqual(calls.map((c) => c.url), [env.PADBRIDGE_HA_TITLE, env.PADBRIDGE_HA_STATUS]
    .map((id) => env.PADBRIDGE_HA_URL + 'api/states/' + id));
  for (const call of calls) {
    assert.equal(call.headers.Authorization, 'Bearer dummy.token');
    assert.equal(call.redirect, 'error');
    assert.equal(call.cache, 'no-store');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.signal, calls[0].signal);
  }
});

test('only a known area or a fixed game name can be displayed', async () => {
  const read = (text) => createPresence(withGame, mockFetch({ game: 'GTA VI', text }))();
  assert.equal(await read('exploring VICE CITY'), 'Vice City');
  assert.equal(await read('GTA VI – Exploring Port Gellhorn'), 'Port Gellhorn');
  for (const text of ['In a mission', 'Exploring Alice', 'Exploring Key Lento <a>', 'Alice - Exploring Key Lento']) {
    assert.equal(await read(text), 'GTA VI');
  }
});

test('no presence on another game, missing information or inactive account', async () => {
  for (const data of [{ game: 'Grand Theft Auto V' }, { game: 'Grand Theft Auto VI Guide' },
    { game: null }, { text: null }, { text: '' }, { text: 'unknown' }, { text: 'unavailable' },
    { text: 'Offline' }, { text: 'Away' }, { active: 'off' }, { active: 'unknown' }]) {
    assert.equal(await createPresence(withGame, mockFetch(data))(), null);
  }
});

test('network, HTTP, malformed or mismatched response and timeout failures return no presence', async (t) => {
  for (const fail of [() => { throw Error('offline'); }, () => new Response(null, { status: 401 }),
    () => new Response('invalid'), () => Response.json({ entity_id: 'sensor.other', state: 'GTA VI' })]) {
    assert.equal(await createPresence(env, fail)(), null);
  }
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const read = createPresence(env, (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const result = read();
  deadline.abort();
  assert.equal(await result, null);
});
