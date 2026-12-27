'use strict';
// Live Trace v0.56.0: label kata kerja, deteksi cd, tail output
// bash mengalir, /live + config/env, pipa/off bersih.
const test = require('node:test');
const assert = require('node:assert');
const live = require('../lib/live-trace');
const ui = require('../lib/ui');
const { LinearRenderer } = require('../lib/agent');
const { runBash } = require('../lib/tools');

const fakeOut = (columns = 40, isTTY = true) => {
  const chunks = [];
  return { isTTY, columns, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return ui.strip(chunks.join('')); } };
};

test('liveLabel: kata kerja + target per aksi', () => {
  assert.strictEqual(live.liveLabel('read_file', { path: 'lib/agent.js' }), 'membaca lib/agent.js');
  assert.strictEqual(live.liveLabel('edit_file', { path: 'lib/agent.js' }), 'mengedit lib/agent.js');
  assert.strictEqual(live.liveLabel('write_file', { path: 'baru.js' }), 'menulis baru.js');
  assert.strictEqual(live.liveLabel('grep_search', { pattern: 'toolStart' }), 'mencari teks toolStart');
  assert.strictEqual(live.liveLabel('web_fetch', { url: 'https://example.com/x' }), 'membuka https://example.com/x');
  assert.strictEqual(live.liveLabel('bash', { command: 'npm test' }), 'menjalankan npm test');
  assert.strictEqual(live.liveLabel('spawn_agent', { name: 'audit' }, { phase: 'lane 2' }), 'lane 2 mulai: audit');
});

test('detectCd: cd saja, cd && perintah, bukan cd', () => {
  assert.deepStrictEqual(live.detectCd('cd lib', '/proj'), { target: 'lib', display: 'lib', only: true });
  const c = live.detectCd('cd lib && npm test', '/proj');
  assert.strictEqual(c.only, false);
  assert.strictEqual(c.display, 'lib');
  assert.strictEqual(live.detectCd('npm test', '/proj'), null);
  assert.strictEqual(live.detectCd('echo cd lib', '/proj'), null);
  assert.strictEqual(live.liveLabel('bash', { command: 'cd lib' }, { cwd: '/proj' }), 'pindah folder lib');
});

test('createTail: baris lengkap, parsial ditahan, cap + hidden', () => {
  const tail = live.createTail(3);
  assert.deepStrictEqual(tail.push('satu\ndu'), ['satu']);
  assert.deepStrictEqual(tail.push('a\ntiga\nempat\nlima\n'), ['dua', 'tiga']);
  assert.deepStrictEqual(tail.flush(), []);
  assert.deepStrictEqual(tail.stats(), { shown: 3, hidden: 2, total: 5 });
});

test('liveEnabled: TTY + config + env', () => {
  assert.strictEqual(live.liveEnabled({}, {}, true), true);
  assert.strictEqual(live.liveEnabled({}, {}, false), false);
  assert.strictEqual(live.liveEnabled({ liveTrace: false }, {}, true), false);
  assert.strictEqual(live.liveEnabled({ liveTrace: false }, { KEYA_LIVE: '1' }, true), true);
  assert.strictEqual(live.liveEnabled({}, { KEYA_LIVE: '0' }, true), false);
});

test('renderer live: mulai -> output mengalir -> selesai, lebar 40', () => {
  const out = fakeOut(40, true);
  const r = new LinearRenderer(out, null, { box: false, live: true, cwd: '/proj', env: {} });
  r.toolStart('bash', { command: 'cd lib && npm test' });
  r.toolOutput('baris satu yang cukup panjang untuk dipotong di lebar HP\n');
  r.toolOutput('baris dua\n');
  r.toolResult('bash', 'baris satu\nbaris dua', false, { command: 'cd lib && npm test' });
  const text = out.text();
  assert.match(text, /menjalankan cd lib/);
  assert.match(text, /│ baris satu/);
  assert.match(text, /│ baris dua/);
  assert.match(text, /✓/);
  assert.match(text, /pindah folder lib/);
  for (const line of text.split('\n')) {
    assert.ok(ui.visLen(line) <= 40, `baris overflow ${ui.visLen(line)}: ${line}`);
  }
});

test('renderer live mati + pipa: label lama, output tidak mengalir', () => {
  const out = fakeOut(40, true);
  const r = new LinearRenderer(out, null, { box: false, live: false, env: {} });
  r.toolStart('read_file', { path: 'lib/agent.js' });
  r.toolOutput('tidak boleh tampil\n');
  r.toolResult('read_file', 'isi', false, { path: 'lib/agent.js' });
  assert.match(out.text(), /Baca file/);
  assert.doesNotMatch(out.text(), /tidak boleh tampil/);

  const pipe = fakeOut(40, false);
  const rp = new LinearRenderer(pipe, null, { box: false, live: true, env: {} });
  assert.strictEqual(rp.live, false);
  rp.toolStart('bash', { command: 'echo halo' });
  rp.toolOutput('halo\n');
  rp.toolResult('bash', 'halo', false, { command: 'echo halo' });
  assert.doesNotMatch(pipe.text(), /│ halo/);
});

test('runBash onData: chunk mengalir sebelum selesai', async () => {
  const seen = [];
  const result = await runBash(process.cwd(), 'echo satu; echo dua', 10, null, (chunk) => seen.push(chunk));
  assert.match(result, /satu/);
  assert.ok(seen.join('').includes('satu'), 'chunk diterima lewat onData');
});
