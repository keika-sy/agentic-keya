'use strict';
// UNDO_DIR dihitung dari os.homedir() saat module di-load -> set HOME temp
// SEBELUM require lib/undo. node --test menjalankan file ini di proses sendiri.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;

const test = require('node:test');
const assert = require('node:assert');
const { pushUndo, popUndo } = require('../lib/undo');

function proj() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'keya-undo-'));
}

test('undo: siklus push->pop memulihkan isi persis', () => {
  const cwd = proj();
  const f = path.join(cwd, 'a.txt');
  fs.writeFileSync(f, 'baru');
  pushUndo(cwd, 'a.txt', 'lama', 'baru');
  const r = popUndo(cwd);
  assert.strictEqual(r.path, 'a.txt');
  assert.strictEqual(r.action, 'dipulihkan');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'lama');
  assert.strictEqual(popUndo(cwd), null); // stack kosong
});

test('undo: konflik — file diubah manual, ditolak + entry bertahan', () => {
  const cwd = proj();
  const f = path.join(cwd, 'b.txt');
  fs.writeFileSync(f, 'hasil keya');
  pushUndo(cwd, 'b.txt', 'sebelum', 'hasil keya');
  fs.writeFileSync(f, 'edit manual user'); // berubah sejak Keya menulis
  const r = popUndo(cwd);
  assert.strictEqual(r.conflict, true);
  assert.strictEqual(r.path, 'b.txt');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'edit manual user'); // tidak ditimpa
  const r2 = popUndo(cwd); // entry masih di stack
  assert.strictEqual(r2.conflict, true);
});

test('undo: file dihapus manual = konflik, tidak dibuat ulang diam-diam', () => {
  const cwd = proj();
  const f = path.join(cwd, 'c.txt');
  fs.writeFileSync(f, 'isi');
  pushUndo(cwd, 'c.txt', 'lama', 'isi');
  fs.unlinkSync(f);
  const r = popUndo(cwd);
  assert.strictEqual(r.conflict, true);
  assert.strictEqual(fs.existsSync(f), false);
});

test('undo: file baru -> undo menghapus file', () => {
  const cwd = proj();
  const f = path.join(cwd, 'baru.txt');
  fs.writeFileSync(f, 'konten baru');
  pushUndo(cwd, 'baru.txt', null, 'konten baru');
  const r = popUndo(cwd);
  assert.strictEqual(r.action, 'dihapus (file baru dibatalkan)');
  assert.strictEqual(fs.existsSync(f), false);
});

test('undo: entry lama tanpa hash tetap bisa di-undo (mode kompat)', () => {
  const cwd = proj();
  const f = path.join(cwd, 'd.txt');
  fs.writeFileSync(f, 'apapun');
  pushUndo(cwd, 'd.txt', 'versi lama'); // tanpa newContent -> tanpa hash
  fs.writeFileSync(f, 'diubah manual pun tetap dipulihkan');
  const r = popUndo(cwd);
  assert.strictEqual(r.action, 'dipulihkan');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'versi lama');
});
