'use strict';
// Test menu interactive `keya provider` v0.14.0: navigasi panah ke tiap aksi
// dengan stream palsu + HOME temp (config contoh), loop kembali ke menu
// sesudah aksi, Esc quit, Ctrl+C CancelError, dan non-TTY mencetak
// daftar + bantuan subcommand tanpa menggantung.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ui = require('../lib/ui');
const { PromptSession, CancelError } = require('../lib/prompt');
const { providerMenu } = require('../lib/provider-menu');

const DOWN = '\x1b[B', UP = '\x1b[A', ENTER = '\r', ESC = '\x1b', CTRLC = '\x03', CTRLU = '\x15';
const downs = (n) => Array.from({ length: n }, () => DOWN);

function harness(storeOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-menu-'));
  const keyaDir = path.join(dir, '.keya');
  fs.mkdirSync(keyaDir, { recursive: true });
  const configPath = path.join(keyaDir, 'config.json');
  const store = {
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'https://satu.test/v1', apiKey: '', model: 'm1', models: ['alpha-1', 'beta-2'] },
      dua: { baseURL: 'https://dua.test/v1', apiKey: 'k2', model: 'm2', models: ['alpha-9'] },
    },
    theme: 'default',
    ...storeOverrides,
  };
  const save = (s) => fs.writeFileSync(configPath, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  save(store);
  const input = new EventEmitter();
  input.isTTY = true; input.isRaw = false; input.rawCalls = [];
  input.setRawMode = (v) => { input.rawCalls.push(v); input.isRaw = v; };
  input.resume = () => {}; input.pause = () => {};
  const chunks = [];
  const output = { isTTY: true, columns: 80, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return ui.strip(chunks.join('')); } };
  const session = new PromptSession({ input, output });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  const logs = [], shown = [];
  const fetchModels = async () => ['alpha-1', 'beta-2', 'gamma-3'];
  const deps = {
    session, store, save, fetchModels, keyaDir, configPath,
    log: (s) => logs.push(ui.strip(String(s))),
    show: (s) => shown.push(ui.strip(String(s))),
    reloadStore: () => JSON.parse(fs.readFileSync(configPath, 'utf8')),
  };
  return { dir, keyaDir, configPath, store, session, send, output, logs, shown, deps };
}

test('menu e2e: daftar→pakai→model→rename→key→tes→segarkan→cari→backup→validasi→delete→Esc', async () => {
  const h = harness();
  const p = providerMenu(h.deps);
  h.send(
    ENTER, ENTER,                                  // List provider & model, jeda Enter
    ...downs(2), ENTER, DOWN, ENTER,               // Usage provider -> dua
    ...downs(3), ENTER, UP, ENTER, 'beta', ENTER,  // Switch model: provider satu, filter beta
    ...downs(5), ENTER, ENTER, CTRLU, 'dua-baru', ENTER, // Rename active dua -> dua-baru
    ...downs(6), ENTER, ENTER, 'kunci-baru', ENTER,      // Switch API key active
    ...downs(7), ENTER, ENTER, ENTER,              // Tes koneksi active, jeda Enter
    ...downs(8), ENTER, UP, ENTER,                 // Segarkan model provider satu
    ...downs(9), ENTER, 'alpha', ENTER, ENTER,     // Cari model alpha, jeda Enter
    ...downs(10), ENTER,                           // Backup config
    ...downs(12), ENTER, ENTER,                    // Validasi, jeda Enter
    ...downs(4), ENTER, UP, ENTER, DOWN, ENTER,    // Delete satu + konfirmasi Ya
  );
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC); // Esc di menu utama = quit
  await p;
  h.session.close();

  assert.strictEqual(h.store.activeProvider, 'dua-baru', 'rename active ikut pindah');
  assert.deepStrictEqual(Object.keys(h.store.providers), ['dua-baru'], 'satu terdelete');
  assert.strictEqual(h.store.providers['dua-baru'].apiKey, 'kunci-baru');
  assert.ok(!h.output.text().includes('kunci-baru'), 'apiKey baru tidak bocor ke layar');
  // Switch model satu sempat jalan sebelum didelete: terbukti dari log.
  assert.ok(h.logs.some(l => l.includes('Model satu: beta-2')), h.logs.join(' | '));
  assert.ok(h.logs.some(l => l.includes('Provider on: dua')));
  assert.ok(h.logs.some(l => l.includes('Model list satu updated: 3 models')));
  assert.ok(h.shown.some(s => s.includes('✓ dua-baru connected') && s.includes('3 model')), h.shown.join(' | '));
  assert.ok(h.shown.some(s => s.includes('satu:alpha-1') && s.includes('dua-baru:alpha-9')), 'cari model ketemu lintas provider');
  assert.ok(h.shown.some(s => s.includes('✓ active provider "dua-baru" in list')), 'validasi active ok');
  assert.ok(h.shown.some(s => s.includes('⚠ satu: API key empty')), 'validasi peringatan key kosong');
  const backups = fs.readdirSync(path.join(h.keyaDir, 'backups'));
  assert.strictEqual(backups.length, 1);
  assert.strictEqual(fs.statSync(path.join(h.keyaDir, 'backups', backups[0])).mode & 0o777, 0o600, 'backup 0600');
  assert.strictEqual(fs.statSync(path.join(h.keyaDir, 'backups')).mode & 0o777, 0o700, 'dir backups 0700');
  const cfg = JSON.parse(fs.readFileSync(h.configPath, 'utf8'));
  assert.strictEqual(cfg.activeProvider, 'dua-baru', 'config tersimpan');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('menu: tambah provider lewat wizard lalu kembali ke menu', async () => {
  const h = harness();
  const p = providerMenu(h.deps);
  h.send(
    DOWN, ENTER,                       // Add provider
    'tiga', ENTER,                     // nama
    'https://api.example.com/v1', ENTER, // baseURL langsung
    ENTER,                             // apiKey kosong
    DOWN, ENTER,                       // model manual
    'model-tiga', ENTER,
    ENTER,                             // ringkasan Simpan
  );
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC);
  await p;
  h.session.close();
  assert.strictEqual(h.store.providers.tiga.baseURL, 'https://api.example.com/v1');
  assert.strictEqual(h.store.providers.tiga.model, 'model-tiga');
  assert.ok(h.logs.some(l => l.includes('Provider "tiga" saved')));
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('menu: ganti model via segarkan di dalam daftar', async () => {
  const h = harness();
  const p = providerMenu(h.deps);
  h.send(
    ...downs(3), ENTER, ENTER,         // Switch model, provider active satu
    ENTER,                             // item pertama: ↻ Segarkan...
  );
  await new Promise(r => setTimeout(r, 30));
  h.send('gamma', ENTER);              // sesudah segarkan: filter gamma
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC);
  await p;
  h.session.close();
  assert.strictEqual(h.store.providers.satu.model, 'gamma-3');
  assert.deepStrictEqual(h.store.providers.satu.models, ['alpha-1', 'beta-2', 'gamma-3']);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('menu: restore backup mengembalikan config + backup-otomatis tercipta', async () => {
  const h = harness();
  const backupsDir = path.join(h.keyaDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const lama = {
    activeProvider: 'lama',
    providers: { lama: { baseURL: 'https://lama.test/v1', apiKey: 'kl', model: 'model-lama' } },
    theme: 'default',
  };
  fs.writeFileSync(path.join(backupsDir, 'config-20260101-000000.json'), JSON.stringify(lama, null, 2));
  const p = providerMenu(h.deps);
  h.send(...downs(11), ENTER, ENTER, DOWN, ENTER); // Restore -> select -> Ya
  await new Promise(r => setTimeout(r, 30));
  h.send(ENTER, ENTER); // List: harus tampil provider hasil restore
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC);
  await p;
  h.session.close();
  const cfg = JSON.parse(fs.readFileSync(h.configPath, 'utf8'));
  assert.strictEqual(cfg.activeProvider, 'lama', 'config hasil restore');
  const files = fs.readdirSync(backupsDir);
  assert.ok(files.some(f => f.includes('before-restore')), 'backup-otomatis tercipta: ' + files.join(','));
  assert.ok(h.shown.some(s => s.includes('lama — model-lama')), 'daftar sesudah restore pakai store baru');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('menu: validasi menangkap provider active hilang', async () => {
  const h = harness({ activeProvider: 'hantu' });
  const p = providerMenu(h.deps);
  h.send(...downs(12), ENTER, ENTER);
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC);
  await p;
  h.session.close();
  assert.ok(h.shown.some(s => s.includes('✗ active provider "hantu" not in provider list')), h.shown.join(' | '));
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('menu: Esc di sub-steps kembali ke menu, Ctrl+C melempar CancelError', async () => {
  const h = harness();
  const p = providerMenu(h.deps);
  h.send(...downs(2), ENTER); // Usage provider -> daftar select
  await new Promise(r => setTimeout(r, 30));
  h.send(ESC); // cancel select -> kembali ke menu
  await new Promise(r => setTimeout(r, 60));
  h.send(CTRLC);
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === true);
  h.session.close();
  assert.strictEqual(h.store.activeProvider, 'satu', 'tidak ada perubahan');
  assert.ok(h.logs.some(l => l.includes('back to menu')));
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('non-TTY: keya provider mencetak daftar + bantuan, exit 0', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-menu-pipe-'));
  const keyaDir = path.join(home, '.keya');
  fs.mkdirSync(keyaDir, { recursive: true });
  fs.writeFileSync(path.join(keyaDir, 'config.json'), JSON.stringify({
    activeProvider: 'pipaprovider',
    providers: { pipaprovider: { baseURL: 'https://contoh.test/v1', apiKey: 'k', model: 'model-pipa' } },
    theme: 'default',
  }));
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js'), 'provider'], {
    input: '', env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 15000,
  });
  assert.ok(out.includes('pipaprovider'), out);
  assert.ok(out.includes('Subcommand:'), out);
  fs.rmSync(home, { recursive: true, force: true });
});
