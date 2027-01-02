'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, readdirSync, statSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

test('the docs speak of files, functions and commands that exist', () => {
  const { scripts } = JSON.parse(read('package.json'));
  const code = ['src', 'src/settings', 'scripts', 'test', 'server'].flatMap((dir) => readdirSync(path.join(root, dir)).filter((name) => /\.m?js$/.test(name)).map((name) => read(`${dir}/${name}`))).join('\n');
  for (const doc of ['README.md', 'AGENTS.md', ...readdirSync(path.join(root, 'docs')).map((name) => `docs/${name}`)]) {
    const text = read(doc);
    const all = (pattern) => Array.from(text.matchAll(pattern), ([, found]) => found);
    assert.deepEqual([
      ...all(/\]\((?!https?:|#)([^)#]+)/g).filter((to) => !existsSync(path.join(root, path.dirname(doc), to))),
      ...all(/`((?:src|test|scripts|docs|build|server)\/[\w./-]*)`/g).filter((file) => !existsSync(path.join(root, file))),
      ...all(/`(\w+)\(\)`/g).filter((name) => !code.includes(`${name}(`)),
      ...all(/npm run ([\w:]+)/g).filter((name) => !scripts[name]),
    ], [], `${doc} speaks of what is gone`);
  }
});

// The file is the page of the release on GitHub, and every older version has a page of its own.
test('the release notes tell of one version only', () => {
  assert.equal(read('RELEASE_NOTES.md').match(/^## (?!ดาวน์โหลด)/gm).length, 1);
});

test('nothing private is in the repo: pictures of the game, places on a computer, addresses', (t) => {
  let files;
  try { files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter((file) => statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()); }
  catch { t.skip('not a git checkout'); return; }
  assert.deepEqual(files.filter((file) => /\.(png|jpe?g|webp|gif|heic|mp4|mov|webm|raw|bin)$/i.test(file)), ['build/icon.png']);
  for (const file of files.filter((name) => !/\.png$|^package-lock\.json$/.test(name))) {
    // The one exception is Sony's address for the profile of who is signed in (scripts/chiaki/padbridge.cpp): no place on a computer.
    assert.equal(/\/Users\/(?!me\/profile2)\w+|\/home\/\w+|\w:\\Users|[\w.+-]+@[\w-]+\.[a-z]{2,}/i.exec(read(file))?.[0], undefined, file);
  }
});
