'use strict';
// Ekspansi @file di prompt user: token "@path" (relatif cwd, boleh banyak)
// dibaca dan isinya disisipkan di akhir pesan sebagai blok konteks berlabel.
// Maks 32KB per file (dipotong + ditandai). File tidak ada / biner / di luar
// cwd -> catatan kecil (notes), token dibiarkan apa adanya, tidak crash.
const fs = require('fs');
const { guardPath } = require('./tools');

const MAX_FILE = 32 * 1024;
const TOKEN_RE = /(^|\s)@([A-Za-z0-9._\-/]+)/g;

function expandAtFiles(input, cwd) {
  const notes = [];
  const blocks = [];
  const seen = new Set();
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(input))) {
    const rel = m[2];
    if (seen.has(rel)) continue;
    seen.add(rel);
    let abs;
    try { abs = guardPath(cwd, rel); }
    catch (e) { notes.push(`@${rel}: ${e.message}`); continue; }
    // Cek ukuran dulu (audit S3): file raksasa TIDAK dibaca utuh cuma untuk
    // dipotong 32KB / ditolak biner — cukup baca 32KB pertama via range.
    let st;
    try { st = fs.statSync(abs); }
    catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
    let buf;
    let cut = false;
    try {
      if (st.size > MAX_FILE) {
        buf = Buffer.alloc(MAX_FILE);
        const fd = fs.openSync(abs, 'r');
        try { const n = fs.readSync(fd, buf, 0, MAX_FILE, 0); buf = buf.subarray(0, n); }
        finally { fs.closeSync(fd); }
        cut = true;
      } else {
        buf = fs.readFileSync(abs);
      }
    } catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
    if (buf.includes(0)) { notes.push(`@${rel}: file biner, dilewati`); continue; }
    let txt = buf.toString('utf8');
    if (txt.length > MAX_FILE) { txt = txt.slice(0, MAX_FILE); cut = true; }
    blocks.push(`--- @${rel} ---\n${txt}${cut ? '\n… [dipotong di 32KB]' : ''}`);
  }
  if (!blocks.length) return { text: input, notes };
  return { text: input + '\n\n' + blocks.join('\n\n'), notes };
}

module.exports = { expandAtFiles };
