'use strict';
// Undo perubahan file (write_file/edit_file) per-cwd.
// Stack: ~/.keya/undo/<hash-cwd>.json { cwd, entries: [{path, backup, hash}] }
// backup = nama file isi lama di folder yang sama, atau null = file itu BARU
// (undo = delete file). hash = sha256 isi file SETELAH Keya writing (v0.6.0);
// dipakai cek konflik: file yang berubah manual sesudahnya TIDAK ditimpa.
// Entry lama (tanpa hash) tetap bisa di-undo tanpa cek (mode kompat).
// Isi bash TIDAK masuk sini (tidak bisa di-undo).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { guardPath, readGuardedFile, writeGuardedFile } = require('./tools');

const UNDO_DIR = path.join(os.homedir(), '.keya', 'undo');
const MAX_STACK = 20;
// GC hanya menyapu backup yatim yang sudah TUA (temuan 24): backup
// segar bisa milik proses lain yang baru writing backup tapi belum
// sempat writing stack-nya — menghapusnya merusak undo proses itu.
const GC_MIN_AGE_MS = 60 * 60 * 1000;

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function keyFor(cwd) { return crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 16); }
function stackPath(cwd) { return path.join(UNDO_DIR, keyFor(cwd) + '.json'); }

// GC backup yatim (audit R6): file .bak untuk cwd ini yang tidak dirujuk
// entry mana pun (mis. crash di antara tulis backup dan tulis stack) dulu
// menumpuk selamanya. Disapu saat stack dibaca; hanya menyentuh file dengan
// prefix kunci cwd ini, dan hanya yang tidak dirujuk stack cwd ini.
function gcOrphanBackups(cwd, stack, now = Date.now()) {
  try {
    const prefix = keyFor(cwd) + '-';
    const referenced = new Set((stack.entries || []).map(e => e.backup).filter(Boolean));
    for (const f of fs.readdirSync(UNDO_DIR)) {
      if (!f.startsWith(prefix) || !f.endsWith('.bak') || referenced.has(f)) continue;
      try {
        const st = fs.lstatSync(path.join(UNDO_DIR, f));
        if (now - st.mtimeMs < GC_MIN_AGE_MS) continue; // masih segar: mungkin milik proses lain
        fs.unlinkSync(path.join(UNDO_DIR, f));
      } catch {}
    }
  } catch {}
}

// Path entry stack tidak dipercaya buta (temuan 23): wajib lolos
// guardPath (di dalam cwd, symlink quit denied) sebelum dibaca/
// ditulis/didelete. Return abs atau null.
function guardedEntryPath(cwd, entryPath) {
  try { return guardPath(cwd, entryPath); } catch { return null; }
}
// Backup sah: basename persis pola pushUndo untuk cwd ini, bukan
// symlink, realpath tetap di UNDO_DIR. Return path absolut atau null.
function guardedBackupPath(cwd, backup) {
  if (typeof backup !== 'string') return null;
  const re = new RegExp('^' + keyFor(cwd) + '-\\d+-\\d+\\.bak$');
  if (!re.test(backup)) return null;
  const full = path.join(UNDO_DIR, backup);
  try {
    if (fs.lstatSync(full).isSymbolicLink()) return null;
    const real = fs.realpathSync(full);
    if (path.dirname(real) !== fs.realpathSync(UNDO_DIR)) return null;
    return real;
  } catch { return null; }
}

function readStack(cwd) {
  let stack = { cwd: path.resolve(cwd), entries: [] };
  try {
    const j = JSON.parse(fs.readFileSync(stackPath(cwd), 'utf8'));
    if (j && Array.isArray(j.entries)) stack = j;
  } catch {}
  gcOrphanBackups(cwd, stack);
  return stack;
}
// Tulis stack atomik (temuan 24): tmp 0600 di folder sama + rename —
// crash/proses lain di tengah tidak meninggalkan stack setengah
// tertulis (yang dulu terbaca sebagai stack kosong, lalu GC
// mengdelete semua backup-nya).
// Folder undo lama bisa 755 dari versi sebelum izin diperketat:
// mkdir mode hanya berlaku saat membuat, jadi chmod eksplisit (25).
function ensureUndoDir() {
  fs.mkdirSync(UNDO_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(UNDO_DIR, 0o700); } catch {}
  try { fs.chmodSync(path.dirname(UNDO_DIR), 0o700); } catch {}
}
function writeStack(cwd, stack) {
  ensureUndoDir();
  const tmp = path.join(UNDO_DIR, `.stack-${keyFor(cwd)}-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(stack, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, stackPath(cwd));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

// oldContent: string isi lama, atau null bila file belum ada.
// newContent: isi file setelah Keya writing (untuk hash konflik); boleh
// null/undefined -> entry tanpa hash (mode kompat, undo tanpa cek).
function pushUndo(cwd, relPath, oldContent, newContent) {
  // Normalisasi ke relatif cwd + guard: entry "src/../a.js" / absolut
  // dalam cwd tersimpan sebagai "a.js"; path quit denied di sini
  // juga (pemanggil mengabaikan error pushUndo).
  const abs = guardPath(cwd, relPath);
  const rel = path.relative(path.resolve(cwd), abs);
  if (!rel || rel.startsWith('..' + path.sep)) throw new Error(`Path di luar project denied: ${relPath}`);
  const stack = readStack(cwd);
  let backup = null;
  if (oldContent !== null && oldContent !== undefined) {
    backup = `${keyFor(cwd)}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.bak`;
    ensureUndoDir();
    fs.writeFileSync(path.join(UNDO_DIR, backup), oldContent, { mode: 0o600 });
    try { fs.chmodSync(path.join(UNDO_DIR, backup), 0o600); } catch {}
  }
  const entry = { path: rel, backup, ts: Date.now() };
  if (newContent !== null && newContent !== undefined) entry.hash = sha256(newContent);
  stack.entries.push(entry);
  while (stack.entries.length > MAX_STACK) {
    const old = stack.entries.shift();
    if (old.backup && path.basename(String(old.backup)) === old.backup) { try { fs.unlinkSync(path.join(UNDO_DIR, old.backup)); } catch {} }
  }
  writeStack(cwd, stack);
}

// Pulihkan perubahan terakhir. Return:
// - null bila stack kosong
// - { path, action } bila berhasil (entry baru di-pop SETELAH restore sukses)
// - { conflict: true, path, reason } bila konflik / restore failed — entry
//   PERTAHANKAN di stack, file tidak disentuh.
function popUndo(cwd) {
  const stack = readStack(cwd);
  const entry = stack.entries[stack.entries.length - 1];
  if (!entry) return null;
  const abs = guardedEntryPath(cwd, entry.path);
  if (!abs) return { conflict: true, path: entry.path, reason: 'path entry undo di luar project — denied' };
  let backupAbs = null;
  if (entry.backup !== null && entry.backup !== undefined) {
    backupAbs = guardedBackupPath(cwd, entry.backup);
    if (!backupAbs) return { conflict: true, path: entry.path, reason: 'backup entry undo tidak valid — denied' };
  }
  // Cek konflik dulu (hanya entry ber-hash): isi file saat ini harus persis
  // seperti yang Keya tulis. Berubah manual / sudah didelete = konflik.
  if (entry.hash) {
    let cur = null;
    let readErr = null;
    try { cur = readGuardedFile(cwd, entry.path, 'utf8'); } catch (e) { readErr = e; }
    if (cur === null) {
      // ENOENT = sudah didelete; error lain = tidak terbaca. Keduanya
      // konflik (file tidak disentuh), alasannya dibedakan (temuan 13).
      return { conflict: true, path: entry.path, reason: readErr && readErr.code !== 'ENOENT' ? 'tidak terbaca (' + (readErr.code || readErr.message) + ')' : 'sudah didelete' };
    }
    if (sha256(cur) !== entry.hash) {
      return { conflict: true, path: entry.path, reason: 'berubah' };
    }
  }
  try {
    if (entry.backup === null) {
      try { fs.unlinkSync(abs); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    } else {
      const content = fs.readFileSync(backupAbs, 'utf8');
      writeGuardedFile(cwd, entry.path, content); // fd divalidasi (temuan 55)
    }
  } catch (e) {
    return { conflict: true, path: entry.path, reason: 'restore failed: ' + e.message };
  }
  // Restore sukses -> sekarang entry boleh di-pop + backup dibersihkan.
  stack.entries.pop();
  writeStack(cwd, stack);
  if (backupAbs) { try { fs.unlinkSync(backupAbs); } catch {} }
  return { path: entry.path, action: entry.backup === null ? 'didelete (file baru dibatalkan)' : 'dipulihkan' };
}

// --- /diff session + /revert (v0.9.0) ---
// Kelompokkan entry stack per path (urutan kemunculan pertama dipertahankan).
// Tiap grup: { path, edits, first, last } — first.backup = isi SEBELUM
// perubahan pertama (atau null = file dibuat session ini), last.hash = hash isi
// SETELAH perubahan terakhir (untuk cek konflik revert).
function groupEntries(entries) {
  const groups = [];
  const byPath = new Map();
  for (const e of entries || []) {
    let g = byPath.get(e.path);
    if (!g) { g = { path: e.path, edits: 0, first: e, last: e }; byPath.set(e.path, g); groups.push(g); }
    g.edits++;
    g.last = e;
  }
  return groups;
}

// Audit S5: /diff berlabel "session ini" tapi dulu reading SELURUH stack
// persisten lintas session. Sekarang pemanggil meneruskan penanda waktu mulai
// session (since, ms epoch); hanya entry dengan ts >= since yang dihitung
// session ini. since = 0 (default) = semua entry (kompat lama / test).
// Entry tanpa ts dianggap ts 0.
function inSession(e, since) {
  if (!since) return true;
  return (e.ts || 0) >= since;
}

function sessionChanges(cwd, since = 0) {
  return groupEntries(readStack(cwd).entries.filter(e => inSession(e, since)));
}

// Kembalikan SATU file ke isi sebelum perubahan pertamanya (di stack /
// sejak session dimulai bila `since` diberikan). Cek konflik memakai hash
// entry TERAKHIR path itu dalam cakupan (sama seperti popUndo): isi
// sekarang harus persis seperti yang terakhir Keya tulis. Berhasil ->
// entry path itu DALAM CAKUPAN dibuang dari stack + backup-nya
// dibersihkan; entry session lain untuk path yang sama TIDAK disentuh.
// Konflik/failed -> stack tidak berubah.
function revertPath(cwd, relPath, since = 0) {
  const abs = guardedEntryPath(cwd, relPath);
  if (!abs) return { conflict: true, path: relPath, reason: 'path di luar project — denied' };
  const rel = path.relative(path.resolve(cwd), abs);
  const stack = readStack(cwd);
  // Entry lama bisa menyimpan path tak ternormalisasi/absolut: cocokkan
  // sesudah normalisasi yang sama, bukan string mentah.
  const mine = stack.entries.filter(e => {
    if (!inSession(e, since)) return false;
    const ea = guardedEntryPath(cwd, e.path);
    return ea && path.relative(path.resolve(cwd), ea) === rel;
  });
  if (!mine.length) return null;
  const first = mine[0];
  const last = mine[mine.length - 1];
  let backupAbs = null;
  if (first.backup !== null && first.backup !== undefined) {
    backupAbs = guardedBackupPath(cwd, first.backup);
    if (!backupAbs) return { conflict: true, path: relPath, reason: 'backup entry undo tidak valid — denied' };
  }
  if (last.hash) {
    let cur = null;
    let readErr = null;
    try { cur = readGuardedFile(cwd, rel, 'utf8'); } catch (e) { readErr = e; }
    if (cur === null) return { conflict: true, path: relPath, reason: readErr && readErr.code !== 'ENOENT' ? 'tidak terbaca (' + (readErr.code || readErr.message) + ')' : 'sudah didelete' };
    if (sha256(cur) !== last.hash) return { conflict: true, path: relPath, reason: 'berubah' };
  }
  try {
    if (first.backup === null) {
      try { fs.unlinkSync(abs); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    } else {
      const content = fs.readFileSync(backupAbs, 'utf8');
      writeGuardedFile(cwd, rel, content); // fd divalidasi (temuan 55)
    }
  } catch (e) {
    return { conflict: true, path: relPath, reason: 'restore failed: ' + e.message };
  }
  const mineSet = new Set(mine);
  stack.entries = stack.entries.filter(e => !mineSet.has(e));
  writeStack(cwd, stack);
  for (const e of mine) { const b = e.backup && guardedBackupPath(cwd, e.backup); if (b) { try { fs.unlinkSync(b); } catch {} } }
  return { path: relPath, action: first.backup === null ? 'didelete (file dibuat session ini)' : 'dipulihkan ke isi sebelum session' };
}

module.exports = { pushUndo, popUndo, readStack, groupEntries, sessionChanges, revertPath, UNDO_DIR, GC_MIN_AGE_MS, gcOrphanBackups, keyFor, stackPath };
