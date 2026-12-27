'use strict';
// v0.59.0 — /sessions dan /resume tanpa argumen di TTY langsung
// membuka picker sesi interaktif (panah + filter, Enter buka,
// Ctrl+D hapus, Esc batal); pipa tetap daftar teks bernomor.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function seedSessions(dir, titles) {
  fs.mkdirSync(dir, { recursive: true });
  return titles.map((title, i) => {
    const file = `2026-12-2${i}T10-00-00-000Z.json`;
    const full = path.join(dir, file);
    fs.writeFileSync(full, JSON.stringify({
      messages: [
        { role: 'system', content: 'x' },
        { role: 'user', content: title },
        { role: 'assistant', content: 'siap' },
      ],
    }));
    fs.writeFileSync(full + '.meta', JSON.stringify({ count: 2, snippet: title, branch: null }));
    return full;
  });
}

function ctxFor(dir, activeFile) {
  return {
    cfg: {}, gate: { mode: 'ask', interactive: false }, cwd: dir,
    sessionsDir: dir, sessionFile: activeFile || null, picker: null,
    messages: [{ role: 'system', content: 'x' }],
    getMessages() { return this.messages; },
    setMessages(m) { this.messages = m; },
    isTTY: false,
  };
}

test('picker sesi: /sessions TTY membuka picker, Enter memuat sesi', async () => {
  const dir = tmp('keya-pick59-');
  seedSessions(dir, ['sesi satu', 'sesi dua']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir);
  const seen = [];
  const pick = async (opts) => {
    seen.push(opts);
    // Pilih sesi terlama (items terbaru dulu: dua, satu).
    return { value: opts.items[1].value, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].title, 'Pilih sesi');
  assert.strictEqual(seen[0].deleteAction, true, 'picker membawa aksi hapus');
  assert.strictEqual(seen[0].allowManual, false);
  assert.strictEqual(seen[0].items.length, 2);
  assert.match(out.output, /sesi dimuat/);
  assert.ok(ctx.messages.some(m => m.content === 'sesi satu'), 'isi sesi terpilih termuat');
});

test('picker sesi: Ctrl+D hapus dengan konfirmasi, daftar refresh', async () => {
  const dir = tmp('keya-pick59-');
  const files = seedSessions(dir, ['sesi satu', 'sesi dua', 'sesi tiga']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir);
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      // Aksi hapus pada sesi tengah (dua), bentuk hasil dashboard.
      return { value: opts.items[1].value, action: 'delete' };
    }
    if (step === 2) {
      assert.match(opts.title, /Hapus sesi "sesi dua"/);
      return { value: 'y', summarized: true };
    }
    // Putaran berikut: picker refresh tanpa sesi dua, lalu batal.
    assert.strictEqual(opts.items.length, 2, 'daftar refresh sesudah hapus');
    assert.match(opts.notice, /sesi dihapus: "sesi dua"/);
    return { cancelled: true, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.match(out.output, /dibatalkan/);
  assert.ok(!fs.existsSync(files[1]), 'file sesi terhapus');
  assert.ok(fs.existsSync(files[0]) && fs.existsSync(files[2]));
});

test('picker sesi: sesi aktif tidak bisa dihapus, Esc batal bersih', async () => {
  const dir = tmp('keya-pick59-');
  const files = seedSessions(dir, ['sesi satu', 'sesi dua']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir, files[1]); // sesi dua = aktif (terbaru)
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      assert.strictEqual(opts.items[0].active, true, 'sesi aktif ditandai');
      // Bentuk hasil REPL: value membungkus done picker.
      return { value: { value: opts.items[0].value, action: 'delete' }, summarized: true };
    }
    assert.match(opts.notice, /sedang aktif/);
    return { cancelled: true, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.match(out.output, /dibatalkan/);
  assert.ok(fs.existsSync(files[1]), 'sesi aktif tidak terhapus');
});

test('picker sesi: filter state Ctrl+D/Delete = aksi hapus, hint muat HP', () => {
  const { createFilterState, filterKey, filterLines } = require('../lib/prompt');
  const items = [
    { label: 'sesi satu', value: { path: '/a.json' } },
    { label: 'sesi dua', value: { path: '/b.json' } },
  ];
  const st = createFilterState({ title: 'Pilih sesi', items, allowManual: false, deleteAction: true });
  filterKey(st, { type: 'down' });
  filterKey(st, { type: 'ctrl-d' });
  assert.strictEqual(st.done.action, 'delete');
  assert.strictEqual(st.done.value.path, '/b.json');
  const st2 = createFilterState({ title: 'Pilih sesi', items, allowManual: false, deleteAction: true });
  filterKey(st2, { type: 'delete' });
  assert.strictEqual(st2.done.action, 'delete');
  // Tanpa deleteAction, Ctrl+D tidak melakukan apa-apa (picker model aman).
  const st3 = createFilterState({ title: 'Pilih model', items });
  filterKey(st3, { type: 'ctrl-d' });
  assert.strictEqual(st3.done, null);
  const lines = filterLines(createFilterState({ title: 'Pilih sesi', items, allowManual: false, deleteAction: true }), 40);
  const hint = lines[lines.length - 1].replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(hint, /Ctrl\+D hapus/);
  assert.ok(hint.length <= 40, 'hint muat 40 kolom: ' + hint);
});

test('picker sesi: pipa /sessions tetap daftar teks bernomor', async () => {
  const dir = tmp('keya-pick59-');
  seedSessions(dir, ['sesi satu', 'sesi dua']);
  const { processSlash } = require('../lib/cli-slash');
  const ctx = ctxFor(dir);
  const r = await processSlash('/sessions', ctx);
  assert.match(r.output, /Pilih sesi — ketik nomor/);
  assert.match(r.output, /sesi dua/);
  assert.strictEqual(ctx.picker.type, 'session', 'picker nomor pipa tetap aktif');
  const r2 = await processSlash('/sessions cari satu', ctx);
  assert.match(r2.output, /sesi satu/);
  assert.ok(!/sesi dua/.test(r2.output), 'cari tetap menyaring');
});
