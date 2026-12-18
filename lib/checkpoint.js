'use strict';
// Checkpoint file (v0.25.0): snapshot isi file project ke
// ~/.keya/checkpoints/<id>/ (manifest.json + files/<n>) supaya satu
// giliran edit besar bisa dibalikkan sekaligus lewat /rollback —
// melengkapi /undo per-edit yang sudah ada. Retensi maks 20 checkpoint
// dan total maks 50MB (yang tertua dibuang) supaya tidak membengkak di HP.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { guardPath } = require('./tools');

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

function readManifest(id) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(checkpointsDir(), id, 'manifest.json'), 'utf8'));
    if (j && Array.isArray(j.files)) return j;
  } catch {}
  return null;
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

function pruneCheckpoints(keepId, keepIds = []) {
  const keep = new Set([keepId, ...keepIds].filter(Boolean));
  let list = listCheckpoints();
  const drop = (m) => {
    try { fs.rmSync(path.join(checkpointsDir(), m.id), { recursive: true, force: true }); } catch {}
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
    if (buf.length > MAX_FILE_BYTES) { skipped.push(`${rel}: ${buf.length} byte melebihi batas checkpoint 10MB, dilewati`); return; }
    const backup = String(i);
    fs.writeFileSync(path.join(dir, 'files', backup), buf, { mode: 0o600 });
    files.push({ path: rel, existed: true, sha256: sha256(buf), size: buf.length, backup });
  });
  const manifest = {
    id, name: String(name || ''), auto: !!auto, cwd: path.resolve(cwd),
    ts: Date.now(), files, skipped,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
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
      const st = fs.statSync(abs);
      if (!st.isFile()) { notes.push(`${p}: bukan file, dilewati`); continue; }
      entries.push({ path: p, content: fs.readFileSync(abs) });
    } catch { entries.push({ path: p, content: null }); }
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
//   hapus      = belum ada saat checkpoint, sekarang ada (file baru)
//   buat-ulang = ada di snapshot, sekarang hilang
//   tetap      = sudah sama dengan snapshot
//   gagal      = tidak bisa di-rollback (backup rusak, sekarang
//                direktori, path ditolak guard, tidak terbaca)
// Buffer backup dibaca di sini supaya rollback tetap jalan walau
// snapshot pengaman memicu prune retensi.
function planRollback(cwd, idOrIndex) {
  const m = findCheckpoint(idOrIndex);
  if (!m) return { error: 'checkpoint tidak ditemukan — lihat /checkpoints' };
  if (path.resolve(m.cwd || '') !== path.resolve(cwd)) {
    return { error: `checkpoint ${m.id} milik project lain (${m.cwd}) — rollback ditolak di sini` };
  }
  const entries = [];
  for (const f of m.files) {
    const e = { path: f.path, existed: !!f.existed, size: f.size || 0, action: 'tetap', reason: '', buf: null, currentExists: false };
    let abs;
    try { abs = guardPath(cwd, f.path); }
    catch (err) { e.action = 'gagal'; e.reason = err.message; entries.push(e); continue; }
    e.abs = abs;
    let st = null;
    try { st = fs.statSync(abs); } catch {}
    e.currentExists = !!st;
    if (st && !st.isFile()) {
      e.action = 'gagal'; e.reason = 'sekarang bukan file (direktori?) — tidak disentuh';
      entries.push(e); continue;
    }
    if (!f.existed) {
      e.action = st ? 'hapus' : 'tetap';
      entries.push(e); continue;
    }
    try { e.buf = fs.readFileSync(path.join(checkpointsDir(), m.id, 'files', f.backup)); }
    catch (err) { e.action = 'gagal'; e.reason = 'backup checkpoint tidak terbaca: ' + err.message; entries.push(e); continue; }
    if (f.sha256 && sha256(e.buf) !== f.sha256) {
      e.action = 'gagal'; e.reason = 'backup checkpoint rusak (sha256 tidak cocok), dilewati';
      e.buf = null; entries.push(e); continue;
    }
    if (!st) { e.action = 'buat-ulang'; entries.push(e); continue; }
    let cur;
    try { cur = fs.readFileSync(abs); }
    catch (err) { e.action = 'gagal'; e.reason = 'file sekarang tidak terbaca: ' + err.message; entries.push(e); continue; }
    e.action = sha256(cur) === f.sha256 ? 'tetap' : 'timpa';
    entries.push(e);
  }
  const changes = entries.filter(e => e.action === 'timpa' || e.action === 'hapus' || e.action === 'buat-ulang');
  return { manifest: m, entries, changes, failed: entries.filter(e => e.action === 'gagal') };
}

// Baris daftar perubahan untuk konfirmasi/output: file baru yang akan
// dihapus disebut eksplisit, begitu juga yang ditimpa/dibuat ulang.
function formatRollbackPlan(plan) {
  if (!plan || plan.error) return [];
  const lines = [];
  for (const e of plan.changes) {
    if (e.action === 'timpa') lines.push(`  ↩ ${e.path} — isi sekarang DITIMPA isi checkpoint`);
    else if (e.action === 'hapus') lines.push(`  - ${e.path} — file baru sesudah checkpoint, akan DIHAPUS`);
    else if (e.action === 'buat-ulang') lines.push(`  + ${e.path} — sekarang hilang, akan dibuat ulang dari checkpoint`);
  }
  for (const e of plan.failed) lines.push(`  ✗ ${e.path} — tidak bisa di-rollback: ${e.reason}`);
  const tetap = plan.entries.filter(e => e.action === 'tetap').length;
  if (tetap) lines.push(`  = ${tetap} file sudah sama dengan checkpoint, tidak berubah`);
  return lines;
}

// Balikkan file ke snapshot. File yang saat checkpoint belum ada dan
// sekarang ada = dibuat sesudah checkpoint -> dihapus (tercatat di hasil).
// Checkpoint milik cwd lain ditolak.
//
// Audit fase 3a temuan 10: sebelum menyentuh file apa pun, keadaan
// SEKARANG di-snapshot jadi checkpoint pengaman
// (rollback-<id>-<jam>) supaya edit manual sesudah checkpoint tidak
// hilang permanen — batalkan rollback dengan /rollback <id pengaman>.
// Bila snapshot pengaman tidak bisa mencakup semua file yang akan
// berubah (mis. >10MB), rollback DIBATALKAN sebelum mengubah apa pun.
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
      if (safety) { try { fs.rmSync(path.join(checkpointsDir(), safety.id), { recursive: true, force: true }); } catch {} }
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
    if (e.action === 'gagal') continue; // sudah tercatat di atas
    try {
      if (e.action === 'hapus') {
        fs.unlinkSync(e.abs);
        actions.push(`- ${e.path} dihapus (dibuat sesudah checkpoint)`);
      } else {
        fs.mkdirSync(path.dirname(e.abs), { recursive: true });
        fs.writeFileSync(e.abs, e.buf);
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

// Hapus checkpoint: argumen WAJIB (audit fase 3a temuan 9). Tanpa
// argumen dulu menghapus yang terakhir — sekarang menolak; pemanggil
// menampilkan cara pakai + daftar.
function deleteCheckpoint(idOrIndex) {
  if (idOrIndex == null || String(idOrIndex).trim() === '') return null;
  const m = findCheckpoint(idOrIndex);
  if (!m) return null;
  fs.rmSync(path.join(checkpointsDir(), m.id), { recursive: true, force: true });
  return m;
}

function fmtCheckpoint(m, i) {
  const d = new Date(m.ts || 0);
  const when = d.toISOString().replace('T', ' ').slice(0, 16);
  const total = (m.files || []).reduce((s, f) => s + (f.size || 0), 0);
  return `${i != null ? `${i}. ` : ''}${m.id}${m.name ? ' · ' + m.name : ''}${m.auto ? ' · otomatis' : ''} · ${when} · ${m.files.length} file · ${total} byte`;
}

module.exports = {
  checkpointsDir, createCheckpoint, snapshotPaths, listCheckpoints,
  findCheckpoint, planRollback, formatRollbackPlan, rollbackCheckpoint,
  deleteCheckpoint, fmtCheckpoint,
  MAX_CHECKPOINTS, MAX_TOTAL_BYTES,
};
