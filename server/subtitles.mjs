// The central translating server of Thai subtitles, as a Cloudflare Worker. It holds the key of the model, so a
// player needs no account, and it keeps every line it has translated (a short code of the line and its Thai,
// never the English), so a line is paid for once and every player has it. How to put it up is in docs/design.md.
//
//   POST /         a line of English as the body. Answers as the trial's server (scripts/subtitle-relay.js) does:
//                  rows with the Thai so far after a ~, then all of it after an =. An answer without an = row
//                  has no Thai for the line.
//   GET /memory    ?rules=<name of the rules the asker's lines were made with>&after=<how far it has read>
//                  { rules, upTo, more, lines: [[code, Thai], ...] }: the lines translated since then.
//
// A module of this kind is what a Worker must be; the rest of the project is CommonJS.
import text from '../src/subtitle-text.js';

const { keyOf, short, codeOf, soFar, thaiOnly, rules } = text;
// The quickest of 15 models that kept the meaning of slang: first word after 0.57 s, 0.003 baht a line (docs/experiments.md).
const MODEL = 'openai/gpt-6-luna';
// Lines in one answer of the list: the free plan gives a request 10 ms of processor time.
const PAGE = 2000;
const TEXT = { 'content-type': 'text/plain; charset=utf-8' };
const clean = (thai) => thai.replace(/<\/?line>/g, '').replace(/\s*\n\s*/g, ' ').trim();

/** The lines translated after `after`, for an app that starts. An asker with lines from other rules starts again. */
async function list(url, env, name) {
  const after = url.searchParams.get('rules') === name ? Math.max(0, parseInt(url.searchParams.get('after'), 10) || 0) : 0;
  const { results } = await env.DB.prepare('SELECT n, code, thai FROM lines WHERE n > ? AND rules = ? ORDER BY n LIMIT ?').bind(after, name, PAGE).all();
  return Response.json({ rules: name, upTo: results.length ? results[results.length - 1].n : after, more: results.length === PAGE, lines: results.map((row) => [row.code, row.thai]) });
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), game = env.GAME || '', name = short(MODEL + rules(game));
    if (request.method === 'GET' && url.pathname === '/memory') return list(url, env, name);
    if (request.method !== 'POST' || url.pathname !== '/') return new Response(null, { status: 404 });
    if (+request.headers.get('content-length') > 2000) return new Response(null, { status: 413 });
    const line = (await request.text()).trim().slice(0, 300);
    if (keyOf(line).length < 2) return new Response(null, { status: 400 });
    const code = codeOf(line);
    const kept = await env.DB.prepare('SELECT thai FROM lines WHERE code = ? AND rules = ?').bind(code, name).first();
    if (kept) return new Response(`=${kept.thai}\n`, { headers: TEXT });
    // Only a line that costs money counts against a player's share. The key's own spending limit is the last word.
    if (env.LIMIT && !(await env.LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'nobody' })).success) return new Response(null, { status: 429 });
    const asked = await fetch(`${env.CHAT || 'https://openrouter.ai/api'}/v1/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.SUB_KEY}` },
      // Not to think first: a line is on the screen for a second. No lines before it: they made the Thai no better
      // and the answer 2.5 times the price, and Thai that is kept must be right whoever asks.
      body: JSON.stringify({ model: MODEL, stream: true, max_tokens: 200, reasoning: { enabled: false }, messages: [{ role: 'system', content: rules(game) }, { role: 'user', content: `<line>${line}</line>` }] }),
    }).catch(() => null);
    if (!asked?.ok) return new Response(null, { status: 502 });
    const { readable, writable } = new TransformStream();
    // The answer is over before the line is written down: the player does not wait for the database.
    ctx.waitUntil(say(asked.body, writable.getWriter(), line).then((thai) => thai && env.DB.prepare('INSERT OR REPLACE INTO lines (code, thai, rules) VALUES (?, ?, ?)').bind(code, thai, name).run()));
    return new Response(readable, { headers: TEXT });
  },
};
