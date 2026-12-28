'use strict';
// Test /revert (v0.9.0): UNDO_DIR dari os.homedir() saat load -> HOME temp dulu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;

const test = require('node:test');
const assert = require('node:assert');
const { pushUndo, sessionChanges, revertPath, readStack } = require('../lib/undo');

function proj() { return fs.mkdtempSync(path.join(os.tmpdir(), 'keya-revert-')); }

test('revert: file diedit 2x -> kembali ke isi sebelum perubahan pertama, entry path itu hilang', () => {
  const cwd = proj();
  const f = path.join(cwd, 'a.txt');
  fs.writeFileSync(f, 'v2');
  pushUndo(cwd, 'a.txt', 'v0', 'v1');
  pushUndo(cwd, 'a.txt', 'v1', 'v2');
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'isi b');
  pushUndo(cwd, 'b.txt', null, 'isi b');
  const r = revertPath(cwd, 'a.txt');
  assert.strictEqual(r.action, 'dipulihkan ke isi sebelum session');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'v0');
  const groups = sessionChanges(cwd);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].path, 'b.txt'); // path lain tidak tersentuh
});

test('revert: file baru session ini -> didelete', () => {
  const cwd = proj();
  const f = path.join(cwd, 'baru.txt');
  fs.writeFileSync(f, 'konten');
  pushUndo(cwd, 'baru.txt', null, 'konten');
  const r = revertPath(cwd, 'baru.txt');
  assert.match(r.action, /didelete/);
  assert.strictEqual(fs.existsSync(f), false);
});

test('revert: konflik — file berubah manual sesudah edit terakhir, denied + stack utuh', () => {
  const cwd = proj();
  const f = path.join(cwd, 'c.txt');
  fs.writeFileSync(f, 'manual');
  pushUndo(cwd, 'c.txt', 'awal', 'oleh keya');
  const r = revertPath(cwd, 'c.txt');
  assert.strictEqual(r.conflict, true);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'manual'); // tidak disentuh
  assert.strictEqual(readStack(cwd).entries.length, 1); // entry bertahan
});

test('revert: path tidak ada di stack -> null', () => {
  const cwd = proj();
  assert.strictEqual(revertPath(cwd, 'tidakada.txt'), null);
});
