'use strict';
// v0.58.0 — delete session tersimpan: d<nomor> di picker /resume dan
// /sessions delete <nomor|id|semua>, konfirmasi satu steps menyebut
// judul+tanggal, session active denied, daftar refresh di tempat.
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

test('delete session: d<nomor> di picker + konfirmasi + refresh daftar', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['session lama satu', 'session lama dua', 'session lama tiga']);
  const { listSessions } = require('../lib/cli-session');
  const { sessionPickerText, resolvePicker } = require('../lib/cli-model');
  const items = listSessions({ limit: 60, dir });
  assert.strictEqual(items.length, 3);
  const text = sessionPickerText(items, 0);
  assert.match(text, /d<nomor> delete session · q cancel/, 'hint delete tampil');
  for (const line of text.split('\n')) {
    if (line.includes('delete session')) assert.ok(line.length <= 50, 'hint muat lebar HP: ' + line);
  }
  const ctx = ctxFor(dir);
  ctx.picker = { type: 'session', items, page: 0, pageSize: 8, query: '' };
  // Nomor 2 = file tengah (daftar terbaru dulu: tiga, dua, satu).
  const ask = await resolvePicker(ctx, 'd2');
  assert.match(ask, /Delete session "session lama dua" \(2026-12-21 10-00-00\)\?/);
  assert.ok(fs.existsSync(files[1]), 'belum terdelete sebelum konfirmasi');
  // Cancel: aman, kembali ke daftar utuh.
  const cancel = await resolvePicker(ctx, 'n');
  assert.match(cancel, /dibatalkan/);
  assert.match(cancel, /session lama dua/, 'daftar refresh utuh sesudah cancel');
  assert.ok(fs.existsSync(files[1]));
  assert.strictEqual(ctx.picker.type, 'session');
  // Delete beneran: file + sidecar hilang, daftar tanpa session itu.
  await resolvePicker(ctx, 'd 2');
  const done = await resolvePicker(ctx, 'y');
  assert.match(done, /session didelete: "session lama dua"/);
  assert.ok(!fs.existsSync(files[1]), 'file session terdelete dari disk');
  assert.ok(!fs.existsSync(files[1] + '.meta'), 'sidecar meta ikut terdelete');
  assert.ok(!fs.existsSync(files[1] + '.cost'), 'sidecar cost ikut terdelete');
  assert.ok(!done.includes('session lama dua ·') && !/2\. .*session lama dua/.test(done),
    'daftar refresh tanpa session terdelete:\n' + done);
  assert.match(done, /session lama tiga/);
  assert.strictEqual(ctx.picker.type, 'session', 'tetap di picker');
  assert.strictEqual(ctx.picker.items.length, 2);
});

test('delete session: session active denied di picker dan slash', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['session active ini', 'session lain']);
  const { listSessions } = require('../lib/cli-session');
  const { resolvePicker } = require('../lib/cli-model');
  const { processSlash } = require('../lib/cli-slash');
  const items = listSessions({ limit: 60, dir });
  const activeIdx = items.findIndex(x => x.path === files[0]);
  const ctx = ctxFor(dir, files[0]);
  ctx.picker = { type: 'session', items, page: 0, pageSize: 8, query: '' };
  const out = await resolvePicker(ctx, 'd' + (activeIdx + 1));
  assert.match(out, /sedang active — tidak bisa didelete dari dalam dirinya/);
  assert.ok(fs.existsSync(files[0]));
  assert.strictEqual(ctx.picker.type, 'session', 'tetap di picker, bukan konfirmasi');
  const slash = await processSlash('/sessions delete ' + (activeIdx + 1), ctx);
  assert.match(slash.output, /sedang active — tidak bisa didelete/);
  assert.ok(fs.existsSync(files[0]));
});

test('delete session: slash nomor, id, dan semua (konfirmasi pipa)', async () => {
  const dir = tmp('keya-del58-');
  const files = seedSessions(dir, ['alpha', 'beta', 'gamma']);
  const { resolvePicker } = require('../lib/cli-model');
  const { processSlash } = require('../lib/cli-slash');
  const ctx = ctxFor(dir, files[2]); // gamma active
  // Nomor: daftar terbaru dulu = gamma(1), beta(2), alpha(3).
  const ask = await processSlash('/sessions delete 2', ctx);
  assert.match(ask.output, /Delete session "beta"/);
  const cancel = await resolvePicker(ctx, 'n');
  assert.match(cancel, /dibatalkan/);
  assert.ok(fs.existsSync(files[1]), 'cancel = tidak terdelete');
  // Id (nama file tanpa .json).
  const askId = await processSlash('/sessions delete 2026-12-20T10-00-00-000Z', ctx);
  assert.match(askId.output, /Delete session "alpha"/);
  const doneId = await resolvePicker(ctx, 'y');
  assert.match(doneId, /session didelete: "alpha"/);
  assert.ok(!fs.existsSync(files[0]));
  // Semua: beta terdelete, gamma active selamat.
  const askAll = await processSlash('/sessions delete semua', ctx);
  assert.match(askAll.output, /Delete 1 session tersimpan \(session yang sedang active tidak ikut didelete\)\?/);
  const doneAll = await resolvePicker(ctx, 'y');
  assert.match(doneAll, /1 session didelete — session yang sedang active tidak didelete/);
  assert.ok(!fs.existsSync(files[1]));
  assert.ok(fs.existsSync(files[2]), 'session active selamat');
  // Tanpa argumen / nomor ngawur: msgs pakai, tidak mengdelete apa pun.
  assert.match((await processSlash('/sessions delete', ctx)).output, /Usage: \/sessions delete/);
  assert.match((await processSlash('/sessions delete 99', ctx)).output, /di luar daftar/);
  assert.ok(fs.existsSync(files[2]));
});

test('delete session: path di luar folder session denied', () => {
  const dir = tmp('keya-del58-');
  const luar = path.join(tmp('keya-del58-luar-'), 'bukan-session.json');
  fs.writeFileSync(luar, '{}');
  const { deleteSession } = require('../lib/cli-session');
  const r = deleteSession(luar, null, dir);
  assert.match(r.error, /bukan file session tersimpan/);
  assert.ok(fs.existsSync(luar), 'file luar tidak disentuh');
});
