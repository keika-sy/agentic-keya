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

function pruneCheckpoints(keepId) {
  let list = listCheckpoints();
  const drop = (m) => {
    try { fs.rmSync(path.join(checkpointsDir(), m.id), { recursive: true, force: true }); } catch {}
  };
  while (list.length > MAX_CHECKPOINTS) {
    const victim = list.find(m => m.id !== keepId) || list[0];
    drop(victim);
    list = list.filter(m => m.id !== victim.id);
  }
  let total = list.reduce((s, m) => s + dirBytes(path.join(checkpointsDir(), m.id)), 0);
  while (total > MAX_TOTAL_BYTES && list.length > 1) {
    const victim = list.find(m => m.id !== keepId);
    if (!victim) break;
    total -= dirBytes(path.join(checkpointsDir(), victim.id));
    drop(victim);
    list = list.filter(m => m.id !== victim.id);
  }
}

// entries: [{ path (relatif cwd), content: Buffer|string|null }]
// content null = file belum ada saat checkpoint (rollback menghapusnya
// bila sesudah itu dibuat). Return manifest.
function createCheckpoint({ cwd, name = '', auto = false, entries }) {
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
  pruneCheckpoints(id);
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

// Balikkan file ke snapshot. File yang saat checkpoint belum ada dan
// sekarang ada = dibuat sesudah checkpoint -> dihapus (tercatat di hasil).
// Checkpoint milik cwd lain ditolak.
function rollbackCheckpoint(cwd, idOrIndex) {
  const m = findCheckpoint(idOrIndex);
  if (!m) return { error: 'checkpoint tidak ditemukan — lihat /checkpoints' };
  if (path.resolve(m.cwd || '') !== path.resolve(cwd)) {
    return { error: `checkpoint ${m.id} milik project lain (${m.cwd}) — rollback ditolak di sini` };
  }
  const actions = [];
  for (const f of m.files) {
    let abs;
    try { abs = guardPath(cwd, f.path); }
    catch (e) { actions.push(`✗ ${f.path}: ${e.message}`); continue; }
    try {
      if (!f.existed) {
        if (fs.existsSync(abs)) { fs.unlinkSync(abs); actions.push(`- ${f.path} dihapus (dibuat sesudah checkpoint)`); }
        else actions.push(`= ${f.path} tetap tidak ada`);
      } else {
        const buf = fs.readFileSync(path.join(checkpointsDir(), m.id, 'files', f.backup));
        if (f.sha256 && sha256(buf) !== f.sha256) { actions.push(`✗ ${f.path}: backup checkpoint rusak (sha256 tidak cocok), dilewati`); continue; }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, buf);
        actions.push(`↩ ${f.path} dipulihkan (${f.size} byte)`);
      }
    } catch (e) { actions.push(`✗ ${f.path}: ${e.message}`); }
  }
  return { manifest: m, actions };
}

function deleteCheckpoint(idOrIndex) {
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
  findCheckpoint, rollbackCheckpoint, deleteCheckpoint, fmtCheckpoint,
  MAX_CHECKPOINTS, MAX_TOTAL_BYTES,
};
