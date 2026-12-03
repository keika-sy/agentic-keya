'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { guardPath, execTool } = require('../lib/tools');

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-guard-'));
  const root = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'dalam');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'rahasia');
  return { base, root, outside };
}

test('guardPath: path normal di dalam project lolos', () => {
  const { root } = setup();
  assert.strictEqual(guardPath(root, 'a.txt'), path.join(root, 'a.txt'));
  assert.strictEqual(guardPath(root, 'sub'), path.join(root, 'sub'));
});

test('guardPath: ../ tekstual ditolak', () => {
  const { root } = setup();
  assert.throws(() => guardPath(root, '../outside/secret.txt'), /di luar project/);
});

test('guardPath: symlink file ke luar ditolak', () => {
  const { root, outside } = setup();
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  assert.throws(() => guardPath(root, 'link.txt'), /symlink/);
});

test('guardPath: symlink direktori ke luar ditolak (target di dalamnya)', () => {
  const { root, outside } = setup();
  fs.symlinkSync(outside, path.join(root, 'linkdir'));
  assert.throws(() => guardPath(root, 'linkdir/secret.txt'), /symlink/);
  assert.throws(() => guardPath(root, 'linkdir/baru.txt'), /symlink/);
});

test('guardPath: symlink yang targetnya tetap di dalam project lolos', () => {
  const { root } = setup();
  fs.symlinkSync(path.join(root, 'a.txt'), path.join(root, 'alias.txt'));
  assert.strictEqual(guardPath(root, 'alias.txt'), path.join(root, 'alias.txt'));
});

test('guardPath: tulis file baru di subfolder dalam lolos', () => {
  const { root } = setup();
  assert.strictEqual(guardPath(root, 'sub/baru.txt'), path.join(root, 'sub', 'baru.txt'));
  assert.strictEqual(guardPath(root, 'sub/dalam/lagi.txt'), path.join(root, 'sub', 'dalam', 'lagi.txt'));
});

test('execTool read_file lewat symlink keluar tertolak', async () => {
  const { root, outside } = setup();
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  await assert.rejects(() => execTool('read_file', { path: 'link.txt' }, { cwd: root }), /symlink/);
});
