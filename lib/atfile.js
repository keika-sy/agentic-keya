'use strict';
// Ekspansi @file di prompt user: token "@path" (relatif cwd, boleh banyak)
// dibaca dan isinya disisipkan di akhir pesan sebagai blok konteks berlabel.
// Maks 32KB per file (dipotong + ditandai). File tidak ada / biner / di luar
// cwd -> catatan kecil (notes), token dibiarkan apa adanya, tidak crash.
const fs = require('fs');
const { guardPath } = require('./tools');

const MAX_FILE = 32 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024; // v0.25.0: batas lampiran gambar
const TOKEN_RE = /(^|\s)@([A-Za-z0-9._\-/]+)/g;
const IMAGE_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

// Cek magic bytes supaya ekstensi gambar tidak menipu isi.
function imageMimeOk(mime, buf) {
  if (mime === 'image/jpeg') return buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8;
  if (mime === 'image/png') return buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (mime === 'image/gif') return buf.length > 3 && buf.toString('ascii', 0, 3) === 'GIF';
  if (mime === 'image/webp') return buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

function expandAtFiles(input, cwd) {
  const notes = [];
  const blocks = [];
  const images = [];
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
    // Gambar (v0.25.0): @gambar.jpg/png/webp/gif jadi lampiran vision,
    // bukan blok teks. Path tetap terkunci guardPath cwd (aturan @file
    // yang sama — screenshot di luar project harus disalin masuk dulu).
    const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase();
    if (IMAGE_MIME[ext]) {
      if (st.size > MAX_IMAGE) {
        notes.push(`@${rel}: gambar ${(st.size / 1024 / 1024).toFixed(1)}MB melebihi batas 5MB, dilewati`);
        continue;
      }
      let buf;
      try { buf = fs.readFileSync(abs); }
      catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
      if (!imageMimeOk(IMAGE_MIME[ext], buf)) {
        notes.push(`@${rel}: isi file bukan gambar ${ext} yang valid, dilewati`);
        continue;
      }
      images.push({
        path: rel, name: rel.split('/').pop(), size: st.size, mime: IMAGE_MIME[ext],
        dataUri: `data:${IMAGE_MIME[ext]};base64,${buf.toString('base64')}`,
      });
      continue;
    }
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
  if (!blocks.length) return { text: input, notes, images };
  return { text: input + '\n\n' + blocks.join('\n\n'), notes, images };
}

// Susun content pesan user: teks polos bila tanpa gambar, content parts
// OpenAI-compatible (text + image_url data URI) bila ada lampiran.
function userContent(text, images) {
  if (!images || !images.length) return text;
  return [
    { type: 'text', text },
    ...images.map(im => ({ type: 'image_url', image_url: { url: im.dataUri } })),
  ];
}

function imageMarker(im) {
  const kb = im.size >= 1024 * 1024 ? (im.size / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(im.size / 1024)) + ' KB';
  return `[gambar: ${im.name} · ${kb}]`;
}

module.exports = { expandAtFiles, userContent, imageMarker, MAX_IMAGE };
