<div align="center">

```text
█▄▀ █▀▀ ▀▄▀ ▄▀█
█▀▄ ██▄  █  █▀█
▀ ▀ ▀▀▀  ▀  ▀ ▀
```

# Agentic Keya

**Coding agent untuk terminal — ringan, rapi, dan betah di HP.**

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![Versi](https://img.shields.io/badge/versi-0.29.3-blue?style=flat-square)](package.json)
[![Lisensi: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)
[![Node.js ≥ 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen?style=flat-square)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-orange?style=flat-square)](package.json)
[![Platform](https://img.shields.io/badge/platform-Termux%20%7C%20Linux-lightgrey?style=flat-square)](#instalasi)

[Tampilan](#tampilan) ·
[Fitur](#fitur) ·
[Instalasi](#instalasi) ·
[Mulai cepat](#mulai-cepat) ·
[Perintah](#perintah) ·
[Keamanan](#mode-izin--keamanan) ·
[FAQ](#faq)

</div>

| 📱 Betah di Termux | 🔒 Izin di tanganmu | 🪶 Zero dependencies |
|---|---|---|
| Kotak per giliran yang sadar lebar layar, status line yang tidak mengosongkan chat saat keyboard buka-tutup | Setiap aksi yang mengubah sesuatu lewat gate izin; file project pihak ketiga wajib dipercaya dulu per hash | Hanya Node.js builtins + `fetch` bawaan — tidak ada paket pihak ketiga, tidak ada binary khusus |

Agentic Keya adalah coding agent yang hidup di terminal: kamu memberi tugas
dalam bahasa sehari-hari, model membaca project, menulis dan mengedit file,
menjalankan perintah, lalu memverifikasi hasilnya — semua di depan mata,
dengan izinmu untuk setiap aksi yang mengubah sesuatu.

Dibangun khusus supaya nyaman di **Termux** (layar sempit, keyboard HP,
terminal yang suka resize) tanpa mengorbankan pemakaian di Linux biasa.
Seluruhnya **zero dependencies**: hanya Node.js builtins dan `fetch` bawaan.
Tidak ada `npm install` paket pihak ketiga, tidak ada binary khusus.

- [Tampilan](#tampilan)
- [Fitur](#fitur)
- [Instalasi](#instalasi)
- [Mulai cepat](#mulai-cepat)
- [Perintah](#perintah)
- [Skills](#skills)
- [Custom commands & rules](#custom-commands--rules)
- [Subagent & hooks](#subagent--hooks)
- [Rewind, branch, goal & review](#rewind-branch-goal--review)
- [MCP & worktree](#mcp--worktree)
- [Search internet](#search-internet)
- [Pertanyaan pilihan](#pertanyaan-pilihan)
- [Konfigurasi](#konfigurasi)
- [Mode izin & keamanan](#mode-izin--keamanan)
- [Arsitektur](#arsitektur)
- [Pengembangan & test](#pengembangan--test)
- [FAQ](#faq)
- [Sorotan riwayat versi](#sorotan-riwayat-versi)
- [Lisensi](#lisensi)

## Tampilan

Satu giliran = satu kotak. Pesanmu, jawaban, eksekusi tool, dan prompt izin
semuanya tinggal di dalam kotak yang sama — tidak ada baris yang bocor ke
tepi layar (contoh di bawah dihasilkan renderer aslinya pada
lebar 68 kolom, warna ANSI dihilangkan):

```text
                          █▄▀ █▀▀ ▀▄▀ ▄▀█
                          █▀▄ ██▄  █  █▀█
                          ▀ ▀ ▀▀▀  ▀  ▀ ▀
                          ━━━━━━━━━━━━━━━
                        Agentic Keya v0.29.3
       ╭─────── nama-model · provider · mode=ask · ~ ───────╮
       │ /help · Alt+Enter baris baru · Ctrl+C batal/keluar │
       ╰────────────────────────────────────────────────────╯

╭─ You ────────────────────────────────────────────────────────────╮
│ Buat file halo.js yang mencetak halo, lalu tes                   │
╰──────────────────────────────────────────────────────────────────╯
╭─ keya ───────────────────────────────────────────────────────────╮
│ Siap, kubuat dulu filenya.                                       │
│ ╭─ ? keya bertanya ────────────────────────────────────────────╮ │
│ │ ⚠ izin: write_file — halo.js (file baru, 24 char)            │ │
│ │ + console.log('halo');                                       │ │
│ │ ✓ diizinkan                                                  │ │
│ ╰──────────────────────────────────────────────────────────────╯ │
│ ├─ ⚙ write_file halo.js ✓ 0.0s                                   │
│ │    ╰─ +1 −0 baris                                              │
│ │       + console.log('halo');                                   │
│ ╰─ ⚙ bash node halo.js ✓ 0.0s                                    │
│      ╰─ halo                                                     │
│ Beres. halo.js mencetak halo saat dijalankan.                    │
╰──────────────────────────────────────────────────────────────────╯
   ╭─────────────── selesai · 3.2s · 3 langkah ────────────────╮
   │ nama-model · provider · sesi 6 pesan · total 12.345 tokens │
   ╰───────────────────────────────────────────────────────────╯
```

Jawaban dirender sebagai markdown sungguhan saat mengalir — heading,
**bold**, daftar, tabel, dan blok kode berpagar tampil terformat, bukan
penanda mentah. Saat keya menulis kode, cabang eksekusinya hidup: pena
bergerak, label `menulis <file>` disapu gradasi, dan penghitung baris naik
menuju totalnya sebelum ditutup cabang final `✓`.

---

## Fitur

| Kemampuan | Ringkasnya |
|---|---|
| **Agent penuh** | Baca/tulis/edit file, `bash`, git, search internet, gambar vision — path terkunci ke project |
| **Bisa diperluas** | [Skills](#skills), [custom commands & rules](#custom-commands--rules), [subagent & hooks](#subagent--hooks), [server MCP](#mcp--worktree) |
| **Sesi yang bisa dimundurkan** | [Checkpoint + rollback](#fitur), `/rewind`, `/branch`, `/undo`, `/goal`, `/review` |
| **Provider bebas** | Endpoint OpenAI-compatible apa pun, menu + wizard interaktif, ganti model di tengah sesi |
| **Jujur soal biaya & konteks** | `/cost` per model+provider, `/context` per kategori, `/doctor` cek kesehatan |

### Tampilan

- **Kotak per giliran** — kotak `You` dan satu kotak `keya` per giliran,
  border membulat, wrap sadar lebar terminal dan ANSI.
- **Tree eksekusi satu pohon** — tool tampil sebagai cabang `├─`/`╰─`
  dengan anak ringkasan hasil (`+n −n baris`, output terakhir, hitungan
  cocok), bukan baris lepas. Sesudah `write_file`/`edit_file` berhasil,
  isi baris yang berubah ikut tampil sebagai mini-diff di bawah hitungan
  itu (maks 10 baris, sisanya diringkas `… +N baris lain · /expand untuk
  full`; baris panjang dipotong elipsis; yang berwarna hanya simbol
  `−`/`+`, kode ter-highlight normal tanpa latar). `/expand [file]`
  (alias `/full`) menampilkan diff perubahan giliran terakhir secara
  penuh — semua file yang berubah, atau satu file saja; data hanya
  tersimpan selama sesi berjalan. Baris tree (label tool + anak
  ringkasan) selalu dipotong elipsis selebar kotak/panel, status
  `✓`/`✗` + durasi tetap utuh di layar HP sempit.
  Matikan mini-diff dengan `/treediff off` atau `KEYA_TREE_DIFF=0`;
  output pipa selalu hitungan saja supaya log scripting bersih.
- **Render markdown penuh** — heading, bold/italic/coret, kode inline,
  blok kode berlabel bahasa, daftar bullet/nomor/checkbox bersarang,
  kutipan, garis pemisah, tautan, dan tabel yang kolomnya disejajarkan
  (menyusut, lalu menumpuk, di layar sempit).
- **Syntax highlighting penuh** — tokenizer sendiri (zero deps) untuk
  JavaScript/TypeScript, Python, Bash, JSON, HTML, CSS, Go, Rust, PHP,
  SQL, YAML, TOML, Markdown, C/C++, Java, dan Kotlin: kata kunci, string,
  angka, komentar, fungsi, tipe, properti, dan dekorator masing-masing
  berwarna mengikuti tema. Berlaku di blok kode jawaban (mode simpel +
  dashboard), preview diff izin (hanya simbol `−`/`+` berwarna,
  tanpa latar baris penuh), dan riwayat sesi. Komentar blok/template literal lintas baris tetap
  benar saat streaming. Matikan dengan `/syntax off` atau
  `KEYA_SYNTAX=0`; bahasa asing tampil polos apa adanya.
- **Animasi menulis kode** — pena + penghitung baris saat `write_file` /
  `edit_file` berjalan; spinner fase berpikir/menulis disapu gradasi tema.
- **Diff izin yang jujur** — preview diff berwarna sebelum kamu menyetujui
  perubahan; di terminal ≥ 100 kolom berdampingan kiri-merah kanan-hijau.
- **Tema** `default` / `matrix` / `mono` / `sunset`, judul gradasi, logo
  startup, status bar nempel di terminal biasa dan status line mengalir
  di Termux (scroll region memang tidak dipakai di Termux — itu disengaja).
- **Dashboard opsional** — TUI full-screen (monitoring | eksekusi / chat /
  input) lewat `--dashboard`; default tetap tampilan simpel linear.
- **Input multi-baris** — tempel teks multi-baris apa adanya (bracketed
  paste): newline tempelan tidak mengirim, seluruh teks jadi satu pesan
  saat Enter. Tempelan kecil tampil inline dengan penanda `⏎`,
  tempelan besar diringkas `[tempelan N baris]` di baris input (isi
  tetap utuh terkirim). **Alt+Enter** / **Ctrl+J** menyisipkan baris
  baru tanpa mengirim; Enter biasa mengirim. Kotak `You` menampilkan
  semua barisnya, riwayat ↑/↓ memanggil pesan multi-baris sebagai satu
  entri, dan tempelan saat giliran berjalan masuk antrean sebagai satu
  pesan. Slash command tetap satu baris — tempelan multi-baris yang
  diawali `/` terkirim sebagai pesan biasa. Berlaku di mode simpel dan
  dashboard; pipa/non-TTY tidak berubah. Di menu/wizard tempelan dibuang
  utuh (isinya tidak menjawab pilihan/field berikutnya), dan tempelan
  tanpa penanda akhir tidak menelan input selamanya: Ctrl+C/Esc selalu
  jadi jalan keluar, ada batas ukuran 1MB (kelebihan ditandai terpotong
  secara jujur) dan batas durasi.

### Agent & tool

- Tool bawaan: `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`,
  `grep_search`, `bash`, `git_status`, `git_diff`, `list_skills`,
  `load_skill`, `install_skill`, `web_search`, `web_fetch`,
  `spawn_agent`, `ask_user` — semua path file dikunci ke direktori
  project, sadar symlink. Tool server MCP (`mcp__<server>__<tool>`)
  ditambahkan dinamis bila server MCP terkonfigurasi + dipercaya.
- **Batas langkah yang manusiawi** — default 50 langkah tool per giliran
  (`/steps`, `KEYA_MAX_STEPS`); saat mentok di REPL kamu ditanya mau
  lanjut. Berhenti tidak diam: efek tool terakhir dilaporkan, lalu satu
  langkah penutup tanpa tool merangkum apa yang selesai dan belum.
- **Hemat tokens** — `read_file` 500 baris sekali baca dengan info rentang,
  rentang yang sama tidak dibaca ulang, hasil tool sangat panjang dipotong
  tengahnya, `/compact` meringkas riwayat panjang (dengan backup).
- **Lampiran `@file`** — token `@path` di prompt menyisipkan isi file
  (maks 32KB per file, maks 10 lampiran dan total teks 128KB per
  prompt; kelebihan ditolak dengan catatan jujur) sebagai konteks.
  File rahasia (`.env`, kunci, kredensial) tidak dilampirkan —
  `.env.example` tetap bebas.
  **Gambar** `@layar.png` (jpg/png/webp/gif,
  maks 5MB per gambar dan total 10MB per prompt, harus di dalam
  project) dilampirkan untuk model vision
  sebagai `image_url`; kotak `You` menampilkan penanda
  `[gambar: nama · ukuran]`. Gambar hanya dikirim sekali — riwayat dan
  file sesi menyimpan penanda teks, bukan base64; model yang menolak
  gambar memberi error jujur dan sesi tetap sehat.
- **Undo & revert** — setiap write/edit yang disetujui dibackup;
  `/undo` mundur selangkah, `/diff` + `/revert` mengembalikan file ke isi
  sebelum sesi ini, dengan cek konflik hash.
- **Checkpoint** — `/checkpoint [nama|file…]` men-snapshot file yang
  berubah sesi ini (atau file yang disebut) ke `~/.keya/checkpoints/`;
  `/checkpoints` mendaftar, `/rollback [id]` membalikkan semuanya
  sekaligus (default checkpoint terakhir; file yang dibuat sesudah
  checkpoint dihapus — daftar file yang ditimpa/dihapus/dibuat ulang
  ditampilkan dan dikonfirmasi sekali di mode ask, dan keadaan
  sekarang otomatis di-snapshot sebagai checkpoint pengaman
  `rollback-<id>-<jam>` sebelum rollback jalan, jadi edit manual
  sesudah checkpoint bisa dikembalikan dengan `/rollback <id
  pengaman>`), `/checkpoint hapus <nomor|id>` menghapus (argumen
  wajib — tanpa argumen hanya menampilkan cara pakai + daftar).
  Giliran yang mengubah >3 file atau >500 baris otomatis membuat checkpoint keadaan sebelum
  giliran (`checkpointAuto`, matikan dengan `KEYA_CHECKPOINT_AUTO=0`).
  Retensi maks 20 checkpoint / 50MB.
- **Tugas background** — `/bg <perintah>` (atau tool `bash` dengan
  `background:true`) menjalankan perintah lama di belakang; keya tetap
  bisa diajak ngobrol. `/jobs` daftar + status + durasi, `/job <id>`
  output terakhir, `/job stop <id>` menghentikan (SIGTERM ke grup
  proses, eskalasi SIGKILL bila diabaikan, dan ditunggu sampai
  proses benar-benar mati sebelum status `dihentikan`; keluar dari
  keya juga menunggu semua job mati, tidak meninggalkan orphan).
  Job berbatas waktu maks 60 menit (argumen `timeout` tool `bash`
  dihormati sampai batas itu; ringkasan izin menyebut background +
  batasnya) — melewati batas dihentikan dengan status `timeout`.
  Selesai ada pemberitahuan ringkas (+ notifikasi Termux bila aktif) tanpa menyela
  ketikan; yang masih jalan dihentikan saat keya keluar. Mode ask tetap
  minta izin, mode plan menolak.
- Instruksi project dari `AGENTS.md` / `KEYA.md` masuk system prompt
  sesudah dipercaya lewat `/trust instruksi/AGENTS.md` (hash isi file,
  maks 64KB per file) — belum dipercaya tidak dimuat dan diumumkan
  saat start.
- **Search internet** — tool `web_search` + `web_fetch` tanpa API key:
  keya bisa mencari info terkini/dokumentasi dan mengambil isi halaman,
  lalu mengutip URL sumbernya (lihat [Search internet](#search-internet)).
- **Skills** — instruksi khusus tersimpan sebagai folder `SKILL.md`; indeks
  ringkasnya dikenal model, isi penuhnya dimuat hanya saat tugasnya cocok
  (lihat [Skills](#skills)). Keya juga bisa **disuruh memasang skill
  sendiri** dari folder lokal atau URL git di tengah sesi.
- **Custom commands** — file `.keya/commands/<nama>.md` (project) atau
  `~/.keya/commands/<nama>.md` (global) menjadi slash command `/<nama>`
  berisi template prompt (`$ARGUMENTS`, `$1`–`$9`), dengan frontmatter
  opsional `description`/`argument-hint`/`model`/`mode`/`agent`
  (lihat [Custom commands & rules](#custom-commands--rules)).
- **Rules** — instruksi kerja tersimpan di `.keya/rules/*.md` /
  `~/.keya/rules/*.md`: tanpa `paths` selalu aktif di system prompt,
  dengan `paths: <glob>` disuntikkan saat tool menyentuh file yang
  cocok, sekali per sesi.
- **Pertanyaan pilihan** — untuk keputusan yang memang milikmu, keya
  bertanya lewat menu radio/centang (`ask_user`) di dalam kotak giliran,
  bukan menebak (lihat [Pertanyaan pilihan](#pertanyaan-pilihan)).
- **Subagent** — definisi agent di `.keya/agents/*.md` /
  `~/.keya/agents/*.md` (frontmatter `name`/`description`/`model`/
  `provider`/`tools`, isi file = system prompt agent) didelegasikan
  lewat tool `spawn_agent`: konteks bersih terpisah, tool anak dibatasi
  allowlist, gate izin + mode diwarisi, kedalaman maks 1, hasil balik
  hanya laporan akhir + ringkasan langkah/tokens. Frontmatter `agent:`
  di custom command mendelegasikan prompt-nya ke agent itu. Biaya anak
  masuk `/cost` berlabel `subagent:<nama>`. Daftar: `/agents`
  (lihat [Subagent & hooks](#subagent--hooks)).
- **Hooks** — perintah shell di `.keya/hooks.json` /
  `~/.keya/hooks.json` pada event `SessionStart`, `PreToolUse` (bisa
  memblokir tool), `PostToolUse`, dan `Stop`, dengan `matcher` pola
  nama tool dan input JSON via stdin. Daftar: `/hooks`
  (lihat [Subagent & hooks](#subagent--hooks)).
- **MCP client** — server eksternal dari `.keya/mcp.json` /
  `~/.keya/mcp.json` (stdio, JSON-RPC) terekspos ke model sebagai tool
  `mcp__<server>__<tool>` dengan skema dari servernya; lewat gate izin
  yang sama seperti tool tulis dan **ditolak di mode plan**. Server
  project wajib `/trust mcp/<nama>` sebelum jalan. Daftar: `/mcp`
  (lihat [MCP & worktree](#mcp--worktree)).
- **Worktree** — `/worktree new <nama>` membuat git worktree di
  `.keya/worktrees/<nama>` (branch `keya/<nama>`); `spawn_agent`
  dengan `isolation: "worktree"` menjalankan subagent terisolasi di
  worktree baru, folder utama tidak disentuh
  (lihat [MCP & worktree](#mcp--worktree)).

### Provider

- **Provider apa pun yang OpenAI-compatible** — alamat endpoint (`baseURL`),
  API key, dan model kamu yang menentukan; tidak ada preset bawaan.
- **Menu provider interaktif** — `keya provider` membuka menu panah ↑↓:
  daftar, tambah, pakai, ganti model, hapus, ganti nama, ganti API key,
  tes koneksi (latensi + jumlah model), segarkan daftar model, cari model
  lintas provider, backup/restore config, validasi config.
- **Wizard tambah provider** — nama → baseURL → API key (input tersembunyi)
  → model (ambil daftar dari provider lalu saring dengan ketikan, atau
  ketik manual) → ringkasan sebelum simpan.
- Banyak provider sekaligus di satu config; ganti provider/model di tengah
  sesi lewat `/provider` dan `/model`.

### Sesi

- **`/doctor`** (juga `keya doctor`) — cek kesehatan read-only: config
  terbaca/valid, provider aktif ada, baseURL valid, provider bisa
  dihubungi + jumlah model, model aktif ada di daftar, apiKey terisi
  (tidak pernah dicetak), folder skills + jumlahnya, versi Node, folder
  project bisa ditulis, git tersedia. Offline tampil sebagai peringatan
  jujur, bukan vonis rusak.
- **`/cost`** — rincian tokens sesi per model+provider (request, masuk,
  keluar, total); usage asli provider bila ada, perkiraan ditandai bila
  tidak. Persisten per sesi (ikut `/resume`). Tanpa harga uang — tarif
  tiap model/provider tidak diketahui keya.
- **`/context`** — estimasi pemakaian konteks per kategori (system
  prompt, rules, indeks skill, riwayat, hasil tool, skema tool yang
  dikirim tiap request, gambar; ~4 char/token, gambar ~1.000
  tokens/gambar — angka kasar dan disebut estimasi; skema tool MCP
  yang belum start tidak ikut dihitung dan itu disebut di output). Bila `contextWindow` diisi di config provider (atau
  `contextWindows` per model), persen terhadap window + peringatan
  kisaran 40%/60% ikut tampil; tanpa itu persen tidak dikarang.
- Sesi tersimpan otomatis, `/resume` memilih sesi lama dari picker.
  File sesi menyimpan snapshot riwayat per giliran: `/rewind [n]`
  mundur n giliran percakapan, `/branch [nama]` mem-fork sesi jadi
  sesi baru tanpa mengubah asal (lihat
  [Rewind, branch, goal & review](#rewind-branch-goal--review)).
- **`/goal <kondisi>`** — loop giliran sampai model menyatakan selesai
  (baris `GOAL_DONE`) dan perintah `--check` (bila ada) exit 0, dengan
  batas iterasi + budget tokens.
- **`/review [provider/model]`** — review read-only `git diff`
  (staged + unstaged) oleh provider/model kedua dari config bila ada.
- Riwayat input persisten (panah ↑/↓ antar sesi), Tab melengkapi slash
  command, baris yang diketik di tengah giliran diantrekan rapi.
- Notifikasi Termux saat giliran selesai (bila `termux-notification` ada),
  salin jawaban terakhir ke clipboard dengan `/copy`.

---

## Instalasi

### Prasyarat

- Node.js **≥ 18** (`node --version`)
- Provider OpenAI-compatible + API key-nya (atau endpoint lokal tanpa key)

### npm (cara utama)

Di Termux pasang Node.js dulu (`pkg install -y nodejs`), lalu di mana pun:

```sh
npm install -g agentic-keya
keya
```

### Dari source (pengembangan)

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
sh install.sh        # Termux: deteksi lalu npm install -g .
npm install -g .     # Linux: perintah `keya` masuk PATH
keya
```

Tanpa install global juga bisa: `node bin/keya.js`.

### Update

```sh
npm update -g agentic-keya
```

Dari source: `git pull`, lalu ulangi langkah install di atas.

> [!NOTE]
> Config dan sesi di `~/.keya/` tidak tersentuh update.

## Mulai cepat

```sh
keya provider        # menu provider → Tambah provider
```

Wizard akan menanyakan empat hal:

1. **Nama provider** — bebas, mis. `utama`.
2. **baseURL** — alamat endpoint OpenAI-compatible, mis.
   `https://api.example.com/v1` atau `http://127.0.0.1:11434/v1` untuk
   layanan lokal.
3. **API key** — input tersembunyi, tidak pernah tampil di layar.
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
keya run "tambah fungsi halo di app.js dan tes" --yolo
```

---

## Perintah

### CLI

| Perintah | Fungsi |
|---|---|
| `keya` | REPL interaktif (tampilan simpel) |
| `keya run "<prompt>"` | Sekali jalan, non-interaktif (write/bash butuh `--yolo`) |
| `keya provider` | Menu interaktif provider (non-TTY: daftar + bantuan) |
| `keya provider list` | Daftar provider (nama, model, yang aktif) |
| `keya provider add` | Wizard tambah provider (`--name --base-url --api-key --model` untuk non-interaktif) |
| `keya provider use [nama]` | Jadikan provider aktif (tanpa nama: pilih pakai panah) |
| `keya provider rename <lama> <baru>` | Ganti nama provider |
| `keya provider remove [nama]` | Hapus provider (`--force` untuk yang aktif) |
| `keya skill` | Tanpa subcommand: daftar skill + bantuan subcommand |
| `keya skill list` | Daftar skill terpasang (global + project) |
| `keya skill show <nama>` | Tampilkan isi skill |
| `keya skill add <folder\|url-git> [--force]` | Pasang skill ke `~/.keya/skills` |
| `keya skill remove <nama> [--force]` | Hapus skill global |
| `keya models` | Daftar model dari provider aktif |
| `keya doctor` | Cek kesehatan config/provider/skills/lingkungan (read-only) |
| `keya config` | Tampilkan semua provider (API key ter-mask) |
| `keya --help` / `keya -h` | Bantuan (hanya sebagai argumen pertama) |
| `keya --version` / `keya -v` | Versi (hanya sebagai argumen pertama) |

| Opsi | Fungsi |
|---|---|
| `--plan` | Mode read-only (write/edit/bash ditolak; web minta izin) |
| `--yolo` | Lewati semua gate izin (shell penuh — baca peringatan di bawah) |
| `--dashboard` | Dashboard TUI full-screen |
| `--model <nama>` | Override model untuk sesi ini |
| `--simple` | Diterima, no-op (simpel memang default) |

### Slash command di REPL

| Perintah | Fungsi |
|---|---|
| `/help` | Bantuan |
| `/provider [nama]` | Pilih/ganti provider aktif (menu panah; pipa: picker bernomor) — tersimpan di config |
| `/model [nama]` | Pilih/ganti model (menu panah + filter ketik; nama asing ditolak + saran) — tersimpan di config |
| `/models` | Alias `/model`: buka picker model (pipa: daftar ringkas bernomor) |
| `/skills` | Menu skill terpasang (panah ↑↓, Enter = muat) |
| `/skill [nama]` | Muat skill manual untuk giliran berikut |
| `/theme [nama\|nomor]` | Tema: `default` / `matrix` / `mono` / `sunset` (tanpa argumen: pilih nomor/nama) — tersimpan di config |
| `/steps [n]` | Batas langkah tool per giliran (default 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) — tersimpan di config |
| `/markdown [on\|off]` | Render markdown penuh di jawaban — tersimpan di config |
| `/syntax [on\|off]` | Syntax highlighting blok kode + diff — tersimpan di config |
| `/treediff [on\|off]` | Mini-diff isi baris berubah di tree eksekusi — tersimpan di config |
| `/expand [file]` · `/full [file]` | Diff perubahan terakhir tampil penuh (hanya sesi ini) |
| `/doctor` | Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git |
| `/checkpoint [nama\|file…]` | Snapshot file untuk `/rollback` |
| `/checkpoints` | Daftar checkpoint tersimpan |
| `/checkpoint hapus <nomor\|id>` | Hapus checkpoint (argumen wajib) |
| `/rollback [id]` | Balikkan file ke checkpoint (default terakhir) |
| `/cost` | Rincian tokens sesi per model+provider (subagent berlabel `subagent:<nama>`) |
| `/context` | Estimasi konteks per kategori + persen window bila diketahui |
| `/commands` | Daftar custom command + status trust/bentrok |
| `/rules` | Daftar rules + status aktif |
| `/agents` | Daftar subagent + status trust |
| `/hooks` | Daftar hook + status trust |
| `/trust [semua\|<jenis>/<nama>\|<nama>]` | Izinkan command/rule/agent/hook/skill/instruksi/server MCP project — jenis: `commands`/`rules`/`agents`/`hooks`/`skills`/`instruksi`/`mcp` (tanpa argumen: yang menunggu izin) |
| `/<nama> [argumen]` | Custom command dari `.keya/commands/<nama>.md` |
| `/bg <perintah>` | Jalankan perintah bash di background |
| `/jobs` · `/job <id>` · `/job stop <id>` | Daftar / output / hentikan tugas background |
| `/undo` | Pulihkan perubahan file terakhir |
| `/diff` | Daftar file berubah sesi ini |
| `/revert <nomor\|path>` | Kembalikan file ke isi sebelum sesi ini |
| `/compact` | Ringkas riwayat sesi (hemat konteks) |
| `/copy` | Salin jawaban terakhir ke clipboard |
| `/notify [on\|off]` | Notifikasi Termux sesudah giliran |
| `/save` | Simpan sesi |
| `/resume` · `/sessions` | Pilih & muat sesi tersimpan |
| `/rewind [n] [--files]` | Mundur n giliran percakapan (default 1); `--files` sekalian rollback file ke checkpoint bersesuaian |
| `/branch [nama]` | Fork sesi jadi sesi baru (asal utuh), lanjut di branch |
| `/goal <kondisi> [--check "<perintah>"] [--max N]` | Loop sampai `GOAL_DONE` + check exit 0 (default maks 10 iterasi) |
| `/goal` · `/goal clear` | Status goal / batalkan goal |
| `/review [provider/model]` | Review read-only git diff staged+unstaged |
| `/mcp` | Daftar server MCP + tool + status trust |
| `/worktree [new <nama>\|list\|rm <nama> [--force] [--branch]]` | Git worktree Keya di `.keya/worktrees/<nama>` |
| `/clear` | Bersihkan sesi |
| `/plan` · `/build` · `/yolo` | Ganti mode izin |
| `/exit` · `/quit` | Keluar |

Preferensi `/theme`, `/steps`, `/markdown`, `/syntax`, `/treediff`
(plus `/notify`, `/provider`, `/model`) tersimpan di config; bila
tulis config gagal, hasilnya menyebut `⚠ tidak tersimpan` dan pilihan
berlaku sesi ini saja — tidak diklaim tersimpan.

`Ctrl+C` membatalkan request yang sedang berjalan (termasuk membunuh proses
`bash` yang sedang jalan), bukan langsung keluar.

---

## Skills

Skill adalah instruksi kerja tersimpan yang bisa dipakai ulang: satu folder
berisi `SKILL.md` dengan frontmatter sederhana.

```markdown
---
name: rapikan-commit
description: Pakai saat user minta commit dirapikan atau pesan commit ditulis ulang.
---

# Rapikan commit

1. Baca `git status` dan `git diff` dulu.
2. Kelompokkan perubahan per topik, satu commit per topik.
3. Pesan commit: awalan jenis perubahan + ringkasan satu baris.
```

- **Lokasi** — global di `~/.keya/skills/<nama>/SKILL.md`, khusus project
  di `.keya/skills/<nama>/SKILL.md` (project menang bila nama sama,
  sesudah dipercaya: skill project wajib `/trust skills/<nama>` dulu —
  sebelum itu tidak masuk indeks, tidak bisa dimuat, dan tidak menimpa
  skill global bernama sama; statusnya tampil di `/skills`).
  Maks 200 skill terindeks, `SKILL.md` maks 256KB; yang bermasalah
  (terlalu besar, symlink menunjuk keluar folder skills) dilewati dan
  dilaporkan di daftar skill.
- **Muat hemat tokens** — system prompt hanya memuat indeks ringkas
  (nama + deskripsi pendek). Bila tugasmu cocok dengan deskripsi sebuah
  skill, keya memanggil tool `load_skill` sebelum bekerja dan mengikuti
  isinya; skill yang sama tidak dimuat ulang dalam satu sesi. Kamu juga
  bisa memuat manual lewat `/skills` (menu panah) atau `/skill <nama>`.
- **Pasang skill** — dari CLI:

  ```sh
  keya skill add ./folder-skill-saya
  keya skill add https://example.com/repo-skill.git
  keya skill list
  keya skill remove rapikan-commit
  ```

  Repo git yang berisi banyak skill (di root atau subfolder satu level)
  akan menawarkan pilihan. Folder `.git`/`node_modules` tidak ikut
  tersalin, total maks 5MB, nama duplikat ditolak kecuali `--force`.
  Sumber git hanya `https://…`, `ssh://…`, atau `git@host:path` —
  skema lain (`http://`, `git://`, `file://`, transport helper
  `ext::…`) dan awalan `-` ditolak sebelum git dipanggil; folder lokal
  tetap boleh. Clone dibatasi **selama unduhan**: maks 50MB dan
  120 detik — melewati batas, proses git dibunuh dan folder
  sementara dibersihkan, tidak ada skill setengah terpasang.
- **Disuruh pasang sendiri** — di dalam sesi kamu juga bisa menyuruh keya
  langsung, misalnya: *"pasang skill dari folder `./skill-baru` lalu
  pakai untuk tugas ini"* atau *"pasang skill dari
  https://example.com/repo-skill.git"*. Keya memakai tool
  `install_skill` (tunduk gate izin seperti tool tulis lain: mode `ask`
  meminta persetujuanmu dulu, `--plan` menolak), lalu skill barunya
  langsung bisa dimuat tanpa restart.
- Isi skill adalah konteks/instruksi kerja dari file lokalmu sendiri —
  bukan izin tool. Gate `ask`/`plan`/`yolo` tetap berlaku apa adanya.

## Custom commands & rules

### Custom commands

Satu file markdown = satu slash command. Isi file adalah template
prompt; nama file (tanpa `.md`) adalah nama command-nya:

```markdown
<!-- .keya/commands/review.md -->
---
description: Review file dengan fokus tertentu
argument-hint: "[file] [fokus]"
mode: plan
---

Review $1 dengan fokus $ARGUMENTS. Baca filenya dulu, laporkan temuan
per tingkat keparahan, jangan mengubah apa pun.
```

Lalu di REPL: `/review app.js keamanan` — atau sekali jalan:
`keya run "/review app.js keamanan"`.

- **Lokasi** — project di `.keya/commands/<nama>.md`, global di
  `~/.keya/commands/<nama>.md`; project menang bila nama sama
  **sesudah dipercaya** — yang belum dipercaya tidak menimpa/
  mematikan command global bernama sama. Nama
  hanya huruf/angka/`-`/`_`. Nama yang bentrok dengan builtin
  (`/help`, `/model`, …) kalah: builtin yang jalan, dan `/commands`
  menandai bentroknya. Daftar lengkap + status: `/commands`.
- **Placeholder** — `$ARGUMENTS` = seluruh argumen apa adanya,
  `$1`–`$9` = argumen posisional (argumen berkutip `"dua kata"` dihitung
  satu; yang tidak ada jadi kosong). Template tanpa placeholder tetap
  menerima argumen: ditempel di akhir prompt, tidak hilang diam-diam.
  Token `@file` di template tetap diekspansi seperti prompt biasa.
- **Frontmatter** (semua opsional) — `description` dan `argument-hint`
  untuk daftar `/commands`; `model` dan `mode` (`ask`/`plan`/`yolo`)
  berlaku untuk giliran command itu saja lalu dipulihkan (mode tidak
  valid ditolak, tidak diam-diam jalan di mode lain). Mode command
  hanya boleh **menurunkan** izin relatif mode sesi saat ini
  (`plan` < `ask` < `yolo`): command `mode: yolo` di sesi `plan`/`ask`
  tetap jalan di mode sesi dengan catatan jujur, tidak pernah
  menaikkan izin; `agent`
  mendelegasikan prompt hasil substitusi ke subagent bernama itu
  (lihat [Subagent & hooks](#subagent--hooks)) — `model` command
  menang atas model definisi agent untuk giliran itu, `mode` diwarisi
  anak. Agent tidak ditemukan / agent project belum dipercaya =
  command ditolak jujur, tidak jalan sebagai prompt biasa.
- Kotak `You` menampilkan yang kamu ketik (`/review app.js keamanan`),
  riwayat sesi menyimpan prompt hasil ekspansi.

### Rules

Instruksi kerja yang selalu ikut, tanpa perlu diulang tiap sesi:

```markdown
<!-- ~/.keya/rules/gaya.md — tanpa paths: selalu aktif -->
Jawab ringkas dalam Bahasa Indonesia. Commit message satu baris.
```

```markdown
<!-- .keya/rules/js.md — path-scoped -->
---
paths:
  - "**/*.js"
  - "src/**/*.ts"
---

Tanpa semicolon. Fungsi baru wajib ada test-nya.
```

- **Tanpa `paths`** — rule selalu aktif: isinya masuk system prompt
  tiap giliran.
- **Dengan `paths`** — rule path-scoped: disuntikkan ke konteks saat
  tool (`read_file`/`write_file`/`edit_file`/`list_dir`/`grep_search`)
  menyentuh file yang cocok dengan glob-nya, **sekali per sesi per
  rule**, dilampirkan ke hasil tool itu supaya model membacanya sebelum
  langkah berikutnya (hanya sesudah tool itu sukses; path
  dinormalisasi, absolut di dalam project cocok, di luar project
  tidak). `paths` boleh list YAML, list koma
  (`paths: "**/*.css, **/*.scss"`), atau inline (`paths: ["**/*.md"]`).
  Glob mendukung `**`, `*`, `?`, `{a,b}`; pola tanpa `/` (mis. `*.md`)
  cocok dengan basename di folder mana pun.
- **Lokasi** — project `.keya/rules/<nama>.md`, global
  `~/.keya/rules/<nama>.md`; project menang bila nama sama
  **sesudah dipercaya** — yang belum dipercaya tidak menimpa rule
  global bernama sama, maks 64KB per file. Daftar + status: `/rules`.
- Isi rule adalah konteks/instruksi kerja, bukan izin tool — gate
  `ask`/`plan`/`yolo` tetap berlaku apa adanya.

### Trust: command, rule, agent, hook, skill, instruksi & server MCP project

> [!IMPORTANT]
> File di `.keya/` milik project — plus `AGENTS.md`/`KEYA.md` di root
> project — adalah prompt/kode pihak ketiga: repo asing bisa
> menyelipkannya. Karena itu command/rule/agent/hook/skill/instruksi/
> server MCP **project** tidak aktif sebelum kamu mengizinkannya secara
> eksplisit.


- Saat start, keya menyebut yang belum dipercaya; `/commands`,
  `/rules`, `/agents`, `/hooks`, `/skills`, dan `/mcp` menandainya.
  `AGENTS.md`/`KEYA.md` yang belum dipercaya tidak masuk system
  prompt sama sekali (maks 64KB per file sesudah dipercaya, kelebihan
  dipotong dengan penanda).
- Di terminal interaktif, menjalankan command/agent project pertama
  kali meminta izin dulu. Di pipa/non-interaktif yang belum dipercaya
  **ditolak** dengan pesan jujur, tidak jalan diam-diam. Hook project
  yang belum dipercaya tidak jalan sama sekali, dan server MCP project
  yang belum dipercaya **tidak di-start** (tool-nya tidak terekspos).
- Izin eksplisit lewat `/trust <nama>`, `/trust commands/<nama>`,
  `/trust rules/<nama>`, `/trust agents/<nama>`, `/trust hooks`,
  `/trust skills/<nama>`, `/trust instruksi/AGENTS.md` (alias
  `/trust AGENTS.md` / `/trust agents-md`), `/trust mcp/<nama>`, atau
  `/trust semua` sesudah kamu membaca isinya. Kepercayaan dicatat
  sebagai **hash isi file** di `~/.keya/trust.json` (mode `0600`):
  isi berubah = hash beda = tanya lagi. Untuk server MCP hash-nya per
  entri server, jadi mengubah server lain tidak menggugurkan trust
  server ini. Symlink yang menunjuk keluar foldernya selalu ditolak.
- File global di `~/.keya/` milikmu sendiri, tidak perlu trust.

## Subagent & hooks

### Subagent

Satu file markdown = satu definisi agent. Isi file adalah system
prompt agent; frontmatter-nya opsional:

```markdown
<!-- .keya/agents/reviewer.md -->
---
description: Review kode, read-only
model: nama-model-cepat
tools: [read_file, grep_search, git_diff]
---

Kamu reviewer kode. Baca file yang disebut, cari bug dan risiko
keamanan, laporkan temuan per tingkat keparahan. Jangan mengubah apa
pun.
```

Model induk mendelegasikan lewat tool **`spawn_agent`**
(`{agent?, task, model?}`) — atau kamu lewat custom command
berfrontmatter `agent: reviewer`. Anak jalan dengan **konteks bersih**
(system prompt definisi + tugas saja, tidak melihat percakapan induk)
dan induk hanya menerima **laporan akhir + ringkasan langkah/tokens**,
jadi konteks induk tetap ramping.

- **Lokasi** — project `.keya/agents/<nama>.md`, global
  `~/.keya/agents/<nama>.md`; project menang bila nama sama. `name`
  frontmatter menang atas nama file. Daftar + status trust: `/agents`.
  Agent terpercaya dikenalkan ke model di system prompt.
- **Frontmatter** — `description` untuk daftar/indeks; `provider`
  (nama provider di config) dan `model` memilih provider/model anak
  (argumen `model` saat spawn menang atas keduanya); `tools` adalah
  **allowlist** tool anak (list YAML/koma/inline; `tools: []` = tanpa
  tool sama sekali; nama tool asing = error jujur, spawn ditolak).
  Tanpa `tools` — dan tanpa definisi agent sama sekali (`spawn_agent`
  hanya dengan `task`) — anak memakai **tool default aman** read-only:
  `read_file`, `list_dir`, `glob`, `grep_search`, `git_status`,
  `git_diff`, `list_skills`, `load_skill`, `web_search`, `web_fetch`,
  `ask_user`.
- **Keamanan** — `spawn_agent` selalu dicabut dari anak (**kedalaman
  maks 1**, ditegakkan di daftar tool dan saat eksekusi, allowlist pun
  tidak bisa mengembalikannya). Gate izin + mode sesi **diwarisi**:
  mode `plan` induk = anak read-only, mode `ask` = tool tulis anak
  tetap minta izin (berlabel `[subagent <nama>]`). Agent project wajib
  `/trust agents/<nama>` sebelum spawn pertama; global tanpa trust.
- **Biaya** — tokens anak masuk `/cost` sebagai baris terpisah berlabel
  `subagent:<nama>`, persisten per sesi seperti baris induk.

### Hooks

Perintah shell yang jalan pada event sesi, didefinisikan di
`.keya/hooks.json` (project) dan/atau `~/.keya/hooks.json` (global) —
keduanya jalan, global dulu lalu project:

```json
{
  "hooks": {
    "SessionStart": [{ "command": "echo sesi mulai >> .keya/hook.log" }],
    "PreToolUse": [
      { "matcher": "bash", "command": "./cek-bash.sh", "timeout": 5 },
      { "matcher": "^(write|edit)_file$", "command": "./cek-tulis.sh" }
    ],
    "PostToolUse": [{ "command": "./catat-tool.sh" }],
    "Stop": [{ "command": "echo giliran selesai >> .keya/hook.log" }]
  }
}
```

- **Event** — `SessionStart` sekali per sesi sebelum giliran pertama;
  `PreToolUse` sebelum tool jalan; `PostToolUse` sesudah tool yang
  benar-benar jalan; `Stop` di akhir tiap giliran (payload membawa
  `status`: `selesai`/`gagal`/`dibatalkan`/`batas-langkah`). Hook juga
  berlaku untuk tool subagent.
- **`matcher`** (Pre/PostToolUse saja) — pola nama tool: glob sederhana
  bila mengandung `*`/`?` (`write_*`), selain itu regex
  (`^(write|edit)_file$`); tanpa matcher = semua tool.
- **Blokir PreToolUse** — exit nonzero, atau stdout JSON
  `{"decision":"block","reason":"..."}`: tool tidak jalan dan alasannya
  disampaikan ke model apa adanya. Hook yang **timeout/error tidak
  memblokir dan tidak menjatuhkan sesi** — hanya blokir eksplisit yang
  menghentikan tool; kegagalannya dicatat sebagai catatan jujur.
- **Input stdin** — JSON `{event, tool, args, cwd, session_id, mode}`
  (PostToolUse tambahan `result` ringkas + `is_error`; Stop tambahan
  `status`). `args` diringkas: nilai besar dipotong, field bernama
  rahasia (`apiKey`, `token`, …) disembunyikan — API key tidak pernah
  diteruskan ke hook, termasuk lewat environment.
- **`timeout`** — detik, default 10, maks 60. Perintah jalan via
  `/bin/sh -c` di folder project.
- **Trust** — `hooks.json` project adalah kode pihak ketiga: tidak
  jalan sebelum `/trust hooks` (hash isi file); global milikmu sendiri
  langsung jalan. Daftar + status: `/hooks`; `/doctor` juga
  menampilkan hook/agent terpasang + status trust-nya.

## Rewind, branch, goal & review

### `/rewind [n] [--files]` dan `/branch [nama]`

File sesi (`~/.keya/sessions/*.json`) menyimpan snapshot riwayat pesan
per giliran user (format v2: `{version, messages, snapshots, branch?}`,
maks 50 snapshot terakhir). Sesi format lama (array pesan polos) tetap
bisa di-`/resume` — snapshotnya diturunkan dari batas pesan user, lalu
termigrasi aditif saat disimpan lagi.

- `/rewind` mundur 1 giliran, `/rewind 3` mundur 3 giliran. `n` tidak
  valid atau melewati awal sesi ditolak jujur, tidak ada yang diubah.
  Token sesi yang sudah terpakai tidak kembali.
- File **tidak** pernah di-rollback diam-diam. Bila ada checkpoint
  bersesuaian (checkpoint manual yang dibuat di titik tujuan, atau
  checkpoint otomatis pre-image giliran yang dimundurkan), terminal
  interaktif menawarkannya; di pipa rollback file hanya terjadi dengan
  flag eksplisit `/rewind [n] --files`. Di mode `plan`, `--files`
  ditolak (read-only). Tanpa checkpoint bersesuaian, itu disebut
  apa adanya — buat `/checkpoint` sebelum giliran berisiko.
- `/branch [nama]` mem-fork sesi sekarang jadi file sesi baru
  (`…-branch-<nama>.json`, tampil berlabel `[branch <nama>]` di
  picker `/resume`) dan melanjutkan di branch itu; file asal utuh
  dan bisa dimuat lagi lewat `/resume`.

### `/goal <kondisi> [--check "<perintah>"] [--max N]`

Loop giliran untuk satu kondisi selesai, misalnya
`/goal semua tes hijau --check "npm test" --max 5`:

- Selesai hanya bila model mengakhiri jawaban dengan baris persis
  `GOAL_DONE` **dan** perintah `--check` (bila ada) exit 0. Check
  gagal diteruskan outputnya ke iterasi berikut; check lulus tanpa
  `GOAL_DONE` juga belum cukup.
- Batas: `--max N` iterasi (default 10, maks 50) dan budget tokens
  loop 200.000 tokens sesi (atur `KEYA_GOAL_TOKEN_BUDGET`). Status
  tampil di baris status (`goal <iterasi>/<maks>`) dan tiap iterasi
  dicatat. `Ctrl+C` berhenti bersih.
- Perintah check lewat gate izin yang sama seperti `bash`: mode
  `ask` interaktif ditanya sekali, `ask` non-interaktif menolak
  jujur (pakai `--yolo`), mode `plan` menolak `--check`.
- `/goal` tanpa argumen = status goal aktif/terakhir, `/goal clear`
  menghapusnya. Hasil akhir selalu jujur: tercapai, mentok iterasi,
  check gagal, mentok budget tokens, atau dibatalkan.

### `/review [provider/model]`

Review read-only atas `git diff` staged + unstaged oleh subagent
konteks bersih: tool-nya dibatasi allowlist read-only
(`read_file`/`list_dir`/`glob`/`grep_search`/`git_status`/`git_diff`)
dan gate-nya dipaksa `plan` di semua mode — file tidak diubah, dan
mode `plan` tetap boleh menjalankan review.

- Tanpa argumen, provider kedua dari config (dengan modelnya) dipakai
  bila ada — cross-model sungguhan. Satu provider saja = model yang
  sama dengan konteks bersih, dilabeli jujur **bukan cross-model**.
- `/review provider/model` memilih eksplisit; segmen pertama yang
  bukan nama provider dianggap nama model utuh di provider aktif
  (nama model sering mengandung `/`).
- Repo bersih dilaporkan "tidak ada diff" tanpa memanggil model;
  bukan repo git ditolak jujur. File untracked tidak masuk diff dan
  disebut. Diff besar dipotong (maks 60.000 karakter) dengan catatan.
- Temuan bernomor tingkat keparahan `[TINGGI]`/`[SEDANG]`/`[RENDAH]`,
  masuk riwayat sebagai pesan assistant supaya giliran berikut bisa
  menindaklanjutinya; biaya masuk `/cost` berlabel `review`.

## MCP & worktree

### Server MCP (`.keya/mcp.json` + `~/.keya/mcp.json`)

Keya bisa memakai tool dari server eksternal lewat protokol MCP
(stdio, JSON-RPC 2.0 newline-delimited). Config project di
`.keya/mcp.json`, global di `~/.keya/mcp.json` (project menang bila
nama sama — versi project tetap wajib trust):

```json
{
  "servers": {
    "catatan": {
      "command": "node",
      "args": ["server-catatan.js"],
      "env": { "CATATAN_DIR": "/data/catatan" },
      "timeout": 30
    }
  }
}
```

- `command` + `args` dijalankan langsung tanpa shell; `env` opsional
  diteruskan ke server; `timeout` per panggilan dalam detik (default
  30, maks 300). Entri rusak dilewati + dilaporkan di `/mcp`, server
  lain tetap jalan.
- Tool server terekspos ke model sebagai `mcp__<server>__<tool>`
  (nama disanitasi ke huruf/angka/`-`/`_`), skema parameternya dari
  `inputSchema` server. Server di-start malas (giliran pertama yang
  membutuhkannya atau `/mcp`), handshake `initialize` +
  `notifications/initialized` + `tools/list`, lalu `tools/call`.
- **Gate izin sama seperti tool tulis**: mode `ask` prompt per
  panggilan (nama tool + argumen tampil), mode `plan` **menolak
  semua tool MCP** — server eksternal tidak bisa dibuktikan
  read-only, jadi diperlakukan berbahaya secara default — dan
  `run` non-interaktif menolak tanpa `--yolo`.
- **Trust**: server project adalah perintah pihak ketiga; tidak
  di-start sebelum `/trust mcp/<nama>` (hash per entri config,
  config berubah = trust lagi). Global milikmu sendiri, tanpa trust.
- **Env anak bersih**: hanya variabel dasar (`PATH`, `HOME`, `LANG`,
  `TERM`, `TMPDIR`, `USER`, `SHELL`) + `env` eksplisit config.
  API key provider tidak pernah bocor ke server MCP.
- Server mati/error/timeout dilaporkan jujur sebagai error tool,
  sesi tidak jatuh; panggilan berikut mencoba start ulang. Proses
  server dibersihkan saat keya keluar. `/mcp` mendaftar server +
  tool + status; `/doctor` memeriksa config + status trust tanpa
  men-start server.
- Subagent hanya menerima tool MCP yang disebut eksplisit di
  allowlist `tools:` definisinya (nama penuh `mcp__<server>__<tool>`);
  tool default aman tidak memuat MCP.

### Worktree (`/worktree` + isolasi subagent)

- `/worktree new <nama>` membuat git worktree di
  `.keya/worktrees/<nama>` dengan branch `keya/<nama>`, dari `HEAD`
  (perubahan belum commit di folder utama tidak ikut). Nama
  divalidasi ketat (huruf/angka/`-`/`_`/`.`, tanpa `../`/spasi).
  Nama/branch yang sudah ada ditolak jujur; bukan repo git ditolak.
  Tambahkan `.keya/worktrees/` ke `.gitignore` supaya folder utama
  tidak terlihat kotor.
- `/worktree list` mendaftar worktree Keya + branch + status
  bersih/kotor. `/worktree rm <nama>` menolak worktree kotor tanpa
  `--force`; branch hanya dihapus dengan `--branch` eksplisit
  (`git branch -d` — branch belum merge dipertahankan + dilaporkan,
  tidak dipaksa). Mode `plan` menolak `new`/`rm`. Sesi utama tidak
  pernah berpindah folder.
- **Isolasi subagent**: tool `spawn_agent` dengan
  `isolation: "worktree"` menjalankan anak di worktree baru
  (`.keya/worktrees/sub-<agent>-<acak>`, branch `keya/...`): cwd anak
  = worktree, tool file anak terkurung di sana oleh guard path yang
  sama, `bash` anak mulai di sana (bash tetap shell penuh — batasnya
  sejauh mekanisme yang ada). Laporan anak menyebut path + branch;
  worktree **tidak dihapus otomatis** — kamu yang meninjau, merge,
  lalu `/worktree rm <nama>`. Membuat worktree adalah aksi tulis:
  mode `plan` menolak, mode `ask` interaktif meminta izin sekali,
  non-interaktif menolak tanpa `--yolo`. Allowlist tool anak tetap
  berlaku (agent tanpa definisi tetap read-only, walau terisolasi).

## Search internet

Keya punya akses internet lewat dua tool, tanpa API key dan tanpa
dependensi tambahan:

- **`web_search`** — mencari di web dan mengembalikan daftar hasil
  (judul, URL asli, snippet). Pakai untuk info terkini, dokumentasi,
  atau mencari sumber skill/repo, misalnya: *"search skill caveman di
  internet lalu pasang"*.
- **`web_fetch`** — mengambil isi halaman `http`/`https` sebagai teks
  terbaca (script/style/navigasi dibuang, maks ~12.000 karakter dengan
  penanda bila terpotong).

Keya mengutip URL sumber di jawabannya, dan bila pencarian gagal ia
melaporkan kegagalannya apa adanya — hasil tidak dikarang.

- **Izin** — di mode `ask` dan `plan` setiap panggilan
  `web_search`/`web_fetch` meminta persetujuanmu dulu (query/URL tampil
  di prompt izin; web mengakses internet, jadi `plan` tidak bebas);
  `plan` non-interaktif menolak, `yolo` langsung jalan. Menjawab `a`
  hanya menyalakan auto untuk kategori web, bukan tool lain.
- **Anti-SSRF** — alamat privat/lokal/reserved (`127.0.0.1`, `10/8`,
  `172.16/12`, `192.168/16`, link-local, CGNAT, `localhost`, `*.local`,
  IPv6 loopback/ULA/link-local/mapped, dan sejenisnya) ditolak sebelum
  fetch, termasuk hostname yang resolve DNS ke alamat privat dan tujuan
  redirect (diikuti manual maks 5 hop, tiap hop divalidasi).
- **Matikan** — `"webSearch": false` di `config.json` atau
  `KEYA_WEB_SEARCH=0`; kedua tool hilang dari daftar dan keya tidak
  lagi mengaku punya akses internet.
- **Batas jujur** — pencarian memakai endpoint HTML publik mesin pencari
  (Bing, lalu DuckDuckGo sebagai fallback), bukan API resmi. Format
  halaman hasil bisa berubah dan akses bisa diblokir/dibatasi
  sewaktu-waktu oleh penyedianya; dari jaringan tertentu endpoint bisa
  tidak terjangkau sama sekali. Halaman yang butuh JavaScript/login
  mungkin tidak menghasilkan teks terbaca lewat `web_fetch`.

## Pertanyaan pilihan

Kalau ada keputusan yang memang milikmu — pilihan fitur, pendekatan,
konfirmasi arah — keya tidak menebak: ia memanggil tool `ask_user` dan
pertanyaannya tampil sebagai kotak tanya di dalam kotak giliran (di
dashboard: di panel EKSEKUSI). Satu pertanyaan per panggilan, 2–8 opsi
konkret, selalu ada opsi **Lainnya…** untuk jawaban bebas kecuali model
mematikannya.

Pilihan tunggal (radio) — panah ↑↓/j/k, Enter memilih, angka langsung
memilih:

```
╭─ ? keya bertanya ───────────────────────────────╮
│ Pakai pendekatan yang mana?                      │
│ ❯ (•) 1. Cepat  — patch minimal                  │
│   ( ) 2. Rapi   — refactor sekalian              │
│   ( ) 3. Lainnya…  — isi jawaban sendiri         │
│ ↑↓ gerak · Enter pilih · angka langsung · Esc batal │
╰──────────────────────────────────────────────────╯
```

Pilihan centang (`multi`) — spasi mencentang/melepas, Enter mengirim
semua yang tercentang (minimal satu):

```
│ Fitur mana saja yang ditambahkan?                │
│ ❯ [✓] 1. Search internet                         │
│   [ ] 2. Skills                                  │
│   [✓] 3. Syntax highlighting                     │
│   [ ] 4. Lainnya…  — isi jawaban sendiri         │
│ ↑↓ gerak · spasi centang · Enter kirim · Esc batal │
```

Sesudah dijawab, kotak tanya menyusut jadi satu baris ringkasan di tree
eksekusi, misalnya `╰─ ? Pakai pendekatan yang mana? → Cepat ✓`.
Esc/Ctrl+C membatalkan pertanyaan saja (sesi dan giliran lanjut; keya
diberi tahu jujur bahwa tidak ada jawaban, bukan dikarang). Di pipa /
`run` tanpa TTY pertanyaan tidak ditampilkan dan tidak menggantung —
keya memutuskan sendiri atau bertanya lewat teks. `ask_user` selalu
boleh di mode `ask`/`plan`/`yolo`: ini bertanya, bukan aksi, jadi tidak
ada prompt izin tambahan.

---

## Konfigurasi

Semua state lokal ada di `~/.keya/`:

| Path | Isi |
|---|---|
| `~/.keya/config.json` | Provider, tema, dan preferensi (mode `0600`) |
| `~/.keya/sessions/` | Sesi tersimpan (satu file per sesi, plus sidecar `<file>.cost` rincian tokens) |
| `~/.keya/backups/` | Backup config dari menu provider |
| `~/.keya/undo/` | Stack undo write/edit per folder project |
| `~/.keya/checkpoints/` | Snapshot checkpoint (maks 20 / 50MB) |
| `~/.keya/history` | Riwayat input REPL (maks 500 baris) |
| `~/.keya/skills/` | Skill global (satu folder per skill, berisi `SKILL.md`) |
| `.keya/skills/` | Skill khusus project (menang atas global bila nama sama; wajib `/trust`) |
| `~/.keya/commands/` | Custom command global (`<nama>.md` = `/<nama>`) |
| `.keya/commands/` | Custom command project (menang atas global; wajib `/trust`) |
| `~/.keya/rules/` | Rules global (selalu aktif / path-scoped) |
| `.keya/rules/` | Rules project (menang atas global; wajib `/trust`) |
| `~/.keya/agents/` | Definisi subagent global (`<nama>.md`) |
| `.keya/agents/` | Definisi subagent project (menang atas global; wajib `/trust`) |
| `~/.keya/hooks.json` | Hooks global (SessionStart/PreToolUse/PostToolUse/Stop) |
| `.keya/hooks.json` | Hooks project (wajib `/trust hooks`) |
| `~/.keya/trust.json` | Hash command/rule/agent/hook/skill/instruksi/server MCP project yang sudah dipercaya (mode `0600`) |
| `~/.keya/mcp.json` | Server MCP global (`{servers:{nama:{command,args,env,timeout}}}`) |
| `.keya/mcp.json` | Server MCP project (wajib `/trust mcp/<nama>`) |
| `.keya/worktrees/` | Git worktree Keya (`/worktree`, isolasi subagent) |
| `AGENTS.md` / `KEYA.md` | Instruksi project di root (wajib `/trust instruksi/AGENTS.md`) |
| `~/.keya/config.json.bak` | Backup config lama saat migrasi format |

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

Kunci opsional: `theme`, `notify` (boolean), `maxSteps` (1–500),
`stripReasoning` (boolean), `markdown` (boolean), `syntaxHighlight`
(boolean), `treeDiff` (boolean), `treeDiffLines` (0–100, default 10;
0 = mini-diff mati), `checkpointAuto` (boolean, default nyala). Per
provider boleh ada `contextWindow` (angka tokens) dan/atau
`contextWindows` (peta nama model → angka) untuk persen + peringatan
di `/context`; tidak diisi = window tidak diketahui. Config lama
tanpa field-field ini tetap valid apa adanya. Config format lama
(flat) dimigrasi otomatis dengan backup `.bak`; config rusak menghentikan
proses dengan pesan jelas dan tidak pernah ditimpa diam-diam.

### Environment variable

| Variabel | Fungsi |
|---|---|
| `KEYA_PROVIDER` / `KEYA_BASE_URL` / `KEYA_API_KEY` / `KEYA_MODEL` | Override provider sesi ini |
| `KEYA_THEME` | Override tema |
| `KEYA_YOLO=1` / `KEYA_DASHBOARD=1` / `KEYA_SIMPLE=1` | Mode awal |
| `KEYA_NO_ANIM=1` | Matikan semua animasi (startup, spinner, menulis) |
| `KEYA_NO_BOX=1` | Tampilan lama berlabel `You ❯` / `keya ❯` |
| `KEYA_NO_BAR=1` | Matikan status bar/line |
| `KEYA_BAR=sticky\|line` | Paksa mode status (default: line di Termux, sticky di terminal lain) |
| `KEYA_DIFF=side\|stack` | Paksa diff izin berdampingan / bertumpuk |
| `KEYA_MARKDOWN=0\|1` | `0` = matikan render markdown (pipa selalu markdown mentah) |
| `KEYA_SYNTAX=0\|1` | `0` = matikan syntax highlighting (kode tampil polos) |
| `KEYA_TREE_DIFF=0\|1` | `0` = matikan mini-diff isi baris berubah di tree (hitungan saja) |
| `KEYA_MAX_STEPS` | Batas langkah tool per giliran (berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) |
| `KEYA_STRIP_REASONING=0\|1` | `0` = jangan saring blok `<think>` yang bocor ke jawaban |
| `KEYA_WEB_SEARCH=0\|1` | `0` = matikan tool `web_search`/`web_fetch` |
| `KEYA_NOTIFY=0\|1` | Paksa notifikasi Termux sesi ini |
| `KEYA_CHECKPOINT_AUTO=0\|1` | `0` = matikan checkpoint otomatis giliran edit besar |
| `KEYA_CONTEXT_WINDOW` | Override context window untuk `/context` (angka tokens) |
| `KEYA_GOAL_TOKEN_BUDGET` | Budget tokens loop `/goal` (default 200000) |
| `KEYA_IDLE_TIMEOUT_MS` | Timeout diam provider (default 60000) |
| `KEYA_STREAM_TIMEOUT_MS` | Timeout absolut satu respons streaming provider (default 900000) |

Env boolean (`KEYA_YOLO`, `KEYA_DASHBOARD`, `KEYA_SIMPLE`,
`KEYA_NO_ANIM`, `KEYA_NO_BOX`, `KEYA_NO_BAR`, dan yang bertanda
`0|1` di atas) hanya menerima persis `1` (aktif) atau `0`
(mati/balik ke config) — nilai lain diabaikan.

---

## Mode izin & keamanan

| Mode | Perilaku |
|---|---|
| `ask` (default REPL) | `write_file` / `edit_file` / `bash` / web / baca file rahasia minta izin dulu: `[y] ya · [n] tidak · [a] auto` — `a` hanya auto untuk kategori tool itu (web/tulis/bash/install/mcp/rahasia) |
| `--plan` | Read-only: write/edit/bash ditolak; web + baca file rahasia minta izin (non-interaktif ditolak) |
| `--yolo` | Semua tool langsung jalan — termasuk baca file rahasia (`.env`/kunci terkirim ke provider tanpa ditanya) |
| `run` non-interaktif | Write/bash ditolak kecuali `--yolo` |

- **Batas project** — semua tool file dikunci ke direktori kerja saat ini;
  target diselesaikan lewat `realpath`, jadi symlink yang menunjuk keluar
  tetap ditolak. Validasi diulang pada file yang benar-benar terbuka
  (fd, sebelum isi dibaca atau file dipotong untuk ditulis), jadi
  symlink yang ditukar di tengah jalan pun tertangkap. Sisa jujur:
  tanpa `/proc` (di luar Linux/Termux) pembuatan file baru masih punya
  jendela race kecil pada folder induk, dan `bash`/MCP/hook yang sudah
  kamu izinkan memang di luar guard ini.
- **File rahasia project** — `.env` (selain `.env.example` dkk), kunci
  (`*.pem`/`*.key`/`id_ed25519` dkk), kredensial, dan `.keya/mcp.json`
  tidak dibaca diam-diam: `read_file`/`grep_search` ke file itu minta
  izin kategori **rahasia** sendiri (mode `plan` ikut minta, pipa
  menolak, `--yolo` langsung jalan), grep umum melewatinya dengan
  catatan, dan lampiran `@.env` ditolak. Isi yang kamu izinkan tetap
  terkirim ke provider — izin itu keputusanmu.
- **Preview sebelum setuju** — gate izin menampilkan diff perubahan
  (maks 200 baris, dengan peringatan jujur bila terpotong).
- **Config terproteksi** — `~/.keya/config.json` ditulis mode `0600`,
  direktorinya `0700`; API key tidak pernah ditampilkan utuh di mana pun.
  Config yang JSON-nya valid tapi bukan objek (atau `providers` rusak)
  ditolak dengan pesan jelas dan tidak pernah ditimpa; field tak dikenal
  (mis. dari versi lebih baru) dipertahankan saat simpan.
- **Trust project** — command/rule/agent/hook/skill/server MCP di
  `.keya/` project plus `AGENTS.md`/`KEYA.md` adalah prompt/kode pihak
  ketiga: tidak aktif sebelum kamu
  mengizinkannya (`/trust`, tercatat per hash isi file di
  `~/.keya/trust.json`); isi berubah = tanya lagi, pipa/non-interaktif
  menolak yang belum dipercaya, dan symlink keluar folder ditolak.
  Mode `plan` tetap read-only apa pun isi command/rule/agent-nya, dan
  diwarisi subagent.
- **Subagent terbatas** — tool anak dibatasi allowlist definisi (tanpa
  definisi = read-only), `spawn_agent` dicabut dari anak (kedalaman
  maks 1), gate izin induk berlaku untuk anak.
- **MCP diperlakukan berbahaya** — tool server eksternal lewat gate
  izin tool tulis dan ditolak di mode `plan`; server project tidak
  di-start sebelum `/trust mcp/<nama>`; environment server hanya
  variabel dasar + `env` eksplisit config, tanpa API key provider.
- **Worktree terisolasi** — subagent `isolation: "worktree"` bekerja
  di `.keya/worktrees/<nama>` (branch `keya/<nama>`), folder utama
  tidak disentuh dan tidak berpindah; penghapusan worktree kotor
  butuh `--force`, branch hanya hilang dengan `--branch`.
- **Hooks tidak membocorkan rahasia** — payload stdin hook berisi args
  ringkas (nilai besar dipotong, field rahasia disembunyikan) dan
  environment hook tanpa API key.
- **Zero dependencies** — tidak ada kode pihak ketiga yang ikut jalan;
  permukaan serangannya Node.js, provider yang kamu pilih, dan jalur
  keluar yang kamu izinkan di bawah.
- **Data lokal** — config, sesi, dan riwayat tinggal di perangkatmu.
  Yang dikirim keluar: request ke provider yang kamu konfigurasi
  (prompt + konteks + hasil tool giliran itu). Pengecualian yang
  memang mengakses jaringan atas izinmu: `web_search`/`web_fetch`
  (query/URL ke mesin pencari/situs tujuan), `install_skill` dari URL
  git (clone repo sumber), server MCP yang kamu konfigurasi, serta
  perintah `bash`/hook yang kamu izinkan — isi yang mereka kirim
  adalah tanggung jawab perintah/server itu sendiri.

> [!WARNING]
> Mode `--yolo` mematikan semua gate izin, dan tool `bash` adalah
> **akses shell penuh** — setara menjalankan perintah sendiri sebagai
> user kamu. Batas project hanya berlaku untuk tool file, bukan untuk
> `bash`, dan `/undo` tidak mencakup perintah `bash`. Pakai `--yolo`
> hanya di project dan prompt yang kamu percaya.

---

## Arsitektur

```text
bin/keya.js            CLI + REPL + slash command + picker + subcommand provider
lib/agent.js           Streaming SSE, loop tool-calling, gate izin, subagent, renderer linear
lib/tools.js           Definisi + eksekusi tool, ringkasan gate berisi diff
lib/ui.js              Tema, gradasi, kotak, status bar/line, spinner, animasi
lib/markdown.js        Render markdown streaming (mode simpel + dashboard)
lib/highlight.js       Syntax highlighting tokenizer per bahasa (blok kode + diff)
lib/tui.js             Dashboard full-screen opsional
lib/prompt.js          Prompt interaktif zero-deps (panah, filter, input tersembunyi)
lib/ask.js             Pertanyaan pilihan ask_user (validasi, radio/centang, hasil)
lib/multiline.js       Input multi-baris (bracketed paste, Alt+Enter/Ctrl+J)
lib/provider-menu.js   Menu interaktif provider
lib/provider-wizard.js Wizard tambah provider
lib/skills.js          Discovery, indeks, muat & pasang skill (SKILL.md)
lib/commands.js        Custom commands .keya/commands (template + placeholder)
lib/rules.js           Rules selalu-aktif + path-scoped (glob, suntik sekali/sesi)
lib/agents.js          Definisi subagent .keya/agents (frontmatter + allowlist)
lib/hooks.js           Hooks .keya/hooks.json (event, matcher, blokir PreToolUse)
lib/sessions.js        Format sesi v2 + snapshot per giliran (/rewind, /branch)
lib/goal.js            Loop /goal (GOAL_DONE + check + batas iterasi/tokens)
lib/review.js          /review read-only git diff (target cross-model, potong diff)
lib/mcp.js             MCP client stdio (.keya/mcp.json, trust, gate, timeout)
lib/worktree.js        Git worktree .keya/worktrees + branch keya/<nama>
lib/trust.js           Kepercayaan item project per hash isi + instruksi AGENTS.md/KEYA.md
lib/checkpoint.js      Snapshot checkpoint ~/.keya/checkpoints + rollback + retensi
lib/cost.js            Rincian tokens sesi per model+provider (/cost, sidecar .cost)
lib/doctor.js          Cek kesehatan read-only (/doctor, keya doctor)
lib/jobs.js            Tugas background /bg (grup proses, /jobs, batas 60 menit)
lib/redact.js          Redaksi userinfo kredensial di URL (doctor/error)
lib/web.js             web_search/web_fetch (anti-SSRF, redirect tervalidasi)
lib/context.js         Estimasi konteks per kategori (/context)
lib/frontmatter.js     Parser frontmatter sederhana (commands + rules + agents)
lib/md-files.js        Pemindai folder *.md (nama, symlink, batas ukuran)
lib/config.js          Config multi-provider + migrasi + env override
lib/diff.js            Diff baris (gate izin + statistik + mini-diff tree)
lib/undo.js            Stack undo/revert per folder project
lib/atfile.js          Ekspansi lampiran @file
lib/clipboard.js       Clipboard (termux / pbcopy / xclip / xsel)
lib/notify.js          Notifikasi Termux (fire-and-forget)
install.sh             Installer Termux
test/                  Suite node:test (builtin, tetap zero deps)
```

Alur satu giliran: prompt kamu (+ lampiran `@file` + instruksi project)
dikirim ke provider sebagai stream; teks jawaban dirender markdown sambil
mengalir; setiap tool call melewati gate izin, dieksekusi, hasilnya
dikembalikan ke model; loop berlanjut sampai model selesai atau batas
langkah tercapai — lalu kotak ditutup kotak selesai melengkung
(judul `selesai · durasi · langkah` di border atas, isi
`model · provider · sesi · total tokens`, semuanya terpusat)
dan sesi disimpan.

## Pengembangan & test

```sh
npm test
```

Suite `node:test` bawaan Node — tanpa framework tambahan. Cakupannya
antara lain guard path & symlink, undo/revert + konflik, config, diff,
`@file`, hardening (abort, timeout, regex katastrofik, batas ukuran file),
kotak & tree, wizard/menu provider, markdown, dan animasi menulis.
Test memakai folder temp dan mock provider lokal; tidak menyentuh
`~/.keya` asli dan tidak butuh jaringan.

---

## FAQ

**Provider apa saja yang bisa dipakai?**
Apa pun yang menyediakan endpoint chat OpenAI-compatible (`/chat/completions`
+ `/models`) dengan tool calling: layanan cloud, gateway/router milikmu
sendiri, atau server lokal. Isi `baseURL`, API key, dan nama modelnya —
selesai.

**Kenapa di Termux statusnya tidak nempel di bawah layar?**
Sticky bar memakai scroll region terminal; di keluarga Termux itu
berinteraksi buruk dengan resize saat keyboard buka-tutup dan bisa
mengosongkan area chat. Di Termux keya otomatis memakai status line yang
mengalir. `KEYA_BAR=sticky` bisa memaksanya untuk diagnosis.

**Diff berdampingan tidak muncul di HP saya?**
Dua kolom butuh lebar ≥ 100 kolom. Di bawah itu diff bertumpuk rapi.
`KEYA_DIFF=side` memaksanya bila kamu memang mau.

**Baris reasoning model masih bocor di awal jawaban?**
Blok berpenanda (`<think>…</think>` dan sejenisnya) disaring otomatis.
Baris pembuka reasoning tanpa penanda tidak ditebak untuk dibuang —
menghapus teks yang sah lebih buruk; itu perilaku modelnya.

**Output pipa kok markdown-nya mentah?**
Memang disengaja: pipa untuk scripting/file, jadi isinya persis keluaran
model. Render markdown hanya untuk terminal interaktif.

**Animasi bisa dimatikan?**
Bisa: `KEYA_NO_ANIM=1`. `NO_COLOR`, `TERM=dumb`, dan output non-TTY juga
otomatis statis.

**Syntax highlighting bisa dimatikan?**
Bisa: `/syntax off` di REPL (tersimpan di config) atau `KEYA_SYNTAX=0`.
Kode lalu tampil polos; `NO_COLOR` dan pipa juga selalu polos.

---

## Sorotan riwayat versi

- **v0.29.3** — README diperbarui + dipercantik: header terpusat,
  navigasi cepat, tabel fitur unggulan, callout keamanan/trust,
  pemisah seksi, dan riwayat versi lama dilipat. Tanpa perubahan
  perilaku.
- **v0.29.2** — perbaikan audit temuan 15–61 (lanjutan 0.29.1) +
  istilah tampilan **tokens** seragam (kotak selesai `total N tokens`,
  `/cost`, `/context`, help, README). Perilaku yang mungkin
  mengejutkan, disebut apa adanya: command/rule/agent/hook/skill/
  instruksi/server MCP project **wajib `/trust` per hash** sebelum
  aktif; lampiran `@file` berbatas (maks 10 per prompt, total teks
  128KB, gambar total 10MB) dan `@.env` ditolak; job background
  berbatas waktu **60 menit**; file sesi/history/undo/checkpoint
  ditulis `0600` di folder `0700`; data yang keluar bukan hanya ke
  provider — pengecualiannya `web_search`/`web_fetch` dan clone
  `install_skill` dari URL git (selain MCP/bash/hook yang kamu
  izinkan); baca `.env`/kunci project kini minta izin kategori
  rahasia sendiri. Sisanya: symlink divalidasi pada fd yang terbuka
  (anti tukar di tengah jalan), arsip `/compact` + file sesi bebas
  base64 gambar, `/context` menghitung skema tool, batas langkah
  melaporkan efek tool terakhir + satu langkah penutup tanpa tool,
  streaming berbatas buffer/argumen + timeout absolut
  (`KEYA_STREAM_TIMEOUT_MS`), dan env override
  (`KEYA_BASE_URL`/`KEYA_API_KEY`/`KEYA_MODEL`) diterapkan ulang
  sesudah ganti provider, bukan lepas diam-diam.
- **v0.29.1** — perbaikan audit Kritis+Tinggi (14 temuan): abort saat
  prompt izin tidak lagi mengeksekusi tool; web anti-SSRF (alamat
  privat/lokal/metadata + redirect ke lokal ditolak) dan **web di mode
  plan kini minta izin**; `git_status`/`git_diff` kebal config repo
  asing; mode frontmatter custom command hanya boleh menurunkan izin
  sesi; **skill project + `AGENTS.md`/`KEYA.md` wajib `/trust` sekali**
  per hash sebelum aktif; `install_skill` hanya menerima sumber git
  https/ssh/git@; **`[a] auto` per kategori** (web/tulis/bash/install/
  mcp), tidak lagi global; picker pipa basi tidak menelan chat;
  `/checkpoint hapus` wajib argumen; rollback menampilkan konflik +
  snapshot pengaman dulu; job background yang mengabaikan SIGTERM
  di-SIGKILL dan ditunggu mati sebelum keya keluar; menu CRLF/paste
  tidak bocor ke field berikut; paste tak tertutup bisa dibatalkan
  Ctrl+C/Esc + berbatas; config rusak tidak ditimpa dan field tak
  dikenal dipertahankan.
- **v0.29.0** — MCP client stdio (`.keya/mcp.json` +
  `~/.keya/mcp.json`, format `{servers:{nama:{command,args,env,
  timeout}}}`; JSON-RPC newline-delimited, `initialize` +
  `notifications/initialized` + `tools/list` + `tools/call`; tool
  terekspos `mcp__<server>__<tool>` nama tersanitasi + skema
  `inputSchema`; gate izin tool tulis, mode `plan` menolak semua
  tool MCP; server project wajib `/trust mcp/<nama>` per hash entri
  config sebelum di-start, global tanpa trust; timeout default 30
  maks 300 detik; env anak bersih tanpa API key; server
  mati/error/timeout = error tool jujur + start ulang panggilan
  berikut; `/mcp`, `/doctor` memeriksa config+trust tanpa men-start)
  dan worktree (`/worktree new|list|rm [--force] [--branch]` di
  `.keya/worktrees/<nama>` branch `keya/<nama>` dari HEAD, nama
  divalidasi, kotor ditolak tanpa `--force`, branch tidak dihapus
  diam-diam, bukan repo git ditolak; `spawn_agent`
  `isolation: "worktree"` menjalankan anak terisolasi di worktree
  baru, laporan menyebut path+branch, sesi utama tidak berpindah).
  Custom command bernama `mcp`/`worktree` kini kalah dari builtin.
- **v0.28.0** — `/rewind [n] [--files]` + `/branch [nama]` (snapshot
  riwayat per giliran di file sesi format v2, format lama tetap bisa
  resume + migrasi aditif; rollback file tidak pernah diam-diam —
  ditawarkan di terminal, di pipa hanya flag `--files`, mode plan
  menolak), `/goal <kondisi> [--check "<perintah>"] [--max N]` (loop
  sampai baris `GOAL_DONE` + check exit 0 lewat gate bash, default
  maks 10 iterasi + budget 200.000 tokens, Ctrl+C bersih, status di
  baris status, hasil jujur tercapai/mentok/check gagal/batal), dan
  `/review [provider/model]` (review read-only git diff
  staged+unstaged, provider/model kedua bila ada, satu provider
  dilabeli bukan cross-model, temuan bernomor tingkat keparahan,
  diff besar dipotong + catatan). Custom command bernama `review`/
  `goal`/`branch`/`rewind` kini kalah dari builtin.
- **v0.27.0** — subagent (definisi `.keya/agents/*.md` +
  `~/.keya/agents/*.md`, frontmatter `name`/`description`/`model`/
  `provider`/`tools`, isi file = system prompt agent; tool
  `spawn_agent` konteks bersih, allowlist tool anak / default aman
  read-only, gate + mode plan diwarisi, kedalaman maks 1, laporan
  akhir + ringkasan langkah/tokens, biaya `/cost` label
  `subagent:<nama>`, `/agents`; frontmatter `agent:` custom command
  kini mendelegasikan sungguhan) dan hooks (`.keya/hooks.json` +
  `~/.keya/hooks.json`; `SessionStart`/`PreToolUse`/`PostToolUse`/
  `Stop`, `matcher` glob/regex, blokir PreToolUse via exit nonzero /
  JSON `decision:block`, payload JSON stdin tanpa rahasia, timeout
  default 10 maks 60 detik, `/hooks`). Agent/hook project wajib
  `/trust` per hash seperti command/rule; `/doctor` menampilkan
  agent/hook + status trust.
- **v0.26.0** — custom commands (`.keya/commands/*.md` +
  `~/.keya/commands/*.md` jadi slash command; `$ARGUMENTS`/`$1`–`$9`;
  frontmatter `description`/`argument-hint`/`model`/`mode`/`agent`;
  bentrok builtin kalah + peringatan; `/commands`), rules path-scoped
  (`.keya/rules/*.md` + `~/.keya/rules/*.md`; tanpa `paths` selalu
  aktif di system prompt, dengan `paths` glob disuntikkan saat tool
  menyentuh file cocok, sekali per sesi; `/rules`), trust project
  (command/rule project wajib izin eksplisit `/trust` per hash isi
  file di `~/.keya/trust.json`, pipa menolak yang belum dipercaya),
  dan `/context` (estimasi tokens per kategori, persen + peringatan
  40%/60% bila `contextWindow`/`contextWindows` diisi di config).
- **v0.25.0** — lima fitur baru: `/doctor` + `keya doctor` (cek
  kesehatan read-only), checkpoint file (`/checkpoint`, `/checkpoints`,
  `/rollback`, otomatis untuk giliran >3 file/>500 baris), gambar ke
  model vision lewat `@gambar.png` (maks 5MB, sekali kirim, riwayat
  bebas base64), `/cost` rincian tokens per model+provider persisten
  per sesi, dan tugas background (`/bg`, `/jobs`, `/job stop`, tool
  `bash` `background:true`).


<details>
<summary><strong>Riwayat versi lama (v0.24 ke bawah)</strong></summary>

- **v0.24.8** — pilihan model/provider kini tersimpan permanen:
  memilih lewat picker `/model`/`/models`, `/model <nama>`, atau
  picker `/provider` menulis ke config (atomik, field lain utuh),
  jadi banner dan sesi berikutnya langsung memakai pilihan terakhir.
  Konfirmasi menyebut status simpan; gagal menulis config memberi
  peringatan jujur dan pilihan tetap berlaku untuk sesi itu.

- **v0.24.7** — bug picker model diperbaiki: `/model` dan `/models`
  di TTY membuka menu panah dengan filter ketik (daftar panjang tampil
  berjendela maks 12 + indikator posisi, model aktif ditandai `•`),
  `/provider` ikut menu panah; tombol menu tidak lagi bocor jadi pesan
  chat. Pipa: daftar bernomor ringkas terpotong + ketik nomor memilih.
  `/model <nama>` asing ditolak dengan saran bila daftar model bisa
  dicek. Dashboard: picker di panel EKSEKUSI.
- **v0.24.6** — banner startup dipusatkan: blok logo KEYA + garis
  gradasi + baris versi kini di tengah selebar kotak giliran,
  sejajar kotak header di bawahnya; animasi logo berjalan di posisi
  tengah, `KEYA_NO_ANIM=1` menampilkan logo statis terpusat, pipa
  tetap teks polos.
- **v0.24.5** — header startup dirapikan jadi satu kotak melengkung
  terpusat kayak kotak selesai: judul
  `model · provider · mode=<mode> · cwd` di border atas, isi
  petunjuk tombol terpusat; baris dobel provider/model/mode dan
  status awal `sesi 0 · total 0 tok` hilang.
- **v0.24.4** — pemisah selesai + baris status digabung jadi satu
  kotak melengkung, semuanya terpusat: judul
  `selesai · durasi · langkah` di border atas, isi
  `model · provider · sesi N pesan · total N tokens` di dalam; baris
  status lama hilang, terminal sempit provider hilang lalu model
  elipsis, judul + total tetap utuh.
- **v0.24.3** — teks pemisah selesai dibungkus kolom melengkung
  (pill) satu baris terpusat: `╭─ selesai · durasi · langkah ·
  model ─╮`, border redup teks terbaca, nama model dipotong
  elipsis di terminal sempit; mode tanpa kotak + pipa pill yang sama.
- **v0.24.2** — pemisah selesai dirapikan: garis `─` tidak lagi
  membentang selebar terminal; kini ringkas terpusat selebar kotak
  giliran dengan garis pengapit pendek (maks 12 kolom per sisi,
  menyusut/hilang di terminal sempit, nama model dipotong elipsis
  bila perlu), redup; baris status di bawahnya berindent selaras isi
  kotak; pemisah footer mode tanpa kotak ikut pendek terpusat.
- **v0.24.1** — border blok kode dirapikan: fence `bash`/`code`/bahasa
  lain kini kotak tertutup yang inset 1 kolom dari lebar konten, sudut
  kanan atas/isi/bawah sejajar dan tidak lagi mepet border kotak luar;
  baris kode panjang wrap di dalam fence dengan hanging indent.
- **v0.24.0** — input multi-baris: bracketed paste (tempelan tidak
  pecah jadi banyak kiriman; tempelan besar tampil `[tempelan N
  baris]`, isi utuh), Alt+Enter/Ctrl+J baris baru tanpa mengirim,
  riwayat ↑/↓ satu entri utuh, antrean tengah giliran tetap satu
  pesan; mode simpel + dashboard, pipa tidak berubah.
- **v0.23.0** — `/expand [file]` (alias `/full`) menampilkan diff
  perubahan giliran terakhir secara penuh dari penanda
  `… +N baris lain · /expand untuk full` (data hanya selama sesi);
  baris tree dipotong elipsis selebar kotak/panel dashboard — label
  bash panjang + anak output tidak lagi menembus border, status
  `✓`/`✗` + durasi selalu utuh.
- **v0.22.0** — pertanyaan pilihan `ask_user`: keya bertanya lewat menu
  radio/centang + Lainnya isi bebas di kotak giliran (dashboard: panel
  EKSEKUSI), ringkasan `? pertanyaan → jawaban` di tree; Esc/Ctrl+C
  membatalkan pertanyaan saja, pipa/tanpa TTY tidak menggantung.
- **v0.21.1** — tampilan diff dirapikan: yang berwarna hanya simbol
  `−`/`+`, latar merah/hijau selebar kotak dihapus (preview izin
  bertumpuk/berdampingan, mini-diff tree, dashboard); kode tetap
  ter-highlight normal, konteks redup, wrap lanjutan sejajar isi kode.
- **v0.21.0** — mini-diff isi baris berubah di tree eksekusi: sesudah
  write/edit berhasil, baris `−`/`+` tampil di bawah anak `+n −n baris`
  (maks 10 + penanda sisa, potong elipsis);
  mode simpel berkotak/tanpa kotak + panel eksekusi dashboard, toggle
  `/treediff` + `KEYA_TREE_DIFF=0` + config `treeDiffLines`; pipa
  hitungan saja.
- **v0.20.1** — cabang terakhir tree eksekusi memakai sudut membulat
  `╰─` (sama kayak sudut kotak), menggantikan `└─`.
- **v0.20.0** — syntax highlighting penuh: tokenizer sendiri 18 bahasa di
  blok kode markdown (simpel + dashboard), preview diff izin, dan
  riwayat; palet per tema, toggle `/syntax` +
  `KEYA_SYNTAX=0`.
- **v0.19.0** — search internet: tool `web_search` + `web_fetch` tanpa
  API key (izin ask per panggilan; sejak perbaikan audit, plan juga minta izin untuk web); parser frontmatter skill
  mendukung block scalar `description: >`/`|`.
- **v0.18.0** — fitur Skills: discovery global + project, indeks hemat
  tokens, `load_skill` on-demand, `/skills` menu panah, pasang dari
  folder/git — termasuk disuruh pasang sendiri di tengah sesi.
- **v0.17.0** — README profesional + animasi menulis kode (pena, penghitung
  baris, gradasi) di mode simpel dan dashboard.
- **v0.16.x** — render markdown penuh (simpel + dashboard); wizard provider
  tanpa preset, baseURL diisi langsung.
- **v0.15.0** — batas langkah 50 + tanya lanjut, diff berdampingan, tree
  satu pohon per giliran, hemat tokens, saring reasoning berpenanda.
- **v0.14.0** — menu interaktif `keya provider`.
- **v0.13.x** — wizard provider interaktif penuh; rapihan segmen izin.
- **v0.12.0** — tampilan kotak per giliran.
- **v0.11.0** — hardening: 21 temuan audit diperbaiki, test regresi per temuan.
- **v0.10.0** — tampilan eksekusi tree.
- **v0.9.0** — `/compact`, picker `/resume`, fetch model otomatis,
  riwayat input + autocomplete, notifikasi Termux, `/diff` + `/revert`.
- **v0.4.0–v0.8.x** — tampilan simpel jadi default, picker, `@file`, diff di
  gate, `/undo`, tema, animasi + gradasi, status bar/line.
- **v0.1.0–v0.3.x** — fondasi agent + tool, provider kustom, dashboard.

</details>

---

## Lisensi

[MIT](LICENSE)

<div align="center">

*Dibangun untuk terminal — dan untuk HP yang menjalankannya.*

</div>
