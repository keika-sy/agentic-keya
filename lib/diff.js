'use strict';
const { str: strOrEmpty } = require('./compat');
// Diff lines sederhana (LCS sendiri, zero deps). Output TEKS POLOS dengan
// prefix per lines: '- ' delete, '+ ' tambah, '  ' konteks, '… ' penanda potong.
// Pewarnaan dilakukan pemanggil berdasarkan prefix (linear: ui.C, TUI: panel).

// Hitung ops dari dua array lines. LCS penuh bila ukuran masuk akal,
// fallback banding per-posisi untuk file raksasa.
function computeOps(a, b) {
  if (a.length * b.length > 250000) {
    const ops = [];
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i < a.length && i < b.length && a[i] === b[i]) ops.push({ t: ' ', s: a[i] });
      else {
        if (i < a.length) ops.push({ t: '-', s: a[i] });
        if (i < b.length) ops.push({ t: '+', s: b[i] });
      }
    }
    return ops;
  }
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', s: a[i] }); i++; }
    else { ops.push({ t: '+', s: b[j] }); j++; }
  }
  while (i < m) { ops.push({ t: '-', s: a[i] }); i++; }
  while (j < n) { ops.push({ t: '+', s: b[j] }); j++; }
  return ops;
}

// Bangun lines tampilan: konteks ±ctx di sekitar perubahan, celah besar
// diringkas satu lines penanda, total dibatasi max lines.
function diffOps(oldStr, newStr, { max = 40, ctx = 3 } = {}) {
  const a = strOrEmpty(oldStr).split('\n');
  const b = strOrEmpty(newStr).split('\n');
  const ops = computeOps(a, b);
  const keep = new Array(ops.length).fill(false);
  let anyChange = false;
  ops.forEach((op, idx) => {
    if (op.t !== ' ') {
      anyChange = true;
      for (let k = Math.max(0, idx - ctx); k <= Math.min(ops.length - 1, idx + ctx); k++) keep[k] = true;
    }
  });
  if (!anyChange) return [{ t: '…', s: '(tidak ada perubahan lines)' }];
  const disp = [];
  let skipped = 0;
  const flushSkip = () => { if (skipped > 0) { disp.push({ t: '…', s: `… ${skipped} lines konteks disembunyikan` }); skipped = 0; } };
  ops.forEach((op, idx) => {
    if (keep[idx]) { flushSkip(); disp.push(op); }
    else skipped++;
  });
  flushSkip();
  if (disp.length > max) {
    const rest = disp.length - (max - 1);
    return [...disp.slice(0, max - 1), { t: '…', s: `… ${rest} lines lain` }];
  }
  return disp;
}

// Hanya lines yang berubah (+/-) dari dua array lines, urutan mengikuti
// diff, tanpa konteks — untuk mini-diff di tree eksekusi (v0.21.0).
function changedOps(aLines, bLines) {
  return computeOps(aLines || [], bLines || []).filter(op => op.t === '+' || op.t === '-');
}

// Baris berubah dengan cap pengumpulan: hitungan add/del/total tetap
// utuh, tapi ops yang disimpan maks max — /expand file raksasa tidak
// lagi membangun array ops penuh hanya untuk membuangnya di cap
// tampilan. Awalan/akhiran sama dipangkas dulu (edit kecil di file
// besar jadi murah); tengah raksasa memakai banding per-posisi yang
// menghitung tanpa menyimpan semua ops.
function changedOpsCapped(aLines, bLines, max) {
  let a = aLines || [];
  let b = bLines || [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  a = a.slice(start, endA);
  b = b.slice(start, endB);
  const cap = Math.max(0, Math.floor(Number(max)) || 0);
  const ops = [];
  let add = 0;
  let del = 0;
  const push = (t, s) => {
    if (t === '+') add++; else del++;
    if (ops.length < cap) ops.push({ t, s });
  };
  if (a.length * b.length <= 250000) {
    for (const op of computeOps(a, b)) {
      if (op.t === '+' || op.t === '-') push(op.t, op.s);
    }
  } else {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i < a.length && i < b.length && a[i] === b[i]) continue;
      if (i < a.length) push('-', a[i]);
      if (i < b.length) push('+', b[i]);
    }
  }
  return { ops, add, del, total: add + del };
}

function diffText(oldStr, newStr, opts) {
  return diffOps(oldStr, newStr, opts).map(op => (op.t === '…' ? op.s : op.t + ' ' + op.s)).join('\n');
}

// Preview diff untuk prompt izin (audit R11): seperti diffText tapi penanda
// potong generik ("… N lines lain") DIGANTI info terstruktur { truncated,
// hidden } supaya pemanggil bisa menambahkan lines peringatan yang jujur —
// user yang menyetujui harus tahu ada isi yang tidak ia lihat.
function diffPreview(oldStr, newStr, opts = {}) {
  const ops = diffOps(oldStr, newStr, opts);
  let hidden = 0;
  const body = [];
  for (const op of ops) {
    const m = op.t === '…' ? String(op.s).match(/(\d+) lines lain$/) : null;
    if (m) { hidden = parseInt(m[1], 10); continue; }
    body.push(op.t === '…' ? op.s : op.t + ' ' + op.s);
  }
  return { text: body.join('\n'), truncated: hidden > 0, hidden };
}

// File baru: isi awal maks `max` lines sebagai lines '+'.
function newFileText(content, max = 15) {
  const lines = strOrEmpty(content).split('\n');
  const shown = lines.slice(0, max).map(l => '+ ' + l);
  if (lines.length > max) shown.push(`… ${lines.length - max} lines lain`);
  return shown.join('\n');
}

module.exports = { diffOps, diffText, newFileText, diffPreview, changedOps, changedOpsCapped };
