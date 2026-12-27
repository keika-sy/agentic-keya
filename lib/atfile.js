'use strict';
// Ekspansi @file di prompt user: token "@path" (relatif cwd, boleh banyak)
// dibaca dan isinya disisipkan di akhir pesan sebagai blok konteks berlabel.
// Maks 32 KB per file (dipotong + ditandai). File tidak ada / biner / di luar
// cwd -> catatan kecil (notes), token dibiarkan apa adanya, tidak crash.
// Batas per prompt (temuan 20): maks 10 lampiran, total teks maks
// 128 KB, total gambar maks 10 MB — dulu 100 token @file/gambar bisa
// membengkakkan satu prompt tanpa batas. Kelebihan ditolak jujur
// lewat notes, yang sudah masuk tidak dibuang.
const fs = require('fs');
const { guardPath, openGuarded, isSecretPath } = require('./tools');
const copy = require('./copy');
const { largeInputWarning } = require('./request-history');

const MAX_FILE = 32 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024; // v0.25.0: batas lampiran gambar
const MAX_ATTACHMENTS = 10;              // total lampiran per prompt
const MAX_TOTAL_TEXT = 128 * 1024;       // total isi @file teks per prompt
const MAX_TOTAL_IMAGE = 10 * 1024 * 1024; // total gambar per prompt
// Token @file: @"path dengan spasi" / @'path spasi' untuk nama
// berspasi, atau @path polos (unicode boleh: @catatan-é.txt). Tanda
// baca kalimat di ekor token polos (@a.txt. / (@a.txt)) bukan bagian
// path dan dipangkas di expandAtFiles.
const TOKEN_RE = /(^|\s)@(?:"([^"\n]+)"|'([^'\n]+)'|(\S+))/g;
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
  let totalText = 0;
  let totalImage = 0;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(input))) {
    let rel = m[2] || m[3] || m[4] || '';
    if (m[4]) rel = rel.replace(/[.,;:!?]+$/, '').replace(/([)\]}])$/, (ch, _p, off, whole) => {
      const open = { ')': '(', ']': '[', '}': '{' }[ch];
      return whole.includes(open) ? ch : '';
    });
    if (!rel) continue;
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (blocks.length + images.length >= MAX_ATTACHMENTS) {
      notes.push(`@${rel}: melebihi batas ${MAX_ATTACHMENTS} lampiran per prompt, dilewati`);
      continue;
    }
    // Temuan 56: lampiran file rahasia ditolak — @.env yang terketik
    // (atau dari template command) tidak boleh diam-diam terkirim ke
    // provider. .env.example tetap bebas dilampirkan.
    if (isSecretPath(rel, cwd)) { // symlink nama netral ke .env ikut ditolak (v0.30.1)
      notes.push(`@${rel}: file rahasia, tidak dilampirkan (isinya tidak dikirim ke provider; lampirkan .env.example atau tempel bagian yang sudah disensor)`);
      continue;
    }
    let abs;
    try { abs = guardPath(cwd, rel); }
    catch (e) { notes.push(`@${rel}: ${e.message}`); continue; }
    // Temuan 55: buka + validasi fd dulu; ukuran + isi dibaca dari fd
    // yang sama, bukan path yang bisa ditukar symlink-nya di tengah.
    let opened;
    try { opened = openGuarded(cwd, rel, 'r'); }
    catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
    const st = opened.stat;
    // Gambar (v0.25.0): @gambar.jpg/png/webp/gif jadi lampiran vision,
    // bukan blok teks. Path tetap terkunci guardPath cwd (aturan @file
    // yang sama — screenshot di luar project harus disalin masuk dulu).
    const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase();
    if (IMAGE_MIME[ext]) {
      if (st.size > MAX_IMAGE) {
        notes.push(`@${rel}: gambar ${copy.fmtBytes(st.size)} melebihi batas 5 MB, dilewati`);
        try { fs.closeSync(opened.fd); } catch {}
        continue;
      }
      if (totalImage + st.size > MAX_TOTAL_IMAGE) {
        notes.push(`@${rel}: total gambar per prompt melebihi batas 10 MB, dilewati`);
        try { fs.closeSync(opened.fd); } catch {}
        continue;
      }
      let buf;
      try { buf = fs.readFileSync(opened.fd); }
      catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
      finally { try { fs.closeSync(opened.fd); } catch {} }
      if (!imageMimeOk(IMAGE_MIME[ext], buf)) {
        notes.push(`@${rel}: isi file bukan gambar ${ext} yang valid, dilewati`);
        continue;
      }
      totalImage += st.size;
      images.push({
        path: rel, name: rel.split('/').pop(), size: st.size, mime: IMAGE_MIME[ext],
        dataUri: `data:${IMAGE_MIME[ext]};base64,${buf.toString('base64')}`,
      });
      continue;
    }
    const budget = Math.min(MAX_FILE, MAX_TOTAL_TEXT - totalText);
    if (budget <= 0) {
      notes.push(`@${rel}: total isi @file per prompt melebihi batas 128 KB, dilewati`);
      try { fs.closeSync(opened.fd); } catch {}
      continue;
    }
    let buf;
    let cut = false;
    try {
      if (st.size > budget) {
        buf = Buffer.alloc(budget);
        const n = fs.readSync(opened.fd, buf, 0, budget, 0);
        buf = buf.subarray(0, n);
        cut = true;
      } else {
        buf = fs.readFileSync(opened.fd);
      }
    } catch { notes.push(`@${rel}: file tidak ditemukan, dilewati`); continue; }
    finally { try { fs.closeSync(opened.fd); } catch {} }
    if (buf.includes(0)) { notes.push(`@${rel}: file biner, dilewati`); continue; }
    let txt = buf.toString('utf8');
    if (txt.length > budget) { txt = txt.slice(0, budget); cut = true; }
    totalText += Buffer.byteLength(txt, 'utf8');
    const cutNote = budget < MAX_FILE
      ? '\n… [dipotong: total isi @file per prompt maks 128 KB]'
      : '\n… [dipotong di 32 KB]';
    blocks.push(`--- @${rel} ---\n${txt}${cut ? cutNote : ''}`);
  }
  // Peringatan token (temuan 37): total @file besar disebut jujur
  // sebelum terkirim — dulu 128 KB masuk konteks tanpa peringatan.
  const warn = largeInputWarning(totalText, 'isi @file');
  if (warn) notes.push(warn);
  const stats = { totalTextBytes: totalText, totalImageBytes: totalImage,
    estimatedTokens: Math.ceil(totalText / 4) + images.length * 1000 };
  if (!blocks.length) return { text: input, notes, images, stats };
  return { text: input + '\n\n' + blocks.join('\n\n'), notes, images, stats };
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
  const kb = copy.fmtBytes(im.size);
  return `[gambar: ${im.name} · ${kb}]`;
}

module.exports = { expandAtFiles, userContent, imageMarker, MAX_IMAGE, MAX_FILE, MAX_ATTACHMENTS, MAX_TOTAL_TEXT, MAX_TOTAL_IMAGE };
