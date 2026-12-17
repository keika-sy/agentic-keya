# Agentic Keya

Coding agent untuk terminal — ringan, clean, zero dependencies. Jalan di Termux dan Linux/VM biasa.
Zero dependencies: cuma Node.js builtins + `fetch` bawaan (Node >= 18). Tanpa Bun, tanpa `.deb` khusus.

## Install

### Termux

```sh
pkg install -y nodejs git
git clone <repo-ini> agentic-keya   # atau salin folder ini ke HP
cd agentic-keya
sh install.sh        # deteksi Termux, npm install -g .
keya
```

Tanpa install global juga bisa: `node bin/keya.js`

### VM / Linux

```sh
node --version       # harus >= 18
cd agentic-keya
npm install -g .     # perintah `keya` masuk PATH
# atau langsung: node bin/keya.js --help
```

## Config

File: `~/.keya/config.json` — format v2 (multi-provider):

```json
{
  "activeProvider": "utama",
  "theme": "default",
  "providers": {
    "utama": {
      "baseURL": "https://api.example.com/v1",
      "apiKey": "ISI_KEY_KAMU",
      "model": "nama-model"
    }
  }
}
```

`theme` = tema tampilan mode simpel: `default` / `matrix` / `mono` / `sunset`
(bisa juga diganti dari REPL lewat `/theme`, tersimpan otomatis).

Config lama format flat (`{baseURL, apiKey, model}`) **dimigrasi otomatis** saat
pertama dibaca: jadi provider bernama `default`, file lama dibackup ke
`config.json.bak`.

Override tanpa edit file, lewat env (prioritas tertinggi):

```sh
export KEYA_PROVIDER=utama
export KEYA_BASE_URL=https://api.example.com/v1
export KEYA_API_KEY=xxxx
export KEYA_MODEL=nama-model
```

Cek semua provider (apiKey ter-mask): `keya config`

## Custom Provider

Provider apa pun yang OpenAI-compatible bisa ditambah, tanpa edit JSON manual:

```sh
keya provider                 # MENU interaktif provider (panah ↑↓, lihat di bawah)
keya provider list            # list provider, yang aktif ditandai *
keya provider add             # wizard interaktif: nama → baseURL → apiKey → model
keya provider use utama       # jadikan aktif (tanpa nama: pilih pakai panah ↑↓)
keya provider rename lama baru # ganti nama provider (yang aktif ikut pindah)
keya provider remove utama    # hapus (yang aktif butuh --force; tanpa nama: panah + konfirmasi)
```

Non-interaktif (buat scripting):

```sh
keya provider add --name utama --base-url https://api.example.com/v1 \
  --api-key ISI_KEY --model nama-model
keya provider add --name lokal --base-url http://127.0.0.1:11434/v1 \
  --api-key ISI_KEY --model nama-model-lokal
```

Wizard `provider add` urutannya: **(1) Nama provider, (2) baseURL,
(3) apiKey, (4) model** — lalu ringkasan sebelum disimpan. baseURL langsung
ketik alamat endpoint OpenAI-compatible, mis. `https://api.example.com/v1`
atau `http://127.0.0.1:11434/v1` untuk layanan lokal; URL harus `http://`
atau `https://` yang valid. **Input apiKey tersembunyi**
(di terminal cuma muncul `•` per karakter; karakter asli tidak pernah tampil).

**Menu provider (v0.14.0)** — `keya provider` tanpa subcommand di terminal
membuka menu interaktif berkotak (panah ↑↓ + Enter, Esc keluar, sesudah tiap
aksi kembali ke menu): **Daftar provider & model**, **Tambah provider**
(wizard yang sama), **Pakai provider**, **Ganti model** (filter dari daftar
tersimpan, ada opsi segarkan dari provider), **Hapus provider**, **Ganti nama
provider**, **Ganti API key** (tersembunyi), **Tes koneksi** (latensi +
jumlah model), **Segarkan daftar model**, **Cari model** di semua provider,
**Backup config** ke `~/.keya/backups/` (0600), **Restore backup** (config
sekarang di-backup otomatis dulu, JSON divalidasi sebelum menimpa), dan
**Validasi config** (provider aktif, baseURL, model, peringatan key kosong).
Di luar TTY (pipa/script) `keya provider` mencetak daftar + bantuan
subcommand seperti biasa.

Di REPL: `/provider` untuk list, `/provider <nama>` untuk ganti provider aktif
(model ikut provider itu), `/model <nama>` tetap bisa override model sesi itu.
`/provider` dan `/model` **tanpa nama** membuka picker bernomor (lihat bawah).

## Wizard Provider Tanpa Preset v0.16.1

Wizard `provider add` tidak lagi menampilkan pilihan preset. Sesudah nama
provider, **baseURL langsung diisi** sebagai alamat endpoint
OpenAI-compatible, mis. `https://api.example.com/v1`. Berlaku di wizard
interaktif TTY, wizard teks non-TTY, dan menu `keya provider`. URL harus
`http://` atau `https://` yang valid; isian salah ditolak dengan pesan
jelas dan bisa diperbaiki di prompt yang sama.

## Render Markdown v0.16.0

Jawaban assistant sekarang dirender markdown **penuh** (parser tulis
sendiri, zero deps, streaming per baris — tidak menunggu jawaban selesai),
di mode simpel berkotak/gutter **dan** panel chat dashboard. Riwayat
`/resume` ikut ter-render. Teks user tidak dirender (apa adanya).

- **Heading** `#`–`######` tebal berwarna tema (tanda `#` hilang),
  **bold**, *italic*, ***keduanya***, ~~coret~~, `kode` inline berwarna
  tanpa backtick, tautan `[teks](url)` bergaris bawah + URL redup.
  `snake_case` dan `2 * 3 * 4` tidak termakan penanda; penanda tidak
  berpasangan tampil apa adanya; escape `\*` dihormati.
- **Blok kode** berpagar berlabel bahasa (`┌─ js ──…`, isi highlight,
  `└──…`); blok belum tertutup saat stream berhenti tetap ditutup visual.
- **Daftar** bullet `•`, nomor dipertahankan, checkbox `☐`/`☑`,
  bersarang per indent, baris lanjutan sejajar teks item. **Kutipan**
  `>` jadi garis `│` redup, `---` jadi garis pemisah selebar area.
- **Tabel pipa** kolom disejajarkan (header tebal + garis bawah, align
  kiri/kanan/tengah dari baris pemisah). Terlalu lebar: kolom terbesar
  menyusut dulu (sel dipotong `…`); tetap tidak muat (kolom terlalu
  banyak untuk lebar area) → mode tumpuk per baris `Header: nilai`.
  Render tabel ditahan sampai bloknya berakhir supaya lebar kolom benar.
- HTML mentah di jawaban tampil sebagai teks, tidak dieksekusi/dibuang.
- **Toggle**: `/markdown [on|off]` di REPL (tersimpan ke `markdown` di
  config), env `KEYA_MARKDOWN=0`. Mati = kembali highlight ringan lama.
- **Pipa/non-TTY**: markdown **mentah apa adanya** (benar untuk
  script/pipe ke file). `NO_COLOR`/`TERM=dumb` di TTY: struktur tetap
  (bullet/pagar/tabel sejajar) tanpa warna.

## Optimasi + Rapihan v0.15.0

Dari sesi nyata audit + fix file 3.475 baris di HP (mentok batas langkah dua
kali, 2,16 juta token):

- **Batas langkah bisa diatur + tanya lanjut** — default naik 25 → **50**
  langkah model per giliran. Atur via `/steps [n]` di REPL (tersimpan ke
  `maxSteps` di config, rentang 1–500) atau env `KEYA_MAX_STEPS`. Mentok
  batas di REPL/dashboard tidak lagi berhenti mati: ditanya
  `Batas N langkah tercapai. Lanjut N langkah lagi? [y] lanjut · [n] berhenti`
  — `y` menambah jatah sebesar batas lagi, `n`/Ctrl+C berhenti dengan baris
  penutup eksplisit. Mode `run`/non-interaktif tetap berhenti di batas.
- **Diff izin berdampingan** — terminal ≥ 100 kolom: preview diff di kotak
  izin jadi dua kolom, **kiri baris lama (merah, `−`), kanan baris baru
  (hijau, `+`)**, dipasangkan per blok perubahan, konteks di kedua kolom.
  Di bawah 100 kolom (HP) bertumpuk seperti biasa, wrap lanjutan sejajar
  sesudah awalan. Paksa mode dengan env `KEYA_DIFF=side|stack`.
- **Tree satu pohon per giliran** — cabang tool tengah tampil `├─`, hanya
  cabang terakhir giliran `└─` (dulu semua `└─` karena flush per langkah).
  Teks jawaban di tengah menutup segmen tree; tool sesudahnya pohon baru.
- **Prompt tidak nyangkut di streaming** — ketikan di tengah giliran tidak
  lagi terecho/digambar ulang di dalam kotak jawaban; baris antrean tetap
  diproses berurutan sesudah giliran selesai.
- **Hemat token** — `read_file` default **500 baris** per panggilan dengan
  header rentang + total baris + offset lanjutan; rentang yang sama persis
  tidak dibaca ulang dalam satu sesi (isi tidak diulang, kecuali
  `force: true` atau file berubah); hasil bash/grep sangat panjang dipotong
  **tengah** (kepala + ekor + penanda `… N baris dipotong …`).
- **Saring bocoran reasoning berpenanda** — blok `<think>…</think>`,
  `<thinking>…</thinking>`, `<reasoning>…</reasoning>` yang bocor ke isi
  jawaban dibuang dari tampilan dan riwayat (default ON; matikan via
  `"stripReasoning": false` di config atau `KEYA_STRIP_REASONING=0`). Baris
  pembuka reasoning **tanpa penanda** tidak ditebak/dibuang — itu perilaku
  modelnya.

## Pakai

```sh
keya                                   # REPL interaktif (tampilan simpel — default v0.4.0)
keya run "tambah fungsi halo di app.js dan tes" --yolo
keya models                            # list model dari provider
keya --plan                            # REPL read-only
keya --model nama-model                # override model
keya --dashboard                       # dashboard TUI full-screen (opsional)
keya --simple                          # diterima, no-op (simpel memang default sekarang)
```

## Fitur v0.5.0

- **Picker bernomor** — `/model` tanpa nama menampilkan daftar model provider
  aktif (dikelompokkan per prefix, yang aktif ditandai `*`); ketik nomornya
  untuk memilih (nama langsung juga bisa, `q` batal). List dicache selama sesi
  dan diambil ulang saat provider berganti. `/provider` tanpa nama dan
  `/theme` juga picker bernomor. Berlaku di mode simpel **dan** dashboard
  (daftar tampil di panel chat).
- **`@file`** — token `@path` di prompt (relatif ke cwd, boleh banyak) membaca
  file itu dan menyisipkan isinya sebagai konteks berlabel di akhir pesan.
  Maks 32KB per file (kelebihan dipotong + ditandai). File tidak ada / biner /
  di luar project: muncul catatan kecil, token dibiarkan, tidak crash.
  Berlaku di REPL dan `keya run`.
- **Diff di gate izin** — saat agent mau `write_file` (file yang sudah ada)
  atau `edit_file`, gate menampilkan diff baris: `-` merah, `+` hijau, konteks
  ±3 baris, maks 40 baris. File baru: isi awal maks 15 baris hijau. Di
  dashboard, diff tampil di panel eksekusi.
- **`/undo`** — setiap write/edit yang disetujui otomatis dibackup; `/undo`
  memulihkan perubahan file terakhir (file baru = dihapus), bisa dipanggil
  berulang untuk mundur lagi. Stack persisten per-folder project
  (`~/.keya/undo/`, maks 20). Perubahan lewat `bash` **tidak** bisa di-undo.
- **`/copy`** — menyalin jawaban assistant terakhir ke clipboard
  (`termux-clipboard-set` di Termux, `pbcopy`, `xclip`, `xsel`). Kalau tidak
  ada satu pun, ditampilkan pesan bahwa clipboard tidak tersedia.
- **Tema** — `/theme` (picker) atau `/theme <nama>`: `default` (cyan/kuning),
  `matrix` (serba hijau), `mono` (tanpa warna, cuma bold/dim), `sunset`
  (oranye hangat). Berlaku ke prompt, header, baris tool, footer, label —
  tersimpan di config (`theme`, override env `KEYA_THEME`). Di dashboard,
  warna aksen header mengikuti tema.
- **Highlight blok kode** — isi fence di jawaban diwarnai ringan: komentar
  dim, string warna tema, keyword bold/aksen, angka warna tema. Teks di luar
  fence tidak berubah.
- **Footer sesi** — footer akhir giliran kini juga memuat ringkasan sesi:
  `sesi: N pesan · total X tokens` (satu baris bila muat). Header startup
  menampilkan `sesi dimuat: N pesan` bila sesi benar-benar dimuat (`/resume`).

## Perapihan v0.5.1 "Rapih"

- Wizard `provider add`: nama dulu, lalu baseURL langsung + input apiKey
  tersembunyi + ringkasan sebelum simpan; tambah `provider rename`.
- Header: folder home tampil sebagai `~` / `~/project` (bukan path penuh).
- Baris tool tidak pernah menampilkan `{}` kosong — `list_dir` tanpa path
  tampil sebagai `list_dir .`, tool tanpa argumen tampil tanpa kurung.
- `keya provider` tampil ringkas dua baris per provider (nama — model, lalu
  baseURL · status key); picker `/provider` juga format "nama — model".
- `/models` (dan `keya models`) diawali header: `N model · provider <nama>:`.
- Format giliran chat mode simpel: prompt user berlabel `You ❯`, jawaban
  assistant diawali `keya ❯` (bold, warna tema) dan baris lanjutannya
  di-indent 7 spasi sejajar kolom teks; blok kode tetap indent relatif ke
  kolom teks, baris kosong bersih. Label cuma tampilan; isi sesi/history
  tetap teks asli tanpa label.

## Hardening v0.6.0

- **Symlink tidak bisa membobol batas project:** `guardPath` menyelesaikan
  `realpath` target (untuk file baru: realpath direktori induk terdekat) —
  symlink ke luar ditolak, symlink ke dalam tetap jalan.
- **`/undo` sadar konflik:** hash isi setelah Keya menulis dicatat; file yang
  berubah/dihapus manual sesudahnya tidak ditimpa — undo dibatalkan dan
  entry dipertahankan di stack.
- **Config rusak tidak lagi diam-diam diganti default:** JSON config yang
  tidak valid / gagal dibaca menghentikan proses dengan pesan jelas
  (`✗ Config rusak di ~/.keya/config.json: ...`), file tidak diubah.
- **Peringatan yolo mencolok** di header mode simpel, banner dashboard,
  teks `--help`, dan sub-bab peringatan di Mode izin (di bawah).
- **Test otomatis:** `npm test` (node:test builtin) — guard/symlink, undo,
  config, diff, @file.

## Tampilan Simpel (v0.4.0 "Simpel")

Default `keya` adalah REPL linear yang bersih: header ringkas tanpa box
(nama + versi, lalu provider · model · mode · cwd dalam teks dim), prompt
`You ❯`, jawaban berlabel `keya ❯`, streaming dengan markdown ringan, satu baris ringkas per tool call
(`⚙ nama ringkasan` + hasil `→ …`), gate izin satu baris kuning tanpa panel,
dan footer per giliran: garis tipis `─` + `provider · model · 39.616 tokens`.
(Di terminal interaktif, footer ini digantikan status bar nempel — atau
status line mengalir di Termux — lihat sub-bab Status Bar di bawah; footer
tetap tampil di output pipa/non-TTY dan bila `KEYA_NO_BAR=1`.)

### Status Bar (v0.8.0) + kompatibilitas Termux (v0.8.1)

> **Termux / ZeroTermux:** sticky bar di bawah ini **tidak dipakai** di
> terminal keluarga Termux. Scroll region (DECSTBM) di Termux berinteraksi
> buruk dengan resize saat keyboard buka-tutup: area chat yang terlihat
> bisa kosong total walau sesi sebenarnya hidup (bug v0.8.0, diperbaiki di
> v0.8.1). Di Termux, Keya otomatis memakai **status line**: satu baris
> status ringkas yang sama isinya, dicetak sebagai baris biasa yang ikut
> mengalir — sesudah header startup dan sesudah tiap giliran:
>
> ```
> utama · nama-model · mode=ask · sesi 8 pesan · total 24.247 tokens
> ```
>
> Deteksinya otomatis (env `TERMUX_VERSION`, `PREFIX` mengandung
> `com.termux`, atau `TERM_PROGRAM` mengandung `termux`). Override manual
> untuk diagnosis: `KEYA_BAR=line` memaksa status line di terminal mana
> pun, `KEYA_BAR=sticky` memaksa sticky bar (termasuk di Termux — hanya
> untuk menguji). `KEYA_NO_BAR=1` tetap mematikan keduanya.

Di mode simpel pada terminal interaktif (TTY) non-Termux, baris terakhir layar menjadi
**status bar nempel** memakai scroll region (DECSTBM): area chat mengisi
baris 1..(tinggi-1), status bar selalu terlihat di baris paling bawah:

```
utama · nama-model                  mode=ask · sesi 6 pesan · total 14.614 tokens
```

- Kiri: `provider · model` (bold terang di atas latar redup; tema `mono`
  tanpa latar). Kanan: `mode=… · sesi N pesan · total X tokens`.
- Bar ter-update di tempat: tiap respons provider (usage), tiap giliran
  selesai, dan tiap ganti provider/model/mode/tema. Saat agent sibuk, sisi
  kanan menampilkan fase mini: `…berpikir` / `…tool` / `…menunggu izin`.
- Footer per-giliran **tidak lagi dicetak** di mode ini — semua infonya
  pindah ke status bar, jadi area chat bersih.
- Resize terminal menggambar ulang bar; keluar (`/exit` / Ctrl+C) mereset
  scroll region dan membersihkan baris status — terminal pulih, transkrip
  tetap.
- Matikan dengan `KEYA_NO_BAR=1` untuk kembali ke tampilan statis v0.7
  (footer per-giliran tampil lagi, tanpa scroll region). Output pipa/non-TTY
  tidak pernah memakai status bar. Dashboard (`--dashboard`) tidak berubah.

### Animasi (v0.7.0)

Mode simpel sekarang hidup, tetap zero-deps (ANSI manual):

- **Judul gradasi** — "Agentic Keya" di header diwarnai gradasi per-karakter
  mengikuti tema (default cyan→biru→ungu, matrix hijau muda→tua, sunset
  kuning→oranye→merah, mono bold saja). Dashboard juga memakai gradasi yang
  sama di judul header-nya.
- **Animasi startup** — logo ASCII "KEYA" muncul baris-per-baris dengan
  sapuan gradasi bergerak (~0,7 detik, hanya TTY). Tekan tombol apa pun
  untuk melewati; terminal sempit (< 40 kolom) langsung ke header biasa.
- **Tool teranimasi in-place** — selama tool jalan, barisnya menampilkan
  spinner + timer berjalan (`⚙ bash ls… ⠋ 1.2s`) yang diperbarui di tempat,
  lalu difinalkan `✓ 1.2s` / `✗ …` di baris yang sama. Saat prompt izin
  muncul animasi berhenti bersih; animasi eksekusi mulai setelah izin
  diberikan.
- **Spinner provider berfase** — `berpikir…`, dan setelah 3 detik tampil
  penghitungnya (`berpikir… 12s`).
- **Pemisah giliran** — garis footer digambar cepat kiri→kanan sebelum
  angka token muncul.

Matikan semua animasi dengan `KEYA_NO_ANIM=1`. `NO_COLOR`, `TERM=dumb`,
dan output non-TTY (pipa) juga mematikan animasi total — output kembali
statis persis seperti v0.6.0 (gradasi pun mati bila `NO_COLOR`).

## Layout Dashboard (opsional, dari v0.3.0)

Dashboard full-screen (alternate screen) hanya jalan bila diminta eksplisit
lewat flag `--dashboard` atau env `KEYA_DASHBOARD=1`:

```
┌ Agentic Keya v0.3.0 ─ provider · model · mode ─────────┐
│ MONITORING      │ EKSEKUSI                             │
│ status, provider│ log tool calls + status ✓/✗          │
│ model, tokens,  │ panel izin muncul di sini            │
│ file berubah    │                                      │
├─────────────────┴──────────────────────────────────────┤
│ CHAT (transcript, streaming live)                      │
├────────────────────────────────────────────────────────┤
│ You ❯ input...                                        │
└────────────────────────────────────────────────────────┘
```

- **Kiri — MONITORING:** status (idle/berpikir/menjalankan tool/menunggu izin), provider, model, mode, cwd, jam, token sesi kumulatif + giliran terakhir, jumlah tool calls, daftar file yang ditulis/diedit sesi ini.
- **Kanan — EKSEKUSI:** log tool calls (nama + argumen ringkas + hasil). Gate izin tampil mencolok di panel ini; jawab `y`/`n`/`a` di baris input bawah (prompt berubah jadi pertanyaan izin).
- **Bawah — CHAT:** transcript You/keya, streaming token masuk live, word-wrap rapi.
- Tombol: `PgUp`/`PgDn` scroll chat (atau `Shift+↑/↓`), `↑`/`↓` riwayat prompt, `←/→`/`Home`/`End` edit input, `Ctrl+L` redraw, `Ctrl+C` batalkan request berjalan (saat idle = keluar), `/exit` keluar rapi — terminal selalu direstore.
- Terminal sempit (< 60 kolom): panel ditumpuk vertikal otomatis.
- Tanpa `--dashboard`, semua mode (TTY, non-TTY/pipe, `keya run`) memakai tampilan simpel linear.

### Mode izin

| Mode | Perilaku |
|---|---|
| `ask` (default REPL) | write/edit/bash minta `y` / `n` / `a` (auto sesi ini) dulu |
| `--yolo` / `KEYA_YOLO=1` | Semua tool langsung jalan |
| `--plan` | Read-only: write/edit/bash ditolak |
| `run` non-interaktif | write/edit/bash **ditolak** kecuali `--yolo` (aman untuk scripting) |

Semua path file dibatasi ke direktori kerja saat ini (cwd) — path keluar project ditolak. Sejak v0.6.0 batas ini juga sadar symlink: target path diselesaikan lewat `realpath`, jadi symlink di dalam project yang menunjuk keluar tetap ditolak (symlink yang targetnya masih di dalam project tetap boleh).

> **⚠ Peringatan `--yolo`:** mode yolo mematikan semua gate izin, dan tool `bash` adalah **akses shell penuh** — setara menjalankan perintah sendiri sebagai user kamu (bisa menyentuh apa pun di luar project). Batas project di atas **hanya berlaku untuk tool file** (`read_file`/`write_file`/`edit_file`/`list_dir`/`glob`/`grep_search`), **bukan** untuk `bash`. `/undo` juga **tidak** mencakup perintah `bash`. Pakai `--yolo` hanya di project dan prompt yang kamu percaya.

### Slash commands (REPL)

`/help` `/provider [nama]` `/model [nama]` `/models` `/theme [nama]` `/undo` `/copy` `/clear` `/plan` `/build` `/yolo` `/diff` `/revert <nomor|path>` `/compact` `/notify [on|off]` `/save` `/resume` `/sessions` `/exit`

Sesi otomatis tersimpan ke `~/.keya/sessions/<timestamp>.json` (satu file per sesi, ditimpa tiap giliran); `/resume` (alias `/sessions`) menampilkan picker bernomor sesi tersimpan — tanggal, jumlah pesan, cuplikan pesan pertama — dan memuat yang dipilih (konfirmasi dulu bila sesi sekarang belum kosong; sesi yang dimuat lanjut tersimpan ke file yang sama).
`Ctrl+C` membatalkan request yang sedang berjalan, bukan keluar.

## Fitur v0.9.0

- **`/compact`** — meringkas riwayat sesi yang sudah panjang: riwayat lama dikirim ke model aktif untuk diringkas (Bahasa Indonesia, fakta/file/keputusan penting dipertahankan), lalu riwayat diganti dengan pesan ringkasan + maksimal 2 giliran terakhir yang utuh. Jumlah pesan & estimasi token sebelum → sesudah ditampilkan. Riwayat penuh di-backup dulu ke `~/.keya/sessions/archive/`; bila provider error / ringkasan kosong, riwayat asli tidak berubah sama sekali.
- **`/resume` picker** — lihat di atas (menggantikan muat-sesi-terakhir yang lama).
- **Fetch model otomatis** — `GET {baseURL}/models` provider: (a) picker `/model` memakai daftar yang tersimpan di config provider (`models[]`) supaya instan, dan punya opsi terakhir **"↻ Ambil daftar model dari provider"** untuk fetch segar + simpan; (b) wizard `keya provider add` menawarkan "Ambil daftar model? (Y/n)" sesudah baseURL + apiKey — pilih bernomor atau ketik manual; fetch gagal (401/404/timeout 15 dtk) jatuh ke ketik manual, tidak crash.
- **Riwayat input + autocomplete** — input REPL tersimpan persisten di `~/.keya/history` (maks 500 baris; baris kosong & duplikat berurutan tidak disimpan), panah ↑/↓ memanggilnya lagi antar sesi. **Tab** melengkapi slash command, plus argumen `/provider`, `/model`, `/theme`, `/notify`.
- **Notifikasi Termux** — sesudah giliran selesai, bila `termux-notification` ada di PATH, dikirim notifikasi "Selesai menjawab" (+ `termux-vibrate` bila ada); giliran error mengirim "Gagal: …". Toggle `/notify [on|off]` tersimpan di config; default ON hanya bila `termux-notification` terdeteksi, selain itu OFF diam-diam. `KEYA_NOTIFY=0|1` meng-override sesi berjalan. Kegagalan notifikasi selalu diabaikan.
- **`/diff` sesi + `/revert`** — `/diff` sekarang mendaftar file yang berubah **selama sesi ini** (sumber: stack undo per-cwd, dikelompokkan per file + jumlah edit), bernomor. `/revert <nomor|path>` mengembalikan file ke isi **sebelum perubahan pertama sesi ini**, dengan cek konflik sha256 yang sama seperti `/undo` (file yang berubah manual ditolak, tidak ditimpa). Perubahan yang cuma lewat `bash` tidak terlacak — `/diff` menyebutkan batas ini bila stack kosong.

Kalau ada `AGENTS.md` / `KEYA.md` di folder project, isinya ikut dimasukkan ke system prompt.

## Tampilan Eksekusi Tree (v0.10.0)

Di mode simpel, eksekusi tool ditampilkan sebagai **pohon** per langkah model — bukan lagi baris lepas. Tool yang sedang berjalan tetap satu baris spinner in-place; baris finalnya dicetak sebagai cabang saat blok langkah itu selesai (teks jawaban mulai mengalir / giliran berakhir), jadi cabang terakhir selalu `└─`:

```
├─ ⚙ edit_file lib/ui.js ✓ 0.2s
│  └─ +3 −1 baris
└─ ⚙ bash npm test ✓ 2.0s
   └─ 30/30 lolos
```

Tiap tool bisa punya **anak ringkasan** hasil di bawahnya, diturunkan dari hasil tool itu sendiri: `edit_file`/`write_file` → `+n −n baris` (diff terhadap isi sebelum perubahan; file baru `+N −0 baris`), `bash` → baris output terakhir (atau info `exit <code>`), `read_file` → `n baris`, `grep_search` → `n cocok`, `glob`/`list_dir` → `n item`, `git_status`/`git_diff` → ringkasan perubahan. Tool gagal tampil `✗` dengan anak berisi pesan error — termasuk `bash` yang exit bukan 0. Prompt izin tidak berubah: tetap tampil menempel seperti sebelumnya, dan baris tool-nya lahir belakangan sebagai bagian pohon. Berlaku sama di pipa/non-TTY (sebagai teks biasa); dashboard tidak berubah.

## Hardening v0.11.0 — fix semua 21 temuan audit v0.10.0

Audit menyeluruh atas v0.10.0 menemukan 21 bug (1 kritis, 3 tinggi, 6 sedang, 11 rendah). Semuanya diperbaiki di rilis ini; tiap temuan yang terbukti repro punya test regresi di `test/hardening.test.js` (total suite: 61 test).

**Kritis & tinggi**

- **K1 — `edit_file` merusak file diam-diam bila isi baru mengandung pola `$`.** `String.replace(old, new)` menafsirkan `$&`, `$'`, `` $` ``, `$1` di teks baru sebagai pola substitusi. Sekarang semua penggantian bersifat literal (`split`/`join`) — di eksekusi tool, preview diff gate, dan ringkasan tree.
- **T1 — Ctrl+C tidak menghentikan loop tool.** Sinyal abort sekarang dicek di kepala loop tool dan sebelum prompt izin; tool berikutnya tidak dieksekusi, tidak ada prompt izin baru, dan call yang dibatalkan tetap mendapat pesan `tool` penanda di riwayat (riwayat tetap valid untuk provider).
- **T2 — Ctrl+C tidak membunuh proses `bash` yang sedang jalan.** `AbortSignal` diteruskan ke `exec` — proses anak mati seketika saat dibatalkan (timeout maks 300 dtk tetap berlaku).
- **T3 — REPL linear tanpa busy-guard.** Baris yang diketik di tengah giliran sekarang **diantrekan** dan diproses berurutan sesudah giliran aktif selesai (pola pump TUI) — tidak ada lagi dua `runTurn` konkuren yang mengacak riwayat. Jawaban untuk pertanyaan izin tidak ikut masuk antrean.

**Sedang**

- **S1 — `fetchModels` & `/compact` bisa hang selamanya.** Timeout dulu dibersihkan begitu header tiba; sekarang berlaku sampai body selesai dibaca.
- **S2 — `grep_search` regex katastrofik membekukan proses.** Mitigasi: pattern maks 200 char; pola kuantifier bersarang (mis. `(a+)+`) ditolak dengan pesan jelas; baris diuji maks 2000 char; file > 5MB dilewati (dicatat); batas waktu total 10 detik.
- **S3 — `read_file`/`@file`/`grep_search` memuat file utuh ke memori.** Sekarang cek ukuran dulu: `read_file` penuh maks 10MB; file lebih besar hanya bisa dibaca per rentang `offset`/`limit` (maks 1000 baris, via stream, berhenti awal). `@file` membaca 32KB pertama via range. Grep melewati file > 5MB.
- **S4 — batas 25 langkah berhenti diam.** Sekarang ditutup baris eksplisit: "Batas 25 langkah tercapai — tugas dihentikan di tengah jalan."
- **S5 — `/diff` & `/revert` sekarang benar-benar sesi ini.** Entry undo disaring sejak penanda mulai sesi (dulu seluruh stack persisten lintas sesi ikut tampil dan bisa di-revert).
- **S6 — TUI: antrean lama termakan sebagai jawaban izin.** `waitPermission` tidak lagi mengonsumsi antrean; baris yang diketik sebelum prompt izin tampil tetap menjadi prompt giliran berikutnya. Jawaban hanya dari input yang masuk selama prompt izin aktif.

**Rendah**

- **R1 — validasi argumen tool.** Field wajib per tool diperiksa sebelum eksekusi (`write_file` tanpa `content` = error jelas, bukan file kosong "OK"); argumen JSON rusak dari model = error eksplisit ke model, bukan `{}` diam-diam.
- **R2 — izin file config.** `~/.keya/config.json` ditulis mode `0600`, direktori `~/.keya` `0700`; file lama yang longgar diperketat otomatis saat load.
- **R3 — riwayat input menyaring kredensial.** Baris yang tampak seperti API key/token/password tidak disimpan ke `~/.keya/history`.
- **R4 — id tool call fallback unik** (`call_<nama>_<indeks>`), tidak lagi duplikat untuk call sejenis.
- **R5 — stream tool call tanpa `index`.** Delta tanpa index masuk slot anonim berjalan; nama tool tidak terkonkatenasi antar-call.
- **R6 — GC backup undo yatim** saat stack dibaca (file `.bak` tak-terujuk untuk cwd itu dihapus).
- **R7 — wizard provider:** sesudah field apiKey (tersembunyi), sisa paste multi-baris di-drain dari stdin sampai hening 150ms — tidak bocor jadi jawaban field berikutnya.
- **R8 — cabang picker REPL dibungkus try/catch** (sama seperti cabang slash).
- **R9 — dead code `loadLastSession` dihapus.**
- **R10 — sticky bar saat terminal menyusut < 6 baris:** bar menonaktifkan diri dengan rapi (region direset, baris bar dibersihkan) dan tetap nonaktif sampai keya dijalankan ulang.
- **R11 — preview diff di prompt izin** naik ke maks 200 baris, dan bila terpotong ditambah baris jujur: "⚠ N baris diff lain tidak ditampilkan — setujui untuk isi lengkap?"

## Tampilan Kotak per Giliran (v0.12.0)

Di mode simpel (TTY), tiap giliran sekarang tampil sebagai **kotak border
membulat** berlabel di border atas — lebar mengikuti terminal, maks 100 kolom:

```
╭─ You ────────────────────────────────────────────────╮
│ Buat file kotak.txt berisi persis KOTAK-OK            │
╰───────────────────────────────────────────────────────╯
╭─ keya ───────────────────────────────────────────────╮
│ ╭─ ? keya bertanya ────────────────────────────────╮ │
│ │ ⚠ izin: write_file — kotak.txt (file baru)       │ │
│ │ + KOTAK-OK                                       │ │
│ ╰──────────────────────────────────────────────────╯ │
│ └─ ⚙ write_file kotak.txt ✓ 0.0s                     │
│    └─ +1 −0 baris                                    │
│ Beres, isinya: KOTAK-OK.                             │
╰───────────────────────────────────────────────────────╯
────────── selesai · 4.8s · 3 langkah · model ──────────
```

- **Kotak `You`** berisi teks prompt aslimu (echo prompt diganti kotak);
  **kotak `keya`** satu kotak per giliran berisi berurutan: teks jawaban
  streaming, **tree eksekusi** (tetap `├─`/`└─` + anak ringkasan, sekarang
  di dalam kotak), dan teks lanjutan. Teks di-wrap sadar lebar + ANSI;
  spinner fase (berpikir/eksekusi + timer) tampil in-place di dalam kotak.
- **Kotak izin** berlabel `? keya bertanya`, nested di dalam kotak keya,
  berisi ringkasan tool + diff preview (batas 200 baris + peringatan
  terpotong tetap). Interaksi `[y]a/[n]o/[a]uto` tidak berubah.
- **Garis pemisah** sesudah tiap giliran:
  `selesai · <durasi>s · <n> langkah · <model>` (giliran gagal/batal:
  `berhenti · …`). Output slash command dan picker (`/model`, `/provider`,
  `/theme`, `/help`, `/diff`, …) juga dikotakkan berlabel nama perintahnya;
  riwayat yang dimuat `/resume` dirender ulang dalam kotak.
- **Status** berformat `keya · <model> · <fase/timer>` saat sibuk
  (berpikir/menulis/eksekusi/menunggu izin + detik); info provider, mode,
  sesi, dan token tetap tampil saat idle — sticky bar di terminal biasa,
  status line mengalir di Termux (deteksi Termux + `KEYA_BAR` tidak berubah).
- Warna border/label mengikuti tema aktif (`default`/`matrix`/`mono`/`sunset`;
  mono tanpa warna). Dashboard `--dashboard` tidak berubah.
- **Fallback tampilan lama** (label `You ❯` / `keya ❯`, persis v0.11.0):
  `KEYA_NO_BOX=1`, terminal lebih sempit dari 40 kolom, `NO_COLOR`,
  `TERM=dumb`, dan pipa/non-TTY (termasuk `keya run` yang di-pipe — output
  pipa nol karakter kotak, bersih untuk scripting). Resize di tengah
  giliran: baris berikutnya mengikuti lebar baru.


## Rapihan Izin + Tree (v0.13.1)

Segmen izin di tengah giliran sekarang serapi teks jawaban akhir — satu
kotak `keya` dengan border kontinu dari buka sampai tutup:

- **Prompt izin di dalam kotak** `? keya bertanya` (nested di kotak keya),
  label bersih `Izinkan? [y] ya · [n] tidak · [a] auto ›`. Sesudah
  dijawab, baris prompt ditimpa ringkasan `✓ diizinkan` / `✗ ditolak` /
  `✓ auto — izin berikutnya otomatis`, lalu kotak izin ditutup. Tidak ada
  lagi baris `[y]a/[n]o/[a]uto >` yang bocor ke tepi kiri di luar border.
  Interaksi tetap ketik `y`/`n`/`a` + Enter.
- **Anak tree menjorok sejajar di bawah nama tool**, dan ringkasan
  panjang dipotong di batas kata (token panjang di kotak izin putus
  sesudah pemisah alami `-`/`/`/`_`/`.`), tidak lagi terbelah di tengah
  suku kata.
- Fallback `KEYA_NO_BOX=1`/pipa/sempit tetap tampilan lama, dengan label
  prompt izin yang sama bersihnya.

## Wizard Provider Interaktif (v0.13.0)

Di terminal (TTY), `keya provider add` sekarang **interaktif penuh** —
zero-deps, raw mode + ANSI manual (`lib/prompt.js`), dibungkus kotak
berlabel `provider` konsisten dengan tampilan v0.12.0:

- **Nama provider**: ketik biasa (kosong ditolak); nama yang sudah ada
  ditanya dulu mau ditimpa atau batal.
- **baseURL**: langsung ketik alamat endpoint, mis.
  `https://api.example.com/v1`. URL tidak valid atau skema selain
  `http://`/`https://` ditolak dengan pesan jelas, prompt tetap lanjut.
- **apiKey**: input tersembunyi, tampil `•` per karakter, ringkasannya
  `*** (ter-set)` — karakter asli tidak pernah tampil di layar.
- **Model**: pilih ambil daftar dari provider atau ketik manual. Daftar
  dari provider dibuka sebagai **filter live**: ketik untuk menyaring
  (substring, tidak peduli huruf besar/kecil), panah ↑↓ + Enter memilih,
  daftar panjang bergeser sebagai jendela scroll dengan indikator posisi
  (`21/71`). Kalau tidak ada yang cocok, Enter memakai teks filter
  sebagai nama model manual. Fetch gagal/kosong = pesan jujur lalu isi
  manual, tidak pernah crash.
- **Ringkasan + konfirmasi**: nama, baseURL, model, dan status key
  ditampilkan sebelum simpan — pilihan **Simpan / Ubah model / Batal**.
- **Esc** membatalkan di langkah mana pun (tidak ada yang disimpan),
  **Ctrl+C** keluar dengan exit code 130. Terminal selalu dipulihkan
  (raw mode mati, kursor tampil lagi).
- `keya provider use` dan `keya provider remove` **tanpa nama** di TTY
  membuka daftar provider pakai panah ↑↓ (remove ditambah konfirmasi
  Ya/Tidak; konfirmasi eksplisit itu setara `--force` untuk provider
  aktif). Dengan nama, perilakunya persis seperti sebelumnya.
- Picker `/model` dan `/provider` di dalam REPL tetap bernomor seperti
  sebelumnya (antrean input REPL tidak disentuh).

**Fallback non-TTY**: pipa, redirect, atau `TERM=dumb` memakai wizard
teks berurutan dengan urutan yang sama: nama → baseURL → apiKey → model.
`NO_COLOR` tetap interaktif, hanya tanpa warna/kotak.

## Tools

| Tool | Fungsi |
|---|---|
| `read_file` | Baca file (bisa per rentang baris) |
| `write_file` | Tulis/timpa file *(izin)* |
| `edit_file` | Ganti teks persis, harus unik *(izin)* |
| `list_dir` | List direktori |
| `glob` | Cari file pola glob |
| `grep_search` | Cari teks/regex di project (skip `node_modules`/`.git`) |
| `bash` | Jalankan shell, timeout + output dipotong *(izin)* |
| `git_status` | `git status --short` |
| `git_diff` | `git diff` |

## Struktur

```
bin/keya.js     CLI + REPL (simpel default / dashboard opt-in) + slash commands + picker bernomor + sub-command provider
lib/config.js   Config v2 multi-provider + tema + migrasi otomatis + env override
lib/agent.js    Streaming SSE + loop tool-calling + permission gate (event ke renderer) + snapshot undo
lib/tools.js    Definisi + eksekusi tools; ringkasan gate berisi diff
lib/ui.js       Tampilan terminal simpel (tema, gradasi + animasi startup, header ringkas, spinner, highlight ringan lama)
lib/markdown.js Render markdown penuh streaming (heading/bold/daftar/kutipan/tabel/blok kode) untuk mode simpel + dashboard
lib/tui.js      Dashboard full-screen opsional (--dashboard): MONITORING | EKSEKUSI / CHAT / input
lib/diff.js     Diff baris LCS (untuk gate izin)
lib/undo.js     Stack undo write/edit per-cwd (~/.keya/undo/)
lib/atfile.js   Ekspansi @file di prompt
lib/clipboard.js Penyalinan clipboard (termux/pbcopy/xclip/xsel)
lib/notify.js   Notifikasi Termux (termux-notification/vibrate) — fire-and-forget
lib/prompt.js   Prompt interaktif zero-deps (selectList panah, filterSelect, textInput mask)
lib/provider-wizard.js  Alur wizard provider interaktif di atas lib/prompt.js
lib/provider-menu.js    Menu interaktif `keya provider` (daftar/tambah/pakai/model/hapus/nama/key/tes/segarkan/cari/backup/restore/validasi)
install.sh      Installer Termux
test/           Test otomatis (node:test, builtin — tetap zero deps)
```

## Test

```sh
npm test
```

Menjalankan suite `node:test` di folder `test/`: guard path & symlink, siklus + konflik `/undo`, `/revert` per file, config rusak/tidak ada/valid, diff, ekspansi `@file`, parse daftar model, logika `/compact`, grouping `/diff`, dan resolusi `/notify`. Semua test memakai folder temp — tidak menyentuh `~/.keya` asli.
