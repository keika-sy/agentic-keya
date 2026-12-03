'use strict';
// Undo perubahan file (write_file/edit_file) per-cwd.
// Stack: ~/.keya/undo/<hash-cwd>.json { cwd, entries: [{path, backup, hash}] }
// backup = nama file isi lama di folder yang sama, atau null = file itu BARU
// (undo = hapus file). hash = sha256 isi file SETELAH Keya menulis (v0.6.0);
// dipakai cek konflik: file yang berubah manual sesudahnya TIDAK ditimpa.
// Entry lama (tanpa hash) tetap bisa di-undo tanpa cek (mode kompat).
// Isi bash TIDAK masuk sini (tidak bisa di-undo).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const UNDO_DIR = path.join(os.homedir(), '.keya', 'undo');
const MAX_STACK = 20;

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function keyFor(cwd) { return crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 16); }
function stackPath(cwd) { return path.join(UNDO_DIR, keyFor(cwd) + '.json'); }

function readStack(cwd) {
  try {
    const j = JSON.parse(fs.readFileSync(stackPath(cwd), 'utf8'));
    if (j && Array.isArray(j.entries)) return j;
  } catch {}
  return { cwd: path.resolve(cwd), entries: [] };
}
function writeStack(cwd, stack) {
  fs.mkdirSync(UNDO_DIR, { recursive: true });
  fs.writeFileSync(stackPath(cwd), JSON.stringify(stack, null, 2) + '\n');
}

// oldContent: string isi lama, atau null bila file belum ada.
// newContent: isi file setelah Keya menulis (untuk hash konflik); boleh
// null/undefined -> entry tanpa hash (mode kompat, undo tanpa cek).
function pushUndo(cwd, relPath, oldContent, newContent) {
  const stack = readStack(cwd);
  let backup = null;
  if (oldContent !== null && oldContent !== undefined) {
    backup = `${keyFor(cwd)}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.bak`;
    fs.mkdirSync(UNDO_DIR, { recursive: true });
    fs.writeFileSync(path.join(UNDO_DIR, backup), oldContent);
  }
  const entry = { path: relPath, backup, ts: Date.now() };
  if (newContent !== null && newContent !== undefined) entry.hash = sha256(newContent);
  stack.entries.push(entry);
  while (stack.entries.length > MAX_STACK) {
    const old = stack.entries.shift();
    if (old.backup) { try { fs.unlinkSync(path.join(UNDO_DIR, old.backup)); } catch {} }
  }
  writeStack(cwd, stack);
}

// Pulihkan perubahan terakhir. Return:
// - null bila stack kosong
// - { path, action } bila berhasil (entry baru di-pop SETELAH restore sukses)
// - { conflict: true, path, reason } bila konflik / restore gagal — entry
//   PERTAHANKAN di stack, file tidak disentuh.
function popUndo(cwd) {
  const stack = readStack(cwd);
  const entry = stack.entries[stack.entries.length - 1];
  if (!entry) return null;
  const abs = path.resolve(cwd, entry.path);
  // Cek konflik dulu (hanya entry ber-hash): isi file saat ini harus persis
  // seperti yang Keya tulis. Berubah manual / sudah dihapus = konflik.
  if (entry.hash) {
    let cur = null;
    try { cur = fs.readFileSync(abs, 'utf8'); } catch {}
    if (cur === null) {
      return { conflict: true, path: entry.path, reason: 'sudah dihapus' };
    }
    if (sha256(cur) !== entry.hash) {
      return { conflict: true, path: entry.path, reason: 'berubah' };
    }
  }
  try {
    if (entry.backup === null) {
      try { fs.unlinkSync(abs); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    } else {
      const content = fs.readFileSync(path.join(UNDO_DIR, entry.backup), 'utf8');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
  } catch (e) {
    return { conflict: true, path: entry.path, reason: 'restore gagal: ' + e.message };
  }
  // Restore sukses -> sekarang entry boleh di-pop + backup dibersihkan.
  stack.entries.pop();
  writeStack(cwd, stack);
  if (entry.backup) { try { fs.unlinkSync(path.join(UNDO_DIR, entry.backup)); } catch {} }
  return { path: entry.path, action: entry.backup === null ? 'dihapus (file baru dibatalkan)' : 'dipulihkan' };
}

module.exports = { pushUndo, popUndo, UNDO_DIR };
