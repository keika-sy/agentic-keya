'use strict';
// Teks bantuan CLI + daftar slash builtin (dipisah dari bin/keya.js,
// v0.32.0). Ringan: hanya ui untuk wrap — jalur --help tidak memuat
// agent/provider.
const ui = require('./ui');
const VERSION = require('../package.json').version;


const HELP = `Agentic Keya v${VERSION} — coding agent clean untuk terminal (Termux/Linux)

Mulai:
Pakai:
  keya                        REPL interaktif (tampilan simpel)
  keya run [--json] "<prompt>"  Sekali jalan (non-interaktif; tulis/bash butuh --yolo)
  echo "<prompt>" | keya run --json  Prompt dari stdin; --json = satu objek JSON hasil di stdout (catatan lain ke stderr)
  keya --help / -h            Bantuan ini (hanya sebagai argumen pertama)
  keya --version / -v         Versi (hanya sebagai argumen pertama)

Provider dan model:
  Provider = layanan API-nya; model = model yang dipakai di provider itu.
  Belum ada provider terkonfigurasi? keya tidak punya preset bawaan —
  tambahkan punyamu sendiri dengan keya provider add.
  keya provider               Menu interaktif provider; non-TTY: daftar + bantuan subcommand
  keya provider list          Daftar provider (nama, model, penanda aktif)
  keya provider add           Tambah provider (wizard panah/filter di TTY; flag --name --base-url --api-key --model untuk non-interaktif)
  keya provider use [nama]    Jadikan provider aktif (tanpa nama: pilih pakai panah ↑↓)
  keya provider rename <lama> <baru>  Ganti nama provider
  keya provider remove [nama] Hapus provider (konfirmasi detail di TTY; non-TTY wajib --force; tanpa nama: pilih pakai panah)
  keya models                 Daftar model dari provider aktif
  keya config                 Tampilkan semua provider (kunci API ter-mask)

Skill:
  keya skill                  Tanpa subcommand: daftar skill + bantuan subcommand
  keya skill list             Daftar skill terpasang (global ~/.keya/skills + project .keya/skills)
  keya skill show <nama>      Tampilkan isi skill
  keya skill add <folder|url-git> [--force]  Pasang skill ke ~/.keya/skills (repo banyak skill: pilih pakai panah di TTY)
  keya skill remove <nama> [--force]  Hapus skill global (konfirmasi di TTY)

Mode dan opsi sesi:
  --yolo                      Mode yolo: tanpa izin, shell penuh (semua aksi langsung jalan)
  --plan                      Mode plan: hanya baca (tulis/edit/bash ditolak)
  (tanpa flag)                Mode ask: tanya dulu sebelum aksi yang mengubah sesuatu
  --dashboard                 Dashboard TUI full-screen (opsional)
  --simple                    Sama seperti tampilan bawaan sekarang (diterima, no-op)
  --model <nama>              Ganti model untuk sesi ini saja

Cek kesehatan:
  keya doctor                 Cek config/provider/skill/lingkungan (hanya baca)

Config dan env:
  Config: ~/.keya/config.json (format v2: providers + activeProvider; config lama flat dimigrasi otomatis, backup .bak)
Env override: KEYA_PROVIDER / KEYA_BASE_URL / KEYA_API_KEY / KEYA_MODEL / KEYA_THEME / KEYA_YOLO=1 / KEYA_SIMPLE=1 / KEYA_DASHBOARD=1 / KEYA_NO_ANIM=1 (matikan animasi startup/spinner) / KEYA_NO_BOX=1 (matikan tampilan kotak per giliran, kembali ke label You ❯ / keya ❯) / KEYA_NO_BAR=1 (matikan status bar/line, kembali ke footer per-giliran) / KEYA_BAR=sticky|line (paksa mode status: sticky = bar nempel bawah layar, line = baris status mengalir; bawaan otomatis — line di Termux, sticky di terminal lain) / KEYA_NOTIFY=0|1 (paksa notifikasi Termux sesi ini) / KEYA_IDLE_TIMEOUT_MS (timeout diam provider, bawaan 60000) / KEYA_STREAM_TIMEOUT_MS (timeout absolut satu respons streaming provider, bawaan 900000) / KEYA_MAX_STEPS (batas langkah tool per giliran, bawaan 50, maks 500; mentok di REPL ditanya lanjut, berhenti = efek tool terakhir dilaporkan + satu langkah penutup tanpa tool) / KEYA_DIFF=side|stack (paksa diff izin berdampingan kiri-merah kanan-hijau atau bertumpuk; bawaan auto: side bila terminal >= 100 kolom) / KEYA_STRIP_REASONING=0|1 (0 = jangan saring blok <think> yang bocor ke jawaban) / KEYA_MARKDOWN=0|1 (0 = matikan render markdown penuh, kembali tampilan lama; pipa selalu markdown mentah) / KEYA_SYNTAX=0|1 (0 = matikan syntax highlighting blok kode + diff) / KEYA_TREE_DIFF=0|1 (0 = matikan mini-diff isi baris berubah di tree eksekusi; pipa selalu hitungan saja) / KEYA_WEB_SEARCH=0|1 (0 = matikan tool web_search/web_fetch) / KEYA_CHECKPOINT_AUTO=0|1 (0 = matikan checkpoint otomatis giliran edit besar) / KEYA_TRUST_PROJECT=0|1 (bawaan 1: item project langsung dipercaya/aktif; 0 = mode ketat, wajib /trust per hash) / KEYA_CONTEXT_WINDOW (override context window /context, angka tokens) / KEYA_GOAL_TOKEN_BUDGET (budget tokens loop /goal, bawaan 200.000) / KEYA_RETRY_MAX (retry provider transien 408/425/429/5xx/jaringan, bawaan 3 maks 5, Retry-After dihormati) / KEYA_RETRY_BASE_MS (jeda dasar backoff retry, bawaan 500) / KEYA_ENV_ALLOW (nama env tambahan yang boleh ke proses anak, pisah koma; env berpola rahasia disaring dari bash/job/hook/goal) / KEYA_UPDATE_CHECK=0|1 (0 = matikan pemberitahuan versi baru) / KEYA_FALLBACK_PROVIDERS (urutan provider cadangan failover pisah koma, kosong = tanpa cadangan) / KEYA_TOKEN_BUDGET (budget token sesi, 0 = mati) / KEYA_OFFLINE_QUEUE=0|1 (0 = matikan antre prompt offline) / KEYA_OFFLINE_PROBE_MS (jeda awal probe koneksi antre, bawaan 5000) / KEYA_PROVIDER_PROBE=0|1 (0 = matikan probe hemat status provider saat startup/ganti provider; titik status lalu dari request nyata saja) / KEYA_SWARM=0|1 (mode swarm otomatis: tugas besar dibagi koordinator ke lane subagent paralel, tugas kecil dikerjakan langsung) / KEYA_SWARM_MAX_AGENTS (maks lane paralel swarm, 2-10, bawaan 5). Env boolean hanya menerima persis 0 atau 1 — nilai lain diabaikan

REPL:
  Tampilan bawaan simpel linear. Dashboard TUI (MONITORING kiri, EKSEKUSI kanan, CHAT bawah) opt-in via --dashboard / KEYA_DASHBOARD=1. Di dashboard: PgUp/PgDn scroll chat, ↑/↓ riwayat, Ctrl+L gambar ulang.
  @file menyisipkan isi file (maks 32 KB; nama berspasi pakai @"nama file.txt", unicode boleh); @gambar.jpg/png/webp/gif (maks 5 MB, di dalam project) melampirkan gambar untuk model vision.
  Riwayat input persisten di ~/.keya/history (panah ↑/↓), Tab melengkapi slash command.
  Input multi-baris: tempel teks apa adanya (tempelan besar tampil sebagai [tempelan N baris]), Alt+Enter / Ctrl+J baris baru tanpa mengirim, Enter mengirim utuh. Slash command tetap satu baris.
  Di REPL ketik /help untuk daftar slash command berkelompok.
  Slash utama: /help /provider [nama] /model [nama] /models /skills /skill [nama]
    /theme [nama|nomor] /banner /header /steps [n] /expand [file] /doctor
    /checkpoint [nama|file…] /checkpoint hapus <nomor|id> /checkpoints
    /rollback [id] /cost /context /commands /rules /agents /hooks
    /trust [matikan|nyalakan|ketat|bawaan|semua|<jenis>/<nama>]
    /bg <perintah> /jobs /job [stop] <id> /undo /copy /clear
    /plan /build /yolo /diff /revert <nomor|path> /compact /notify [on|off]
    /save /resume /sessions /rewind [n] [--files] /branch [nama]
    /goal <kondisi> /review [--thermos] [provider/model] /advisor <pertanyaan> /mcp [login|logout <nama>]
    /todo [tambah <teks>|mulai|selesai|buka|hapus <nomor>|bersih]
    /budget [angka|off] /fallback [nama1,nama2|off] /queue [batal <nomor|id|semua>|kirim] /lanjut
    /swarm [on|off|<2-10>]
    /worktree [new <nama>|list|rm <nama>] /exit /quit
  Custom commands: .keya/commands/<nama>.md (project) + ~/.keya/commands/<nama>.md (global) jadi /<nama> ($ARGUMENTS, $1..$9); frontmatter agent: mendelegasikan ke subagent. Rules: .keya/rules/*.md + ~/.keya/rules/*.md (frontmatter paths: glob = khusus path itu, tanpa paths = selalu aktif). Subagent: .keya/agents/*.md + ~/.keya/agents/*.md (frontmatter name/description/model/provider/tools, isi = system prompt agent) lewat tool spawn_agent. Hooks: .keya/hooks.json + ~/.keya/hooks.json (SessionStart/PreToolUse/PostToolUse/Stop; PreToolUse bisa memblokir tool).
  Trust (kepercayaan item project): command/rule/agent/hook/skill project + instruksi AGENTS.md/KEYA.md secara bawaan langsung dipercaya/aktif; kelola di /trust (matikan per item/semua, atau /trust ketat untuk mode wajib izin per hash — sidik isi file). Global milikmu sendiri. Mode frontmatter command hanya boleh menurunkan izin mode sesi (plan<ask<yolo), tidak pernah menaikkan.
  MCP: .keya/mcp.json + ~/.keya/mcp.json ({servers:{nama:{command,args,env,timeout}}}) untuk stdio, atau {url,headers,timeout} untuk streamable HTTP — tool server jadi mcp__<server>__<tool>, butuh izin, ditolak di mode plan, server project wajib izin per hash, kelola di /trust. Server HTTP ber-OAuth: tambahkan "oauth": true (atau {clientId,clientSecret,scopes,redirectPort}), lalu /mcp login <nama> (discovery + PKCE, URL otorisasi dibuka/ditampilkan, redirect loopback atau tempel URL manual), token+refresh di ~/.keya/mcp-oauth.json (0600), refresh otomatis, cabut dengan /mcp logout <nama>.
  Todo: daftar tugas tool todo + /todo persisten per project di ~/.keya/todos (di luar repo), selamat antar sesi; yang belum tuntas tampil ringkas saat startup dan ikut system prompt.
  Swarm: /swarm on menyalakan mode swarm otomatis (tersimpan config swarm:{enabled,maxAgents}, /swarm <2-10> atur maks lane paralel, bawaan 5) — tugas besar/terbagi dibagi koordinator jadi lane spawn_agent yang jalan paralel (kontrak tidak tumpang tindih, progres per lane, Ctrl+C membatalkan semua, budget token gabungan, lane gagal dilaporkan apa adanya), lalu disintesis + diverifikasi (kontrak handoff lane: baris Verification:/Evidence:/Measure: wajib, kategori lane tidak boleh dilebihkan koordinator, angka lane diverifikasi ulang read-only ber-gate, kegagalan lane diklasifikasi taxonomy); tugas kecil dikerjakan langsung tanpa subagent. Tanpa .keya/agents lane generik tetap jalan; agent terdefinisi dipakai bila cocok.
  Parameter provider opsional di config per provider: temperature (0-2), maxTokens, topP (0-1) diteruskan ke provider. Pemberitahuan versi baru di REPL maks sekali sehari (matikan: updateCheck:false / KEYA_UPDATE_CHECK=0).
  Worktree (folder kerja git terpisah): /worktree new <nama> (.keya/worktrees/<nama>, branch keya/<nama>); spawn_agent isolation:"worktree" menjalankan subagent terisolasi di worktree baru.`;

const SLASH_HELP = [
  ['/help', 'Bantuan ini', 'Bantuan'],
  ['/provider', 'Pilih provider aktif (menu panah; pipa: picker bernomor; tersimpan di config)', 'Provider dan model'],
  ['/provider <nama>', 'Ganti provider aktif (model ikut provider; tersimpan di config)', 'Provider dan model'],
  ['/model', 'Pilih model dari semua provider (berkelompok per provider; filter nama model/provider; pipa: bernomor)', 'Provider dan model'],
  ['/model <nama>', 'Ganti model; nama di provider lain ikut memindah provider (ambigu ditolak; bentuk <provider>/<model> diterima bila tidak bentrok)', 'Provider dan model'],
  ['/models', 'Alias /model: picker model lintas provider (pipa: daftar bernomor berkelompok)', 'Provider dan model'],
  ['/skills', 'Daftar skill terpasang + status trust project (menu panah; Enter = muat)', 'Skill dan project'],
  ['/skill [nama]', 'Muat skill manual untuk giliran berikut (tanpa nama = /skills)', 'Skill dan project'],
  ['/theme [nama|nomor]', 'Ganti tema warna: default (bawaan) / mint / ungu / oranye / merah-muda (alias pink) / matrix / mono / sunset (tanpa argumen: pilih nomor/nama; tersimpan di config, NO_COLOR dihormati)', 'Tampilan'],
  ['/banner', 'Tampilkan lagi banner besar awal sesi (model · provider · titik status · mode)', 'Tampilan'],
  ['/header', 'Header ringkas satu baris: model · provider · titik status provider (● sehat/lambat/gagal, ○ belum diketahui) · mode', 'Tampilan'],
  ['/steps [n]', 'Batas langkah tool per giliran (bawaan 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + penutup tanpa tool)', 'Mode dan izin'],
  ['/markdown [on|off]', 'Render markdown penuh di jawaban (bawaan on; off = tampilan lama)', 'Tampilan'],
  ['/syntax [on|off]', 'Syntax highlighting blok kode + diff (bawaan on)', 'Tampilan'],
  ['/treediff [on|off]', 'Mini-diff isi baris berubah di tree eksekusi (bawaan on)', 'Tampilan'],
  ['/expand [file]', 'Diff perubahan terakhir tampil penuh (alias /full; hanya sesi ini)', 'Tampilan'],
  ['/doctor', 'Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project (tidak mengubah file; menghubungi provider)', 'Tugas dan loop'],
  ['/checkpoint [nama|file…]', 'Checkpoint (snapshot file untuk rollback): simpan file berubah sesi ini atau file yang disebut', 'Checkpoint dan file'],
  ['/checkpoints', 'Daftar checkpoint tersimpan', 'Checkpoint dan file'],
  ['/checkpoint hapus <nomor|id>', 'Hapus checkpoint/snapshot (argumen wajib; konfirmasi detail di REPL)', 'Checkpoint dan file'],
  ['/rollback [id]', 'Balikkan file ke checkpoint (bawaan: terakhir; daftar perubahan + konfirmasi di mode ask; keadaan sekarang di-snapshot pengaman dulu)', 'Checkpoint dan file'],
  ['/cost', 'Rincian tokens sesi per model+provider', 'Sesi dan konteks'],
  ['/budget [angka|off]', 'Budget token sesi (mode hemat kuota; mati bila belum diatur; peringatan 80% + kompresi agresif, habis ditanya/berhenti)', 'Sesi dan konteks'],
  ['/fallback [nama1,nama2|off]', 'Urutan provider cadangan failover otomatis (sesudah retry transien habis; provider aktif config tidak berubah)', 'Provider dan model'],
  ['/queue [batal <nomor|id|semua>|kirim]', 'Antre prompt offline: daftar, batalkan, atau coba kirim sekarang (terkirim otomatis saat koneksi balik)', 'Sesi dan konteks'],
  ['/lanjut', 'Lanjutkan giliran terputus tanpa mengulang tool yang hasilnya tercatat', 'Sesi dan konteks'],
  ['/context', 'Estimasi pemakaian konteks per kategori (system/rules/skill/riwayat/tool/skema tool/gambar)', 'Sesi dan konteks'],
  ['/commands', 'Daftar custom command (.keya/commands + ~/.keya/commands)', 'Skill dan project'],
  ['/rules', 'Daftar rules + status aktif (.keya/rules + ~/.keya/rules)', 'Skill dan project'],
  ['/agents', 'Daftar subagent + status trust (.keya/agents + ~/.keya/agents)', 'Skill dan project'],
  ['/hooks', 'Daftar hook + status trust (.keya/hooks.json + ~/.keya/hooks.json)', 'Skill dan project'],
  ['/trust [matikan|nyalakan|ketat|bawaan|semua|<jenis>/<nama>]', 'Pengaturan trust project: bawaan langsung aktif; tanpa argumen daftar + status, matikan/nyalakan per item atau semua, ketat = wajib izin per hash (sidik isi file), bawaan = kembali percaya', 'Mode dan izin'],
  ['/bg <perintah>', 'Jalankan perintah bash di background', 'Tugas dan loop'],
  ['/jobs', 'Daftar tugas background', 'Tugas dan loop'],
  ['/job <id>', 'Output terakhir tugas background', 'Tugas dan loop'],
  ['/job stop <id>', 'Hentikan tugas background (SIGTERM, lalu SIGKILL grup bila diabaikan; ditunggu sampai mati)', 'Tugas dan loop'],
  ['/undo', 'Pulihkan perubahan file terakhir (write/edit)', 'Checkpoint dan file'],
  ['/copy', 'Salin jawaban terakhir ke clipboard', 'Tampilan'],
  ['/clear', 'Bersihkan konteks sesi ini (konfirmasi dulu; file sesi tersimpan tidak dihapus)', 'Sesi dan konteks'],
  ['/plan', 'Mode plan: hanya baca, tulis/edit/bash ditolak', 'Mode dan izin'],
  ['/build', 'Mode build: kembali ke ask (tanya dulu) atau yolo (tanpa izin)', 'Mode dan izin'],
  ['/yolo', 'Mode yolo: tanpa izin, shell penuh (ketik lagi untuk kembali ke ask)', 'Mode dan izin'],
  ['/diff', 'Daftar file berubah sesi ini (dari stack undo)', 'Tampilan'],
  ['/revert <nomor|path>', 'Kembalikan file ke isi sebelum sesi ini', 'Checkpoint dan file'],
  ['/compact', 'Ringkas riwayat sesi (hemat konteks/tokens)', 'Sesi dan konteks'],
  ['/notify [on|off]', 'Notifikasi Termux sesudah giliran selesai', 'Tampilan'],
  ['/save', 'Simpan sesi', 'Sesi dan konteks'],
  ['/resume', 'Pilih & muat sesi tersimpan (picker)', 'Sesi dan konteks'],
  ['/sessions [cari <kata>]', 'Daftar sesi tersimpan; dengan kata: cari dari isi sesi', 'Sesi dan konteks'],
  ['/sessions ekspor [md|json] [path]', 'Ekspor sesi aktif ke file project (markdown/json, tanpa system prompt)', 'Sesi dan konteks'],
  ['/rewind [n] [--files]', 'Mundur n giliran percakapan (bawaan 1); --files sekalian rollback file ke checkpoint bersesuaian', 'Sesi dan konteks'],
  ['/branch [nama]', 'Fork sesi sekarang jadi sesi baru (asal utuh), lanjut di branch', 'Sesi dan konteks'],
  ['/goal <kondisi>', 'Loop sampai GOAL_DONE (+ --check "<perintah>" kode keluar 0 (berhasil); --max N, bawaan 10)', 'Tugas dan loop'],
  ['/goal', 'Status goal (terakhir/aktif)', 'Tugas dan loop'],
  ['/goal clear', 'Batalkan/hapus goal', 'Tugas dan loop'],
  ['/review [--thermos] [provider/model]', 'Review read-only git diff (staged+unstaged), provider/model kedua bila ada; --thermos = dua rubrik paralel (kebenaran/keamanan + code-quality) + sintesis', 'Tugas dan loop'],
  ['/advisor <pertanyaan>', 'Checkpoint konsultasi read-only ke provider/model kedua sebelum keputusan besar/saat stuck; verdict proceed/proceed-with-changes/stop + confidence', 'Tugas dan loop'],
  ['/mcp', 'Daftar server MCP + tool + status trust/OAuth (.keya/mcp.json + ~/.keya/mcp.json)', 'Skill dan project'],
  ['/mcp login <nama> [url-redirect|kode]', 'Login OAuth server MCP HTTP ("oauth": true di config): URL otorisasi dibuka/ditampilkan, redirect loopback atau tempel manual; token di ~/.keya/mcp-oauth.json', 'Skill dan project'],
  ['/mcp logout <nama>', 'Cabut token OAuth server MCP (revokasi ke server bila didukung + hapus lokal)', 'Skill dan project'],
  ['/todo [tambah <teks>|mulai|selesai|buka|hapus <nomor>|bersih]', 'Todo persisten per project (~/.keya/todos, di luar repo): daftar sama dengan tool todo model, selamat antar sesi', 'Tugas dan loop'],
  ['/swarm [on|off|<2-10>]', 'Mode swarm otomatis: tugas besar dibagi koordinator ke lane subagent paralel (maks lane, bawaan 5), tugas kecil dikerjakan langsung; tersimpan di config', 'Tugas dan loop'],
  ['/worktree [new <nama>|list|rm <nama> [--force] [--branch]]', 'Worktree (folder kerja git terpisah) Keya di .keya/worktrees/<nama> (branch keya/<nama>)', 'Checkpoint dan file'],
  ['/exit', 'Keluar', 'Keluar'],
  ['/quit', 'Alias /exit: keluar', 'Keluar'],
  ['/full [file]', 'Alias /expand: diff perubahan terakhir tampil penuh', 'Tampilan'],
];
// Bantuan slash berkelompok per kategori; command di baris sendiri,
// deskripsi menjorok dan dibungkus sesuai lebar terminal supaya muat
// di HP tanpa wrap berantakan (temuan 20).
function slashHelpText(width) {
  const w = Math.max(24, Math.min(width || (process.stdout.columns || 80), 100));
  const order = [];
  const groups = new Map();
  for (const [c, d, cat] of SLASH_HELP) {
    const k = cat || 'Lainnya';
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push([c, d]);
  }
  const lines = [];
  for (const cat of order) {
    if (lines.length) lines.push('');
    lines.push(cat + ':');
    for (const [c, d] of groups.get(cat)) {
      lines.push('  ' + c);
      for (const wl of ui.wrapStyled(d, Math.max(16, w - 4))) lines.push('    ' + wl);
    }
  }
  return lines.join('\n');
}

// Nama slash builtin: custom command bernama sama kalah (builtin menang)
// dan ditandai bentrok di /commands.
const BUILTIN_SLASH = [...new Set([...SLASH_HELP.map(([c]) => c.slice(1).split(' ')[0]), 'full', 'quit'])];

module.exports = { VERSION, HELP, SLASH_HELP, slashHelpText, BUILTIN_SLASH };
