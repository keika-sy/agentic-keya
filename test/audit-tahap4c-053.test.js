'use strict';
// Regresi audit tahap 4c v0.53.0 (temuan SEDANG 30-36,
// konsistensi/tampilan): --force terdokumentasi + pesan nama kosong
// tunggal, error mentah Inggris diterjemahkan, satu kebijakan
// format angka, README npm sinkron + catatan npm tertinggal,
// guard nama model pribadi, pipa/NO_COLOR bersih + banner pipa
// polos + markdown pipa pilihan desain, tampilan HP 40-50 kolom.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'keya.js');
const copy = require('../lib/copy');
const ui = require('../lib/ui');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function runPipe(home, args, envExtra = {}) {
  return spawnSync('node', [BIN, ...args], {
    env: { ...process.env, HOME: home, ...envExtra },
    input: '', encoding: 'utf8', timeout: 20000,
  });
}
function homeWithProvider() {
  const home = tmp('keya-4c-home-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    providers: {
      satu: { baseURL: 'https://api.example.com/v1', apiKey: 'x', model: 'model-satu' },
      dua: { baseURL: 'https://api.example.com/v1', apiKey: 'y', model: 'model-dua' },
    },
    activeProvider: 'satu',
  }));
  return home;
}

test('30: --force pipa terdokumentasi di help + docs cakupan benar', () => {
  const help = require('../lib/cli-help').helpText(80);
  assert.match(help, /keya provider remove \[nama\] \[--force\]/);
  assert.match(help.replace(/\s+/g, ' '), /pipa: nama \+ --force wajib untuk provider mana pun/);
  assert.match(help, /keya skill add <folder\|url-git> \[--force\]/);
  assert.match(help, /keya skill remove <nama> \[--force\]/);
  const docs = fs.readFileSync(path.join(ROOT, 'docs', 'mulai-cepat.md'), 'utf8');
  assert.match(docs, /provider remove \[nama\] \[--force\][^\n]*bukan hanya yang aktif/);
  assert.ok(!docs.includes('`--force` untuk yang aktif'), 'cakupan lama yang salah hilang');
});

test('30: provider use/remove tanpa nama di pipa = satu pesan jujur', () => {
  const kosong = tmp('keya-4c-kosong-');
  for (const sub of ['use', 'remove']) {
    const r = runPipe(kosong, ['provider', sub]);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /Belum ada provider/);
    assert.ok(!r.stderr.includes('tidak ditemukan:'), 'tidak bertumpuk: ' + r.stderr);
    assert.strictEqual(r.stderr.trim().split('\n').length, 1);
  }
  const home = homeWithProvider();
  const use = runPipe(home, ['provider', 'use']);
  assert.match(use.stderr, /Pakai: keya provider use <nama> — di pipa\/non-interaktif nama wajib disebut/);
  assert.match(use.stderr, /Pilihan: satu, dua/);
  const rem = runPipe(home, ['provider', 'remove']);
  assert.match(rem.stderr, /Pakai: keya provider remove <nama> \[--force\]/);
  const ngawur = runPipe(home, ['provider', 'use', 'ngawur']);
  assert.match(ngawur.stderr, /Provider tidak ditemukan: ngawur — pilihan: satu, dua/);
});

test('31: error JSON.parse + kode jaringan diterjemahkan manusiawi', () => {
  let jsonErr;
  try { JSON.parse('{rusak'); } catch (e) { jsonErr = e; }
  const jt = copy.humanError(jsonErr);
  assert.match(jt, /isi JSON rusak\/tidak valid/);
  assert.ok(!/Unexpected|not valid JSON/.test(jt), jt);
  assert.match(copy.humanError('ECONNREFUSED'), /koneksi ditolak server \(kode ECONNREFUSED\)/);
  assert.match(copy.humanError('bad port'), /port pada alamat tidak valid/);
  assert.match(copy.humanError(Object.assign(new Error('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }),
  })), /koneksi ditolak server/);
  const net = copy.providerNetworkText('https://api.example.com/v1', 'ECONNREFUSED');
  assert.match(net, /koneksi ditolak server \(kode ECONNREFUSED\)/);
  assert.ok(!net.includes('(ECONNREFUSED) —'), 'kode mentah tidak di tengah kalimat: ' + net);
  // Config rusak lewat CLI: tanpa kalimat parser Inggris.
  const home = tmp('keya-4c-rusak-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), '{rusak');
  const r = runPipe(home, ['provider', 'list']);
  assert.match(r.stderr + r.stdout, /isi JSON rusak\/tidak valid/);
  assert.ok(!/Unexpected token/.test(r.stderr + r.stdout));
});

test('32: satu kebijakan format tokens/ukuran/durasi/confidence', () => {
  assert.strictEqual(copy.fmtTokens(12345), '12.345 tokens');
  assert.strictEqual(copy.fmtBytes(256 * 1024), '256,0 KB');
  assert.strictEqual(copy.fmtMB(5), '5,0 MB');
  assert.strictEqual(copy.fmtDurationMs(65000), '1 mnt 5 dtk');
  assert.strictEqual(copy.fmtConfidence(0.3), '0,3');
  const { fmtDuration, fmtJobLimit } = require('../lib/jobs');
  assert.strictEqual(fmtDuration({ startedAt: 0, endedAt: 65000 }), '1 mnt 5 dtk');
  assert.strictEqual(fmtJobLimit(3600000), '60 menit');
  const mem = require('../lib/memory-lite');
  assert.match(mem.formatInstincts([{ date: '2026-01-01', confidence: 0.3, trigger: 't', action: 'a' }]),
    /confidence awal 0,3[\s\S]*confidence 0,3/);
  const compact = require('../lib/agent-compact');
  assert.ok(compact, 'modul compact ada');
  // Tidak ada ukuran tanpa spasi / durasi 1m05s di string lib.
  for (const f of fs.readdirSync(path.join(ROOT, 'lib'))) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8');
    for (const line of src.split('\n')) {
      if (/^\s*\/\//.test(line)) continue;
      assert.ok(!/[0-9}](KB|MB)\b/.test(line) || /fmtKB|fmtMB|fmtBytes/.test(line),
        `${f}: ukuran dua kubu: ${line.trim()}`);
    }
  }
});

test('33: README npm sinkron fitur + README jujur npm tertinggal, tanpa publish', () => {
  const npm = fs.readFileSync(path.join(ROOT, 'README.npm.md'), 'utf8');
  for (const s of ['/swarm', '/advisor', 'tempelan', 'tanpa persona bawaan', 'tampil live']) {
    assert.ok(npm.includes(s), 'README.npm memuat ' + s);
  }
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /paket npm masih tertinggal di 0\.30\.0/);
  assert.match(readme, /git clone\) sampai\s+publish npm berikutnya/);
});

test('34: komentar tui generik + guard pola id model pribadi', () => {
  const tui = fs.readFileSync(path.join(ROOT, 'lib', 'tui.js'), 'utf8');
  assert.match(tui, /awalan\/nama-model-…akhiran/);
  const cons = fs.readFileSync(path.join(ROOT, 'test', 'consistency.test.js'), 'utf8');
  assert.match(cons, /prefix\/nama-vX\.Y…free/);
  // Pola generiknya benar-benar menangkap bentuk id berprefix.
  const re = /\b[a-z]{2,}\/[a-z][a-z0-9]*-v\d+(?:\.\d+)+[a-z0-9-]*free\b/i;
  assert.ok(re.test(['xx/contoh', 'v1.2-abc', 'free'].join('-'))); // dirakit: contoh literal tidak ditulis ke repo
  assert.ok(!re.test('provider/model-x'));
});

test('35: pipa/NO_COLOR tanpa ANSI, banner pipa polos, markdown pipa dicatat', () => {
  // Sanitasi membuang SGR tak tepercaya saat warna mati (proses tes
  // ini non-TTY = pipa).
  assert.strictEqual(ui.wrapBlock('\x1b[31mmerah\x1b[0m biasa', 40), 'merah biasa');
  const banner = ui.banner({
    version: '0.53.0', provider: 'prov', model: 'model-x', mode: 'ask', cwd: '~/proj',
  });
  assert.ok(!banner.includes('╭'), 'banner pipa tanpa kotak lebar:\n' + banner);
  assert.ok(!banner.includes('\x1b['), 'banner pipa tanpa ANSI');
  for (const l of banner.split('\n')) assert.ok(ui.visLen(l) <= 80, l);
  assert.match(banner, /model-x · prov/);
  const home = homeWithProvider();
  const help = runPipe(home, ['--help'], { NO_COLOR: '', TERM: 'dumb' });
  assert.ok(!help.stdout.includes('\x1b['), 'help NO_COLOR/dumb tanpa ANSI');
  const fitur = fs.readFileSync(path.join(ROOT, 'docs', 'fitur.md'), 'utf8');
  assert.match(fitur, /output pipa selalu\s+markdown mentah persis keluaran model supaya aman untuk skrip\/file/);
});

test('36: commands/agents/trust deskripsi+path dipotong', () => {
  const panjang = 'kata '.repeat(80);
  const cmds = require('../lib/commands').formatCommands({
    commands: [{ name: 'x', source: 'global', description: panjang, model: 'm'.repeat(90) }],
  });
  assert.ok(cmds.includes('…') && !cmds.includes(panjang.trim()), cmds);
  const agents = require('../lib/agents').formatAgents({
    agents: [{ name: 'y', source: 'global', description: panjang, tools: Array(40).fill('tool_panjang') }],
  });
  assert.ok(agents.includes('…') && agents.split('\n').every(l => l.length <= 160), agents);
});

test('36: /help ringkas per kategori, detail seksi + semua utuh', () => {
  const h = require('../lib/cli-help');
  const index = h.slashHelpText(36);
  assert.ok(index.split('\n').length <= 45,
    'indeks 40 kolom ringkas: ' + index.split('\n').length + ' baris');
  assert.match(index, /\/help provider/);
  assert.match(index, /\/models/);
  const seksi = h.slashHelpText(36, 'provider');
  assert.match(seksi, /Provider dan model:/);
  assert.match(seksi, /Pilih model dari semua provider/);
  const semua = h.slashHelpText(36, 'semua');
  assert.ok(semua.split('\n').length > 250, 'daftar penuh tidak hilang');
  assert.match(h.slashHelpText(36, '/model'), /Pilih model/);
  assert.match(h.slashHelpText(36, 'ngawur'), /Kategori bantuan tidak dikenal/);
});

test('36: picker sesi berpaging n/p, nomor global', async () => {
  const { sessionPickerText, resolvePicker } = require('../lib/cli-model');
  const items = Array.from({ length: 20 }, (_, i) => ({
    date: '2026-01-01 00:00:00', count: i, snippet: 'sesi ' + (i + 1), path: '/x/' + i,
  }));
  const page1 = sessionPickerText(items, 0);
  assert.match(page1, /Halaman 1\/3 · n halaman berikut · p halaman sebelum/);
  assert.ok(!page1.includes('sesi 9'), 'halaman 1 hanya 8 sesi');
  const ctx = {
    picker: { type: 'session', items, page: 0, pageSize: 8, query: '' },
    getMessages: () => [{ role: 'system', content: 's' }],
  };
  const page2 = await resolvePicker(ctx, 'n');
  assert.match(page2, /Halaman 2\/3/);
  assert.match(page2, /9\. .*sesi 9/);
  const back = await resolvePicker(ctx, 'p');
  assert.match(back, /Halaman 1\/3/);
});

test('36: banner tidak membuang provider, penanda aktif sejajar', () => {
  const banner = stripAnsi(ui.banner({
    version: '0.53.0', provider: 'providerpanjang',
    model: 'model-yang-panjang-sekali', mode: 'ask', cwd: '~/proj', width: 40,
  }));
  assert.match(banner, /provider…/, 'provider tetap tampil terpotong:\n' + banner);
  assert.strictEqual(copy.activeMarkColumn(true).length, copy.activeMarkColumn(false).length);
  const { modelPickerText } = require('../lib/cli-model');
  const { text } = modelPickerText([
    { name: 'satu', models: ['model-a', 'model-b-panjang'], cached: false, cachedCount: 0 },
  ], 'satu', 'model-b-panjang');
  const lines = text.split('\n').filter(l => /model-[ab]/.test(l));
  const cols = lines.map(l => l.indexOf('model-'));
  assert.strictEqual(cols[0], cols[1], 'nama model sejajar:\n' + text);
  assert.match(text, /• aktif model-b-panjang/);
});

test('36: wrap tanpa yatim/pemisah menggantung di 36-40 kolom', () => {
  for (const w of [36, 40]) {
    const lines = ui.wrapStyled(
      'tanya dulu sebelum aksi yang mengubah sesuatu · /plan /build /yolo ganti mode', w);
    for (const l of lines) {
      assert.ok(!l.trimStart().startsWith('·'), `w=${w} awal pemisah: ${l}`);
      assert.ok(!l.trimEnd().endsWith('·'), `w=${w} ekor pemisah: ${l}`);
      assert.ok(ui.visLen(l) <= w, `w=${w}: ${l}`);
    }
    const help = ui.wrapStyled('/help · Alt+Enter baris baru · Ctrl+C batal/keluar', w);
    for (const l of help) {
      assert.ok(!l.trimStart().startsWith('·') && !l.trimEnd().endsWith('·'), help.join('\n'));
    }
  }
});

test('36: tree + brief menjaga nama file dan isi bash jujur', () => {
  const { formatTree } = require('../lib/agent-render');
  const lines = formatTree([{
    label: '⚙ Baca file src/komponen/sangat/panjang/nama-file-penting.js',
    mark: '✓', dur: '0,1 dtk',
  }], { width: 40 });
  assert.match(lines[0], /nama-file-penting\.js|ile-penting\.js/, lines[0]);
  assert.ok(ui.visLen(lines[0]) <= 40, lines[0]);
  const { briefArgs } = require('../lib/brief');
  assert.strictEqual(briefArgs('bash', { command: 'cd sub && rm -rf build' }),
    '(di sub) rm -rf build');
  assert.match(briefArgs('bash', { command: 'echo === audit ===; ls -la src' }),
    /echo === audit ===; ls -la src/);
  assert.match(briefArgs('read_file', { path: 'src/a/b/c/nama-file-penting.js' }),
    /nama-file-penting\.js$/);
});
