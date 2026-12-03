'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diffText, diffOps } = require('../lib/diff');
const { expandAtFiles } = require('../lib/atfile');

test('diff: contoh kecil — baris berubah jadi - dan +', () => {
  const out = diffText('satu\ndua\ntiga', 'satu\nDUA\ntiga');
  assert.match(out, /^- dua$/m);
  assert.match(out, /^\+ DUA$/m);
  const ops = diffOps('a\nb', 'a\nb');
  assert.ok(ops.every(o => o.t === ' ' || o.t === '…'));
});

test('atfile: @file diekspansi dengan isi file', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-at-'));
  fs.writeFileSync(path.join(cwd, 'f.txt'), 'ISI_UNIK_123');
  const { text, notes } = expandAtFiles('tolong lihat @f.txt ya', cwd);
  assert.match(text, /ISI_UNIK_123/);
  assert.match(text, /--- @f\.txt ---/);
  assert.strictEqual(notes.length, 0);
});

test('atfile: file hilang -> catatan, tidak crash, teks asli utuh', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-at-'));
  const { text, notes } = expandAtFiles('lihat @tidakada.txt', cwd);
  assert.strictEqual(text, 'lihat @tidakada.txt');
  assert.strictEqual(notes.length, 1);
});
