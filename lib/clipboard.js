'use strict';
// Salin teks ke clipboard lintas platform, zero deps.
// Urutan: termux-clipboard-set (Termux) -> pbcopy (macOS) -> xclip -> xsel.
const { spawnSync } = require('child_process');
const { childEnv } = require('./env');

const CANDIDATES = [
  ['termux-clipboard-set', []],
  ['pbcopy', []],
  ['xclip', ['-selection', 'clipboard']],
  ['xsel', ['--clipboard', '--input']],
];

function copyText(text) {
  for (const [cmd, args] of CANDIDATES) {
    let r;
    try { r = spawnSync(cmd, args, { input: String(text), timeout: 5000, env: childEnv() }); } catch { continue; }
    if (r && !r.error && r.status === 0) return true;
    // r.error ENOENT = binary tidak ada -> coba kandidat berikutnya.
  }
  return false;
}

module.exports = { copyText };
