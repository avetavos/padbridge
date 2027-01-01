'use strict';
// Trial of real-time Thai subtitles: measures the translate step. Nothing here runs in the app.
//   node scripts/subtitle-poc.js lines --style=google
//   node scripts/subtitle-poc.js clip ocr.tsv --style=typhoon [--fps=10]
// Styles:
//   google         the endpoint that the Google Translate site calls itself.
//                  No key and no contract: fine to measure with, a risk to ship.
//   typhoon, gemma a llama.cpp server (llama-server) with Typhoon Translate 1.5 or TranslateGemma, --url=
//   chat           any server that speaks the OpenAI chat format, --url= --model=, key in SUB_KEY
// --rules=0 leaves out the style rules. ocr.tsv comes from scripts/subtitle-ocr.ps1.

// Lines written for this trial, not taken from the game. A line is kept when the Thai holds
// every `must` and no `not`: the meaning arrived and slang was not translated word by word.
const LINES = [
  ['everyday', "Hey, have you eaten yet? I'm starving.", [/กิน|ทาน|ข้าว/, /หิว/], null],
  ['everyday', 'Can you pick me up at the airport at eight?', [/สนามบิน/, /รับ/, /แปด|8|สองทุ่ม/], null],
  ['everyday', 'I left my phone in the car, wait here.', [/โทรศัพท์|มือถือ/, /รถ/, /รอ/], null],
  ['everyday', "It's gonna rain, take an umbrella.", [/ฝน/, /ร่ม/], null],
  ['everyday', 'Turn left at the next light, then go straight.', [/ซ้าย/, /ตรง/, /ไฟ|แยก/], null],
  ['everyday', 'How much do I owe you for the drinks?', [/เท่าไ|กี่บาท/, /ดื่ม|เหล้า|เบียร์|ค่าน้ำ|ดริ๊ง/], null],
  ['everyday', "My mom's in the hospital, I gotta go see her.", [/แม่/, /โรงพยาบาล|รพ\./, /เยี่ยม|หา|ดู/], null],
  ['everyday', "Sorry I'm late, the traffic was terrible.", [/ขอโทษ|โทษที|ขออภัย/, /สาย|ช้า/, /รถติด|จราจร/], null],
  ['formal', 'Your parole hearing has been scheduled for next Monday.', [/ทัณฑ์บน|พักโทษ|พักการลงโทษ|ปล่อยตัว/, /จันทร์/], null],
  ['formal', 'You are required to report to your probation officer every week.', [/คุมประพฤติ/, /สัปดาห์|อาทิตย์/, /รายงาน|พบ/], null],
  ['formal', 'Please state your full name and date of birth for the record.', [/ชื่อ/, /วันเกิด|วันเดือนปีเกิด/], null],
  ['formal', 'The defendant has no prior convictions.', [/จำเลย|ผู้ต้องหา/, /ประวัติ|ความผิด|ต้องโทษ|คำพิพากษา|ลงโทษ/], null],
  ['formal', 'Failure to comply will result in immediate arrest.', [/จับ/, /ปฏิบัติตาม|ฝ่าฝืน|ทำตาม/], null],
  ['formal', 'This facility is under 24-hour surveillance.', [/24|ยี่สิบสี่/, /เฝ้าระวัง|กล้อง|สอดส่อง|ตรวจตรา|วงจรปิด|เฝ้าดู|สอดแนม|ตรวจการณ์|จับตา/], null],
  ['formal', 'Your application for early release has been approved.', [/อนุมัติ/, /ปล่อย|พ้นโทษ|ออกก่อนกำหนด/], null],
  ['formal', 'We regret to inform you that your account has been suspended.', [/บัญชี/, /ระงับ|พัก|แขวน/, /เสียใจ|ขออภัย/], null],
  ['slang', "Five-O's on our ass, floor it!", [/ตำรวจ|ตร\.|โปลิศ/], null],
  ['slang', 'This whip is hot, we gotta ditch it.', [/รถ/], /แส้/],
  ['slang', "He's strapped. Watch yourself.", [/ปืน|อาวุธ|พก/], null],
  ['slang', "I need to make some bread, I'm flat broke.", [/เงิน|ตังค์|ตัง|สตางค์/], /ขนมปัง/],
  ['slang', "Them boys ain't playing, they'll smoke you.", [/ฆ่า|เก็บ|ยิง|เป่า|ตาย/], /สูบ|ควัน/],
  ['slang', "He's a snitch. He ratted us out to the feds.", [/สาย|ปากโป้ง|ฟ้อง|หักหลัง|คาบข่าว|แฉ|ทรยศ/], /หนู/],
  ['slang', 'Lay low till the heat dies down.', [/หลบ|เก็บตัว|ซ่อน|กบดาน|เงียบ/], /ความร้อน/],
  ['slang', "We're gonna hit a lick tonight.", [/ปล้น|ขโมย|ฉก|งัด/], /เลีย/],
  ['slang', "Quit trippin', I got your back.", [/หนุนหลัง|ดูแล|ช่วย|อยู่ข้าง|ระวังหลัง|คุ้มกัน|หลังให้/], /สะดุด|เดินทาง/],
  ['slang', "That's cap. You never ran with them.", [/โกหก|ตอแหล|มั่ว|โม้|ไม่จริง/], /หมวก/],
  ['slang', 'The job went south and she ghosted me.', [/หาย|เงียบ|ไม่ติดต่อ|ทิ้ง/], /ผี|ใต้/],
  ['slang', 'Clock him! Lay him out!', [/ต่อย|ชก|อัด|ซัด|ฟาด|น็อ|ตั๊น|ตบ|กระทืบ|ตี|ทุบ/], /นาฬิกา/],
  ['slang', 'Haul ass, man, the cops are two blocks out.', [/เร็ว|รีบ|เผ่น|ซิ่ง|โกย|ไว|เหยียบ/], /ก้น|ตูด/],
  ['slang', "I did my time. I ain't going back.", [/คุก|โทษ|ตาราง|ซังเต/], /ทำเวลา|ใช้เวลา/],
  ['slang', "He's full of it. Don't let him play you.", [/โกหก|ตอแหล|โม้|หลอก|ปั่นหัว|ต้ม|เชื่อ/], /เล่นกับ|เต็มไปด้วย/],
  ['slang', 'That deal was a setup. We got played.', [/หลอก|กับดัก|จัดฉาก|ต้ม|ซ้อนแผน|วางยา/], null],
  ['slang', "Keep your mouth shut or you'll be sleeping with the fishes.", [/ตาย|ฆ่า|ถ่วงน้ำ|ศพ|ก้นทะเล|ก้นแม่น้ำ|จมน้ำ/], /นอนกับปลา/],
  ['slang', "I'm gonna go take a leak, cover for me.", [/ฉี่|เยี่ยว|ห้องน้ำ|ปัสสาวะ|ยิงกระต่าย/], /รั่ว/],
  ['slang', "Dude's loaded, he just dropped fifty grand on a boat.", [/รวย|เงินหนา|เงินถุง|เงินล้น|เศรษฐี/, /ห้าหมื่น|5 ?หมื่น|50,?000/], null],
  ['slang', "Chill, bro. It ain't that deep.", [/ใจเย็น|ชิล|เย็น|อย่าคิดมาก|ไม่ได้ซีเรียส|ไม่ขนาดนั้น|เรื่องเล็ก|ไม่ได้ลึกซึ้ง|กังวล/], null],
];

const RULES = [
  'This is one subtitle line from a crime game. Translate the meaning, not word by word.',
  'Use casual spoken Thai, the way friends and criminals talk. Keep swearing as strong as the original.',
  'Translate slang and idioms by what they mean.',
  'Keep names of people and places in English.',
];

const json = (body, headers) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// Returns [address, fetch options, how to take the Thai out of the answer].
async function request(text, { style, url, rules, model }) {
  if (style === 'google') return [`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=th&dt=t&q=${encodeURIComponent(text)}`, {}, (answer) => answer[0].map((part) => part[0]).join('')];
  if (style === 'gemma') { // TranslateGemma was trained on this one prompt, so it takes no rules
    return [`${url}/completion`, json({ prompt: `<start_of_turn>user\nYou are a professional English (en) to Thai (th) translator. Your goal is to accurately convey the meaning and nuances of the original English text while adhering to Thai grammar, vocabulary, and cultural sensitivities.\nProduce only the Thai translation, without any additional explanations or commentary. Please translate the following English text into Thai:\n\n\n${text}<end_of_turn>\n<start_of_turn>model\n`, temperature: 0, n_predict: 120, stop: ['<end_of_turn>'] }), (answer) => answer.content];
  }
  const messages = style === 'typhoon'
    ? [{ role: 'user', content: rules
      ? `Translate the following English text into Thai, strictly following the rules below and return only the translated text.\nRules:\n${RULES.map((rule, i) => `${i + 1}. ${rule}`).join('\n')}\nSource Text:\n\n${text}`
      : `Translate the following text into Thai.\n\n${text}` }]
    : [{ role: 'system', content: `You translate subtitle lines from English to Thai. ${rules ? RULES.join(' ') : ''} Reply with the Thai line only.` }, { role: 'user', content: text }];
  return [`${url}/v1/chat/completions`, json({ messages, temperature: 0, max_tokens: 120, ...(model && { model }) }, process.env.SUB_KEY && { authorization: `Bearer ${process.env.SUB_KEY}` }), (answer) => answer.choices[0].message.content];
}

async function translate(text, options) {
  const [address, how, take] = await request(text, options);
  const start = performance.now();
  const res = await fetch(address, how);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const answer = await res.json();
  // llama-server reports how long it read the prompt: the wait before the first Thai word.
  return { thai: take(answer).trim().replace(/\s*\n\s*/g, ' '), ms: performance.now() - start, first: answer.timings?.prompt_ms, rate: answer.timings?.predicted_per_second };
}

const kept = (thai, [, , must, not]) => must.every((word) => word.test(thai)) && !(not && not.test(thai));

// Groups the readings of consecutive pictures into subtitle lines with a start and an end.
function lines(rows, fps) {
  const pairs = (text) => { const s = text.toLowerCase().replace(/[^a-z]/g, ''); return new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))); };
  const same = (a, b) => { const shared = [...a].filter((pair) => b.has(pair)).length; return shared / (a.size + b.size - shared) >= 0.5; };
  const gap = Math.ceil(fps * 0.3); // a line lives through a few blurred pictures
  const found = [];
  rows.forEach(([, ms, text = ''], at) => {
    const seen = new Map(); // line -> the rows of this picture that belong to it
    const fresh = [];
    for (const row of text.split(' | ')) {
      const now = pairs(row);
      if (now.size < 4) continue;
      const line = found.findLast((one) => at - one.to <= gap && one.rows.some((old) => same(old, now)));
      if (line) seen.set(line, [...(seen.get(line) || []), row]); else fresh.push(row);
    }
    // Rows that show up in the same picture are one subtitle wrapped over two rows.
    // A row that joins an older one is the next speaker: the game stacks the two.
    if (fresh.length) { found.push({ from: at, to: at, rows: fresh.map(pairs), read: [], texts: [] }); seen.set(found.at(-1), fresh); }
    for (const [line, its] of seen) { line.to = at; line.read.push(+ms); line.texts.push(its.join(' ')); }
  });
  return found.filter((line) => line.to > line.from).map(({ from, to, read, texts }) => ({
    // The reading seen most often wins: one blurred picture must not decide the text.
    text: texts.sort((a, b) => texts.filter((t) => t === b).length - texts.filter((t) => t === a).length)[0],
    seconds: (to - from + 1) / fps, readMs: median(read),
  }));
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  const flag = (name, fallback) => (rest.find((arg) => arg.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || fallback;
  const options = { url: flag('url', 'http://127.0.0.1:8080'), style: flag('style', 'google'), rules: flag('rules', '1') !== '0', model: flag('model') };
  await translate('Hello there.', options); // the first request opens the connection and fills the server's cache
  const took = [];
  if (mode === 'lines') {
    const score = {};
    for (const line of LINES) {
      const { thai, ms, first, rate } = await translate(line[1], options);
      took.push({ ms, first, rate });
      (score[line[0]] ||= []).push(kept(thai, line));
      console.log(`${kept(thai, line) ? 'KEPT' : 'LOST'}\t${line[0]}\t${Math.round(ms)} ms\t${line[1]}\t${thai}`);
    }
    console.log(`\nmeaning kept: ${Object.entries(score).map(([kind, list]) => `${kind} ${list.filter(Boolean).length}/${list.length}`).join(', ')}`);
  } else if (mode === 'clip') {
    const fps = +flag('fps', '10');
    const rows = require('node:fs').readFileSync(rest.find((arg) => !arg.startsWith('--')), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map((row) => row.split('\t'));
    const found = lines(rows, fps);
    const shown = [];
    for (const line of found) {
      const { thai, ms, first, rate } = await translate(line.text, options);
      took.push({ ms, first, rate });
      // One game picture (33 ms at 30 fps) to notice the new line, then the read, then the translation.
      const ready = 33 + line.readMs + ms;
      shown.push(Math.max(0, 1 - ready / (line.seconds * 1000)));
      console.log(`${line.seconds.toFixed(1)} s on screen\tThai after ${Math.round(ready)} ms\t${line.text}\t${thai}`);
    }
    console.log(`\n${shown.length} lines, median ${median(found.map((line) => line.seconds)).toFixed(1)} s on screen, read ${median(rows.map((row) => +row[1])).toFixed(0)} ms`);
    console.log(`Thai covers at least three quarters of the line's time for ${shown.filter((share) => share >= 0.75).length}/${shown.length} lines, comes too late for ${shown.filter((share) => share === 0).length}`);
  } else { console.error('usage: node scripts/subtitle-poc.js lines|clip ocr.tsv [--style=google|typhoon|gemma|chat] [--url=] [--rules=0] [--model=] [--fps=10]'); process.exit(1); }
  const ms = took.map((one) => one.ms);
  console.log(`translate: median ${Math.round(median(ms))} ms, slowest ${Math.round(Math.max(...ms))} ms${took[0].rate ? `, first word after ~${Math.round(median(took.map((one) => one.first)))} ms, ${median(took.map((one) => one.rate)).toFixed(0)} tokens/s` : ''}`);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });
module.exports = { LINES, kept, lines };
