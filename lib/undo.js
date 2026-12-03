'use strict';
// Undo perubahan file (write_file/edit_file) per-cwd.
// Stack: ~/.keya/undo/<hash-cwd>.json { cwd, entries: [{path, backup}] }
// backup = nama file isi lama di folder yang sama, atau null = file itu BARU
// (undo = hapus file). Isi bash TIDAK masuk sini (tidak bisa di-undo).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const UNDO_DIR = path.join(os.homedir(), '.keya', 'undo');
const MAX_STACK = 20;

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
function pushUndo(cwd, relPath, oldContent) {
  const stack = readStack(cwd);
  let backup = null;
  if (oldContent !== null && oldContent !== undefined) {
    backup = `${keyFor(cwd)}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.bak`;
    fs.mkdirSync(UNDO_DIR, { recursive: true });
    fs.writeFileSync(path.join(UNDO_DIR, backup), oldContent);
  }
  stack.entries.push({ path: relPath, backup, ts: Date.now() });
  while (stack.entries.length > MAX_STACK) {
    const old = stack.entries.shift();
    if (old.backup) { try { fs.unlinkSync(path.join(UNDO_DIR, old.backup)); } catch {} }
  }
  writeStack(cwd, stack);
}

// Pulihkan perubahan terakhir. Return {path, action} atau null bila kosong.
function popUndo(cwd) {
  const stack = readStack(cwd);
  const entry = stack.entries.pop();
  if (!entry) return null;
  writeStack(cwd, stack);
  const abs = path.resolve(cwd, entry.path);
  if (entry.backup === null) {
    try { fs.unlinkSync(abs); } catch {}
    return { path: entry.path, action: 'dihapus (file baru dibatalkan)' };
  }
  const content = fs.readFileSync(path.join(UNDO_DIR, entry.backup), 'utf8');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  try { fs.unlinkSync(path.join(UNDO_DIR, entry.backup)); } catch {}
  return { path: entry.path, action: 'dipulihkan' };
}

module.exports = { pushUndo, popUndo, UNDO_DIR };
