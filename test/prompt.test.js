'use strict';
// Test prompt interaktif v0.13.0: selectList/filterSelect/textInput dengan
// stream palsu (panah, j/k, jendela scroll, filter, mask, Esc/Ctrl+C +
// terminal dipulihkan), wizard provider end-to-end mock, dan wizard teks
// lama via pipa (non-TTY tidak berubah).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ui = require('../lib/ui');
const { PromptSession, CancelError, interactiveEnabled } = require('../lib/prompt');
const { providerAddInteractive } = require('../lib/provider-wizard');

function fakeIO(columns = 80) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.isRaw = false;
  input.rawCalls = [];
  input.setRawMode = (v) => { input.rawCalls.push(v); input.isRaw = v; };
  input.resume = () => {};
  input.pause = () => {};
  const chunks = [];
  const output = {
    isTTY: true, columns, rows: 24, chunks,
    write(s) { chunks.push(String(s)); },
    text() { return ui.strip(chunks.join('')); },
  };
  const session = new PromptSession({ input, output });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  return { input, output, session, send };
}
const DOWN = '\x1b[B', UP = '\x1b[A', ENTER = '\r', ESC = '\x1b', CTRLC = '\x03';

test('selectList: panah bawah/atas + Enter memilih; j/k juga jalan', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'Preset', items: ['a', 'b', 'c'] });
  send(DOWN, DOWN, UP, ENTER);
  assert.strictEqual(await p, 'b');
  const p2 = session.selectList({ title: 'Preset', items: ['a', 'b', 'c'] });
  send('j', 'j', 'k', ENTER);
  assert.strictEqual(await p2, 'b');
  session.close();
});

test('selectList: wrap dari bawah ke atas; initial dihormati', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'X', items: ['a', 'b', 'c'], initial: 2 });
  send(DOWN, ENTER); // dari c wrap ke a
  assert.strictEqual(await p, 'a');
  session.close();
});

test('selectList: daftar 71 item = jendela scroll + indikator posisi', async () => {
  const { session, send, output } = fakeIO();
  const items = Array.from({ length: 71 }, (_, i) => 'model-' + i);
  const p = session.selectList({ title: 'Model', items });
  for (let i = 0; i < 20; i++) send(DOWN);
  await new Promise(r => setTimeout(r, 20)); // antrean tombol diproses async
  const txt = output.text();
  assert.ok(txt.includes('21/71'), 'indikator posisi tampil');
  assert.ok(txt.includes('model-20'), 'item ter-highlight dalam jendela');
  send(ENTER);
  assert.strictEqual(await p, 'model-20');
  session.close();
});

test('selectList: Esc membatalkan + raw mode dipulihkan + kursor tampil', async () => {
  const { session, send, input, output } = fakeIO();
  const p = session.selectList({ title: 'Preset', items: ['a', 'b'] });
  send(ESC);
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === false);
  session.close();
  assert.deepStrictEqual(input.rawCalls, [true, false]);
  assert.ok(output.chunks.join('').includes('\x1b[?25h'), 'kursor ditampilkan lagi');
});

test('selectList: Ctrl+C membatalkan dengan ctrlC=true', async () => {
  const { session, send, input } = fakeIO();
  const p = session.selectList({ title: 'Preset', items: ['a', 'b'] });
  send(CTRLC);
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === true);
  session.close();
  assert.deepStrictEqual(input.rawCalls, [true, false]);
});

test('filterSelect: ketik menyaring live, panah + Enter memilih hasil', async () => {
  const { session, send } = fakeIO();
  const p = session.filterSelect({ title: 'Pilih model', items: ['gpt-5', 'deepseek-v4', 'deepseek-r1', 'glm-5'] });
  send('d', 'e', 'e', 'p', DOWN, ENTER);
  assert.strictEqual(await p, 'deepseek-r1');
  session.close();
});

test('filterSelect: hasil kosong + Enter = teks filter jadi nilai manual', async () => {
  const { session, send } = fakeIO();
  const p = session.filterSelect({ title: 'Pilih model', items: ['gpt-5', 'glm-5'] });
  send('n', 'o', 'u', 's', 'e', 'C', 'M', ENTER);
  assert.strictEqual(await p, 'nouseCM');
  session.close();
});

test('filterSelect: backspace melonggarkan filter lagi', async () => {
  const { session, send } = fakeIO();
  const p = session.filterSelect({ title: 'Pilih model', items: ['gpt-5', 'glm-5'] });
  send('g', 'p', 'x', '\x7f', ENTER); // "gpx" kosong -> backspace -> "gp" cocok gpt-5
  assert.strictEqual(await p, 'gpt-5');
  session.close();
});

test('textInput: ketik + backspace + panah kiri sisip di tengah', async () => {
  const { session, send } = fakeIO();
  const p = session.textInput({ label: 'Nama' });
  send('n', 'o', 'u', 'x', '\x7f', 's', 'e', ENTER);
  assert.strictEqual(await p, 'nouse');
  const p2 = session.textInput({ label: 'Nama', initial: 'nuse' });
  send('\x1b[D', '\x1b[D', '\x1b[D', 'o', ENTER); // sisip 'o' sesudah n
  assert.strictEqual(await p2, 'nouse');
  session.close();
});

test('textInput mask: karakter asli tidak pernah tampil, ringkasan ***', async () => {
  const { session, send, output } = fakeIO();
  const p = session.textInput({ label: 'apiKey', mask: true });
  send('s', 'k', '-', 'r', 'a', 'h', 'a', 's', 'i', 'a', ENTER);
  assert.strictEqual(await p, 'sk-rahasia');
  const txt = output.text();
  assert.ok(!txt.includes('rahasia'), 'apiKey tidak bocor ke layar');
  assert.ok(txt.includes('•••'), 'mask tampil');
  assert.ok(txt.includes('*** (ter-set)'), 'ringkasan ter-mask');
  session.close();
});

test('textInput validate: kosong ditolak dengan pesan, lalu diterima', async () => {
  const { session, send, output } = fakeIO();
  const p = session.textInput({ label: 'Nama', validate: v => (v.trim() ? null : 'nama tidak boleh kosong') });
  send(ENTER, 'x', ENTER);
  assert.strictEqual(await p, 'x');
  assert.ok(output.text().includes('nama tidak boleh kosong'));
  session.close();
});

test('interactiveEnabled: hanya TTY dua sisi + TERM bukan dumb', () => {
  const tty = { isTTY: true, setRawMode() {} };
  assert.strictEqual(interactiveEnabled(tty, { isTTY: true }, {}), true);
  assert.strictEqual(interactiveEnabled(tty, { isTTY: true }, { NO_COLOR: '1' }), true);
  assert.strictEqual(interactiveEnabled(tty, { isTTY: true }, { TERM: 'dumb' }), false);
  assert.strictEqual(interactiveEnabled({ isTTY: false }, { isTTY: true }, {}), false);
  assert.strictEqual(interactiveEnabled(tty, { isTTY: false }, {}), false);
});

// Wizard end-to-end dengan tombol terskrip dalam SATU kiriman (antrean
// tombol sesi harus menyalurkan sisa ketikan ke langkah berikutnya).
test('wizard interaktif e2e: nama→preset panah→baseURL→key→fetch→filter→simpan', async () => {
  const { session, send, output } = fakeIO();
  const store = { activeProvider: null, providers: {}, theme: 'default' };
  const fetchModels = async ({ baseURL, apiKey }) => {
    assert.strictEqual(baseURL, 'http://127.0.0.1:20128/v1');
    assert.strictEqual(apiKey, 'kunci-123');
    return ['cpa/kilo-auto/free', 'oc/deepseek-v4.1-flash-free', 'mvy/glm-5.3-flash'];
  };
  const p = providerAddInteractive(store, {}, { session, fetchModels, log: () => {} });
  send(
    'nouse', ENTER,          // nama
    DOWN, ENTER,             // preset: 9Router lokal
    ENTER,                   // baseURL pakai preset
    'kunci-123', ENTER,      // apiKey mask
    ENTER,                   // Model: ambil daftar dari provider
  );
  // fetch async: tunggu filterSelect aktif sebelum kirim filter
  await new Promise(r => setTimeout(r, 20));
  send('deepseek', ENTER,    // filter -> oc/deepseek-v4.1-flash-free
    ENTER);                  // Ringkasan: Simpan
  const hasil = await p;
  session.close();
  assert.deepStrictEqual(hasil, {
    name: 'nouse',
    baseURL: 'http://127.0.0.1:20128/v1',
    apiKey: 'kunci-123',
    model: 'oc/deepseek-v4.1-flash-free',
    fetchedModels: ['cpa/kilo-auto/free', 'oc/deepseek-v4.1-flash-free', 'mvy/glm-5.3-flash'],
  });
  assert.ok(!output.text().includes('kunci-123'), 'apiKey tidak tampil di layar wizard');
});

test('wizard interaktif: nama sudah ada -> pilih tidak = batal, tidak ada nilai', async () => {
  const { session, send } = fakeIO();
  const store = { activeProvider: 'nouse', providers: { nouse: { baseURL: 'x', apiKey: '', model: 'm' } }, theme: 'default' };
  const p = providerAddInteractive(store, {}, { session, fetchModels: async () => [], log: () => {} });
  send('nouse', ENTER, ENTER); // nama sama -> "Tidak, batalkan" (default)
  assert.deepStrictEqual(await p, { cancelled: true });
  session.close();
});

test('wizard interaktif: fetch gagal -> manual; Ubah model mengulang langkah model', async () => {
  const { session, send } = fakeIO();
  const store = { activeProvider: null, providers: {}, theme: 'default' };
  const fetchModels = async () => { throw new Error('HTTP 401'); };
  const logs = [];
  const p = providerAddInteractive(store, {}, { session, fetchModels, log: (s) => logs.push(ui.strip(s)) });
  send('bansos', ENTER, DOWN, DOWN, DOWN, DOWN, DOWN, ENTER, // preset Manual
    'https://bansos.gratis/v1', ENTER, ENTER, // baseURL manual, apiKey kosong
    ENTER); // ambil daftar -> gagal
  await new Promise(r => setTimeout(r, 20));
  send('model-salah', ENTER,   // manual (sesudah fetch gagal)
    DOWN, ENTER,               // Ringkasan: Ubah model
    DOWN, ENTER,               // Model: ketik manual
    'deepseek-v4.1-flash-1017', ENTER,
    ENTER);                    // Simpan
  const hasil = await p;
  session.close();
  assert.strictEqual(hasil.model, 'deepseek-v4.1-flash-1017');
  assert.strictEqual(hasil.baseURL, 'https://bansos.gratis/v1');
  assert.strictEqual(hasil.fetchedModels, null);
  assert.ok(logs.some(l => l.includes('Gagal ambil model: HTTP 401')));
});

test('wizard interaktif: Ctrl+C di tengah melempar CancelError, store utuh', async () => {
  const { session, send } = fakeIO();
  const store = { activeProvider: null, providers: {}, theme: 'default' };
  const p = providerAddInteractive(store, {}, { session, fetchModels: async () => [], log: () => {} });
  send('nouse', ENTER, CTRLC); // batal di langkah preset
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === true);
  session.close();
  assert.deepStrictEqual(store.providers, {});
});

// Non-TTY: wizard teks lama persis (pipa stdin), config tersimpan 0600.
test('pipa: wizard teks lama tetap jalan (provider add via stdin)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-wiz-'));
  const input = ['pipaprovider', '6', 'https://contoh.test/v1', 'kunci-pipa', 'n', 'model-pipa', ''].join('\n');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js'), 'provider', 'add'], {
    input, env: { ...process.env, HOME: home }, encoding: 'utf8',
  });
  assert.ok(out.includes('Nama provider:'), out);
  assert.ok(out.includes('Pilih preset (1-6):'), out);
  assert.ok(out.includes('Provider "pipaprovider" tersimpan'), out);
  const cfgPath = path.join(home, '.keya', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.strictEqual(cfg.providers.pipaprovider.model, 'model-pipa');
  assert.strictEqual(cfg.providers.pipaprovider.apiKey, 'kunci-pipa');
  assert.strictEqual(fs.statSync(cfgPath).mode & 0o777, 0o600);
  fs.rmSync(home, { recursive: true, force: true });
});
