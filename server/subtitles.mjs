// The central translating server of Thai subtitles, as a Cloudflare Worker. It holds the key of the model, so a
// player needs no account, and it keeps every line it has translated, so a line is paid for once and every
// player has it. An app gets a short code of a line and its Thai. The English stays here, for the second look:
// a stronger model reads the lines of a scene together and writes better Thai over the quick model's, which saw
// each line alone. The server does that once a minute with a key of its own, or the owner's computer does it
// with its own Claude (scripts/subtitle-look.js). How to put it up is in docs/design.md.
//
//   POST /         a line of English as the body. Answers as the trial's server (scripts/subtitle-relay.js) does:
//                  rows with the Thai so far after a ~, then all of it after an =. An answer without an = row
//                  has no Thai for the line.
//   GET /memory    ?rules=<name of the rules the asker's lines were made with>&after=<how far it has read>
//                  { rules, upTo, more, lines: [[code, Thai], ...] }: the lines translated since then.
//   POST /feedback { kind: 'problem' or 'idea', text, version, system }: what a player wrote on the page แจ้งปัญหา
//                  of the app. It is kept without the address it came from. `npm run feedback` shows the latest.
//
// A module of this kind is what a Worker must be; the rest of the project is CommonJS.
import text from '../src/subtitle-text.js';

const { keyOf, codeOf, soFar, thaiOnly, rules, second } = text;
// The quickest of 15 models that kept the meaning of slang: first word after 0.57 s, 0.003 baht a line (docs/experiments.md).
const MODEL = 'openai/gpt-6-luna';
// Its maker's quick channel first, the ordinary one when that is down: the same model 0.12 s sooner for a short line and
// 0.22 s for a long one, later than 0.9 s for 1 line of 96 where the ordinary one was for 10 of 96 (asked straight at
// OpenRouter, 1 Jan 2027), at twice the price. Through this server 9 of 32 were still later than 0.9 s, cause not known.
// The owner chose it. The channels of three other firms were slower than the ordinary one.
const QUICK = { order: ['openai/fast', 'openai'] };
// The model of the second look. With the lines around in view it put right all 16 of 87 real lines whose quick
// Thai was wrong; Claude Haiku 5.5 and GPT-6 Luna, given the same, left 6 and 3 wrong. 0.026 baht a line.
const SECOND = 'anthropic/claude-sonnet-5.6';
// Lines in one turn of the second look, the lines before them that it gets to read, and how long a line waits
// for the rest of its scene, in ms.
const TURN = 40, BEFORE = 6, REST = 120000;
// The name the kept lines go under: an app that holds lines of another name drops them and reads the list from
// the start. A new name only when every kept line must be made again. Until 1 Jan 2027 the words of the rules
// were part of it, so new rules threw every kept line away: a player who began the game that day had Thai at
// once for 4 of the first 92 lines. Now the lines stay, and docs/design.md tells how to have them looked at again.
const KEPT = 'kept-2';
const CHAT = (env) => `${env.CHAT || 'https://openrouter.ai/api'}/v1/chat/completions`;
// Lines in one answer of the list: the free plan gives a request 10 ms of processor time.
const PAGE = 2000;
const TEXT = { 'content-type': 'text/plain; charset=utf-8' };
const clean = (thai) => thai.replace(/<\/?line>/g, '').replace(/\s*\n\s*/g, ' ').trim();

/** The lines translated after `after`, for an app that starts. An asker with lines from other rules starts again. */
async function list(url, env) {
  const after = url.searchParams.get('rules') === KEPT ? Math.max(0, parseInt(url.searchParams.get('after'), 10) || 0) : 0;
  const { results } = await env.DB.prepare('SELECT n, code, thai FROM lines WHERE n > ? AND rules = ? ORDER BY n LIMIT ?').bind(after, KEPT, PAGE).all();
  return Response.json({ rules: KEPT, upTo: results.length ? results[results.length - 1].n : after, more: results.length === PAGE, lines: results.map((row) => [row.code, row.thai]) });
}

/** Keeps what a player wrote. Anybody can ask this address, so only what the page of the app can send is taken. */
async function feedback(request, env) {
  const body = +request.headers.get('content-length') > 10000 ? null : await request.text();
  if (body === null || body.length > 10000) return new Response(null, { status: 413 });
  let said;
  try { said = JSON.parse(body); } catch { /* not from the app */ }
  const text = typeof said?.text === 'string' ? said.text.trim().slice(0, 2000) : '';
  if (!text || !['problem', 'idea'].includes(said.kind)) return new Response(null, { status: 400 });
  if (!(await env.FEEDBACK.limit({ key: request.headers.get('cf-connecting-ip') || 'nobody' })).success) return new Response(null, { status: 429 });
  await env.DB.prepare('INSERT INTO feedback (at, kind, text, version, system) VALUES (?, ?, ?, ?, ?)')
    .bind(Date.now(), said.kind, text, String(said.version).slice(0, 20), String(said.system).slice(0, 60)).run();
  return new Response(null, { status: 204 });
}

/** Passes the model's words on as rows, and gives the Thai of the line when it is one, or ''. */
async function say(body, out, line) {
  const bytes = new TextEncoder(), words = new TextDecoder(), reader = body.getReader();
  let rest = '', said = '', thai = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const rows = (rest + words.decode(value, { stream: true })).split('\n');
      rest = rows.pop();
      const before = said;
      for (const row of rows) {
        try { said += (row.startsWith('data:') && JSON.parse(row.slice(5)).choices?.[0]?.delta?.content) || ''; } catch { /* the row that ends the answer */ }
      }
      if (said !== before && soFar(said)) await out.write(bytes.encode(`~${clean(said)}\n`));
    }
    if (thaiOnly(clean(said), line)) { thai = clean(said); await out.write(bytes.encode(`=${thai}\n`)); }
  } catch { thai = ''; /* the answer ends without an = row */ }
  await out.close().catch(() => {});
  return thai;
}

/** The model of the second look reads a scene by its rules. Gives its answer, or null when it could not be reached. */
async function chat(words, scene, env) {
  const asked = await fetch(CHAT(env), {
    method: 'POST',
    signal: AbortSignal.timeout(50000),                          // over before the next turn starts
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.LOOK_KEY}` },
    body: JSON.stringify({ model: SECOND, max_tokens: 6000, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: words }, { role: 'user', content: scene }] }),
  }).catch(() => null);
  if (!asked?.ok) return null;
  try { return (await asked.json()).choices[0].message.content; } catch { return ''; }
}

/**
 * The second look at the lines whose scene is over, in the order they were said. Every line of a turn is marked,
 * changed or not, so a line is paid for twice at the most; when the model cannot be reached they wait.
 * `ask` is the one who reads the scene: `chat` here, or the Claude of the owner's computer. Here it has a key of
 * its own, LOOK_KEY: its model costs 16 times the quick one, and a spending limit that it used up would leave
 * the players without Thai. Without that key the server has no second look, and the lines wait.
 * Gives how many lines it changed.
 */
async function look(env, now, ask = env.LOOK_KEY && chat) {
  if (!ask) return 0;
  const game = env.GAME || '';
  // A line the owner wrote by hand has no English, and is left as it is.
  // shortcut: lines of two players at once are mixed by time, tell the players apart when many play.
  const { results: rows } = await env.DB.prepare("SELECT code, thai, english, at FROM lines WHERE better = 0 AND at < ? AND rules = ? AND english != '' ORDER BY at, n LIMIT ?").bind(now - REST, KEPT, TURN).all();
  if (!rows.length) return 0;
  const { results: before } = await env.DB.prepare('SELECT thai, english FROM lines WHERE better = 1 AND at <= ? AND rules = ? ORDER BY at DESC, n DESC LIMIT ?').bind(rows[0].at, KEPT, BEFORE).all();
  const scene = [...before.reverse().map((row) => `-\t${row.english}\t${row.thai}`), ...rows.map((row, i) => `${i + 1}\t${row.english}\t${row.thai}`)].join('\n');
  const said = await ask(second(game), scene, env);
  if (said === null) return 0;
  const thai = new Map();
  try {
    for (const one of JSON.parse(said.replace(/^\s*```(?:json)?|```\s*$/g, '')).lines) {
      const row = rows[one[0] - 1], better = typeof one[1] === 'string' ? clean(one[1]) : '';
      if (row && better !== row.thai && thaiOnly(better, row.english)) thai.set(row, better);
    }
  } catch { /* an answer that cannot be read changes nothing */ }
  // A changed line is written anew, so it gets a new n and every app takes it at its next start.
  await env.DB.batch(rows.map((row) => (thai.has(row)
    ? env.DB.prepare('INSERT OR REPLACE INTO lines (code, thai, rules, english, at, better) VALUES (?, ?, ?, ?, ?, 1)').bind(row.code, thai.get(row), KEPT, row.english, row.at)
    : env.DB.prepare('UPDATE lines SET better = 1 WHERE code = ? AND rules = ?').bind(row.code, KEPT))));
  return thai.size;
}

export default {
  scheduled: (event, env) => look(env, Date.now()),
  look,
  async fetch(request, env, ctx) {
    const url = new URL(request.url), game = env.GAME || '';
    if (request.method === 'GET' && url.pathname === '/memory') return list(url, env);
    if (request.method === 'POST' && url.pathname === '/feedback') return feedback(request, env);
    if (request.method !== 'POST' || url.pathname !== '/') return new Response(null, { status: 404 });
    if (+request.headers.get('content-length') > 2000) return new Response(null, { status: 413 });
    const line = (await request.text()).trim().slice(0, 300);
    if (keyOf(line).length < 2) return new Response(null, { status: 400 });
    const code = codeOf(line);
    const kept = await env.DB.prepare('SELECT thai FROM lines WHERE code = ? AND rules = ?').bind(code, KEPT).first();
    if (kept) return new Response(`=${kept.thai}\n`, { headers: TEXT });
    // Only a line that costs money counts against a player's share. The key's own spending limit is the last word.
    if (env.LIMIT && !(await env.LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'nobody' })).success) return new Response(null, { status: 429 });
    const asked = await fetch(CHAT(env), {
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.SUB_KEY}` },
      // Not to think first: a line is on the screen for a second. No lines before it: they made the Thai no better
      // and the answer 2.5 times the price, and Thai that is kept must be right whoever asks.
      body: JSON.stringify({ model: MODEL, provider: QUICK, stream: true, max_tokens: 200, reasoning: { enabled: false }, messages: [{ role: 'system', content: rules(game) }, { role: 'user', content: `<line>${line}</line>` }] }),
    }).catch(() => null);
    if (!asked?.ok) return new Response(null, { status: 502 });
    const { readable, writable } = new TransformStream();
    // The answer is over before the line is written down: the player does not wait for the database.
    ctx.waitUntil(say(asked.body, writable.getWriter(), line).then((thai) => thai && env.DB.prepare('INSERT OR REPLACE INTO lines (code, thai, rules, english, at, better) VALUES (?, ?, ?, ?, ?, 0)').bind(code, thai, KEPT, line, Date.now()).run()));
    return new Response(readable, { headers: TEXT });
  },
};
