'use strict';
// Test fitur v0.9.0: helper murni (parse models, compact, grouping diff,
// resolusi notify). HOME temp diset SEBELUM require modul yang reading
// os.homedir() saat load (undo.js) — file test ini proses sendiri.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;

const test = require('node:test');
const assert = require('node:assert');
const { parseModelsResponse, splitForCompact, buildCompacted, historyStats } = require('../lib/agent');
const { groupEntries } = require('../lib/undo');
const { notifyEnabled } = require('../lib/notify');

test('fetch models: parse respons OpenAI-compatible {data:[{id}]}', () => {
  assert.deepStrictEqual(parseModelsResponse({ data: [{ id: 'a/1' }, { id: 'b/2' }] }), ['a/1', 'b/2']);
  assert.deepStrictEqual(parseModelsResponse({ data: ['x', { id: 'y' }, {}, { id: '' }, null] }), ['x', 'y']);
  assert.deepStrictEqual(parseModelsResponse({}), []);
  assert.deepStrictEqual(parseModelsResponse(null), []);
});

function convo(turns) {
  const msgs = [{ role: 'system', content: 'sys' }];
  for (let i = 1; i <= turns; i++) {
    msgs.push({ role: 'user', content: 'tanya ' + i });
    msgs.push({ role: 'assistant', content: 'jawab ' + i });
  }
  return msgs;
}

test('compact: session <= 2 giliran -> null (tidak diringkas)', () => {
  assert.strictEqual(splitForCompact(convo(1)), null);
  assert.strictEqual(splitForCompact(convo(2)), null);
});

test('compact: split menjaga 2 giliran terakhir utuh, head sisanya', () => {
  const split = splitForCompact(convo(5));
  assert.strictEqual(split.system.length, 1);
  assert.strictEqual(split.tail.length, 4); // 2 giliran x (user+assistant)
  assert.strictEqual(split.tail[0].content, 'tanya 4');
  assert.strictEqual(split.head.length, 6); // 3 giliran pertama
  assert.strictEqual(split.head[split.head.length - 1].content, 'jawab 3');
});

test('compact: buildCompacted = system + ringkasan gabung tail, tanpa ack karangan (46)', () => {
  const out = buildCompacted(convo(4), 'RINGKASAN_X');
  assert.strictEqual(out[0].role, 'system');
  assert.strictEqual(out[1].role, 'user');
  assert.match(out[1].content, /RINGKASAN_X/);
  assert.match(out[1].content, /tanya 3/);
  assert.ok(!out.some(m => /Siap, saya lanjutkan/.test(String(m.content || ''))), 'tidak ada ack persona palsu');
  assert.strictEqual(out.length, 1 + 4);
});

test('compact: potongan tidak mengyatimkan msgs tool (batas di msgs user)', () => {
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
    { role: 'tool', tool_call_id: 'c1', content: 'hasil' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
  ];
  const split = splitForCompact(msgs);
  assert.strictEqual(split.tail[0].content, 'u2');
  assert.strictEqual(split.head[split.head.length - 1].content, 'a1');
});

test('compact: historyStats hitung msgs non-system + estimasi token', () => {
  const s = historyStats(convo(2));
  assert.strictEqual(s.count, 4);
  assert.ok(s.tokens > 0);
});

test('diff: groupEntries kelompokkan per path, first/last benar', () => {
  const entries = [
    { path: 'a.js', backup: 'b1', hash: 'h1' },
    { path: 'b.js', backup: null, hash: 'h2' },
    { path: 'a.js', backup: 'b2', hash: 'h3' },
  ];
  const g = groupEntries(entries);
  assert.strictEqual(g.length, 2);
  assert.strictEqual(g[0].path, 'a.js');
  assert.strictEqual(g[0].edits, 2);
  assert.strictEqual(g[0].first.backup, 'b1');
  assert.strictEqual(g[0].last.hash, 'h3');
  assert.strictEqual(g[1].path, 'b.js');
  assert.strictEqual(g[1].first.backup, null);
  assert.deepStrictEqual(groupEntries([]), []);
});

test('notify: resolusi env > config > deteksi', () => {
  const noTermux = { PATH: '/nonexistent-dir-keya' };
  assert.strictEqual(notifyEnabled(undefined, { ...noTermux, KEYA_NOTIFY: '1' }), true);
  assert.strictEqual(notifyEnabled(true, { ...noTermux, KEYA_NOTIFY: '0' }), false);
  assert.strictEqual(notifyEnabled(true, noTermux), true);
  assert.strictEqual(notifyEnabled(false, noTermux), false);
  assert.strictEqual(notifyEnabled(undefined, noTermux), false); // tanpa termux-notification -> OFF diam-diam
});
