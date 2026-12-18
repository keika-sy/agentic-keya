'use strict';
// Kepercayaan file project (v0.26.0): command/rule di .keya/ milik project
// adalah prompt pihak ketiga — repo asing bisa menyelipkannya. Sebelum
// pertama kali aktif, user wajib mengizinkan secara eksplisit; izin
// disimpan sebagai hash isi file di ~/.keya/trust.json. Isi berubah =
// hash beda = tanya lagi. File global di ~/.keya/ milik user sendiri,
// tidak lewat sini. trust.json rusak = fail-closed (semua dianggap belum
// dipercaya), tidak pernah meloloskan diam-diam.
const fs = require('fs');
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

function isTrusted(file, hash, { home } = {}) {
  if (!file || !hash) return false;
  const entry = loadTrust(home).entries[trustKey(file)];
  return !!(entry && entry.hash === hash);
}

// Catat kepercayaan: tulis atomik (tmp + rename), file 0600, dir 0700 —
// pola yang sama dengan config.json.
function recordTrust(file, hash, { home } = {}) {
  const dir = keyaDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = loadTrust(home);
  store.entries[trustKey(file)] = { hash, trustedAt: new Date().toISOString() };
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

// --- Instruksi project AGENTS.md / KEYA.md -------------------------------
// File instruksi di root project adalah prompt pihak ketiga yang sama
// seperti command/rule/skill project: hanya masuk system prompt sesudah
// dipercaya per hash isi (/trust instruksi/AGENTS.md, alias /trust
// AGENTS.md atau /trust agents-md). Belum dipercaya = tidak dimuat sama
// sekali + muncul di pemberitahuan trust. Isi dimuat maks 64KB per file
// (kelebihan dipotong dengan penanda jujur); file > 1MB atau symlink
// menunjuk keluar project ditolak (tidak bisa dipercaya).
const INSTRUCTION_FILES = ['AGENTS.md', 'KEYA.md'];
const MAX_INSTRUCTION_BYTES = 64 * 1024;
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
      item.rejected = `file terlalu besar (${Math.round(st.size / 1024)}KB, maks ${Math.round(MAX_INSTRUCTION_FILE / 1024)}KB) — ditolak`;
    } else {
      try {
        item.hash = hashContent(fs.readFileSync(p));
        item.trusted = isTrusted(p, item.hash, { home });
      } catch (e) {
        item.rejected = 'gagal dibaca: ' + e.message;
      }
    }
    items.push(item);
  }
  return items;
}

// Blok instruksi siap tempel system prompt: hanya yang terpercaya,
// terpotong 64KB per file dengan penanda. Kosong bila tidak ada yang
// terpercaya (termasuk belum dipercaya — tidak bocor sebagian).
function projectInstructionsText(cwd, { home } = {}) {
  let extra = '';
  for (const item of discoverProjectInstructions(cwd, { home })) {
    if (!item.trusted) continue;
    let content;
    try { content = fs.readFileSync(item.path, 'utf8'); } catch { continue; }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_INSTRUCTION_BYTES) {
      content = Buffer.from(content, 'utf8').slice(0, MAX_INSTRUCTION_BYTES).toString('utf8');
      content += `\n[${item.file} dipotong di ${Math.round(MAX_INSTRUCTION_BYTES / 1024)}KB dari ${Math.round(bytes / 1024)}KB — sisa file tidak dimuat]`;
    }
    extra += `\n\n--- ${item.file} ---\n` + content;
  }
  return extra;
}

module.exports = {
  hashContent, trustPath, trustKey, loadTrust, isTrusted, recordTrust, keyaDir,
  INSTRUCTION_FILES, MAX_INSTRUCTION_BYTES, MAX_INSTRUCTION_FILE,
  discoverProjectInstructions, projectInstructionsText,
};
