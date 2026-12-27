'use strict';
// Teks bantuan CLI + daftar slash builtin (dipisah dari bin/keya.js,
// v0.32.0). Ringan: hanya ui untuk wrap — jalur --help tidak memuat
// agent/provider. Bantuan dirender terstruktur per lebar terminal
// (v0.38.0): berkelompok, ter-wrap, tanpa dinding paragraf — muat
// dibaca di HP 40 kolom maupun desktop.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ui = require('./ui');
const { C } = ui;
const { normalizeThemeName } = require('./themes');
const VERSION = require('../package.json').version;

// Tema untuk --help: jalur ini tidak memuat config penuh, jadi baca
// tema saja (env KEYA_THEME menang, lalu ~/.keya/config.json).
// Config rusak/hilang = tema bawaan, bantuan tetap tampil.
function resolveHelpTheme() {
  const env = normalizeThemeName(process.env.KEYA_THEME);
  if (env) return env;
  try {
    const home = process.env.HOME || os.homedir();
    const raw = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
    return normalizeThemeName(raw && raw.theme) || 'default';
  } catch { return 'default'; }
}

// Pewarna bantuan: judul kelompok tebal+aksen tema, perintah aksen,
// env tebal+aksen, nilai bawaan angka dibedakan, peringatan kuning.
// Semua lewat C ui: pipa/NO_COLOR/TERM=dumb = nol ANSI, teks polos
// persis seperti sebelumnya. Warna dipasang sebelum wrap;
// wrapStyled menghitung lebar tanpa ANSI.
const paintCmd = (s) => C.cyan(s);
const paintEnv = (s) => C.boldCyan(s);
const paintTitle = (s) => C.boldCyan(s);
function paintDesc(desc) {
  return String(desc).replace(/\((\d[\d.]*)\)/g, (m, n) => '(' + C.number(n) + ')');
}
function paintInline(text) {
  return String(text)
    .replace(/(^|\s)(\/[a-z][a-z-]*)/g, (m, pre, cmd) => pre + C.cyan(cmd))
    .replace(/(^|\s)(@[\w.]+)/g, (m, pre, f) => pre + C.cyan(f))
    .replace(/(Alt\+Enter|Ctrl\+J|Enter|Tab)/g, (m) => C.cyan(m));
}

// [perintah, keterangan] per kelompok. Keterangan pendek satu napas;
// detail panjang tinggal di docs/ (dirujuk di kaki bantuan).
const HELP_SECTIONS = [
  ['Pakai', [
    ['keya', 'REPL interaktif (tampilan simpel)'],
    ['keya run "<prompt>"', 'Sekali jalan, non-interaktif'],
    ['keya run --json "<prompt>"', 'Sekali jalan, hasil satu objek JSON'],
    ['echo "<prompt>" | keya run', 'Prompt dari stdin'],
    ['keya --help / -h', 'Bantuan ini (argumen pertama)'],
    ['keya --version / -v', 'Versi (argumen pertama)'],
  ]],
  ['Contoh', [
    ['keya provider add', 'Tambah provider pertamamu'],
    ['keya', 'Lalu ketik tugasmu, mis. "perbaiki bug di app.js"'],
    ['keya --yolo run "jalankan tes"', 'Sekali jalan tanpa tanya izin'],
  ]],
  ['Provider dan model', [
    ['keya provider', 'Menu provider (pipa: daftar + bantuan)'],
    ['keya provider list', 'Daftar provider + penanda aktif'],
    ['keya provider add', 'Tambah provider (wizard / flag)'],
    ['keya provider use [nama]', 'Jadikan provider aktif (tanpa nama: menu panah di terminal; di pipa nama wajib disebut)'],
    ['keya provider rename <lama> <baru>', 'Ganti nama provider'],
    ['keya provider remove [nama] [--force]', 'Hapus provider (terminal: konfirmasi; pipa: nama + --force wajib untuk provider mana pun)'],
    ['keya models', 'Daftar model provider aktif'],
    ['keya config', 'Semua provider, kunci API ter-mask'],
  ]],
  ['Skill', [
    ['keya skill list', 'Skill terpasang (global + project)'],
    ['keya skill show <nama>', 'Isi skill'],
    ['keya skill add <folder|url-git> [--force]', 'Pasang skill ke ~/.keya/skills (--force menimpa yang sudah terpasang)'],
    ['keya skill remove <nama> [--force]', 'Hapus skill global (terminal: konfirmasi; pipa: --force wajib)'],
  ]],
  ['Mode dan opsi sesi', [
    ['(tanpa flag)', 'Mode ask: tanya dulu sebelum mengubah'],
    ['--plan', 'Mode plan: project tidak diubah; web + baca file rahasia minta izin, todo ditolak'],
    ['--yolo', 'Mode yolo: tanpa izin, shell penuh'],
    ['--dashboard', 'Dashboard TUI layar penuh (opsional)'],
    ['--model <nama>', 'Ganti model sesi ini saja'],
    ['keya doctor', 'Cek kesehatan (hanya baca)'],
  ]],
];

// Env override berkelompok: [nama, keterangan singkat].
const HELP_ENV = [
  ['Provider', [
    ['KEYA_PROVIDER', 'provider aktif'],
    ['KEYA_BASE_URL', 'endpoint provider'],
    ['KEYA_API_KEY', 'kunci API provider'],
    ['KEYA_MODEL', 'model sesi ini'],
    ['KEYA_FALLBACK_PROVIDERS', 'urutan cadangan failover (koma)'],
    ['KEYA_PROVIDER_PROBE', '0 = matikan probe status provider'],
    ['KEYA_GZIP_REQUEST', '1 = gzip body request besar (provider harus mendukung)'],
  ]],
  ['Tampilan', [
    ['KEYA_THEME', 'tema warna'],
    ['KEYA_DASHBOARD', '1 = dashboard TUI'],
    ['KEYA_SIMPLE', '1 = tampilan simpel'],
    ['KEYA_NO_ANIM', '1 = matikan animasi'],
    ['KEYA_NO_BOX', '1 = matikan kotak per giliran'],
    ['KEYA_NO_BAR', '1 = matikan status bar'],
    ['KEYA_BAR', 'sticky | line'],
    ['KEYA_DIFF', 'side | stack'],
    ['KEYA_MARKDOWN', '0 = matikan render markdown (pipa selalu mentah untuk skrip/file)'],
    ['KEYA_SYNTAX', '0 = matikan syntax highlighting'],
    ['KEYA_TREE_DIFF', '0 = matikan mini-diff di tree'],
    ['KEYA_LIVE', '0 = matikan Live Trace (aktivitas real-time)'],
    ['KEYA_NOTIFY', 'notifikasi Termux 0 | 1'],
  ]],
  ['Perilaku', [
    ['KEYA_YOLO', '1 = mode yolo'],
    ['KEYA_TRUST_PROJECT', '0 = trust ketat per hash'],
    ['KEYA_WEB_SEARCH', '0 = matikan web_search/web_fetch'],
    ['KEYA_CHECKPOINT_AUTO', '0 = matikan checkpoint otomatis'],
    ['KEYA_STRIP_REASONING', '0 = tampilkan blok <think>'],
    ['KEYA_OFFLINE_QUEUE', '0 = matikan antre prompt offline'],
    ['KEYA_OFFLINE_PROBE_MS', 'jeda probe koneksi (ms)'],
    ['KEYA_SWARM', '1 = mode swarm otomatis'],
    ['KEYA_SWARM_MAX_AGENTS', 'maks lane swarm 2-10 (5)'],
    ['KEYA_UPDATE_CHECK', '0 = matikan cek versi baru'],
    ['KEYA_ENV_ALLOW', 'env tambahan ke proses anak (koma)'],
  ]],
  ['Batas', [
    ['KEYA_MAX_STEPS', 'langkah tool per giliran (50)'],
    ['KEYA_TOKEN_BUDGET', 'budget tokens sesi (0 = mati)'],
    ['KEYA_GOAL_TOKEN_BUDGET', 'budget tokens /goal (200.000)'],
    ['KEYA_CONTEXT_WINDOW', 'override context window'],
    ['KEYA_IDLE_TIMEOUT_MS', 'timeout diam provider (60.000)'],
    ['KEYA_FIRST_TOKEN_TIMEOUT_MS', 'batas teks/tool pertama (60.000, 0=mati)'],
    ['KEYA_STREAM_TIMEOUT_MS', 'timeout streaming (900.000)'],
    ['KEYA_RETRY_MAX', 'retry provider transien (3)'],
    ['KEYA_RETRY_BASE_MS', 'jeda dasar backoff retry (500)'],
  ]],
];

function helpWidth(width) {
  const w = width || process.stdout.columns || Number(process.env.COLUMNS) || 80;
  return Math.max(32, Math.min(w, 88));
}

// Satu entri: perintah + keterangan. Lebar cukup = dua kolom sejajar;
// sempit = perintah di baris sendiri, keterangan menjorok ter-wrap.
function helpEntry(lines, cmd, desc, w, paint = paintCmd) {
  const col = 34;
  if (w >= 64 && cmd.length + 2 <= col) {
    const first = '  ' + paint(cmd) + ' '.repeat(col - cmd.length) + paintDesc(desc);
    const wrapped = ui.wrapStyled(first, w);
    lines.push(wrapped[0]);
    for (const extra of wrapped.slice(1)) lines.push('  ' + ' '.repeat(col) + extra.trim());
    return;
  }
  for (const l of ui.wrapStyled('  ' + paint(cmd), w)) lines.push(l);
  for (const l of ui.wrapStyled(paintDesc(desc), Math.max(16, w - 4))) lines.push('    ' + l);
}

function helpText(width) {
  const w = helpWidth(width);
  const lines = [];
  const para = (text) => { for (const l of ui.wrapStyled(text, w)) lines.push(l); };
  para(C.boldCyan('Agentic Keya v' + VERSION) + ' — coding agent terminal (Termux/Linux)');
  lines.push('');
  para(C.bold('Provider') + ' = layanan API-nya; ' + C.bold('model') + ' = model yang dipakai di provider itu.');
  para(C.yellow('Belum ada provider terkonfigurasi?') + ' Mulai dengan ' + C.cyan('keya provider add') + ' — keya tidak punya preset bawaan.');
  for (const [title, entries] of HELP_SECTIONS) {
    lines.push('', paintTitle(title + ':'));
    for (const [cmd, desc] of entries) helpEntry(lines, cmd, desc, w);
  }
  lines.push('', paintTitle('Di dalam REPL:'));
  para(paintInline('  Ketik /help untuk daftar slash command berkelompok.'));
  para(paintInline('  @file menyisipkan isi file (maks 32 KB); @gambar.png melampirkan gambar (maks 5 MB).'));
  para(paintInline('  Alt+Enter / Ctrl+J baris baru; Enter mengirim; Tab melengkapi slash.'));
  para(paintInline('  Slash utama: /model /provider /theme /todo /swarm /trust /doctor /exit'));
  lines.push('', paintTitle('Config dan env:'));
  para('  Config: ' + C.cyan('~/.keya/config.json'));
  para('  ' + C.yellow('Env boolean hanya menerima persis 0 atau 1') + ' — nilai lain diabaikan.');
  for (const [group, vars] of HELP_ENV) {
    lines.push('  ' + C.bold(group + ':'));
    for (const [name, desc] of vars) helpEntry(lines, name, desc, w, paintEnv);
  }
  lines.push('', paintTitle('Dokumentasi lengkap:'));
  para('  ' + C.cyan('https://github.com/keika-sy/agentic-keya/tree/main/docs'));
  return lines.join('\n');
}

const HELP = helpText(80);

const SLASH_HELP = [
  ['/help [kategori|semua|/perintah]', 'Bantuan ringkas per kategori; /help <kategori> detail seksi itu, /help semua daftar penuh, /help /model detail satu perintah', 'Bantuan'],
  ['/provider', 'Pilih provider aktif (menu panah; pipa: picker bernomor; tersimpan di config)', 'Provider dan model'],
  ['/provider <nama>', 'Ganti provider aktif (model ikut provider; tersimpan di config)', 'Provider dan model'],
  ['/model', 'Pilih model dari semua provider (berkelompok per provider; filter nama model/provider; pipa: bernomor)', 'Provider dan model'],
  ['/model <nama>', 'Ganti model; nama di provider lain ikut memindah provider (ambigu ditolak; bentuk <provider>/<model> diterima bila tidak bentrok)', 'Provider dan model'],
  ['/models', 'Alias /model: picker model lintas provider + combo tersimpan (ditandai combo + strategi; pipa: daftar bernomor berkelompok)', 'Provider dan model'],
  ['/skills', 'Picker skill terpasang + status trust project (panah + ketik filter; Enter detail lalu muat/isi penuh, Ctrl+D hapus skill global; pipa: daftar bernomor)', 'Skill dan project'],
  ['/skill [nama]', 'Muat skill manual untuk giliran berikut (tanpa nama = /skills)', 'Skill dan project'],
  ['/theme [nama|nomor]', 'Ganti tema warna: default (bawaan) / mint / ungu / oranye / merah-muda (alias pink) / matrix / mono / sunset (tanpa argumen di terminal: picker pratinjau warna langsung, Enter terapkan, Esc batal; pipa: pilih nomor/nama; tersimpan di config, NO_COLOR dihormati)', 'Tampilan'],
  ['/banner', 'Tampilkan lagi banner besar awal sesi (model · provider · titik status · mode)', 'Tampilan'],
  ['/header', 'Header ringkas satu baris: model · provider · titik status provider (● sehat/lambat/gagal, ○ belum diketahui) · mode', 'Tampilan'],
  ['/steps [n]', 'Batas langkah tool per giliran (bawaan 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + penutup tanpa tool)', 'Mode dan izin'],
  ['/markdown [on|off]', 'Render markdown penuh di jawaban terminal (bawaan on; off = tampilan lama; pipa selalu markdown mentah untuk skrip/file)', 'Tampilan'],
  ['/syntax [on|off]', 'Syntax highlighting blok kode + diff (bawaan on)', 'Tampilan'],
  ['/treediff [on|off]', 'Mini-diff isi baris berubah di tree eksekusi (bawaan on)', 'Tampilan'],
  ['/live [on|off]', 'Live Trace: aktivitas terlihat saat terjadi — membaca/mengedit/menjalankan/pindah folder + output bash mengalir (bawaan on di TTY)', 'Tampilan'],
  ['/expand [file|langkah]', 'Diff perubahan terakhir tampil penuh, atau detail langkah tool giliran terakhir (alias /full; hanya sesi ini)', 'Tampilan'],
  ['/doctor', 'Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project (tidak mengubah file; menghubungi provider)', 'Tugas dan loop'],
  ['/checkpoint [nama|file…]', 'Checkpoint (snapshot file untuk rollback): simpan file berubah sesi ini atau file yang disebut', 'Checkpoint dan file'],
  ['/checkpoints', 'Picker titik rollback checkpoint file (panah + ketik filter; Enter pilih titik, konfirmasi waktu+cakupan; pipa: daftar teks)', 'Checkpoint dan file'],
  ['/checkpoint hapus <nomor|id>', 'Hapus checkpoint/snapshot (argumen wajib; konfirmasi detail di REPL)', 'Checkpoint dan file'],
  ['/rollback [id]', 'Balikkan file ke checkpoint (tanpa argumen di terminal: picker titik rollback + konfirmasi waktu+cakupan; dengan id/pipa: bawaan terakhir, daftar perubahan + konfirmasi di mode ask; keadaan sekarang di-snapshot pengaman dulu)', 'Checkpoint dan file'],
  ['/cost', 'Rincian tokens sesi per model+provider', 'Sesi dan konteks'],
  ['/budget [angka|off]', 'Budget tokens sesi (mode hemat kuota; mati bila belum diatur; peringatan 80% + kompresi agresif, habis ditanya/berhenti)', 'Sesi dan konteks'],
  ['/fallback [nama1,nama2|off]', 'Urutan provider cadangan failover otomatis (tanpa argumen di terminal: picker tambah/hapus/naik-turun urutan, provider aktif ditandai, tersimpan config; sesudah retry transien habis; provider aktif config tidak berubah; tidak dipakai selama combo aktif)', 'Provider dan model'],
  ['/combo', 'Picker combo models: buat/edit/hapus combo bernama lintas provider + pilih strategi fallback/rotasi/vote (vote = biaya tokens berlipat, disebut sebelum jalan); combo aktif juga pilihan di /models, tersimpan config', 'Provider dan model'],
  ['/combo [daftar|buat <nama> <fallback|rotasi|vote> <provider/model,...>|hapus <nama>|pakai <nama|off>|strategi <nama> <fallback|rotasi|vote>]', 'Combo models jalur teks/pipa: fallback pindah anggota saat gagal transien/lambat token pertama/model hilang, rotasi bergiliran tiap giliran, vote suara mayoritas jawaban teks singkat tanpa tool (biaya berlipat); anggota provider terhapus/model hilang dilewati + dilaporkan', 'Provider dan model'],
  ['/queue [batal <nomor|id|semua>|kirim]', 'Antre prompt offline (tanpa argumen di terminal: picker, Enter detail, Ctrl+D batalkan sesudah konfirmasi; terkirim otomatis saat koneksi balik)', 'Sesi dan konteks'],
  ['/lanjut', 'Lanjutkan giliran terputus tanpa mengulang tool yang hasilnya tercatat', 'Sesi dan konteks'],
  ['/context', 'Estimasi pemakaian konteks per kategori (system/rules/skill/riwayat/tool/skema tool/gambar)', 'Sesi dan konteks'],
  ['/commands', 'Picker custom command (.keya/commands + ~/.keya/commands; Enter menjalankan, argumen ditanya bila command membutuhkannya; pipa: daftar teks)', 'Skill dan project'],
  ['/rules', 'Daftar rules + status aktif (.keya/rules + ~/.keya/rules)', 'Skill dan project'],
  ['/agents', 'Picker subagent + status trust (.keya/agents + ~/.keya/agents; Enter lihat definisi ringkas; pipa: daftar teks)', 'Skill dan project'],
  ['/hooks', 'Daftar hook + status trust (.keya/hooks.json + ~/.keya/hooks.json)', 'Skill dan project'],
  ['/trust [matikan|nyalakan|ketat|bawaan|semua|<jenis>/<nama>]', 'Pengaturan trust project: bawaan langsung aktif; tanpa argumen di terminal picker item aktif (Enter/Ctrl+D cabut izin sesudah konfirmasi berisi detail hook/MCP), pipa daftar + status; matikan/nyalakan per item atau semua, ketat = wajib izin per hash (sidik isi file), bawaan = kembali percaya', 'Mode dan izin'],
  ['/bg <perintah>', 'Jalankan perintah bash di background', 'Tugas dan loop'],
  ['/jobs', 'Picker tugas background (panah + ketik filter; Enter detail, Ctrl+D hentikan sesudah konfirmasi, job selesai tidak bisa dibatalkan; pipa: daftar teks)', 'Tugas dan loop'],
  ['/job <id>', 'Output terakhir tugas background', 'Tugas dan loop'],
  ['/job stop <id>', 'Hentikan tugas background (SIGTERM, lalu SIGKILL grup bila diabaikan; ditunggu sampai mati)', 'Tugas dan loop'],
  ['/undo', 'Pulihkan perubahan file terakhir (write/edit)', 'Checkpoint dan file'],
  ['/copy', 'Salin jawaban terakhir ke clipboard', 'Tampilan'],
  ['/clear', 'Bersihkan konteks sesi ini (konfirmasi dulu; file sesi tersimpan tidak dihapus)', 'Sesi dan konteks'],
  ['/plan', 'Mode plan: project tidak diubah, tulis/edit/bash/todo ditolak; web + baca file rahasia minta izin', 'Mode dan izin'],
  ['/build', 'Mode build: kembali ke ask (tanya dulu) atau yolo (tanpa izin)', 'Mode dan izin'],
  ['/yolo', 'Mode yolo: tanpa izin, shell penuh (ketik lagi untuk kembali ke ask)', 'Mode dan izin'],
  ['/diff', 'Daftar file berubah sesi ini (dari stack undo)', 'Tampilan'],
  ['/revert <nomor|path>', 'Kembalikan file ke isi sebelum sesi ini', 'Checkpoint dan file'],
  ['/compact', 'Ringkas riwayat sesi (hemat konteks/tokens)', 'Sesi dan konteks'],
  ['/learn [<trigger> => <pelajaran>|list|hapus <nomor>]', 'Instinct project eksplisit (confidence awal 0,3, secret di-scrub, tidak auto-inject)', 'Sesi dan konteks'],
  ['/summary [on|off|hapus]', 'Ringkasan sesi project maks 8000 char, opt-in dimuat sesi berikut (secret di-scrub)', 'Sesi dan konteks'],
  ['/compact-advisor [on|off]', 'Saran /compact manual di ambang tool-call/tokens (tidak memadatkan sendiri)', 'Sesi dan konteks'],
  ['/notify [on|off]', 'Notifikasi Termux sesudah giliran selesai', 'Tampilan'],
  ['/save', 'Simpan sesi', 'Sesi dan konteks'],
  ['/resume', 'Picker sesi tersimpan: panah + filter, Enter buka, Ctrl+D hapus', 'Sesi dan konteks'],
  ['/sessions [cari <kata>]', 'Picker sesi tersimpan (panah + filter, Enter buka, Ctrl+D hapus); cari <kata>: saring dari isi sesi', 'Sesi dan konteks'],
  ['/sessions hapus <nomor|id|semua>', 'Hapus sesi tersimpan (konfirmasi y/n; sesi aktif tidak bisa dihapus)', 'Sesi dan konteks'],
  ['/sessions ekspor [md|json] [path] [--force]', 'Ekspor sesi aktif ke file project (markdown/json, tanpa system prompt; file ada tidak ditimpa tanpa konfirmasi/--force)', 'Sesi dan konteks'],
  ['/rewind [n] [--files]', 'Mundur n giliran percakapan (tanpa argumen di terminal: picker titik rollback snapshot+checkpoint, konfirmasi waktu+cakupan; pipa bawaan 1); --files sekalian rollback file ke checkpoint bersesuaian', 'Sesi dan konteks'],
  ['/branch [nama]', 'Fork sesi sekarang jadi sesi baru (asal utuh), lanjut di branch', 'Sesi dan konteks'],
  ['/goal <kondisi>', 'Loop sampai GOAL_DONE (+ --check "<perintah>" kode keluar 0 (berhasil); --max N, bawaan 10)', 'Tugas dan loop'],
  ['/goal', 'Status goal (terakhir/aktif)', 'Tugas dan loop'],
  ['/goal clear', 'Batalkan/hapus goal', 'Tugas dan loop'],
  ['/review [--thermos] [provider/model]', 'Review read-only git diff (staged+unstaged), provider/model kedua bila ada; --thermos = dua rubrik paralel (kebenaran/keamanan + code-quality) + sintesis', 'Tugas dan loop'],
  ['/advisor <pertanyaan>', 'Checkpoint konsultasi read-only ke provider/model kedua sebelum keputusan besar/saat stuck; verdict proceed/proceed-with-changes/stop + confidence', 'Tugas dan loop'],
  ['/mcp', 'Picker server MCP + status trust/OAuth (Enter aksi kontekstual: login OAuth bila belum, logout sesudah konfirmasi bila sudah login, atau detail; pipa: daftar teks) (.keya/mcp.json + ~/.keya/mcp.json)', 'Skill dan project'],
  ['/mcp login <nama> [url-redirect|kode]', 'Login OAuth server MCP HTTP ("oauth": true di config): URL otorisasi dibuka/ditampilkan, redirect loopback atau tempel manual; token di ~/.keya/mcp-oauth.json', 'Skill dan project'],
  ['/mcp logout <nama>', 'Cabut token OAuth server MCP (revokasi ke server bila didukung + hapus lokal)', 'Skill dan project'],
  ['/todo [tambah <teks>|mulai|selesai|buka|hapus <nomor>|bersih]', 'Todo persisten per project (~/.keya/todos, di luar repo; tanpa argumen di terminal: picker, Enter tandai selesai/buka lagi, Ctrl+D hapus sesudah konfirmasi): daftar sama dengan tool todo model; sesi baru tidak menampilkannya sampai /todo dibuka', 'Tugas dan loop'],
  ['/swarm [on|off|<2-10>]', 'Mode swarm otomatis: tugas besar dibagi koordinator ke lane subagent paralel (maks lane, bawaan 5), tugas kecil dikerjakan langsung; tersimpan di config', 'Tugas dan loop'],
  ['/worktree [new <nama>|list|rm <nama> [--force] [--branch]]', 'Worktree (folder kerja git terpisah) Keya di .keya/worktrees/<nama> (branch keya/<nama>)', 'Checkpoint dan file'],
  ['/exit', 'Keluar', 'Keluar'],
  ['/quit', 'Alias /exit: keluar', 'Keluar'],
  ['/full [file]', 'Alias /expand: diff perubahan terakhir tampil penuh', 'Tampilan'],
];
// Bantuan slash berkelompok per kategori (temuan 36): bawaan
// RINGKAS — indeks kategori + nama perintah saja (di HP 40 kolom
// daftar penuh 300+ baris). Isi tidak hilang: /help <kategori>
// menampilkan detail seksi itu, /help semua daftar penuh lama,
// /help /model detail satu perintah.
const HELP_CATEGORY_SLUGS = {
  Bantuan: 'bantuan',
  'Provider dan model': 'provider',
  'Skill dan project': 'skill',
  Tampilan: 'tampilan',
  'Mode dan izin': 'mode',
  'Tugas dan loop': 'tugas',
  'Checkpoint dan file': 'checkpoint',
  'Sesi dan konteks': 'sesi',
  Keluar: 'keluar',
};
const HELP_CATEGORY_ALIASES = {
  model: 'provider', project: 'skill', izin: 'mode', loop: 'tugas',
  file: 'checkpoint', konteks: 'sesi',
};
function slashHelpGroups() {
  const order = [];
  const groups = new Map();
  for (const [c, d, cat] of SLASH_HELP) {
    const k = cat || 'Lainnya';
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push([c, d]);
  }
  return { order, groups };
}
function slashHelpDetail(w, entries) {
  const lines = [];
  for (const [c, d] of entries) {
    for (const cl of ui.wrapStyled('  ' + paintCmd(c), w)) lines.push(cl);
    for (const wl of ui.wrapStyled(paintDesc(d), Math.max(16, w - 4))) lines.push('    ' + wl);
  }
  return lines;
}
function slashHelpText(width, section) {
  const w = Math.max(24, Math.min(width || ((process.stdout.columns || Number(process.env.COLUMNS) || 80) - 4), 96)); // -4: padding kotak REPL, hindari wrap ganda
  const { order, groups } = slashHelpGroups();
  const want = String(section || '').trim().toLowerCase();
  if (want && want !== 'semua' && want !== 'all') {
    // Detail satu perintah: /help /model atau /help model yang
    // bentrok nama kategori -> kategori menang untuk kata polos,
    // bentuk /nama selalu perintah.
    if (want.startsWith('/')) {
      const name = want.slice(1).split(/\s+/)[0];
      const entries = SLASH_HELP.filter(([c]) => c.slice(1).split(' ')[0] === name)
        .map(([c, d]) => [c, d]);
      if (entries.length) return slashHelpDetail(w, entries).join('\n');
      return `Slash tidak dikenal: /${name} — indeks kategori: /help`;
    }
    const slug = HELP_CATEGORY_ALIASES[want] || want;
    const cat = order.find(k => HELP_CATEGORY_SLUGS[k] === slug || k.toLowerCase() === want);
    if (cat) {
      return [paintTitle(cat + ':'), ...slashHelpDetail(w, groups.get(cat))].join('\n');
    }
    const slugs = order.map(k => HELP_CATEGORY_SLUGS[k]).filter(Boolean).join(', ');
    return `Kategori bantuan tidak dikenal: ${want} — pilihan: ${slugs}, semua, atau /help /<perintah>.`;
  }
  if (want === 'semua' || want === 'all') {
    const lines = [];
    for (const cat of order) {
      if (lines.length) lines.push('');
      lines.push(paintTitle(cat + ':'));
      lines.push(...slashHelpDetail(w, groups.get(cat)));
    }
    return lines.join('\n');
  }
  // Indeks ringkas: kategori + nama perintah unik, ter-wrap.
  const lines = [];
  for (const l of ui.wrapStyled('Slash command per kategori — detail: /help <kategori>, daftar penuh: /help semua, satu perintah: /help /model', w)) lines.push(l);
  for (const cat of order) {
    const slug = HELP_CATEGORY_SLUGS[cat] || cat.toLowerCase();
    const names = [...new Set(groups.get(cat).map(([c]) => '/' + c.slice(1).split(' ')[0]))];
    lines.push('', paintTitle(`${cat} (/help ${slug}):`));
    for (const l of ui.wrapStyled(names.map(n => paintCmd(n)).join(' '), Math.max(16, w - 2))) {
      lines.push('  ' + l);
    }
  }
  return lines.join('\n');
}

// Nama slash builtin: custom command bernama sama kalah (builtin menang)
// dan ditandai bentrok di /commands.
const BUILTIN_SLASH = [...new Set([...SLASH_HELP.map(([c]) => c.slice(1).split(' ')[0]), 'full', 'quit'])];

module.exports = { VERSION, HELP, helpText, HELP_SECTIONS, HELP_ENV, SLASH_HELP, slashHelpText, BUILTIN_SLASH, resolveHelpTheme, HELP_CATEGORY_SLUGS };
