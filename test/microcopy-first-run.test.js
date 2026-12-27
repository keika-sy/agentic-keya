'use strict';
// Regresi microcopy + pengalaman pertama v0.31.1 (temuan swarm audit
// 2, 3, 14–21, 41–48): teks kunci dikunci sebagai snapshot string supaya
// janji izin/provider tidak diam-diam berubah lagi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const copy = require('../lib/copy');
const ui = require('../lib/ui');
const config = require('../lib/config');
const { Tui } = require('../lib/tui');
const { InputTransformer } = require('../lib/multiline');

test('2: auto eksplisit cakupan+durasi; sekali-jalan tanpa [a]', () => {
  assert.strictEqual(copy.autoScopeText('tulis'),
    '— [a] auto sesi ini: kategori tulis saja (menulis/mengedit file) tanpa tanya lagi sampai keya keluar; kategori lain tetap ditanya');
  assert.strictEqual(copy.autoScopeText('bash'),
    '— [a] auto sesi ini: kategori bash (shell penuh (tool bash, /bg, dan cek /goal) — bisa membaca file rahasia, menulis di luar project, dan mengubah hook/config) tanpa tanya lagi sampai keya keluar; kategori lain tetap ditanya, tapi shell penuh bisa menembusnya');
  assert.strictEqual(copy.onceOnlyText(),
    '— izin sekali ini saja; tidak ada auto untuk konfirmasi ini');
  assert.strictEqual(copy.permissionPromptText({ width: 80, allowAuto: false }),
    'Izinkan? [y] ya sekali ini · [n] tidak › ');
  assert.strictEqual(copy.permissionPromptText({ width: 80, allowAuto: true }),
    'Izinkan? [y] ya sekali ini · [n] tidak · [a] auto sesi ini › ');
  assert.strictEqual(copy.permissionResultText('a', { autoCategory: 'tulis' }),
    '✓ auto sesi ini aktif: kategori tulis saja; kategori lain tetap ditanya');
  assert.strictEqual(copy.permissionResultText('y', {}), '✓ diizinkan sekali ini');
  assert.strictEqual(copy.permissionResultText('n', { aborted: true }),
    '✗ ditolak (Ctrl+C/Esc) — tidak dijalankan');
});

test('14: parser jawaban izin menerima yes/ok, menolak typo/Enter/a sekali-jalan', () => {
  for (const v of ['y', 'ya', 'yes', 'ok', 'oke', ' Y ']) {
    assert.strictEqual(copy.parsePermissionAnswer(v, { allowAuto: false }), 'y', v);
  }
  for (const v of ['n', 'no', 'tidak', 'batal', 'nggak']) {
    assert.strictEqual(copy.parsePermissionAnswer(v, { allowAuto: true }), 'n', v);
  }
  assert.strictEqual(copy.parsePermissionAnswer('a', { allowAuto: true }), 'a');
  assert.strictEqual(copy.parsePermissionAnswer('auto', { allowAuto: true }), 'a');
  // a pada prompt sekali-jalan BUKAN ya dan tidak menyalakan apa pun.
  assert.strictEqual(copy.parsePermissionAnswer('a', { allowAuto: false }), null);
  assert.strictEqual(copy.parsePermissionAnswer('', { allowAuto: true }), null);
  assert.strictEqual(copy.parsePermissionAnswer('yess', { allowAuto: true }), null);
  assert.strictEqual(copy.permissionRetryText({ allowAuto: false, attemptsLeft: 2 }),
    'Jawaban tidak dikenal — ketik y (ya) atau n (tidak), lalu Enter. Esc/Ctrl+C = tolak. Sisa percobaan: 2.');
  assert.strictEqual(copy.PERMISSION_MAX_ATTEMPTS, 3);
});

test('14: Esc tunggal di mode izin = jawaban n, Alt+Enter tetap submit', async () => {
  const flushed = [];
  const t = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  t.multiline = false;
  assert.strictEqual(t.feed('y\x1b\r'), 'y\r'); // Alt+Enter menjawab y
  t.feed('\x1b');
  await new Promise(r => setTimeout(r, 60));
  assert.deepStrictEqual(flushed, ['\x15n\r']);
});

test('3: placeholder provider tidak tampil sebagai provider aktif', () => {
  const store = { activeProvider: 'default', providers: { default: { ...config.DEFAULTS } } };
  assert.strictEqual(config.isPlaceholderProvider('default', store.providers.default), true);
  assert.deepStrictEqual(config.configuredProviderNames(store), []);
  assert.strictEqual(config.hasConfiguredProvider(store), false);
  const pub = config.publicConfig({ ...store, provider: 'default', providerConfigured: false, theme: 'default' });
  assert.strictEqual(pub.activeProvider, null);
  assert.deepStrictEqual(pub.providers, {});
  const banner = ui.strip(ui.banner({
    version: '0.31.1', provider: 'default', model: 'nama-model', mode: 'ask',
    cwd: '/tmp/x', width: 72, providerConfigured: false,
  }));
  assert.ok(banner.includes('belum ada provider'), banner);
  assert.ok(banner.includes('keya provider add'), banner);
  assert.ok(!banner.includes('nama-model'), banner);
  assert.ok(!banner.includes('api.example.com'), banner);
  // Field yang diubah pengguna = provider sungguhan.
  assert.strictEqual(config.isPlaceholderProvider('default',
    { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'nama-model' }), false);
});

test('18: provider pertama lewat pipa langsung aktif, placeholder dibuang', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-micro-'));
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const env = { ...process.env, HOME: home };
  let out = execFileSync(process.execPath, [bin, 'provider', 'list'], { env, encoding: 'utf8' });
  assert.ok(out.includes('Belum ada provider'), out);
  assert.ok(!out.includes('nama-model'), out);
  out = execFileSync(process.execPath, [bin, 'provider', 'add',
    '--name', 'satu', '--base-url', 'https://api.example.net/v1', '--model', 'model-satu'],
  { env, encoding: 'utf8' });
  assert.ok(out.includes('tersimpan dan langsung aktif (provider pertama)'), out);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.activeProvider, 'satu');
  assert.deepStrictEqual(Object.keys(cfg.providers), ['satu']);
  out = execFileSync(process.execPath, [bin, 'provider', 'add',
    '--name', 'dua', '--base-url', 'https://api.example.org/v1', '--model', 'model-dua'],
  { env, encoding: 'utf8' });
  assert.ok(out.includes('tersimpan, belum aktif'), out);
  assert.ok(out.includes('keya provider use dua'), out);
  // 16: hapus non-TTY tanpa --force ditolak dengan detail.
  const r = spawnSync(process.execPath, [bin, 'provider', 'remove', 'dua'],
    { env, encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.ok((r.stdout + r.stderr).includes('tidak bisa dibatalkan'), r.stdout + r.stderr);
  assert.ok((r.stdout + r.stderr).includes('--force'), r.stdout + r.stderr);
  fs.rmSync(home, { recursive: true, force: true });
});

test('19: error provider dipetakan + langkah berikut + detail ringkas', () => {
  assert.match(copy.providerErrorText(401, 'bad key', { model: 'm' }),
    /menolak kunci API \(HTTP 401\).*Periksa kunci API.*Detail provider: bad key/);
  assert.match(copy.providerErrorText(403, ''), /melarang akses \(HTTP 403\)/);
  assert.match(copy.providerErrorText(404, ''), /tidak menemukan alamat\/model.*HTTP 404.*\/models/);
  assert.match(copy.providerErrorText(429, ''), /membatasi laju.*HTTP 429.*Tunggu/);
  assert.match(copy.providerErrorText(503, ''), /bermasalah \(HTTP 503\).*Coba lagi/);
  assert.match(copy.providerNetworkText('https://api.example.net/v1', 'ECONNREFUSED'),
    /Tidak bisa menghubungi provider.*periksa koneksi internet dan alamat API/);
});

test('15+44: dashboard diff tersembunyi + status gagal tidak berlabel selesai', async () => {
  const tui = new Tui({
    version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(),
    getMode: () => 'ask', onLine: async () => {},
  });
  tui.draw = () => {};
  tui.toolStart('write_file', { path: 'a.txt', content: 'x' }, {});
  const diff = Array.from({ length: 15 }, (_, i) => `+ baris ${i}`).join('\n');
  const p = tui.waitPermission(`write_file: a.txt\n${diff}\n${copy.onceOnlyText()}`,
    null, { autoCategory: null });
  const lines = ui.strip(tui.execLines(90).join('\n'));
  assert.ok(lines.includes('5 baris diff tersembunyi'), lines);
  assert.ok(lines.includes('/expand'), lines);
  assert.ok(lines.includes('Tolak bila kamu perlu meninjau'), lines);
  assert.ok(lines.includes('[y] ya sekali ini'), lines);
  assert.ok(!lines.includes('[a] auto'), lines);
  assert.ok(lines.includes('menunggu izin'), lines);
  // Typo ditanya ulang, lalu yes diterima sebagai y.
  tui.input = 'yess'; tui.submit();
  assert.ok(ui.strip(tui.execLines(90).join('\n')).includes('Jawaban tidak dikenal'));
  tui.input = 'yes'; tui.submit();
  assert.strictEqual(await p, 'y');
  tui.toolResult('write_file', 'gagal total', true, { path: 'a.txt' }, {});
  const after = ui.strip(tui.execLines(90).join('\n'));
  assert.ok(after.includes('✗ gagal'), after);
  assert.ok(!after.includes('✗ selesai'), after);
  assert.ok(after.includes('Tulis file'), after);
});

test('20+47: HELP berkelompok muat HP; slash tak dikenal memberi saran', () => {
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const help = execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  for (const cat of ['Pakai:', 'Contoh:', 'Provider dan model:', 'Skill:', 'Mode dan opsi sesi:', 'Config dan env:']) {
    assert.ok(help.includes(cat), cat);
  }
  assert.ok(help.includes('belum ada provider terkonfigurasi') || help.includes('Belum ada provider'), help);
  assert.strictEqual(copy.unknownSlashText('providr', ['provider', 'model']),
    'Slash tidak dikenal: /providr — mungkin maksudmu /provider?');
  assert.strictEqual(copy.unknownSlashText('zzzzzz', ['provider']),
    'Slash tidak dikenal: /zzzzzz — daftar perintah: /help');
});

test('21+48: gloss mode/trust tidak bertabrakan', () => {
  assert.strictEqual(copy.modeLabel('ask'), 'mode ask (tanya dulu sebelum aksi yang mengubah sesuatu)');
  assert.strictEqual(copy.modeLabel('plan'), 'mode plan (project tidak diubah; web + baca file rahasia minta izin, todo ditolak)');
  assert.strictEqual(copy.modeLabel('yolo'), 'mode yolo (tanpa izin, shell penuh)');
  assert.match(copy.trustStatusText(false), /mode bawaan.*hash \(sidik isi/);
  assert.match(copy.trustStatusText(true), /mode ketat/);
  assert.ok(!copy.trustStatusText(false).includes('Trust ON'));
});

test('41-46: istilah, angka Indonesia, footer, picker, nama tool', () => {
  assert.strictEqual(copy.fmtInt(1234567), '1.234.567');
  assert.strictEqual(copy.fmtDurationMs(1900), '1,9 dtk');
  assert.strictEqual(copy.fmtBytes(12500), '12,2 KB');
  assert.strictEqual(copy.fmtTokens(4179), '4.179 tokens');
  assert.strictEqual(copy.ACTIVE_MARK, '• aktif');
  assert.ok(copy.PICKER_HINT.includes('PgUp/PgDn') && copy.PICKER_HINT.includes('Ctrl+C'));
  assert.ok(copy.FILTER_PICKER_HINT.includes('Ctrl+U'));
  assert.strictEqual(copy.toolHumanName('write_file'), 'Tulis file');
  assert.strictEqual(copy.toolHumanName('bash'), 'Jalankan perintah');
  assert.strictEqual(copy.toolHumanName('mcp__srv__tool'), 'Tool MCP srv/tool');
  const line = ui.fitStatusLine(
    { provider: 'prov', model: 'model-x', mode: 'ask', messages: 2, total: 4179 }, 40);
  assert.ok(line.includes('model-x') && line.includes('prov'), line);
  assert.ok(!line.includes('total'), line);
});
