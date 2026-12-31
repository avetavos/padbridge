'use strict';
const LATEST = 'https://api.github.com/repos/avetavos/padbridge/releases/latest';
const HOME = 'https://github.com/avetavos/padbridge/releases/';
const FILES = { 'win32 x64': 'win-x64.exe', 'darwin arm64': 'mac-arm64.dmg', 'darwin x64': 'mac-x64.dmg', 'linux x64': 'linux-x86_64.AppImage' };

const numbers = (version) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

/** The latest release if it is newer than `current`: { version, url }, with the installer for this computer. Null when it is not, or when offline. */
async function findUpdate(fetch, current, platform, arch) {
  try {
    const answer = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json' } });
    if (!answer.ok) return null;
    const { tag_name: tag, html_url: page, assets } = await answer.json();
    const next = numbers(tag), now = numbers(current.split('-')[0]);
    const at = next.findIndex((n, i) => n !== now[i]);
    if (at < 0 || next[at] < now[at]) return null;
    const file = FILES[`${platform} ${arch}`];
    const url = assets.map((asset) => asset.browser_download_url).find((link) => file && link.endsWith(file)) ?? page;
    return url.startsWith(HOME) ? { version: next.join('.'), url } : null;
  } catch { return null; }
}

module.exports = { findUpdate };
