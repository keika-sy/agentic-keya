'use strict';
// v0.58.0 — hapus sesi tersimpan: d<nomor> di picker /resume dan
// /sessions hapus <nomor|id|semua>, konfirmasi satu langkah menyebut
// judul+tanggal, sesi aktif ditolak, daftar refresh di tempat.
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
    fs.writeFileSync(full + '.cost', JSON.stringify({ total: 1 }));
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

test('hapus sesi: d<nomor> di picker + konfirmasi + refresh daftar', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['sesi lama satu', 'sesi lama dua', 'sesi lama tiga']);
  const { listSessions } = require('../lib/cli-session');
  const { sessionPickerText, resolvePicker } = require('../lib/cli-model');
  const items = listSessions({ limit: 60, dir });
  assert.strictEqual(items.length, 3);
  const text = sessionPickerText(items, 0);
  assert.match(text, /d<nomor> hapus sesi · q batal/, 'hint hapus tampil');
  for (const line of text.split('\n')) {
    if (line.includes('hapus sesi')) assert.ok(line.length <= 50, 'hint muat lebar HP: ' + line);
  }
  const ctx = ctxFor(dir);
  ctx.picker = { type: 'session', items, page: 0, pageSize: 8, query: '' };
  // Nomor 2 = file tengah (daftar terbaru dulu: tiga, dua, satu).
  const ask = await resolvePicker(ctx, 'd2');
  assert.match(ask, /Hapus sesi "sesi lama dua" \(2026-12-21 10-00-00\)\?/);
  assert.ok(fs.existsSync(files[1]), 'belum terhapus sebelum konfirmasi');
  // Batal: aman, kembali ke daftar utuh.
  const cancel = await resolvePicker(ctx, 'n');
  assert.match(cancel, /dibatalkan/);
  assert.match(cancel, /sesi lama dua/, 'daftar refresh utuh sesudah batal');
  assert.ok(fs.existsSync(files[1]));
  assert.strictEqual(ctx.picker.type, 'session');
  // Hapus beneran: file + sidecar hilang, daftar tanpa sesi itu.
  await resolvePicker(ctx, 'd 2');
  const done = await resolvePicker(ctx, 'y');
  assert.match(done, /sesi dihapus: "sesi lama dua"/);
  assert.ok(!fs.existsSync(files[1]), 'file sesi terhapus dari disk');
  assert.ok(!fs.existsSync(files[1] + '.meta'), 'sidecar meta ikut terhapus');
  assert.ok(!fs.existsSync(files[1] + '.cost'), 'sidecar cost ikut terhapus');
  assert.ok(!done.includes('sesi lama dua ·') && !/2\. .*sesi lama dua/.test(done),
    'daftar refresh tanpa sesi terhapus:\n' + done);
  assert.match(done, /sesi lama tiga/);
  assert.strictEqual(ctx.picker.type, 'session', 'tetap di picker');
  assert.strictEqual(ctx.picker.items.length, 2);
});

test('hapus sesi: sesi aktif ditolak di picker dan slash', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['sesi aktif ini', 'sesi lain']);
  const { listSessions } = require('../lib/cli-session');
  const { resolvePicker } = require('../lib/cli-model');
  const { processSlash } = require('../lib/cli-slash');
  const items = listSessions({ limit: 60, dir });
  const activeIdx = items.findIndex(x => x.path === files[0]);
  const ctx = ctxFor(dir, files[0]);
  ctx.picker = { type: 'session', items, page: 0, pageSize: 8, query: '' };
  const out = await resolvePicker(ctx, 'd' + (activeIdx + 1));
  assert.match(out, /sedang aktif — tidak bisa dihapus dari dalam dirinya/);
  assert.ok(fs.existsSync(files[0]));
  assert.strictEqual(ctx.picker.type, 'session', 'tetap di picker, bukan konfirmasi');
  const slash = await processSlash('/sessions hapus ' + (activeIdx + 1), ctx);
  assert.match(slash.output, /sedang aktif — tidak bisa dihapus/);
  assert.ok(fs.existsSync(files[0]));
});

test('hapus sesi: slash nomor, id, dan semua (konfirmasi pipa)', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['alpha', 'beta', 'gamma']);
  const { resolvePicker } = require('../lib/cli-model');
  const { processSlash } = require('../lib/cli-slash');
  const ctx = ctxFor(dir, files[2]); // gamma aktif
  // Nomor: daftar terbaru dulu = gamma(1), beta(2), alpha(3).
  const ask = await processSlash('/sessions hapus 2', ctx);
  assert.match(ask.output, /Hapus sesi "beta"/);
  const cancel = await resolvePicker(ctx, 'n');
  assert.match(cancel, /dibatalkan/);
  assert.ok(fs.existsSync(files[1]), 'batal = tidak terhapus');
  // Id (nama file tanpa .json).
  const askId = await processSlash('/sessions hapus 2026-12-20T10-00-00-000Z', ctx);
  assert.match(askId.output, /Hapus sesi "alpha"/);
  const doneId = await resolvePicker(ctx, 'y');
  assert.match(doneId, /sesi dihapus: "alpha"/);
  assert.ok(!fs.existsSync(files[0]));
  // Semua: beta terhapus, gamma aktif selamat.
  const askAll = await processSlash('/sessions hapus semua', ctx);
  assert.match(askAll.output, /Hapus 1 sesi tersimpan \(sesi yang sedang aktif tidak ikut dihapus\)\?/);
  const doneAll = await resolvePicker(ctx, 'y');
  assert.match(doneAll, /1 sesi dihapus — sesi yang sedang aktif tidak dihapus/);
  assert.ok(!fs.existsSync(files[1]));
  assert.ok(fs.existsSync(files[2]), 'sesi aktif selamat');
  // Tanpa argumen / nomor ngawur: pesan pakai, tidak menghapus apa pun.
  assert.match((await processSlash('/sessions hapus', ctx)).output, /Pakai: \/sessions hapus/);
  assert.match((await processSlash('/sessions hapus 99', ctx)).output, /di luar daftar/);
  assert.ok(fs.existsSync(files[2]));
});

test('hapus sesi: path di luar folder sesi ditolak', () => {
  const dir = tmp('keya-del58-');
  const luar = path.join(tmp('keya-del58-luar-'), 'bukan-sesi.json');
  fs.writeFileSync(luar, '{}');
  const { deleteSession } = require('../lib/cli-session');
  const r = deleteSession(luar, null, dir);
  assert.match(r.error, /bukan file sesi tersimpan/);
  assert.ok(fs.existsSync(luar), 'file luar tidak disentuh');
});
