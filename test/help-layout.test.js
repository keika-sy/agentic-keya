'use strict';
// Tata letak --help (v0.38.0): berkelompok, ter-wrap per lebar,
// tanpa judul menggantung / dinding paragraf.
const test = require('node:test');
const assert = require('node:assert');
const { helpText, HELP_ENV } = require('../lib/cli-help');

test('help: tidak ada baris melebihi lebar 40/50/80', () => {
  for (const w of [40, 50, 80]) {
    for (const line of helpText(w).split('\n')) {
      assert.ok(line.length <= w, 'lebar ' + w + ': "' + line + '" (' + line.length + ')');
    }
  }
});

test('help: tidak ada judul menggantung (judul diikuti judul/kosong)', () => {
  const lines = helpText(80).split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^[A-Z][^:]{0,40}:$/.test(lines[i])) {
      const next = lines[i + 1] || '';
      assert.ok(next.trim() !== '' && !/^[A-Z][^:]{0,40}:$/.test(next),
        'judul menggantung: ' + lines[i]);
    }
  }
  assert.ok(!lines.includes('Mulai:'), 'judul Mulai kosong lama hilang');
});

test('help: env satu baris per variabel, berkelompok', () => {
  const text = helpText(80);
  for (const [, vars] of HELP_ENV) {
    for (const [name] of vars) {
      const hits = text.split('\n').filter(l => new RegExp('(^|\\s)' + name + '(\\s|$)').test(l));
      assert.strictEqual(hits.length, 1, name + ' tepat satu baris');
    }
  }
  assert.ok(!text.includes('Env override:'), 'paragraf env raksasa hilang');
});

test('wrapBlock: hanging indent, baris tidak melebihi lebar', () => {
  const ui = require('../lib/ui');
  const out = ui.wrapBlock('  1. ' + 'kata '.repeat(40) + '\n' + 'x'.repeat(10), 40);
  for (const l of out.split('\n')) assert.ok(l.length <= 40, l);
  assert.match(out.split('\n')[1], /^ {4}kata/);
});

test('todo: legenda simbol + indent seragam', () => {
  const { formatTodos } = require('../lib/todo');
  const out = formatTodos([{ text: 'satu', status: 'in_progress' }], { numbered: true });
  assert.match(out, /○ belum · ◐ jalan · ● selesai/);
  assert.match(out, /^ {2}1\. ◐ satu$/m);
});
