'use strict';

// Stands in for the server that would translate for every player: the one place that is signed in to a
// language model, and that remembers every line it has translated. Here the model is the `claude` command
// of the computer this runs on, so it works only where that command is signed in. With an address as the
// third word, the model is asked there instead, in the OpenAI chat format, with the key in SUB_KEY:
// https://openrouter.ai/api and a model of theirs, for one.
//
//   node scripts/subtitle-relay.js [port] [model] [address]       then start the app with PADBRIDGE_SUBS_RELAY=http://127.0.0.1:8787
//
// What the model should know of the game (who is who, the places, how people talk) goes in
// dist/subtitle-context.txt, if there is anything to tell.
//
// POST a line of English as the body. The answer comes in rows as the model says it: after a ~ the Thai so far,
// after an = all of it. An answer that ends without an = row has no Thai for the line.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { keyOf, thaiOnly, soFar, rules } = require('../src/subtitle-text');

const PORT = +process.argv[2] || 8787;
const MODEL = process.argv[3] || 'sonnet';
const CHAT = (process.argv[4] || '').replace(/\/+$/, '');
let context = '';
try { context = fs.readFileSync(path.join(__dirname, '..', 'dist', 'subtitle-context.txt'), 'utf8').replace(/\s+/g, ' ').trim(); } catch { /* nothing to tell */ }
const PROMPT = rules(context);
// Words of the game: dist/ is not in git. Each model and each set of rules has a file of its own, so that Thai
// from other rules is not given again.
const MEMORY = path.join(__dirname, '..', 'dist', `subtitle-relay-${createHash('sha1').update(MODEL + PROMPT).digest('hex').slice(0, 8)}.json`);
// One command line translates this many lines in a row, so it knows who is talking and how. Then a new one starts:
// the talk it remembers must not grow without end.
const TURNS = 12;
const timing = {};                      // of the last answer: ms to the first word, to the whole line, to the end of the turn
const clean = (thai) => String(thai || '').replace(/<\/?line>/g, '').replace(/\s*\n\s*/g, ' ').trim();

/**
 * The model behind an address that speaks the OpenAI chat format. Nothing to start, and lines can be asked at
 * once. It is told not to think first: a line is on the screen for a second. A model that must think answers 400.
 */
function createChat() {
  const talk = [];                      // the lines before with their Thai, so it knows who is talking and how
  let waiting = 0;
  async function ask(text, tell = null, gone = () => false) {
    if (gone()) return null;
    waiting += 1;
    const asked = performance.now(), line = { role: 'user', content: `<line>${text}</line>` };
    let said = '', first = 0, rest = '';
    try {
      const res = await fetch(`${CHAT}/v1/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
        headers: { 'content-type': 'application/json', ...(process.env.SUB_KEY && { authorization: `Bearer ${process.env.SUB_KEY}` }) },
        body: JSON.stringify({ model: MODEL, stream: true, max_tokens: 200, reasoning: { enabled: false }, messages: [{ role: 'system', content: PROMPT }, ...talk, line] }),
      });
      if (!res.ok) throw new Error(`answered ${res.status}`);
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        const rows = (rest + chunk).split('\n');
        rest = rows.pop();
        for (const row of rows) {
          let words;
          try { words = row.startsWith('data:') && JSON.parse(row.slice(5)).choices?.[0]?.delta?.content; } catch { continue; }
          if (!words) continue;
          first ||= performance.now() - asked;
          said += words;
          if (soFar(said)) tell?.(clean(said));
        }
      }
      const thai = clean(said);
      Object.assign(timing, { first, whole: performance.now() - asked });
      // Only Thai is remembered: an answer in another language would lead the next ones astray.
      if (thaiOnly(thai, text)) { talk.push(line, { role: 'assistant', content: thai }); talk.splice(0, Math.max(0, talk.length - 2 * TURNS)); }
      return thai || null;
    } catch (e) {
      console.log(`the model at ${CHAT}: ${e.message}`);
      return null;
    } finally { waiting -= 1; }
  }
  // Asked again after a wrong answer, it has seen nothing before: `stop` is what a used-up command gets.
  return { turns: () => 0, over: () => false, stop: () => { talk.length = 0; }, waiting: () => waiting, ask };
}

/** A `claude` command that waits for lines. It takes a moment to start, so the next one is started ahead of its turn. */
function createWorker() {
  const child = spawn('claude', ['-p', '--model', MODEL, '--system-prompt', PROMPT, '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
  { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let buffer = '', done = null, turns = 0, over = false, free = Promise.resolve(), release = null, asked = 0, first = 0, said = '', part = null;
  const answer = (thai) => { const tell = done; done = null; tell?.(thai); };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const rows = buffer.split('\n');
    buffer = rows.pop();
    for (const row of rows) {
      let event;
      try { event = JSON.parse(row); } catch { continue; }
      if (event.type === 'stream_event' && event.event?.delta?.text && done) {
        first ||= performance.now() - asked;
        said += event.event.delta.text;
        if (soFar(said)) part?.(clean(said));
      }
      // The whole answer is there a moment before the command line is done with its turn: no need to wait for that.
      // On a line with a wrong letter the model thinks first now and then: that comes as a message of its own, with no words for the player.
      const words = event.type === 'assistant' && event.message?.content?.find((piece) => piece.type === 'text')?.text;
      if (words && done) { timing.first = first; timing.whole = performance.now() - asked; answer(clean(words)); }
      if (event.type === 'result') { timing.turn = performance.now() - asked; answer(event.is_error ? null : clean(event.result)); release?.(); }
    }
  });
  child.on('error', () => { over = true; answer(null); release?.(); });
  child.on('close', () => { over = true; answer(null); release?.(); });
  child.stdin.on('error', () => {});
  let waiting = 0, last = Promise.resolve();
  const once = async (text, tell, gone) => {
    await free;                         // its last turn must be over before the next line goes in
    // The app gives up on a line after 2.5 s. A line nobody waits for must not hold up the next one.
    if (over || gone()) return null;
    part = tell;
    said = '';
    turns += 1;
    free = new Promise((ok) => { release = ok; });
    return new Promise((tell) => {
      done = tell;
      asked = performance.now();
      first = 0;
      setTimeout(() => { if (done === tell) answer(null); }, 4000);
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `<line>${text}</line>` }] } })}\n`);
    });
  };
  return {
    turns: () => turns,
    over: () => over,
    stop: () => child.kill(),
    waiting: () => waiting,
    // One line at a time: a command line is one conversation.
    ask: (text, tell = null, gone = () => false) => {
      waiting += 1;
      const mine = last.then(() => once(text, tell, gone)).finally(() => { waiting -= 1; });
      last = mine.catch(() => null);
      return mine;
    },
  };
}

let memory = {}, saving = null;
try { memory = JSON.parse(fs.readFileSync(MEMORY, 'utf8')); } catch { /* nothing translated yet */ }
// Two command lines: when the model is slow with one line, the next line goes to the other and does not wait behind it.
// A third is kept started, to take the place of one that is used up: starting one takes 3 s.
// With an address there is one for all: it takes lines at once, and one talk is what it should remember.
const chat = CHAT && createChat(), start = () => chat || createWorker();
const workers = [start(), start()];
let spare = start();
function fresh(old) {
  const at = workers.indexOf(old);
  if (at < 0) return pick();              // another line has put a new one in its place already
  old.stop();
  workers[at] = spare;
  spare = start();
  return workers[at];
}
function pick() {
  const one = workers[1].waiting() < workers[0].waiting() ? workers[1] : workers[0];
  return one.over() || one.turns() >= TURNS ? fresh(one) : one;
}

async function translate(text, part, gone) {
  const key = keyOf(text);
  if (Object.hasOwn(memory, key)) return { thai: memory[key], from: 'memory' };
  let worker = pick(), thai = await worker.ask(text, part, gone);
  // An answer in another language, or none in time: once more, from a command line that has seen nothing before.
  if (!thaiOnly(thai, text) && !gone()) { part(''); thai = await fresh(worker).ask(text, part, gone); }
  if (!thaiOnly(thai, text)) return null;
  memory[key] = thai;
  // One write at a time: two answers in the same moment wrote over each other, and the file could not be read again.
  saving ||= setTimeout(() => { saving = null; fs.mkdirSync(path.dirname(MEMORY), { recursive: true }); fs.writeFileSync(MEMORY, JSON.stringify(memory)); }, 500);
  return { thai, from: 'model' };
}

http.createServer((req, res) => {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { if (text.length < 400) text += chunk; });
  req.on('end', () => {
    text = text.trim().slice(0, 300);
    if (req.method !== 'POST' || !text) { res.writeHead(400).end(); return; }
    const start = performance.now();
    res.socket?.setNoDelay(true);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.on('error', () => {});
    translate(text, (thai) => res.write(`~${thai}\n`), () => res.destroyed).catch(() => null).then((answer) => {
      console.log(`${Math.round(performance.now() - start)} ms\t${answer?.from ?? 'failed'}${answer?.from === 'model' ? ` (first word ${Math.round(timing.first)}, whole ${Math.round(timing.whole)})` : ''}\t${text}\t${answer?.thai ?? ''}`);
      res.end(answer ? `=${answer.thai}\n` : '');
    });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`translating with ${MODEL}${CHAT && ` at ${CHAT}`} on http://127.0.0.1:${PORT}`));

process.on('exit', () => { for (const one of [...workers, spare]) one.stop(); });
process.on('SIGINT', () => process.exit());
