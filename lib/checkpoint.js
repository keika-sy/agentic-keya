'use strict';
const { rmSync } = require('./compat');
// Checkpoint file (v0.25.0): snapshot isi file project ke
// ~/.keya/checkpoints/<id>/ (manifest.json + files/<n>) supaya satu
// giliran edit besar bisa dibalikkan sekaligus lewat /rollback —
// melengkapi /undo per-edit yang sudah ada. Retensi maks 20 checkpoint
// dan total maks 50 MB (yang tertua dibuang) supaya tidak membengkak di HP.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { guardPath, openGuarded, readGuardedFile, writeGuardedFile } = require('./tools');
const { sanitizeTerminalText } = require('./frontmatter');
const copy = require('./copy');

const MAX_CHECKPOINTS = 20;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function checkpointsDir() {
  const home = process.env.HOME || os.homedir();
  return path.join(home, '.keya', 'checkpoints');
}
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function newId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

// Validasi manifest (temuan 22): manifest di disk tidak dipercaya
// buta. id wajib persis nama foldernya + bentuk id yang dibuat
// newId() (tanpa ini id "../.." di manifest membuat prune/delete
// mengdelete folder di luar checkpoints). Tiap entry file divalidasi
// di planRollback (backup basename angka, sha256 wajib untuk file
// yang ada, realpath backup tetap di dalam folder checkpoint).
const ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
function isValidCheckpointId(id) { return typeof id === 'string' && ID_RE.test(id); }

function readManifest(id) {
  if (!isValidCheckpointId(id)) return null;
  try {
    // Folder checkpoint tidak boleh symlink quit checkpointsDir.
    const baseReal = fs.realpathSync(checkpointsDir());
    const dirReal = fs.realpathSync(path.join(checkpointsDir(), id));
    if (dirReal !== path.join(baseReal, id)) return null;
    const j = JSON.parse(fs.readFileSync(path.join(dirReal, 'manifest.json'), 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    if (j.id !== id) return null;
    if (typeof j.cwd !== 'string' || !j.cwd) return null;
    if (!Array.isArray(j.files)) return null;
    if (j.name != null && typeof j.name !== 'string') return null;
    if (j.ts != null && !Number.isFinite(j.ts)) return null;
    for (const f of j.files) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
      if (typeof f.path !== 'string' || !f.path) return null;
      if (typeof f.existed !== 'boolean') return null;
    }
    return j;
  } catch {}
  return null;
}

// Backup sah: basename angka persis ("0", "12") — bentuk yang ditulis
// createCheckpoint. "../x", "a/b", absolut = denied.
function isValidBackupName(backup) {
  return typeof backup === 'string' && /^\d+$/.test(backup);
}

function listCheckpoints() {
  let names = [];
  try { names = fs.readdirSync(checkpointsDir()); } catch { return []; }
  const out = [];
  for (const id of names.sort()) {
    const m = readManifest(id);
    if (m) out.push(m);
  }
  return out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
}

function dirBytes(dir) {
  let total = 0;
  try {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) total += dirBytes(p);
      else { try { total += fs.statSync(p).size; } catch {} }
    }
  } catch {}
  return total;
}

// Sapu folder checkpoint yatim (temuan 34): folder ber-id sah tapi
// manifest hilang/rusak (crash di tengah createCheckpoint) dulu tidak
// pernah terhitung retensi dan menumpuk selamanya. Hanya folder
// ber-id persis pola newId() yang disentuh; yang masih segar (<1 jam)
// dibiarkan — bisa milik proses lain yang sedang membuat checkpoint.
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
function sweepOrphanCheckpoints(keep = new Set(), now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(checkpointsDir()); } catch { return 0; }
  let swept = 0;
  for (const id of names) {
    if (!isValidCheckpointId(id) || keep.has(id)) continue;
    if (readManifest(id)) continue; // checkpoint sah
    const dir = path.join(checkpointsDir(), id);
    try {
      const st = fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      if (now - st.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
      rmSync(dir, { recursive: true, force: true });
      swept++;
    } catch {}
  }
  return swept;
}

function pruneCheckpoints(keepId, keepIds = []) {
  const keep = new Set([keepId, ...keepIds].filter(Boolean));
  sweepOrphanCheckpoints(keep);
  let list = listCheckpoints();
  const drop = (m) => {
    try { rmSync(path.join(checkpointsDir(), m.id), { recursive: true, force: true }); } catch {}
  };
  while (list.length > MAX_CHECKPOINTS) {
    const victim = list.find(m => !keep.has(m.id)) || list[0];
    drop(victim);
    list = list.filter(m => m.id !== victim.id);
  }
  let total = list.reduce((s, m) => s + dirBytes(path.join(checkpointsDir(), m.id)), 0);
  while (total > MAX_TOTAL_BYTES && list.length > 1) {
    const victim = list.find(m => !keep.has(m.id));
    if (!victim) break;
    total -= dirBytes(path.join(checkpointsDir(), victim.id));
    drop(victim);
    list = list.filter(m => m.id !== victim.id);
  }
}

// entries: [{ path (relatif cwd), content: Buffer|string|null }]
// content null = file belum ada saat checkpoint (rollback menghapusnya
// bila sesudah itu dibuat). Return manifest.
function createCheckpoint({ cwd, name = '', auto = false, entries, keepIds = [] }) {
  const id = newId();
  const dir = path.join(checkpointsDir(), id);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true, mode: 0o700 });
  // Folder lama bisa 755 dari versi sebelum izin diperketat (temuan 25).
  for (const d of [checkpointsDir(), dir, path.join(dir, 'files')]) {
    try { fs.chmodSync(d, 0o700); } catch {}
  }
  const files = [];
  const skipped = [];
  (entries || []).forEach((e, i) => {
    let rel;
    try { rel = path.relative(path.resolve(cwd), guardPath(cwd, e.path)); }
    catch (err) { skipped.push(`${e.path}: ${err.message}`); return; }
    if (e.content == null) {
      files.push({ path: rel, existed: false, sha256: null, size: 0, backup: null });
      return;
    }
    const buf = Buffer.isBuffer(e.content) ? e.content : Buffer.from(String(e.content));
    if (buf.length > MAX_FILE_BYTES) { skipped.push(`${rel}: ${copy.fmtBytes(buf.length)} melebihi batas checkpoint 10 MB, dilewati`); return; }
    const backup = String(i);
    fs.writeFileSync(path.join(dir, 'files', backup), buf, { mode: 0o600 });
    files.push({ path: rel, existed: true, sha256: sha256(buf), size: buf.length, backup });
  });
  const manifest = {
    id, name: String(name || ''), auto: !!auto, cwd: path.resolve(cwd),
    ts: Date.now(), files, skipped,
  };
  // Manifest atomik: tmp 0600 + rename — crash di tengah tidak
  // meninggalkan manifest setengah tertulis (folder yatim, temuan 34).
  const manifestTmp = path.join(dir, `.manifest-${process.pid}.tmp`);
  fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(manifestTmp, path.join(dir, 'manifest.json'));
  pruneCheckpoints(id, keepIds);
  return manifest;
}

// Snapshot keadaan SEKARANG dari daftar path relatif.
function snapshotPaths(cwd, paths, opts = {}) {
  const entries = [];
  const notes = [];
  for (const p of paths || []) {
    let abs;
    try { abs = guardPath(cwd, p); }
    catch (e) { notes.push(`@${p}: ${e.message}`); continue; }
    try {
      const opened = openGuarded(cwd, p, 'r'); // fd divalidasi (temuan 55)
      try {
        if (!opened.stat.isFile()) { notes.push(`${p}: bukan file, dilewati`); continue; }
        entries.push({ path: p, content: fs.readFileSync(opened.fd) });
      } finally { try { fs.closeSync(opened.fd); } catch {} }
    } catch (e) {
      // Hanya ENOENT yang berarti "file belum ada" (temuan 13).
      // Error baca lain (izin, direktori, symlink quit) TIDAK boleh
      // dicatat sebagai file baru — rollback nanti akan mengdelete
      // file lama yang sebenarnya ada. Lewati + catat jujur; snapshot
      // pengaman rollback lalu membatalkan rollback-nya (failed aman).
      if (e && e.code === 'ENOENT') entries.push({ path: p, content: null });
      else notes.push(`${p}: tidak terbaca (${(e && (e.code || e.message)) || e}) — dilewati, tidak dicatat sebagai file baru`);
    }
  }
  if (!entries.length) return { manifest: null, notes };
  const manifest = createCheckpoint({ cwd, entries, ...opts });
  return { manifest, notes: [...notes, ...(manifest.skipped || [])] };
}

function findCheckpoint(idOrIndex) {
  const list = listCheckpoints();
  if (!list.length) return null;
  if (!idOrIndex) return list[list.length - 1];
  if (/^\d+$/.test(String(idOrIndex))) return list[parseInt(idOrIndex, 10) - 1] || null;
  return list.find(m => m.id === idOrIndex) || list.find(m => m.id.startsWith(String(idOrIndex))) || null;
}

// Rencana rollback tanpa mengubah apa pun (audit fase 3a temuan 10):
// bandingkan isi SEKARANG dengan snapshot checkpoint per file.
// Manifest hanya mencatat sha snapshot (bukan keadaan sesudah
// checkpoint), jadi konflik tidak bisa dibedakan dari edit yang memang
// diinginkan sesudahnya — setiap file yang akan berubah diperlakukan
// sebagai perlu ditampilkan/dikonfirmasi:
//   timpa      = ada sekarang, isinya beda dari snapshot
//   delete      = belum ada saat checkpoint, sekarang ada (file baru)
//   buat-ulang = ada di snapshot, sekarang hilang
//   tetap      = sudah sama dengan snapshot
//   failed      = tidak bisa di-rollback (backup rusak, sekarang
//                direktori, path denied guard, tidak terbaca)
// Buffer backup dibaca di sini supaya rollback tetap jalan walau
// snapshot pengaman memicu prune retensi.
function planRollback(cwd, idOrIndex) {
  const m = findCheckpoint(idOrIndex);
  if (!m) return { error: 'checkpoint tidak ditemukan — lihat /checkpoint daftar' };
  if (path.resolve(m.cwd || '') !== path.resolve(cwd)) {
    return { error: `checkpoint ${m.id} milik project lain (${m.cwd}) — rollback denied di sini` };
  }
  const entries = [];
  for (const f of m.files) {
    const e = { path: f.path, existed: !!f.existed, size: f.size || 0, action: 'tetap', reason: '', buf: null, currentExists: false };
    let abs;
    try { abs = guardPath(cwd, f.path); }
    catch (err) { e.action = 'failed'; e.reason = err.message; entries.push(e); continue; }
    e.abs = abs;
    let st = null;
    try { st = fs.statSync(abs); }
    catch (err) {
      // Stat failed bukan ENOENT = keadaan sekarang tidak diketahui:
      // jangan rencanakan delete/buat-ulang atas tebakan (temuan 13).
      if (!err || err.code !== 'ENOENT') {
        e.action = 'failed';
        e.reason = 'keadaan file sekarang tidak bisa dicek: ' + ((err && (err.code || err.message)) || err);
        entries.push(e); continue;
      }
    }
    e.currentExists = !!st;
    if (st && !st.isFile()) {
      e.action = 'failed'; e.reason = 'sekarang bukan file (direktori?) — tidak disentuh';
      entries.push(e); continue;
    }
    if (!f.existed) {
      e.action = st ? 'delete' : 'tetap';
      entries.push(e); continue;
    }
    if (!isValidBackupName(f.backup)) {
      e.action = 'failed'; e.reason = `nama backup tidak valid di manifest (${JSON.stringify(String(f.backup))}) — denied`;
      entries.push(e); continue;
    }
    if (!/^[0-9a-f]{64}$/.test(String(f.sha256 || ''))) {
      e.action = 'failed'; e.reason = 'sha256 backup tidak ada/tidak valid di manifest — denied';
      entries.push(e); continue;
    }
    try {
      const filesDir = path.join(checkpointsDir(), m.id, 'files');
      const backupPath = path.join(filesDir, f.backup);
      // Symlink backup yang menunjuk quit folder checkpoint denied:
      // rollback tidak boleh menyalin file sembarang ke project.
      const real = fs.realpathSync(backupPath);
      const filesReal = fs.realpathSync(filesDir);
      if (real !== path.join(filesReal, f.backup)) throw new Error('backup adalah symlink quit folder checkpoint');
      const bst = fs.statSync(real);
      if (!bst.isFile() || bst.size > MAX_FILE_BYTES) throw new Error('backup bukan file wajar (terlalu besar?)');
      e.buf = fs.readFileSync(real);
    }
    catch (err) { e.action = 'failed'; e.reason = 'backup checkpoint tidak terbaca: ' + err.message; entries.push(e); continue; }
    if (sha256(e.buf) !== f.sha256) {
      e.action = 'failed'; e.reason = 'backup checkpoint rusak (sha256 tidak cocok), dilewati';
      e.buf = null; entries.push(e); continue;
    }
    e.size = e.buf.length;
    if (!st) { e.action = 'buat-ulang'; entries.push(e); continue; }
    let cur;
    try { cur = readGuardedFile(cwd, f.path); }
    catch (err) { e.action = 'failed'; e.reason = 'file sekarang tidak terbaca: ' + err.message; entries.push(e); continue; }
    e.action = sha256(cur) === f.sha256 ? 'tetap' : 'timpa';
    entries.push(e);
  }
  const changes = entries.filter(e => e.action === 'timpa' || e.action === 'delete' || e.action === 'buat-ulang');
  return { manifest: m, entries, changes, failed: entries.filter(e => e.action === 'failed') };
}

// Baris daftar perubahan untuk konfirmasi/output: file baru yang akan
// didelete disebut eksplisit, begitu juga yang ditimpa/dibuat ulang.
function formatRollbackPlan(plan) {
  if (!plan || plan.error) return [];
  const lines = [];
  for (const e of plan.changes) {
    if (e.action === 'timpa') lines.push(`  ↩ ${e.path} — isi sekarang DITIMPA isi checkpoint`);
    else if (e.action === 'delete') lines.push(`  - ${e.path} — file baru sesudah checkpoint, akan DIHAPUS`);
    else if (e.action === 'buat-ulang') lines.push(`  + ${e.path} — sekarang hilang, akan dibuat ulang dari checkpoint`);
  }
  for (const e of plan.failed) lines.push(`  ✗ ${e.path} — tidak bisa di-rollback: ${e.reason}`);
  const tetap = plan.entries.filter(e => e.action === 'tetap').length;
  if (tetap) lines.push(`  = ${tetap} file sudah sama dengan checkpoint, tidak berubah`);
  return lines;
}

// Balikkan file ke snapshot. File yang saat checkpoint belum ada dan
// sekarang ada = dibuat sesudah checkpoint -> didelete (tercatat di hasil).
// Checkpoint milik cwd lain denied.
//
// Audit fase 3a temuan 10: sebelum menyentuh file apa pun, keadaan
// SEKARANG di-snapshot jadi checkpoint pengaman
// (rollback-<id>-<jam>) supaya edit manual sesudah checkpoint tidak
// hilang permanen — batalkan rollback dengan /rollback <id pengaman>.
// Bila snapshot pengaman tidak bisa mencakup semua file yang akan
// berubah (mis. >10 MB), rollback DIBATALKAN sebelum mengubah apa pun.
// Gagal di tengah: file lain tetap diproses, hasil memisahkan
// changed[] dan failed[] secara eksplisit, pengaman tetap ada.
function rollbackCheckpoint(cwd, idOrIndex) {
  const plan = planRollback(cwd, idOrIndex);
  if (plan.error) return { error: plan.error };
  const m = plan.manifest;
  const actions = [];
  const changed = [];
  const failed = plan.failed.map(e => ({ path: e.path, reason: e.reason }));
  for (const e of plan.failed) actions.push(`✗ ${e.path}: ${e.reason}`);

  let safety = null;
  if (plan.changes.length) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const name = `rollback-${m.id}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const snap = snapshotPaths(cwd, m.files.map(f => f.path), { name, auto: true, keepIds: [m.id] });
    safety = snap.manifest;
    // Pengaman wajib mencakup persis file yang akan berubah, dengan
    // keadaan ada/tidak yang sama seperti sekarang.
    const covered = new Map((safety ? safety.files : []).map(f => [f.path, f]));
    const uncovered = plan.changes.filter(e => {
      const s = covered.get(e.path);
      return !s || s.existed !== e.currentExists;
    });
    if (!safety || uncovered.length) {
      if (safety) { try { rmSync(path.join(checkpointsDir(), safety.id), { recursive: true, force: true }); } catch {} }
      const daftar = uncovered.map(e => e.path).join(', ') || plan.changes.map(e => e.path).join(', ');
      const notes = snap.notes && snap.notes.length ? ' (' + snap.notes.join('; ') + ')' : '';
      return {
        error: `rollback dibatalkan sebelum mengubah apa pun: snapshot pengaman keadaan sekarang tidak bisa dibuat untuk ${daftar}${notes}`,
        manifest: m, plan, actions, changed, failed, safety: null,
      };
    }
  }

  for (const e of plan.entries) {
    if (e.action === 'tetap') {
      actions.push(e.existed ? `= ${e.path} sudah sama, tidak berubah` : `= ${e.path} tetap tidak ada`);
      continue;
    }
    if (e.action === 'failed') continue; // sudah tercatat di atas
    try {
      if (e.action === 'delete') {
        fs.unlinkSync(e.abs);
        actions.push(`- ${e.path} didelete (dibuat sesudah checkpoint)`);
      } else {
        writeGuardedFile(cwd, e.path, e.buf); // fd divalidasi (temuan 55)
        actions.push(`↩ ${e.path} dipulihkan (${e.size} byte)`);
      }
      changed.push(e.path);
    } catch (err) {
      failed.push({ path: e.path, reason: err.message });
      actions.push(`✗ ${e.path}: ${err.message}`);
    }
  }
  return { manifest: m, plan, actions, changed, failed, safety };
}

// Delete checkpoint: argumen WAJIB (audit fase 3a temuan 9). Tanpa
// argumen dulu mengdelete yang terakhir — sekarang menolak; pemanggil
// menampilkan cara pakai + daftar.
function deleteCheckpoint(idOrIndex) {
  if (idOrIndex == null || String(idOrIndex).trim() === '') return null;
  const m = findCheckpoint(idOrIndex);
  if (!m) return null;
  rmSync(path.join(checkpointsDir(), m.id), { recursive: true, force: true });
  return m;
}

function fmtCheckpoint(m, i) {
  const d = new Date(m.ts || 0);
  const p2 = (n) => String(n).padStart(2, '0');
  const when = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const total = (m.files || []).reduce((s, f) => s + (f.size || 0), 0);
  return `${i != null ? `${i}. ` : ''}${sanitizeTerminalText(m.id)}${m.name ? ' · ' + sanitizeTerminalText(m.name).replace(/\s+/g, ' ') : ''}${m.auto ? ' · otomatis' : ''} · ${when} · ${copy.fmtInt(m.files.length)} file · ${copy.fmtBytes(total)}`;
}

module.exports = {
  checkpointsDir, createCheckpoint, snapshotPaths, listCheckpoints,
  findCheckpoint, planRollback, formatRollbackPlan, rollbackCheckpoint,
  deleteCheckpoint, fmtCheckpoint, isValidCheckpointId, isValidBackupName, readManifest, sweepOrphanCheckpoints, pruneCheckpoints, ORPHAN_MIN_AGE_MS,
  MAX_CHECKPOINTS, MAX_TOTAL_BYTES,
};
