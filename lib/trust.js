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

module.exports = { hashContent, trustPath, trustKey, loadTrust, isTrusted, recordTrust, keyaDir };
