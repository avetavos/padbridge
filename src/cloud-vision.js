'use strict';

const { execFileSync } = require('node:child_process');
const { homedir } = require('node:os');
const path = require('node:path');

const WIDTH = 512, HEIGHT = 288;
const VIDEO_MODEL = 'gemini-decision-2';
const MAX_VIDEO_BYTES = 1024 * 1024;
const providers = ['jev', 'openai', 'clef-flash', 'clef', 'clef-2', 'clef-omni',
  'gemini-decision-1', VIDEO_MODEL];
const instructions = 'Identify the active gameplay mode in this GTA screenshot. Prioritize menus and interaction prompts over the background. Use unknown if the evidence is ambiguous.';
const videoInstructions = 'Identify the active GTA gameplay mode in the LAST frame of this ordered video. Earlier frames are context only. Prioritize menus and interaction prompts over the background. Use unknown if the evidence is ambiguous.';
const criteria = {
  foot: 'Character on foot, including standing beside a car before starting entry',
  driver: 'Controlling a vehicle, including chase view or piloting an aircraft',
  passenger: 'Riding in a vehicle visibly controlled by someone else',
  transition: 'Entering or leaving a vehicle, active lockpicking ring or hotwiring',
  menu: 'Menu, map, help, vehicle scan, choice or service panel',
  unknown: 'Cutscene, obscured view or unclear mode',
};

function readKey(provider) {
  // A user-owned helper can query the OS credential store. Never pass the
  // secret through command-line arguments, profile JSON or renderer IPC.
  try {
    const value = execFileSync(
      path.join(homedir(), '.config', 'padbridge', 'vision-key'), [provider],
      { encoding: 'utf8', timeout: 12000, maxBuffer: 8192, stdio: ['ignore', 'pipe', 'ignore'] });
    if (value.trim()) return value.trim();
  } catch { /* Never propagate helper output. */ }
  throw new Error('Cloud vision key unavailable');
}

function cloudflareAuth(value) {
  try {
    const { accountId, token } = JSON.parse(value);
    if (typeof accountId === 'string' && /^[a-f0-9]{32}$/i.test(accountId) &&
        typeof token === 'string' && /^[!-~]+$/.test(token)) return { accountId, token };
  } catch { /* A JSON parse error can include the private credential. */ }
  throw new Error('Cloudflare account ID or token unavailable');
}

function decode(answer) {
  if (answer?.type !== 'choice' || typeof answer.choice !== 'string' || !Object.hasOwn(criteria, answer.choice)) return null;
  const raw = Array.isArray(answer.probabilities)
    ? Object.fromEntries(answer.probabilities.map((p) => [p.value, p.probability]))
    : answer.probabilities;
  const scores = {};
  for (const label of Object.keys(criteria)) {
    const p = raw?.[label];
    if (!Number.isFinite(p) || p < 0 || p > 1) return null;
    scores[label] = p;
  }
  const prediction = answer.choice;
  return { prediction, confidence: scores[prediction], scores };
}

// The same question and labels are used across providers. Only the transport
// format changes. Credentials never come from a page or a model response.
function service(provider, credential) {
  const questions = { mode: { type: 'choice', instructions, criteria } };
  if (provider.startsWith('gemini-')) {
    return {
      model: provider,
      url: 'https://generativelanguage.googleapis.com/v1beta/decisions',
      headers: { 'x-goog-api-key': credential },
      payload: (data) => ({ input: [{ type: 'image', mime_type: 'image/jpeg', data }], questions }),
      answer: (data) => data.answers.mode,
    };
  }
  if (provider.startsWith('clef')) {
    const { accountId, token } = cloudflareAuth(credential);
    return {
      model: provider,
      url: `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/cloudflare/${provider}`,
      headers: { Authorization: 'Bearer ' + token },
      payload: (data) => ({ state: 'GTA gameplay screenshot', images: ['data:image/jpeg;base64,' + data], questions }),
      answer: (data) => data.success && data.result.answers.mode,
    };
  }
  if (provider === 'openai') {
    const choices = Object.entries(criteria).map(([value, description]) => ({ value, description }));
    return {
      model: 'gpt-6-luna',
      url: 'https://api.openai.com/v1/decisions',
      headers: { Authorization: 'Bearer ' + credential },
      payload: (data) => ({
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,' + data }] }],
        questions: [{ name: 'mode', type: 'choice', instructions, choices }],
      }),
      answer: (data) => data.answers.find((a) => a.name === 'mode'),
    };
  }
  return {
    model: 'jev-1.16.0',
    url: 'https://api.typesafe.ai/v1/systemone',
    headers: { Authorization: 'Bearer ' + credential, 'TypeSafe-Danger-Zone-Images': 'true' },
    payload: (data) => ({
      state: { screenshot: 'game-frame' },
      assets: { 'game-frame': { type: 'image', format: 'jpg', data_base64: data } },
      questions,
    }),
    answer: (data) => data.answers.mode,
  };
}

function createClient(provider = 'jev', { key, request = fetch } = {}) {
  if (!providers.includes(provider)) throw new Error('Choose ' + providers.join(', '));
  const { model, url, headers, payload, answer } = service(provider, key || readKey(provider));
  headers['Content-Type'] = 'application/json';

  async function classify(jpeg, signal) {
    if (!Buffer.isBuffer(jpeg) || jpeg.length > 256 * 1024 || jpeg[0] !== 255 || jpeg[1] !== 216) {
      throw new Error('Invalid JPEG frame');
    }
    return decide(payload(jpeg.toString('base64')), signal);
  }
  async function classifyVideo(mp4, signal) {
    if (model !== VIDEO_MODEL) throw new Error('Video requires ' + VIDEO_MODEL);
    if (!Buffer.isBuffer(mp4) || mp4.length < 16 || mp4.length > MAX_VIDEO_BYTES ||
        mp4.toString('latin1', 4, 8) !== 'ftyp') throw new Error('Invalid MP4 clip');
    return decide({
      input: [{ type: 'video', mime_type: 'video/mp4', data: mp4.toString('base64') }],
      questions: { mode: { type: 'choice', instructions: videoInstructions, criteria } },
    }, signal);
  }
  async function decide(input, signal = AbortSignal.timeout(8000)) {
    signal.throwIfAborted();
    const body = { model, ...input };
    let response;
    try {
      response = await request(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal });
    } catch {
      throw new Error(signal.aborted ? 'Cloud vision cancelled or timed out' : 'Cloud vision connection failed');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(new Error('Cloud vision HTTP ' + response.status), { status: response.status });
    }
    try {
      const result = decode(answer(await response.json()));
      if (result) return result;
    } catch { /* Drop malformed replies and any text returned by the API. */ }
    throw new Error('Invalid cloud vision decision');
  }
  return { model, classify, classifyVideo };
}

module.exports = { createClient, providers, WIDTH, HEIGHT, VIDEO_MODEL, MAX_VIDEO_BYTES };
