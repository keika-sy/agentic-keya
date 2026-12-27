# Mulai cepat

Instalasi lengkap, perintah CLI dan slash, konfigurasi, dan environment variable. Jalur terpendek ada di [README](../README.md#-mulai-cepat).

## Instalasi

Ada dua cara, pilih salah satu. Keduanya memasang perintah `keya`
yang sama. Update tidak menghapus atau menimpa config dan sesi di
`~/.keya/`; yang menulis ke sana hanya keya sendiri saat kamu
mengubah provider/preferensi, atau migrasi format config lama
(dengan backup `.bak`).

### Prasyarat

- Node.js **≥ 13** (`node --version`). Di Termux:
  `pkg install -y nodejs`.
- Provider OpenAI-compatible + kunci API-nya (atau endpoint lokal tanpa key)

### Cara 1 — npm (disarankan)

```sh
npm install -g agentic-keya
keya
```

Update:

```sh
npm update -g agentic-keya
```

### Cara 2 — git clone

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
./install.sh   # Termux + Linux: cek Node >= 13 lalu install global via npm
keya
```

`install.sh` jalan di Termux dan Linux: di Termux ia memasang
`nodejs` lewat `pkg` bila Node belum ada; di kedua platform ia
menolak Node di bawah 13 dengan pesan jelas (syarat yang sama
dengan `engines` di `package.json`). Tanpa install global juga
bisa: `node bin/keya.js`. Update sama di kedua platform:

```sh
git pull && ./install.sh
```

## Provider pertama

```sh
keya provider        # menu provider → Tambah provider
```

Wizard akan menanyakan empat hal:

1. **Nama provider** — bebas, mis. `utama`.
2. **baseURL** — alamat endpoint OpenAI-compatible, mis.
   `https://api.example.com/v1` atau `http://127.0.0.1:11434/v1` untuk
   layanan lokal.
3. **kunci API** — input tersembunyi, tidak pernah tampil di layar.
4. **Model** — ambil daftar dari provider lalu saring dengan ketikan,
   atau ketik nama model manual.

Lalu jalankan dari folder project-mu dan beri tugas:

```sh
cd ~/project-saya
keya
```

```text
You ❯ audit script ini, jangan ubah apa-apa, aku cuma mau review
```

Sekali jalan tanpa REPL (cocok untuk scripting):

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```



## Perintah

### CLI

| Perintah | Fungsi |
|---|---|
| `keya` | REPL interaktif (tampilan simpel) |
| `keya run "<prompt>"` | Sekali jalan, non-interaktif (write/bash butuh `--yolo`); flag global (`--yolo`, `--plan`, `--model`, …) hanya dibaca sebelum perintah — sesudah `run` semuanya bagian prompt, utuh |
| `keya provider` | Menu interaktif provider (non-TTY: daftar + bantuan) |
| `keya provider list` | Daftar provider (nama, model, yang aktif) |
| `keya provider add` | Wizard tambah provider (`--name --base-url --api-key --model` untuk non-interaktif) |
| `keya provider use [nama]` | Jadikan provider aktif (tanpa nama: pilih pakai panah di terminal; di pipa/non-interaktif nama wajib disebut) |
| `keya provider rename <lama> <baru>` | Ganti nama provider |
| `keya provider remove [nama] [--force]` | Hapus provider (terminal: konfirmasi, tanpa nama pilih pakai panah; pipa/non-interaktif: nama + `--force` wajib untuk provider mana pun, bukan hanya yang aktif) |
| `keya skill` | Tanpa subcommand: daftar skill + bantuan subcommand |
| `keya skill list` | Daftar skill terpasang (global + project) |
| `keya skill show <nama>` | Tampilkan isi skill |
| `keya skill add <folder\|url-git> [--force]` | Pasang skill ke `~/.keya/skills` (`--force` menimpa skill yang sudah terpasang) |
| `keya skill remove <nama> [--force]` | Hapus skill global (terminal: konfirmasi; pipa/non-interaktif: `--force` wajib) |
| `keya models` | Daftar model dari provider aktif |
| `keya doctor` | Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project (tidak mengubah file; menghubungi provider) |
| `keya config` | Tampilkan semua provider (kunci API ter-mask) |
| `keya --help` / `keya -h` | Bantuan (hanya sebagai argumen pertama) |
| `keya --version` / `keya -v` | Versi (hanya sebagai argumen pertama) |

| Opsi | Fungsi |
|:---:|---|
| `--plan` | Project tidak diubah (write/edit/bash/`todo` ditolak; web + baca file rahasia minta izin, non-interaktif ditolak) |
| `--yolo` | Lewati semua gate izin (shell penuh — baca peringatan di bawah) |
| `--dashboard` | Dashboard TUI full-screen |
| `--model <nama>` | Override model untuk sesi ini |
| `--simple` | Diterima, no-op (simpel memang default) |

### Slash command di REPL

| Perintah | Fungsi |
|---|---|
| `/help [kategori\|semua\|/perintah]` | Bantuan ringkas per kategori; `/help <kategori>` detail seksi, `/help semua` daftar penuh, `/help /model` detail satu perintah |
| `/provider [nama]` | Pilih/ganti provider aktif (menu panah; pipa: picker bernomor) — tersimpan di config |
| `/model [nama]` | Pilih model semua provider berkelompok (filter nama model/provider); nama di provider lain memindah sekalian, ambigu ditolak, bentuk `<provider>/<model>` diterima bila tidak bentrok — tersimpan di config |
| `/models` | Alias `/model`: picker model lintas provider (pipa: daftar bernomor berkelompok; refresh per provider di dalam picker) |
| `/skills` | Picker skill terpasang (panah + ketik filter, Enter = detail lalu muat/isi penuh, Ctrl+D = hapus skill global) |
| `/skill [nama]` | Muat skill manual untuk giliran berikut |
| `/theme [nama\|nomor]` | Tema warna: `default` (bawaan) / `mint` / `ungu` / `oranye` / `merah-muda` (alias `pink`) / `matrix` / `mono` / `sunset` (tanpa argumen di terminal: picker pratinjau warna langsung, Enter terapkan, Esc batal; pipa: pilih nomor/nama) — tersimpan di config, `NO_COLOR` dihormati |
| `/banner` | Tampilkan lagi banner besar awal sesi |
| `/header` | Header ringkas satu baris: model · provider · titik status provider · mode |
| `/steps [n]` | Batas langkah tool per giliran (default 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) — tersimpan di config |
| `/markdown [on\|off]` | Render markdown penuh di jawaban — tersimpan di config |
| `/syntax [on\|off]` | Syntax highlighting blok kode + diff — tersimpan di config |
| `/treediff [on\|off]` | Mini-diff isi baris berubah di tree eksekusi — tersimpan di config |
| `/live [on\|off]` | Live Trace: aktivitas real-time (membaca/mengedit/menjalankan/pindah folder + output mengalir) — tersimpan di config |
| `/expand [file]` · `/full [file]` | Diff perubahan terakhir tampil penuh (hanya sesi ini) |
| `/doctor` | Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project (tidak mengubah file; menghubungi provider) |
| `/checkpoint [nama\|file…]` | Snapshot file untuk `/rollback` |
| `/checkpoints` | Picker titik rollback checkpoint file (terminal; pipa: daftar tersimpan) |
| `/checkpoint hapus <nomor\|id>` | Hapus checkpoint (argumen wajib) |
| `/rollback [id]` | Balikkan file ke checkpoint (tanpa argumen di terminal: picker titik + konfirmasi; pipa default terakhir) |
| `/cost` | Rincian tokens sesi per model+provider (subagent berlabel `subagent:<nama>`) |
| `/budget [angka\|off]` | Budget tokens sesi mode hemat kuota (mati bila belum diatur; peringatan 80% + kompresi agresif, habis ditanya/berhenti) |
| `/fallback [nama1,nama2\|off]` | Urutan provider cadangan failover otomatis (tanpa argumen di terminal: picker tambah/hapus/naik-turun; provider aktif config tidak berubah; tidak dipakai selama combo aktif) |
| `/combo` | Picker combo models lintas provider: buat/edit/hapus + strategi fallback/rotasi/vote (vote biaya tokens berlipat, disebut sebelum jalan); pipa: `/combo daftar\|buat <nama> <strategi> <provider/model,...>\|hapus <nama>\|pakai <nama\|off>\|strategi <nama> <strategi>` |
| `/queue [batal <nomor\|id\|semua>\|kirim]` | Antre prompt offline (tanpa argumen di terminal: picker detail/Ctrl+D batalkan; coba kirim sekarang `/queue kirim`) |
| `/lanjut` | Lanjutkan giliran terputus tanpa mengulang tool yang hasilnya tercatat |
| `/context` | Estimasi konteks per kategori + persen window bila diketahui |
| `/commands` | Picker custom command + status trust/bentrok (Enter menjalankan; argumen ditanya bila command membutuhkannya) |
| `/rules` | Daftar rules + status aktif |
| `/agents` | Picker subagent + status trust (Enter = definisi ringkas) |
| `/hooks` | Daftar hook + status trust |
| `/trust [matikan\|nyalakan\|ketat\|bawaan\|semua\|<jenis>/<nama>]` | Pengaturan trust project dua lapis: prompt bawaan aktif, hook/MCP wajib izin per hash; tanpa argumen di terminal picker item aktif untuk cabut izin (konfirmasi berisi detail hook/MCP), di pipa daftar + status; matikan/nyalakan per item atau semua, `ketat` = semua item wajib izin per hash, `bawaan` = kembali ke dua lapis (alias lama `longgar` juga diterima) |
| `/<nama> [argumen]` | Custom command dari `.keya/commands/<nama>.md` |
| `/bg <perintah>` | Jalankan perintah bash di background |
| `/jobs` · `/job <id>` · `/job stop <id>` | Picker (terminal) / output / hentikan tugas background; Enter detail, Ctrl+D hentikan |
| `/undo` | Pulihkan perubahan file terakhir |
| `/diff` | Daftar file berubah sesi ini |
| `/revert <nomor\|path>` | Kembalikan file ke isi sebelum sesi ini |
| `/compact` | Ringkas riwayat sesi (hemat konteks) |
| `/learn [<trigger> => <pelajaran>\|list\|hapus <nomor>]` | Instinct project eksplisit, tidak auto-inject |
| `/summary [on\|off\|hapus]` | Ringkasan sesi project maks 8000 char, opt-in |
| `/compact-advisor [on\|off]` | Saran `/compact` manual di ambang tool-call/token |
| `/copy` | Salin jawaban terakhir ke clipboard |
| `/notify [on\|off]` | Notifikasi Termux sesudah giliran |
| `/save` | Simpan sesi |
| `/resume` · `/sessions` | Picker sesi tersimpan: panah + ketik filter, Enter buka, Ctrl+D hapus, Esc batal |
| `/sessions cari <kata>` | Cari sesi tersimpan dari isinya |
| `/sessions hapus <nomor\|id\|semua>` | Hapus sesi tersimpan (konfirmasi y/n; sesi aktif tidak bisa dihapus) |
| `/sessions ekspor [md\|json] [path]` | Ekspor sesi aktif ke file project (markdown/json) |
| `/rewind [n] [--files]` | Mundur n giliran percakapan (tanpa argumen di terminal: picker titik rollback; pipa default 1); `--files` sekalian rollback file ke checkpoint bersesuaian |
| `/branch [nama]` | Fork sesi jadi sesi baru (asal utuh), lanjut di branch |
| `/goal <kondisi> [--check "<perintah>"] [--max N]` | Loop sampai `GOAL_DONE` + check kode keluar 0 (bawaan maks 10 iterasi) |
| `/goal` · `/goal clear` | Status goal / batalkan goal |
| `/review [--thermos] [provider/model]` | Review read-only git diff staged+unstaged; `--thermos` dua rubrik paralel + sintesis |
| `/advisor <pertanyaan>` | Checkpoint konsultasi read-only ke provider/model kedua; verdict proceed/proceed-with-changes/stop |
| `/mcp` | Picker server MCP + status trust/OAuth (Enter login/logout/detail; pipa: daftar) |
| `/mcp login <nama> [url-redirect\|kode]` | Login OAuth server MCP HTTP (`"oauth": true` di config): URL otorisasi dibuka/ditampilkan, redirect loopback atau tempel manual |
| `/mcp logout <nama>` | Cabut token OAuth server MCP (revokasi + hapus lokal) |
| `/todo [tambah <teks>\|mulai\|selesai\|buka\|hapus <nomor>\|bersih]` | Todo persisten per project (`~/.keya/todos`, di luar repo; tanpa argumen di terminal: picker Enter tandai/buka, Ctrl+D hapus); sesi baru tidak menampilkannya sampai `/todo` dibuka atau sesi lama dilanjutkan |
| `/swarm [on\|off\|<2-10>]` | Mode swarm otomatis: tugas besar dibagi koordinator ke lane subagent paralel (maks lane, bawaan 5), tugas kecil dikerjakan langsung; tersimpan di config |
| `/worktree [new <nama>\|list\|rm <nama> [--force] [--branch]]` | Git worktree Keya di `.keya/worktrees/<nama>` |
| `/clear` | Bersihkan sesi |
| `/plan` · `/build` · `/yolo` | Ganti mode izin |
| `/exit` · `/quit` | Keluar |

Preferensi `/theme`, `/steps`, `/markdown`, `/syntax`, `/treediff`
(plus `/notify`, `/provider`, `/model`) tersimpan di config; bila
tulis config gagal, hasilnya menyebut `⚠ tidak tersimpan` dan pilihan
berlaku sesi ini saja — tidak diklaim tersimpan.

<kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan request yang sedang berjalan (termasuk membunuh proses
`bash` yang sedang jalan), bukan langsung keluar.



## Konfigurasi

Semua state lokal ada di `~/.keya/`:

| Path | Isi |
|---|---|
| `~/.keya/config.json` | Provider, tema, dan preferensi (mode `0600`) |
| `~/.keya/sessions/` | Sesi tersimpan (satu file per sesi, plus sidecar `<file>.cost` rincian tokens) |
| `~/.keya/backups/` | Cadangan config dari menu provider |
| `~/.keya/undo/` | Stack undo write/edit per folder project |
| `~/.keya/checkpoints/` | Snapshot checkpoint (maks 20 / 50 MB) |
| `~/.keya/history` | Riwayat input REPL (maks 500 baris) |
| `~/.keya/skills/` | Skill global (satu folder per skill, berisi `SKILL.md`) |
| `.keya/skills/` | Skill khusus project (menang atas global bila nama sama; bawaan aktif, kelola di `/trust`) |
| `~/.keya/commands/` | Custom command global (`<nama>.md` = `/<nama>`) |
| `.keya/commands/` | Custom command project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/rules/` | Rules global (selalu aktif / path-scoped) |
| `.keya/rules/` | Rules project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/agents/` | Definisi subagent global (`<nama>.md`) |
| `.keya/agents/` | Definisi subagent project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/hooks.json` | Hooks global (SessionStart/PreToolUse/PostToolUse/Stop) |
| `.keya/hooks.json` | Hooks project (wajib izin per hash sebelum jalan, kelola di `/trust`) |
| `~/.keya/trust.json` | Catatan trust per item: hash yang diizinkan (mode ketat) dan item yang dimatikan (mode `0600`) |
| `~/.keya/mcp.json` | Server MCP global (`{servers:{nama:{command,args,env,timeout}}}` stdio, atau `{url,headers,timeout}` streamable HTTP) |
| `.keya/mcp.json` | Server MCP project (wajib izin per hash sebelum di-start, kelola di `/trust`) |
| `.keya/worktrees/` | Git worktree Keya (`/worktree`, isolasi subagent) |
| `AGENTS.md` / `KEYA.md` | Instruksi project di root (bawaan dimuat, kelola di `/trust`) |
| `~/.keya/config.json.bak` | Cadangan config lama saat migrasi format (mode `0600`) |
| `~/.keya/config.json.lock` | Lock antarproses saat config ditulis (sementara; hilang sesudah tulis selesai, lock yatim diambil alih) |
| `~/.keya/checkpoints/<id>/` | Satu checkpoint: `manifest.json` + `files/` snapshot isinya |
| `~/.keya/sessions/<file>.cost` | Sidecar rincian tokens per sesi (di samping file sesinya) |
| `~/.keya/queue.json` | Antre prompt offline REPL (mode `0600`; terkirim otomatis saat koneksi balik, kelola `/queue`) |

Contoh `config.json`:

```json
{
  "activeProvider": "utama",
  "theme": "default",
  "providers": {
    "utama": {
      "baseURL": "https://api.example.com/v1",
      "apiKey": "ISI_KEY_KAMU",
      "model": "nama-model",
      "contextWindow": 128000,
      "contextWindows": { "model-lain": 64000 }
    }
  }
}
```

Kunci tingkat atas yang dikenal versi ini (semua opsional selain
`providers`/`activeProvider`):

| Kunci | Arti |
|---|---|
| `activeProvider` | Nama provider aktif (harus ada di `providers`) |
| `providers` | Peta nama → provider (lihat kunci per provider di bawah) |
| `theme` | `default` (bawaan) / `mint` / `ungu` / `oranye` / `merah-muda` / `matrix` / `mono` / `sunset` (alias `bawaan`/`pink`/`purple`/`orange` diterima) |
| `notify` | Boolean notifikasi Termux sesudah giliran (tanpa kunci: otomatis bila `termux-notification` ada) |
| `maxSteps` | Batas langkah tool per giliran (1–500, bawaan 50) |
| `stripReasoning` | Boolean saring blok `<think>` bocor (bawaan nyala) |
| `markdown` | Boolean render markdown jawaban (bawaan nyala) |
| `webSearch` | Boolean tool `web_search`/`web_fetch` (bawaan nyala; `false` = tool hilang dari daftar) |
| `syntaxHighlight` | Boolean highlighting blok kode + diff (bawaan nyala) |
| `treeDiff` | Boolean mini-diff isi baris berubah di tree (bawaan nyala) |
| `treeDiffLines` | Maks baris mini-diff (0–100, bawaan 10; 0 = mati) |
| `liveTrace` | Boolean Live Trace aktivitas real-time (bawaan nyala di TTY) |
| `checkpointAuto` | Boolean checkpoint otomatis giliran edit besar (bawaan nyala) |
| `trustProject` | Boolean trust dua lapis (bawaan nyala = item prompt project langsung aktif, hook/MCP tetap wajib izin per hash; `false` = mode ketat semua item wajib `/trust` per hash) |
| `autoCompact` | Boolean ringkas riwayat otomatis saat konteks mendekati batas (≥75% window yang diketahui — config atau terdeteksi dari `/models`) atau ditolak provider karena penuh, maks 2x per giliran, dengan pemberitahuan mulai+hasil token dan backup sesi (bawaan nyala; `false` mematikan) |
| `retryMax` | Retry provider transien 408/425/429/5xx/jaringan (0–5, bawaan 3; env `KEYA_RETRY_MAX` menang) |
| `retryBaseMs` | Jeda dasar backoff retry dalam ms (0–30000, bawaan 500; env `KEYA_RETRY_BASE_MS` menang) |
| `envAllow` | Nama env tambahan yang boleh diteruskan ke proses anak walau berpola rahasia: array nama atau string pisah koma; digabung dengan `KEYA_ENV_ALLOW` |
| `updateCheck` | Boolean pemberitahuan versi baru di REPL (bawaan nyala, cek npm maks sekali sehari; `false` mematikan; env `KEYA_UPDATE_CHECK` menang) |
| `fallbackProviders` | Urutan nama provider cadangan failover otomatis sesudah retry transien habis (array nama atau string pisah koma; atur `/fallback nama1,nama2`; env `KEYA_FALLBACK_PROVIDERS` menang; provider aktif tidak ditimpa) |
| `tokenBudget` | Budget tokens sesi mode hemat kuota (angka; tidak diatur = mati; atur `/budget <angka>`; env `KEYA_TOKEN_BUDGET` menang, `0` = mati) |
| `offlineQueue` | Boolean antre prompt saat jaringan putus di REPL (bawaan nyala; `false` mematikan; env `KEYA_OFFLINE_QUEUE` menang) |
| `providerProbe` | Boolean probe hemat status provider: satu `GET /models` saat startup/ganti provider untuk titik status header (bawaan nyala; `false` = titik dari request nyata saja; env `KEYA_PROVIDER_PROBE` menang) |
| `memoryLite` | Memory-lite `{summary, compactAdvisor}` (summary opt-in mati bawaan; atur `/summary`, `/compact-advisor`) |
| `combos` | Combo models bernama: peta nama → `{strategy, members}`; `strategy` = `fallback`/`rotasi`/`vote`, `members` = array `{provider, model}` boleh lintas provider (maks 20 combo, 8 anggota; atur lewat `/combo`) |
| `activeCombo` | Nama combo yang aktif (harus ada di `combos`; atur `/combo pakai <nama|off>`; env `KEYA_MODEL`/`KEYA_PROVIDER` menang atas combo sesi itu) |
| `swarm` | Mode swarm otomatis `{enabled, maxAgents}` (bawaan mati, maks lane paralel 5, rentang 2–10; atur `/swarm on\|off\|<2-10>`; env `KEYA_SWARM`/`KEYA_SWARM_MAX_AGENTS` menang) |

Kunci per provider di dalam `providers.<nama>`:

| Kunci | Arti |
|---|---|
| `baseURL` | Alamat endpoint OpenAI-compatible |
| `apiKey` | Kunci API (boleh kosong untuk endpoint lokal; tidak pernah ditampilkan utuh) |
| `model` | Model aktif provider ini |
| `models` | Cache daftar model hasil ambil dari provider (ditulis keya saat segarkan daftar; picker membacanya tanpa menembak jaringan) |
| `contextWindow` | Ukuran context window model dalam tokens, untuk persen + peringatan di `/context` |
| `contextWindows` | Peta nama model → `contextWindow`, menang atas `contextWindow` untuk model itu |
| `gzipRequest` | Boolean opt-in: body request besar (≥16,0 KB) dikirim terkompresi gzip (bawaan mati — hanya nyalakan bila provider menerima `Content-Encoding: gzip`; env `KEYA_GZIP_REQUEST` menang) |
| `temperature` | Parameter generasi provider (0–2), diteruskan ke `chat/completions` |
| `maxTokens` | Batas tokens jawaban provider (1–1000000; alias `max_tokens` diterima) |
| `topP` | Parameter generasi provider (0–1; alias `top_p` diterima) |

Tidak diisi = window tidak diketahui, persen tidak dikarang.
Config lama tanpa kunci-kunci ini tetap valid apa adanya, dan kunci
tak dikenal (mis. dari versi lebih baru) dipertahankan saat simpan,
tidak dibuang diam-diam. Config format lama (flat) dimigrasi
otomatis dengan backup `.bak`; config rusak menghentikan proses
dengan pesan jelas dan tidak pernah ditimpa diam-diam.

### Environment variable

| Variabel | Fungsi |
|:---:|---|
| `KEYA_PROVIDER` / `KEYA_BASE_URL` / `KEYA_API_KEY` / `KEYA_MODEL` | Override provider sesi ini |
| `KEYA_THEME` | Override tema |
| `KEYA_YOLO=1` / `KEYA_DASHBOARD=1` / `KEYA_SIMPLE=1` | Mode awal |
| `KEYA_NO_ANIM=1` | Matikan semua animasi (startup, spinner, menulis) |
| `KEYA_NO_BOX=1` | Tampilan lama berlabel `You ❯` / `keya ❯` |
| `KEYA_NO_BAR=1` | Matikan status bar/line |
| `KEYA_BAR=sticky\|line` | Paksa mode status (default: line di Termux, sticky di terminal lain) |
| `KEYA_DIFF=side\|stack` | Paksa diff izin berdampingan / bertumpuk |
| `KEYA_MARKDOWN=0\|1` | `0` = matikan render markdown (pipa selalu markdown mentah untuk skrip/file; render hanya di terminal interaktif) |
| `KEYA_SYNTAX=0\|1` | `0` = matikan syntax highlighting (kode tampil polos) |
| `KEYA_TREE_DIFF=0\|1` | `0` = matikan mini-diff isi baris berubah di tree (hitungan saja) |
| `KEYA_LIVE=0\|1` | `0` = matikan Live Trace (aktivitas real-time; tampilan ringkas) |
| `KEYA_MAX_STEPS` | Batas langkah tool per giliran (berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) |
| `KEYA_STRIP_REASONING=0\|1` | `0` = jangan saring blok `<think>` yang bocor ke jawaban |
| `KEYA_WEB_SEARCH=0\|1` | `0` = matikan tool `web_search`/`web_fetch` |
| `KEYA_NOTIFY=0\|1` | Paksa notifikasi Termux sesi ini |
| `KEYA_CHECKPOINT_AUTO=0\|1` | `0` = matikan checkpoint otomatis giliran edit besar |
| `KEYA_TRUST_PROJECT=0\|1` | Bawaan `1`: item prompt project langsung aktif (hook/MCP tetap izin per hash); `0` = mode ketat semua item wajib `/trust` per hash |
| `KEYA_CONTEXT_WINDOW` | Override context window untuk `/context` (angka tokens) |
| `KEYA_GOAL_TOKEN_BUDGET` | Budget tokens loop `/goal` (default 200000) |
| `KEYA_IDLE_TIMEOUT_MS` | Timeout diam provider (default 60000) |
| `KEYA_FIRST_TOKEN_TIMEOUT_MS` | Batas teks/tool pertama per request (default 60000, `0` = mati); chunk reasoning/keepalive tidak meresetnya — lewat batas, REPL interaktif menanyakan lanjut/ganti model/batal, pipa gagal jujur atau failover ke provider cadangan |
| `KEYA_STREAM_TIMEOUT_MS` | Timeout absolut satu respons streaming provider (default 900000) |
| `KEYA_RETRY_MAX` | Retry otomatis kegagalan provider transien 408/425/429/5xx/jaringan (default 3, maks 5; `Retry-After` dihormati; 4xx permanen tidak di-retry) |
| `KEYA_RETRY_BASE_MS` | Jeda dasar backoff retry provider (default 500 ms) |
| `KEYA_ENV_ALLOW` | Nama env tambahan yang boleh diteruskan ke proses anak (bash/job/hook/goal), pisah koma — lihat catatan env rahasia di bawah |
| `KEYA_UPDATE_CHECK=0\|1` | `0` = matikan pemberitahuan versi baru di REPL |
| `KEYA_FALLBACK_PROVIDERS` | Urutan provider cadangan failover pisah koma (kosong = tanpa cadangan; menang atas config `fallbackProviders`) |
| `KEYA_TOKEN_BUDGET` | Budget tokens sesi (`0` = mati; menang atas config `tokenBudget`) |
| `KEYA_OFFLINE_QUEUE=0\|1` | `0` = matikan antre prompt offline REPL |
| `KEYA_OFFLINE_PROBE_MS` | Jeda awal probe koneksi antre offline (bawaan 5000 ms, backoff berlipat maks 60 detik) |
| `KEYA_PROVIDER_PROBE=0\|1` | `0` = matikan probe hemat status provider saat startup/ganti provider |
| `KEYA_GZIP_REQUEST=0\|1` | `1` = gzip body request besar (provider harus mendukung `Content-Encoding: gzip`) |
| `KEYA_SWARM=0\|1` | Mode swarm otomatis sesi ini (menang atas config `swarm`) |
| `KEYA_SWARM_MAX_AGENTS` | Maks lane paralel swarm (2–10, bawaan 5) |

Env boolean (`KEYA_YOLO`, `KEYA_DASHBOARD`, `KEYA_SIMPLE`,
`KEYA_NO_ANIM`, `KEYA_NO_BOX`, `KEYA_NO_BAR`, dan yang bertanda
`0|1` di atas) hanya menerima persis `1` (aktif) atau `0`
(mati/balik ke config) — nilai lain diabaikan.

Proses anak (tool `bash`, job background, hook, cek `/goal`, git)
tidak lagi menerima environment utuh: variabel berpola rahasia
(`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, `*AUTH*`,
`*SESSION*`, URL database, dsb) disaring, yang perlu kerja
(`PATH`, `HOME`, `PWD`, `SSH_AUTH_SOCK`, locale, proxy) tetap
lewat. Kalau script-mu memang butuh satu variabel tertentu,
izinkan eksplisit: `KEYA_ENV_ALLOW="NAMA1,NAMA2"`. Server MCP
tetap allowlist ketat + `env` eksplisit dari config-nya sendiri.


