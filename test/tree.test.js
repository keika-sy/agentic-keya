'use strict';
// Test tree eksekusi v0.10.0: formatter pohon murni + anak ringkasan hasil
// tool (toolChild) + helper diffStat/bashExit. Semua fungsi murni — tanpa
// HOME/PTY/provider.
const test = require('node:test');
const assert = require('node:assert');
const { formatTree, toolChild, diffStat, bashExit } = require('../lib/agent');

test('tree: satu item -> cabang ╰─ saja', () => {
  const lines = formatTree([{ label: '⚙ read_file a.txt', mark: '✓', dur: '0.1s', child: null }]);
  assert.deepStrictEqual(lines, ['╰─ ⚙ read_file a.txt ✓ 0.1s']);
});

test('tree: blok multi-tool -> ├─ ... ╰─, anak ikut prefix kolom yang benar', () => {
  const lines = formatTree([
    { label: '⚙ edit_file a.txt', mark: '✓', dur: '0.2s', child: '+2 −1 baris' },
    { label: '⚙ bash echo ok', mark: '✓', dur: '0.0s', child: 'ok' },
  ]);
  assert.deepStrictEqual(lines, [
    '├─ ⚙ edit_file a.txt ✓ 0.2s',
    '│    ╰─ +2 −1 baris',
    '╰─ ⚙ bash echo ok ✓ 0.0s',
    '     ╰─ ok',
  ]);
});

test('tree: item tanpa mark/dur/child tetap rapi; item gagal pakai ✗', () => {
  const lines = formatTree([
    { label: '⚙ bash exit 1', mark: '✗', dur: null, child: 'exit 1' },
    { label: '⚙ read_file b.txt', mark: null, dur: null, child: null },
  ]);
  assert.deepStrictEqual(lines, [
    '├─ ⚙ bash exit 1 ✗',
    '│    ╰─ exit 1',
    '╰─ ⚙ read_file b.txt',
  ]);
});

test('tree: blok kosong -> tidak ada baris', () => {
  assert.deepStrictEqual(formatTree([]), []);
});

test('diffStat: hitung +/- persis, konten sama -> 0/0', () => {
  assert.deepStrictEqual(diffStat('a\nb\nc', 'a\nx\nc\nd'), { add: 2, del: 1 });
  assert.deepStrictEqual(diffStat('sama\npersis', 'sama\npersis'), { add: 0, del: 0 });
  assert.deepStrictEqual(diffStat('', 'satu'), { add: 1, del: 0 }); // '' = 0 baris (v0.32.1, tanpa baris hantu)
});

test('bashExit: baca penanda [exit] di akhir output', () => {
  assert.strictEqual(bashExit('out\n[exit] 1'), '1');
  assert.strictEqual(bashExit('[exit] 0'), '0');
  assert.strictEqual(bashExit('out biasa'), null);
  assert.strictEqual(bashExit(''), null);
  assert.strictEqual(bashExit('[exit] 2 di tengah\nlanjut'), null);
});

test('child write_file: file baru -> +N −0; timpa -> diff terhadap isi lama', () => {
  assert.strictEqual(
    toolChild('write_file', { path: 'x.txt', content: 'satu\ndua\ntiga' }, 'OK', false, { oldContent: null }),
    '+3 −0 baris'
  );
  assert.strictEqual(
    toolChild('write_file', { path: 'x.txt', content: 'a\nx\nc' }, 'OK', false, { oldContent: 'a\nb\nc' }),
    '+1 −1 baris'
  );
});

test('child edit_file: diff isi penuh via oldContent; fallback potongan string', () => {
  const old = 'satu\ndua\ntiga';
  assert.strictEqual(
    toolChild('edit_file', { path: 'x', old_string: 'dua', new_string: 'dua ubah\nsisip' }, 'OK', false, { oldContent: old }),
    '+2 −1 baris'
  );
  assert.strictEqual(
    toolChild('edit_file', { path: 'x', old_string: 'lama', new_string: 'baru\nbaru2' }, 'OK', false, {}),
    '+2 −1 baris'
  );
});

test('child bash: sukses -> baris output terakhir; tanpa output -> null', () => {
  assert.strictEqual(toolChild('bash', { command: 'echo hai' }, 'hai', false), 'hai');
  assert.strictEqual(toolChild('bash', { command: 'true' }, '(tidak ada output)', false), null);
  assert.strictEqual(toolChild('bash', { command: 'x' }, 'satu\ndua\n[exit] 0', false), 'dua');
});

test('child bash gagal: exit != 0 -> anak memuat info exit', () => {
  assert.strictEqual(toolChild('bash', { command: 'exit 1' }, '[exit] 1', false), 'kode keluar 1');
  const c = toolChild('bash', { command: 'echo gagal; exit 3' }, 'gagal\n[exit] 3', false);
  assert.match(c, /kode keluar 3/);
  assert.match(c, /gagal/);
});

test('child read_file/grep/glob/list_dir: hitungan dari hasil', () => {
  assert.strictEqual(toolChild('read_file', { path: 'a' }, '1\tx\n2\ty\n3\tz', false), '3 baris');
  assert.strictEqual(toolChild('grep_search', { pattern: 'x' }, '(tidak ditemukan)', false), '0 cocok');
  assert.strictEqual(toolChild('grep_search', { pattern: 'x' }, 'a.js:1: x\nb.js:2: x', false), '2 cocok');
  assert.strictEqual(toolChild('glob', { pattern: '*.js' }, '(tidak ada yang cocok)', false), '0 item');
  assert.strictEqual(toolChild('glob', { pattern: '*.js' }, 'a.js\nb.js', false), '2 item');
  assert.strictEqual(toolChild('list_dir', {}, '(kosong)', false), '0 item');
  assert.strictEqual(toolChild('list_dir', {}, 'a/\nb.txt', false), '2 item');
});

test('child git: status bersih/kotor, diff hitung file', () => {
  assert.strictEqual(toolChild('git_status', {}, '## main', false), 'bersih');
  assert.strictEqual(toolChild('git_status', {}, '## main\n M a.js\n?? b.txt', false), '2 perubahan');
  assert.strictEqual(
    toolChild('git_diff', {}, 'diff --git a/x b/x\nisi\ndiff --git a/y b/y\nisi', false),
    '2 file berubah'
  );
  assert.strictEqual(toolChild('git_diff', {}, '(tidak ada output)', false), null);
});

test('child error: baris pertama pesan error; hasil kosong -> null', () => {
  assert.strictEqual(
    toolChild('read_file', { path: 'x' }, 'Error: ENOENT: tidak ada file\nstack panjang', true),
    'Error: ENOENT: tidak ada file'
  );
  assert.strictEqual(toolChild('edit_file', { path: 'x' }, 'Ditolak oleh user.', true), 'Ditolak oleh user.');
  assert.strictEqual(toolChild('read_file', { path: 'x' }, '', true), null);
});

test('ringkasan panjang dipotong di batas kata, bukan tengah kata', () => {
  const { briefArgs } = require('../lib/agent');
  const child = toolChild('bash', {}, 'halo dunia ini output yang cukup panjang untuk dipotong di tengah kata sekali', false, {});
  assert.ok(child.endsWith('…'), child);
  assert.ok(!/\S…$/.test(child.replace(/ …$/, '…')) || child.endsWith(' …') || /[a-z]…$/.test(child), child);
  assert.ok('halo dunia ini output yang cukup panjang untuk dipotong di tengah kata sekali'.startsWith(child.slice(0, -1).trim()), child);
  const brief = briefArgs('bash', { command: 'echo halo dunia ini perintah yang cukup panjang untuk dipotong rapi' });
  assert.ok(brief.length <= 44 && brief.endsWith('…'), brief);
  assert.ok(!brief.slice(0, -1).endsWith(' '), brief);
  // Token tunggal raksasa tetap dipotong paksa.
  assert.strictEqual(briefArgs('bash', { command: 'x'.repeat(80) }).length, 44);
});
