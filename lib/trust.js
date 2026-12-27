'use strict';
// Kepercayaan file project (v0.30.1, dua lapis):
//  1. Trust PROMPT (command/rule/skill/agent/instruksi project):
//     bawaan aktif (pilihan pemilik v0.29.11) — awalan startup bersih,
//     pengelolaan di /trust (matikan per item/semua).
//  2. Trust EKSEKUSI (hooks + server MCP project = kode pihak ketiga
//     yang benar-benar dijalankan): SELALU wajib izin eksplisit sekali
//     per hash isi, di mode bawaan maupun ketat. Prompt ringkas satu
//     baris saat pertama dipakai; isi berubah = tanya lagi; tanpa
//     terminal interaktif tidak jalan/di-start sama sekali.
// Mode ketat (config trustProject:false atau env KEYA_TRUST_PROJECT=0)
// membuat lapis prompt juga wajib izin per hash. Catatan di
// ~/.keya/trust.json; trust.json rusak = fail-closed untuk yang wajib
// izin. Item yang dimatikan user (denied) tidak aktif di mode mana pun
// sampai dinyalakan lagi. File global ~/.keya milik user.
const fs = require('fs');
const copy = require('./copy');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function keyaDir(home) {
  return path.join(home || process.env.HOME || os.homedir(), '.keya');
}
function trustPath(home) { return path.join(keyaDir(home), 'trust.json'); }

function hashContent(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

// Kunci entri = path absolut ter-resolve (realpath bila file ada). Project
// pindah folder = path beda = tanya lagi; itu disengaja (fail-closed).
function trustKey(file) {
  const abs = path.resolve(String(file));
  try { return fs.realpathSync(abs); } catch { return abs; }
}

function loadTrust(home) {
  try {
    const j = JSON.parse(fs.readFileSync(trustPath(home), 'utf8'));
    if (j && typeof j === 'object' && j.entries && typeof j.entries === 'object') {
      return { version: 1, entries: j.entries };
    }
  } catch {}
  return { version: 1, entries: {} };
}

// Mode trust project: bawaan percaya (true). Config trustProject:false
// atau env KEYA_TRUST_PROJECT=0 = mode ketat; env =1 memaksa bawaan.
function trustProjectEnabled({ home, env = process.env } = {}) {
  if (env && env.KEYA_TRUST_PROJECT === '0') return false;
  if (env && env.KEYA_TRUST_PROJECT === '1') return true;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(keyaDir(home), 'config.json'), 'utf8'));
    if (j && j.trustProject === false) return false;
  } catch {}
  return true;
}

function trustEntry(file, { home } = {}) {
  if (!file) return null;
  return loadTrust(home).entries[trustKey(file)] || null;
}
function isDenied(file, { home } = {}) {
  const entry = trustEntry(file, { home });
  return !!(entry && entry.denied);
}

function isTrusted(file, hash, { home } = {}) {
  if (!file || !hash) return false;
  const entry = trustEntry(file, { home });
  if (entry && entry.denied) return false;
  if (trustProjectEnabled({ home })) return true;
  return !!(entry && entry.hash === hash);
}

// Trust eksekusi (hooks/MCP project): tidak pernah ikut bawaan percaya.
// Hanya catatan hash yang persis sama yang mengizinkan jalan/start.
function isExecutionTrusted(file, hash, { home } = {}) {
  if (!file || !hash) return false;
  const entry = trustEntry(file, { home });
  return !!(entry && !entry.denied && entry.hash === hash);
}

// Catat kepercayaan: tulis atomik (tmp + rename), file 0600, dir 0700 —
// pola yang sama dengan config.json.
function writeTrustStore(store, home) {
  const dir = keyaDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = trustPath(home);
  const tmp = path.join(dir, `.trust.json.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  try { fs.chmodSync(target, 0o600); } catch {}
  return store;
}

function recordTrust(file, hash, { home } = {}) {
  const store = loadTrust(home);
  store.entries[trustKey(file)] = { hash, trustedAt: new Date().toISOString() };
  return writeTrustStore(store, home);
}

// Matikan satu item: tidak aktif di mode bawaan maupun ketat sampai
// dinyalakan lagi lewat /trust. Hash tidak disimpan — penolakan melekat
// ke path-nya, isi berubah pun tetap mati.
function recordUntrust(file, { home } = {}) {
  const store = loadTrust(home);
  store.entries[trustKey(file)] = { denied: true, deniedAt: new Date().toISOString() };
  return writeTrustStore(store, home);
}

// --- Instruksi project AGENTS.md / KEYA.md -------------------------------
// File instruksi di root project adalah prompt pihak ketiga yang sama
// seperti command/rule/skill project: hanya masuk system prompt sesudah
// dipercaya per hash isi di mode ketat (/trust instruksi/AGENTS.md);
// bawaan langsung dimuat, kecuali dimatikan lewat /trust. Isi dimuat
// maks 64 KB per file, gabungan maks 16 KB (v0.49.0)
// (kelebihan dipotong dengan penanda jujur); file > 1 MB atau symlink
// menunjuk keluar project ditolak (tidak bisa dipercaya).
const INSTRUCTION_FILES = ['AGENTS.md', 'KEYA.md'];
const MAX_INSTRUCTION_BYTES = 64 * 1024;
// Anggaran TOTAL injeksi instruksi (v0.49.0, audit tahap 2 temuan 5):
// dulu AGENTS.md + KEYA.md masing-masing 64 KB = 128 KB (~32k token)
// diulang tiap request. Sekarang gabungannya maks 16 KB.
const MAX_INSTRUCTIONS_TOTAL_BYTES = 16 * 1024;
const MAX_INSTRUCTION_FILE = 1024 * 1024;

function discoverProjectInstructions(cwd, { home } = {}) {
  const root = path.resolve(cwd || process.cwd());
  let rootReal = root;
  try { rootReal = fs.realpathSync(root); } catch {}
  const items = [];
  for (const file of INSTRUCTION_FILES) {
    const p = path.join(root, file);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile()) continue;
    const item = { name: file, file, path: p, size: st.size, hash: null, trusted: false, rejected: null };
    let real = p;
    try { real = fs.realpathSync(p); } catch {}
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      item.rejected = 'symlink menunjuk keluar project — ditolak';
    } else if (st.size > MAX_INSTRUCTION_FILE) {
      item.rejected = `file terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtBytes(MAX_INSTRUCTION_FILE)}) — ditolak`;
    } else {
      try {
        item.hash = hashContent(fs.readFileSync(p));
        item.trusted = isTrusted(p, item.hash, { home });
      } catch (e) {
        item.rejected = 'gagal dibaca: ' + copy.humanError(e);
      }
    }
    items.push(item);
  }
  return items;
}

// Blok instruksi siap tempel system prompt: hanya yang terpercaya,
// terpotong 64 KB per file dengan penanda. Kosong bila tidak ada yang
// terpercaya (termasuk belum dipercaya — tidak bocor sebagian).
function projectInstructionsText(cwd, { home } = {}) {
  let extra = '';
  let budget = MAX_INSTRUCTIONS_TOTAL_BYTES;
  for (const item of discoverProjectInstructions(cwd, { home })) {
    if (!item.trusted) continue;
    let content;
    try { content = fs.readFileSync(item.path, 'utf8'); } catch { continue; }
    const bytes = Buffer.byteLength(content, 'utf8');
    const cap = Math.min(MAX_INSTRUCTION_BYTES, Math.max(0, budget));
    if (cap <= 0) {
      extra += `\n\n[${item.file} tidak dimuat — anggaran total instruksi ${copy.fmtBytes(MAX_INSTRUCTIONS_TOTAL_BYTES)} sudah habis oleh file sebelumnya]`;
      continue;
    }
    if (bytes > cap) {
      content = Buffer.from(content, 'utf8').slice(0, cap).toString('utf8');
      content += `\n[${item.file} dipotong di ${copy.fmtBytes(cap)} dari ${copy.fmtBytes(bytes)} (anggaran total instruksi ${copy.fmtBytes(MAX_INSTRUCTIONS_TOTAL_BYTES)}) — sisa file tidak dimuat]`;
    }
    budget -= Math.min(bytes, cap);
    extra += `\n\n--- ${item.file} ---\n` + content;
  }
  return extra;
}

module.exports = {
  hashContent, trustPath, trustKey, loadTrust, isTrusted, isExecutionTrusted, isDenied, recordTrust, recordUntrust, trustProjectEnabled, keyaDir,
  INSTRUCTION_FILES, MAX_INSTRUCTION_BYTES, MAX_INSTRUCTION_FILE, MAX_INSTRUCTIONS_TOTAL_BYTES,
  discoverProjectInstructions, projectInstructionsText,
};
