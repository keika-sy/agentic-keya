'use strict';
// v0.43.0 replay /resume rapi: run tool-call berurutan diringkas satu
// kotak tree berkelompok, tanpa JSON argumen mentah; pesan teks
// tetap kotak masing-masing; detail utuh di /expand langkah.
const test = require('node:test');
const assert = require('node:assert');

function fixture() {
  const msgs = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'audit file ini' },
  ];
  for (let i = 1; i <= 12; i++) {
    msgs.push({
      role: 'assistant', content: null,
      tool_calls: [{
        id: 'c' + i, type: 'function',
        function: {
          name: 'bash',
          arguments: JSON.stringify({
            command: `bash -c 'echo === cek ${i} ===; grep -nE "pola${i}" berkas.py'`,
          }),
        },
      }],
    });
    msgs.push({ role: 'tool', tool_call_id: 'c' + i, content: `hasil mentah ${i} {"rahasia":true}` });
  }
  msgs.push({ role: 'assistant', content: 'Audit selesai.' });
  return msgs;
}

test('replay resume: 12 tool-call jadi satu ringkasan, nol JSON mentah', async () => {
  const { groupHistoryBoxes, replayToolLines } = require('../lib/history-replay');
  const ui = require('../lib/ui');
  const { boxes, hiddenCount, detailLines, resultsById } = groupHistoryBoxes(fixture(), 12);
  assert.strictEqual(hiddenCount, 0);
  assert.deepStrictEqual(boxes.map(b => b.kind), ['user', 'tools', 'assistant']);
  assert.strictEqual(boxes[1].calls.length, 12);
  const lines = replayToolLines(boxes[1].calls, resultsById, 44);
  const text = ui.strip(lines.join('\n'));
  assert.match(text, /12 perintah bash/);
  assert.match(text, /\/expand langkah untuk detail/);
  assert.ok(!text.includes('{"command"'), text);
  assert.ok(!text.includes('hasil mentah'), text);
  assert.ok(!text.includes('total 0,0 dtk'), 'durasi lama tidak dikarang: ' + text);
  // Detail utuh: 12 langkah, label jujur (bash -c ditandai, echo tidak dibuang), tanpa JSON.
  assert.strictEqual(detailLines.length, 12);
  for (let i = 1; i <= 12; i++) {
    assert.ok(detailLines[i - 1].includes(`grep -nE "pola${i}" berkas.py`), detailLines[i - 1]);
    assert.ok(!detailLines[i - 1].includes('{"command"'), detailLines[i - 1]);
    assert.ok(detailLines[i - 1].includes('echo ==='), detailLines[i - 1]);
  }
  // /expand langkah membuka detail yang sama (ctx.lastTree dari replay).
  const { processSlash } = require('../lib/cli-slash');
  const out = await processSlash('/expand langkah', {
    cfg: {}, gate: { mode: 'ask' }, cwd: process.cwd(),
    lastTree: detailLines, lastDiffs: [], dashboard: false,
  });
  assert.ok(out && out.output.includes('pola12'), JSON.stringify(out));
  assert.ok(!out.output.includes('{"command"'), out.output);
});

test('replay resume: teks tetap kotak sendiri, run kecil label bermakna', () => {
  const { groupHistoryBoxes, replayToolLines } = require('../lib/history-replay');
  const ui = require('../lib/ui');
  const msgs = [
    { role: 'user', content: 'cek dulu' },
    { role: 'assistant', content: 'Siap, kubaca filenya.', tool_calls: [{
      id: 'a1', function: { name: 'read_file', arguments: '{"path":"src/app.js"}' },
    }] },
    { role: 'tool', tool_call_id: 'a1', content: 'isi file mentah' },
    { role: 'assistant', content: null, tool_calls: [{
      id: 'a2', function: { name: 'bash', arguments: '{"command":"npm test"}' },
    }] },
    { role: 'tool', tool_call_id: 'a2', content: '✗ gagal' },
    { role: 'assistant', content: 'Tesnya gagal, kuperiksa.' },
  ];
  const { boxes, detailLines, resultsById } = groupHistoryBoxes(msgs, 12);
  assert.deepStrictEqual(boxes.map(b => b.kind), ['user', 'assistant', 'tools', 'assistant']);
  assert.strictEqual(boxes[1].content, 'Siap, kubaca filenya.');
  const text = ui.strip([
    ...replayToolLines(boxes[1].calls, resultsById, 60),
    ...replayToolLines(boxes[2].calls, resultsById, 60),
  ].join('\n'));
  assert.match(text, /Baca file src\/app\.js/);
  assert.match(text, /Jalankan perintah npm test/);
  assert.match(text, /✗/); // hasil tool gagal ditandai, isinya tidak mentah
  assert.ok(!text.includes('{"path"') && !text.includes('isi file mentah'), text);
  assert.strictEqual(detailLines.length, 2);
});
