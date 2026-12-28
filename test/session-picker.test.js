'use strict';
// v0.59.0 — /sessions dan /resume tanpa argumen di TTY langsung
// opening picker session interactive (panah + filter, Enter buka,
// Ctrl+D delete, Esc cancel); pipa tetap daftar teks bernomor.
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

test('picker session: /sessions TTY opening picker, Enter memuat session', async () => {
  const dir = tmp('keya-pick59-');
  seedSessions(dir, ['session satu', 'session dua']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir);
  const seen = [];
  const pick = async (opts) => {
    seen.push(opts);
    // Select session terlama (items terbaru dulu: dua, satu).
    return { value: opts.items[1].value, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].title, 'Select session');
  assert.strictEqual(seen[0].deleteAction, true, 'picker membawa aksi delete');
  assert.strictEqual(seen[0].allowManual, false);
  assert.strictEqual(seen[0].items.length, 2);
  assert.match(out.output, /session loaded/);
  assert.ok(ctx.messages.some(m => m.content === 'session satu'), 'isi session terselect termuat');
});

test('picker session: Ctrl+D delete dengan konfirmasi, daftar refresh', async () => {
  const dir = tmp('keya-pick59-');
  const files = seedSessions(dir, ['session satu', 'session dua', 'session tiga']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir);
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      // Aksi delete pada session tengah (dua), bentuk hasil dashboard.
      return { value: opts.items[1].value, action: 'delete' };
    }
    if (step === 2) {
      assert.match(opts.title, /Delete session "session dua"/);
      return { value: 'y', summarized: true };
    }
    // Putaran berikut: picker refresh tanpa session dua, lalu cancel.
    assert.strictEqual(opts.items.length, 2, 'daftar refresh sesudah delete');
    assert.match(opts.notice, /session deleted: "session dua"/);
    return { cancelled: true, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.match(out.output, /cancelled/);
  assert.ok(!fs.existsSync(files[1]), 'file session terdelete');
  assert.ok(fs.existsSync(files[0]) && fs.existsSync(files[2]));
});

test('picker session: session active tidak bisa didelete, Esc cancel bersih', async () => {
  const dir = tmp('keya-pick59-');
  const files = seedSessions(dir, ['session satu', 'session dua']);
  const { chooseSessionInteractive } = require('../lib/cli-model');
  const ctx = ctxFor(dir, files[1]); // session dua = active (terbaru)
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      assert.strictEqual(opts.items[0].active, true, 'session active ditandai');
      // Bentuk hasil REPL: value membungkus done picker.
      return { value: { value: opts.items[0].value, action: 'delete' }, summarized: true };
    }
    assert.match(opts.notice, /currently on/);
    return { cancelled: true, summarized: true };
  };
  const out = await chooseSessionInteractive(ctx, pick);
  assert.match(out.output, /cancelled/);
  assert.ok(fs.existsSync(files[1]), 'session active tidak terdelete');
});

test('picker session: filter state Ctrl+D/Delete = aksi delete, hint muat HP', () => {
  const { createFilterState, filterKey, filterLines } = require('../lib/prompt');
  const items = [
    { label: 'session satu', value: { path: '/a.json' } },
    { label: 'session dua', value: { path: '/b.json' } },
  ];
  const st = createFilterState({ title: 'Select session', items, allowManual: false, deleteAction: true });
  filterKey(st, { type: 'down' });
  filterKey(st, { type: 'ctrl-d' });
  assert.strictEqual(st.done.action, 'delete');
  assert.strictEqual(st.done.value.path, '/b.json');
  const st2 = createFilterState({ title: 'Select session', items, allowManual: false, deleteAction: true });
  filterKey(st2, { type: 'delete' });
  assert.strictEqual(st2.done.action, 'delete');
  // Tanpa deleteAction, Ctrl+D tidak melakukan apa-apa (picker model aman).
  const st3 = createFilterState({ title: 'Select model', items });
  filterKey(st3, { type: 'ctrl-d' });
  assert.strictEqual(st3.done, null);
  const lines = filterLines(createFilterState({ title: 'Select session', items, allowManual: false, deleteAction: true }), 40);
  const hint = lines[lines.length - 1].replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(hint, /Ctrl\+D delete/);
  assert.ok(hint.length <= 40, 'hint muat 40 kolom: ' + hint);
});

test('picker session: pipa /sessions tetap daftar teks bernomor', async () => {
  const dir = tmp('keya-pick59-');
  seedSessions(dir, ['session satu', 'session dua']);
  const { processSlash } = require('../lib/cli-slash');
  const ctx = ctxFor(dir);
  const r = await processSlash('/sessions', ctx);
  assert.match(r.output, /Select session — type number to open/);
  assert.match(r.output, /session dua/);
  assert.strictEqual(ctx.picker.type, 'session', 'picker nomor pipa tetap active');
  const r2 = await processSlash('/sessions cari satu', ctx);
  assert.match(r2.output, /session satu/);
  assert.ok(!/session dua/.test(r2.output), 'cari tetap menyaring');
});
