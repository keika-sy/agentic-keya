# Fitur

Detail semua kemampuan Agentic Keya. Ringkasannya ada di [README](../README.md).

## Ringkasan

| Kemampuan | Ringkasnya |
|---|---|
| **Agent penuh** | Baca/tulis/edit file, `bash`, git, search internet, gambar vision — path terkunci ke project |
| **Bisa diperluas** | [Skills](#skills), [custom commands & rules](#custom-commands--rules), [subagent & hooks](#subagent--hooks), [server MCP](#mcp--worktree) |
| **Sesi yang bisa dimundurkan** | [Checkpoint + rollback](#ringkasan), `/rewind`, `/branch`, `/undo`, `/goal`, `/review` |
| **Provider bebas** | Endpoint OpenAI-compatible apa pun, menu + wizard interaktif, ganti model di tengah sesi |
| **Jujur soal biaya & konteks** | `/cost` per model+provider, `/context` per kategori, `/doctor` cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project |

### Tampilan

- **Kotak per giliran** — kotak `You` dan satu kotak `keya` per giliran,
  border membulat, wrap sadar lebar terminal dan ANSI.
- **Tree eksekusi live satu pohon** — tiap tool muncul saat mulai
  (baris jalan + timer), lalu cabangnya `├─`/`╰─` tercetak permanen
  saat selesai dengan `✓`/`✗`, durasi, dan anak ringkasan hasil
  (`+n −n baris`, output terakhir, hitungan cocok): langkah terlihat
  bertambah satu-satu selama giliran berjalan dan tetap terlihat di
  atas spinner menunggu provider, tidak ditahan/dilipat demi
  ringkasan kelompok. Detail utuh juga lewat `/expand langkah`;
  label perintah mengupas pembungkus
  `bash -c 'echo …; …'` jadi perintah sebenarnya, cuplikan hasil satu
  baris bersih (output panjang = hitungan baris). Sesudah `write_file`/`edit_file` berhasil,
  isi baris yang berubah ikut tampil sebagai mini-diff di bawah hitungan
  itu (maks 10 baris, sisanya diringkas `… +N baris lain · /expand untuk
  full`; baris panjang dipotong elipsis; yang berwarna hanya simbol
  `−`/`+`, kode ter-highlight normal tanpa latar). `/expand [file]`
  (atau `/tampilan full`) menampilkan diff perubahan giliran terakhir secara
  penuh — semua file yang berubah, atau satu file saja; data hanya
  tersimpan selama sesi berjalan. Baris tree (label tool + anak
  ringkasan) selalu dipotong elipsis selebar kotak/panel, status
  `✓`/`✗` + durasi tetap utuh di layar HP sempit.
  Matikan mini-diff dengan `/tampilan treediff off` atau `KEYA_TREE_DIFF=0`;
  output pipa selalu hitungan saja supaya log scripting bersih.
- **Live Trace real-time** — aktivitas terlihat saat terjadi, bukan
  laporan sesudahnya: tiap aksi tampil saat mulai dengan kata kerja
  manusiawi + target (`membaca lib/agent.js`, `mengedit …`,
  `menjalankan npm test`, `pindah folder lib` untuk `cd`, lane
  subagent mulai/selesai), spinner + timer selama jalan, dan output
  bash mengalir langsung (tail maks 12 baris per perintah, sisanya
  diringkas) sebelum cabang `✓`/`✗` + durasi + hasil ringkas.
  Langkah berurutan menumpuk terlihat, tidak ditahan/dikelompokkan.
  Bawaan on di TTY; matikan dengan `/live off`, `liveTrace: false`
  di config, atau `KEYA_LIVE=0` (kembali tampilan ringkas). Output
  pipa selalu bersih satu baris per langkah.
- **Render markdown penuh** — heading, bold/italic/coret, kode inline,
  blok kode berlabel bahasa, daftar bullet/nomor/checkbox bersarang,
  kutipan, garis pemisah, tautan, dan tabel yang kolomnya disejajarkan
  (menyusut, lalu menumpuk, di layar sempit). Ini pilihan desain yang
  disengaja: render hanya di terminal interaktif; output pipa selalu
  markdown mentah persis keluaran model supaya aman untuk skrip/file
  (lihat FAQ). Di terminal `NO_COLOR`/`TERM=dumb` strukturnya tetap
  ter-render tanpa ANSI.
- **Syntax highlighting penuh** — tokenizer sendiri (zero deps) untuk
  JavaScript/TypeScript, Python, Bash, JSON, HTML, CSS, Go, Rust, PHP,
  SQL, YAML, TOML, Markdown, C/C++, Java, dan Kotlin: kata kunci, string,
  angka, komentar, fungsi, tipe, properti, dan dekorator masing-masing
  berwarna mengikuti tema. Berlaku di blok kode jawaban (mode simpel +
  dashboard), preview diff izin (hanya simbol `−`/`+` berwarna,
  tanpa latar baris penuh), dan riwayat sesi. Komentar blok/template literal lintas baris tetap
  benar saat streaming. Matikan dengan `/tampilan syntax off` atau
  `KEYA_SYNTAX=0`; bahasa asing tampil polos apa adanya.
- **Animasi menulis kode** — pena + penghitung baris saat `write_file` /
  `edit_file` berjalan; spinner fase provider disapu gradasi tema.
- **Indikator fase provider** — label tampil tenang `berpikir…`
  selama satu request berjalan di bawah 3 detik (tidak berganti
  menghubungi/menunggu tiap langkah tool), lewat itu baru jujur
  `menunggu provider…` (belum ada teks jawaban; reasoning yang
  disaring tetap fase ini, diberi catatan `model berpikir`), dan
  `menjawab…` sejak teks pertama tampil. Timer yang tampil adalah
  timer giliran yang stabil, tidak reset tiap request. Tunggu lewat
  15 detik menampilkan petunjuk sekali per giliran (`provider
  lambat — Ctrl+C batal, /models ganti model`) sebagai pendamping
  status bar selama tree berjalan, baris permanennya sesudah tree
  selesai — tidak pernah menyelinap di tengah tree. Retry provider
  satu baris status yang diperbarui (`coba lagi n/m`), bukan baris
  baru tiap percobaan; di pipa tetap tercatat ringkas. Error
  provider manusiawi pendek (sebab + tindakan, mis. kuota habis →
  ganti model/provider lewat `/models`), tanpa JSON mentah atau
  request_id di layar utama. Batas token bermakna pertama 60 detik
  per request (`KEYA_FIRST_TOKEN_TIMEOUT_MS`, `0` = mati): chunk
  reasoning/keepalive tidak meresetnya, indikator menyebut
  `menunggu provider… 45,0 dtk (batas 60 dtk)`, dan lewat batas
  REPL interaktif menanyakan lanjut menunggu / ganti model
  (`/models`) / batalkan giliran (tool yang sudah selesai tidak
  diulang); pipa gagal jujur atau failover ke provider cadangan.
  Replay `/resume` merangkum run tool-call berurutan jadi satu
  kotak tree berkelompok tanpa JSON mentah (detail di
  `/expand langkah`); pesan teks tetap kotak masing-masing. Kotak selesai menyebut rincian tunggu
  bila dominan, mis. `selesai · 33,5 dtk (tunggu provider 31,0 dtk)
  · 1 langkah`. Berlaku di mode simpel, status bar, dan dashboard;
  pipa/`NO_COLOR` bersih tanpa frame animasi.
- **Diff izin yang jujur** — preview diff berwarna sebelum kamu menyetujui
  perubahan; di terminal ≥ 100 kolom berdampingan kiri-merah kanan-hijau.
- **Tema warna** `/theme`: `default` (bawaan) / `mint` / `ungu` /
  `oranye` / `merah-muda` (alias `pink`) / `matrix` / `mono` / `sunset`,
  tersimpan di config. Tanpa argumen di terminal interaktif, `/theme`
  membuka picker dengan pratinjau warna langsung saat sorotan
  bergerak (belum tersimpan): Enter menerapkan + menyimpan, Esc
  membatalkan dan mengembalikan tema semula persis. Di pipa tetap
  daftar bernomor yang dijawab nomor/nama; seluruh aksen mengikuti (banner, kotak, tree,
  picker, separator kotak selesai, dashboard, syntax highlighting,
  teks bantuan `keya --help` + `/help`, doctor, daftar
  provider/skill, `/todo`, `/trust`, `/swarm`),
  diff tetap hanya simbol `−`/`+` yang berwarna, `NO_COLOR` dihormati.
  Judul gradasi, logo startup, status bar nempel di terminal biasa dan
  status line mengalir di Termux (scroll region memang tidak dipakai
  di Termux — itu disengaja).
- **Titik status provider** di header mode simpel + dashboard:
  `● sehat` hijau / `● lambat` kuning (respons lambat, HTTP 429, atau
  berhasil sesudah retry) / `● gagal` merah / `○ belum diketahui`
  redup — dari hasil request nyata terakhir, bukan polling. Satu
  probe hemat `GET /models` saat startup/ganti provider (dedupe +
  throttle, tanpa polling agresif; matikan dengan
  `"providerProbe": false` atau `KEYA_PROVIDER_PROBE=0`) supaya titik
  tidak hijau palsu; bukti basi (> 30 menit) kembali belum diketahui.
- **Header ringkas**: banner besar hanya di awal sesi (atau `/banner`);
  header berikutnya — sesudah ganti provider/model/mode/tema, `/clear`,
  hasil probe startup — satu baris tipis terpusat
  `model · provider · ● status · mode` (juga `/tampilan header`), tidak
  mengulang kotak besar tiap giliran/resize. Mode simpel tetap bawaan.
  Di pipa/non-TTY banner tampil sebagai baris polos terbaca (bukan
  kotak lebar mengasumsikan terminal), dan model + provider berbagi
  ruang judul sempit — provider tidak dibuang utuh. `/help` ringkas
  per kategori; `/help <kategori>` detail seksi, `/help semua`
  daftar penuh.
- **Dashboard opsional** — TUI full-screen (monitoring | eksekusi / chat /
  input) lewat `--dashboard`; default tetap tampilan simpel linear.
- **Input multi-baris** — tempel teks multi-baris apa adanya (bracketed
  paste): newline tempelan tidak mengirim, seluruh teks jadi satu pesan
  saat Enter. Terminal tanpa bracketed paste (newline tempelan tiba
  sebagai Enter mentah) dikenali lewat heuristik burst input cepat:
  seluruh tempelan tetap masuk sebagai satu input utuh dan baru
  terkirim sesudah Enter eksplisit; ketikan manusia normal tidak
  berubah. Tempelan kecil tampil inline dengan penanda `⏎`,
  tempelan besar diringkas `[tempelan N baris]` di baris input (isi
  tetap utuh terkirim). <kbd>Alt</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>J</kbd> menyisipkan baris
  baru tanpa mengirim; Enter biasa mengirim. Kotak `You` menampilkan
  semua barisnya, riwayat ↑/↓ memanggil pesan multi-baris sebagai satu
  entri, dan tempelan saat giliran berjalan masuk antrean sebagai satu
  pesan. Slash command tetap satu baris — tempelan multi-baris yang
  diawali `/` terkirim sebagai pesan biasa. Berlaku di mode simpel dan
  dashboard; pipa/non-TTY tidak berubah. Di menu/wizard tempelan dibuang
  utuh (isinya tidak menjawab pilihan/field berikutnya), dan tempelan
  tanpa penanda akhir tidak menelan input selamanya: <kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>Esc</kbd> selalu
  jadi jalan keluar, ada batas ukuran 1 MB (kelebihan ditandai terpotong
  secara jujur) dan batas durasi.

### Agent & tool

- Tool bawaan: `read_file`, `write_file`, `edit_file`, `multi_edit`,
  `todo`, `list_dir`, `glob`, `grep_search`, `bash`, `git_status`,
  `git_diff`, `list_skills`, `load_skill`, `install_skill`,
  `web_search`, `web_fetch`, `spawn_agent`, `ask_user` — semua path
  file dikunci ke direktori project, sadar symlink. Tool server MCP
  (`mcp__<server>__<tool>`) ditambahkan dinamis bila server MCP
  terkonfigurasi + dipercaya.
- **`multi_edit`** mengubah beberapa file atomik dengan satu izin
  (diff gabungan tampil di prompt): semua edit divalidasi dulu, satu
  gagal = tidak ada file yang berubah. **`todo`** mencatat daftar
  tugas (pending/in_progress/done) yang tampil di tree eksekusi dan
  **persisten per project antar sesi**: tersimpan di
  `~/.keya/todos/<hash-path-project>.json` (0600, tulis atomik +
  lock antar-proses, di luar repo — folder project tidak dikotori;
  project pindah folder berarti daftar baru). Kelola manual lewat
  `/todo` (`tambah <teks>`, `mulai|selesai|buka|hapus <nomor>`,
  `bersih` menghapus yang selesai, `hapus semua`); tanpa argumen di
  terminal interaktif `/todo` membuka picker (Enter menandai
  selesai/membuka lagi, Ctrl+D menghapus sesudah konfirmasi,
  daftar refresh di tempat; pipa tetap daftar teks). Daftar yang sama
  dipakai tool `todo` model. Tool `todo` tunduk gate izin kategori
  **todo** sendiri (mode `ask` minta izin, `[a]` auto todo saja;
  mode `plan` menolak karena mutasi persisten; `/todo` manual olehmu
  tidak lewat gate). Teks todo selalu satu baris bersih — newline
  dan escape terminal dibuang saat disimpan/ditampilkan/disuntikkan
  ke prompt. Sesi baru bersih dari todo lama: tidak tampil saat
  startup dan tidak disuntikkan ke konteks model — daftar hanya
  muncul bila kamu membuka `/todo` (sejak itu ikut konteks sesi
  ini) atau melanjutkan sesi lama lewat `/resume`; `/clear`
  menutupnya lagi. Todo baru yang dibuat model di sesi baru tetap
  tersimpan tanpa menimpa sisa lama. File todo
  rusak dicadangkan sebelum ditimpa. Subagent memakai daftar
  sesaat, tidak menimpa daftar utama. Sesudah `write_file`/`edit_file`/`multi_edit`, file
  JS/JSON yang diubah dicek sintaksnya dan hasilnya disebut ringkas
  di hasil tool (modul ESM dilaporkan dilewati, bukan alarm palsu).
- **Batas langkah yang manusiawi** — default 50 langkah tool per giliran
  (`/steps`, `KEYA_MAX_STEPS`); saat mentok di REPL kamu ditanya mau
  lanjut. Berhenti tidak diam: efek tool terakhir dilaporkan, lalu satu
  langkah penutup tanpa tool merangkum apa yang selesai dan belum.
- **Hemat tokens** — `read_file` 500 baris sekali baca dengan info rentang,
  rentang yang sama tidak dibaca ulang, hasil tool sangat panjang dipotong
  tengahnya, `/compact` meringkas riwayat panjang (dengan backup).
  Riwayat yang dikirim tiap langkah dipruning: hasil tool/tempelan/`@file`
  lama yang besar jadi cuplikan kepala+ekor berpenanda di salinan kirim
  (isi penuh tetap di file sesi; batch tool terbaru dan pesan user
  terakhir selalu utuh), dan tempelan/`@file` besar diberi peringatan
  perkiraan tokens sebelum terkirim. Body request besar bisa di-gzip
  hanya bila diaktifkan eksplisit per provider (`"gzipRequest": true`
  di objek provider atau `KEYA_GZIP_REQUEST=1`) — bawaan mati karena
  tidak semua provider menerima `Content-Encoding: gzip`.
- **Lampiran `@file`** — token `@path` di prompt menyisipkan isi file
  (maks 32 KB per file, maks 10 lampiran dan total teks 128 KB per
  prompt; kelebihan ditolak dengan catatan jujur) sebagai konteks.
  Nama berspasi pakai kutip (`@"nama file.txt"`), nama unicode boleh,
  tanda baca kalimat di ekor token tidak ikut jadi path. File rahasia
  (`.env`, kunci, kredensial) tidak dilampirkan — `.env.example`
  tetap bebas.
  **Gambar** `@layar.png` (jpg/png/webp/gif,
  maks 5 MB per gambar dan total 10 MB per prompt, harus di dalam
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
  `/checkpoint daftar` membuka picker titik rollback di terminal
  (pipa: daftar teks), `/rollback [id]` membalikkan semuanya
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
  Retensi maks 20 checkpoint / 50 MB.
- **Tugas background** — `/bg <perintah>` (atau tool `bash` dengan
  `background:true`) menjalankan perintah lama di belakang; keya tetap
  bisa diajak ngobrol. `/jobs` di terminal membuka picker
  (status + durasi; Enter detail output, Ctrl+D menghentikan
  sesudah konfirmasi, job selesai ditandai dan tidak bisa
  dibatalkan; pipa: daftar teks), `/jobs <id>`
  output terakhir, `/jobs stop <id>` menghentikan (SIGTERM ke grup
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
  secara bawaan (maks 64 KB per file); bisa dimatikan di `/trust`,
  dan di mode ketat baru dimuat sesudah diizinkan per hash.
- **Search internet** — tool `web_search` + `web_fetch` tanpa kunci API:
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
  (di terminal picker panah + ketik filter, Enter menampilkan
  definisi ringkas terbungkus lebar layar; pipa daftar teks)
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
  project wajib izin sekali per hash config sebelum di-start. Daftar: `/mcp`
  (lihat [MCP & worktree](#mcp--worktree)).
- **Worktree** — `/worktree new <nama>` membuat git worktree di
  `.keya/worktrees/<nama>` (branch `keya/<nama>`); `spawn_agent`
  dengan `isolation: "worktree"` menjalankan subagent terisolasi di
  worktree baru, folder utama tidak disentuh
  (lihat [MCP & worktree](#mcp--worktree)).

### Provider

- **Provider apa pun yang OpenAI-compatible** — alamat endpoint (`baseURL`),
  kunci API, dan model kamu yang menentukan; tidak ada preset bawaan.
  Parameter generasi per provider bisa diatur di config:
  `temperature` (0–2), `maxTokens`, `topP` (0–1) diteruskan ke
  provider; nilai di luar rentang tidak diteruskan dan dilaporkan
  `/doctor`. Tanpa parameter itu, bawaan provider yang berlaku.
- **Menu provider interaktif** — `keya provider` membuka menu panah <kbd>↑</kbd><kbd>↓</kbd>:
  daftar, tambah, pakai, ganti model, hapus, ganti nama, ganti kunci API,
  tes koneksi (latensi + jumlah model), segarkan daftar model, cari model
  lintas provider, cadangan/pulihkan config, validasi config.
- **Wizard tambah provider** — nama → baseURL → kunci API (input tersembunyi)
  → model (ambil daftar dari provider lalu saring dengan ketikan, atau
  ketik manual) → ringkasan sebelum simpan.
- Banyak provider sekaligus di satu config. `/models` menampilkan
  model **semua provider** berkelompok per provider (dari cache
  `models[]` config, tanpa menembak jaringan saat dibuka; refresh
  per provider ada di dalam picker) — memilih model provider lain
  memindah provider aktif sekalian dan tersimpan. Filter menyaring
  nama model dan nama provider. `/model <nama>` yang ada di provider
  lain ikut memindah; nama sama di beberapa provider ditolak sebagai
  ambigu, bentuk `/model <provider>/<model>` diterima bila tidak
  bentrok dengan nama model ber-slash. `/provider` tetap ada.

### Ketahanan jaringan & hemat kuota

- **Failover provider otomatis** — sesudah retry transien provider
  utama habis (408/425/429/5xx/jaringan putus), request yang sama
  dicoba ke provider cadangan berikutnya sesuai urutan config
  `fallbackProviders` (array nama; atur juga lewat picker
  `/fallback` tanpa argumen di terminal — lihat urutan sekarang,
  tambah/hapus/naik-turun, provider aktif ditandai, tersimpan
  config — atau `/fallback nama1,nama2`, kosongkan `/fallback off`, env
  `KEYA_FALLBACK_PROVIDERS` pisah koma menang). Cadangan memakai
  model + kunci miliknya sendiri. Catatan jujur tampil di giliran
  (pindah dari X ke Y + alasan) dan kotak selesai menyebut provider
  yang benar-benar melayani. Failover hanya untuk sisa giliran itu:
  `activeProvider` di config **tidak** ditimpa diam-diam, giliran
  berikut mulai lagi dari provider aktif pilihanmu. Error permanen
  (400/401/403/404, mis. kunci salah/model tidak ada) tidak
  failover — berhenti jujur. Failover terjadi di batas request
  model: tool yang sudah jalan tidak diulang, riwayat tool tetap
  berpasangan. Nama cadangan yang tidak dikenal/sama dengan aktif
  dilewati dan dilaporkan `/doctor` + `/fallback`.
- **Combo models** — daftar model bernama (boleh lintas provider)
  dengan strategi, dibuat/diubah/dihapus lewat picker `/combo` di
  terminal (nama → strategi → anggota dari katalog model; Enter
  tambah/hapus anggota, Ctrl+D hapus combo sesudah konfirmasi)
  atau pipa: `/combo buat <nama> <fallback|rotasi|vote>
  <provider/model,provider/model>`, `/combo daftar`,
  `/combo pakai <nama|off>`, `/combo strategi <nama> <strategi>`,
  `/combo hapus <nama>`. Tersimpan config `combos` + `activeCombo`
  (maks 20 combo, 8 anggota); combo aktif juga muncul sebagai
  pilihan di `/models` (ditandai combo + strategi) dan header/
  status menampilkan combo + model yang melayani (elipsis muat 40
  kolom). Memilih model/provider biasa mematikan combo; env
  `KEYA_MODEL`/`KEYA_PROVIDER` menang atas combo sesi itu
  (disebut di `/combo` + `/doctor`). Selama combo aktif, rantai
  anggotanya menggantikan `fallbackProviders`. Anggota provider
  terhapus/belum lengkap/model tidak ada di daftar tersimpan
  provider ditandai jujur dan dilewati saat jalan; combo tanpa
  anggota yang bisa dipakai menolak request dengan pesan jelas,
  tidak diam-diam memakai provider lain. Akuntansi `/cost` tetap
  per anggota yang benar-benar menjawab, budget tetap
  menghentikan. Strategi:
  - `fallback` — anggota pertama gagal transien (408/425/429/
    5xx/jaringan, sesudah retry), melewati batas token bermakna
    pertama 60 detik, atau modelnya hilang di server (404) →
    anggota berikut di giliran yang sama, tanpa mengulang tool
    yang sudah selesai. Batas token pertama pindah anggota
    otomatis (tidak ditahan prompt interaktif) selama masih ada
    anggota berikut; anggota terakhir yang lambat tetap memicu
    prompt lanjut/ganti/batal seperti biasa.
  - `rotasi` — tiap giliran mulai dari anggota berikutnya
    bergiliran (state per sesi, mulai anggota pertama saat sesi/
    aktivasi; giliran gagal tidak mengacaukan urutan), gagal
    transien di tengah giliran lanjut ke anggota berikut
    melingkar. Subagent tidak memajukan rotasi.
  - `vote` — hanya jawaban teks singkat (≤4000 karakter) tanpa
    tool yang divote: anggota pertama ditanya dengan tool seperti
    biasa; bila ia meminta tool atau jawabannya panjang, vote
    tidak jalan dan giliran normal. Bila teks singkat, anggota
    lain (maks 5 total, minimal 2) ditanya tanpa tool secara
    paralel dan suara mayoritas deterministik menang (seri:
    anggota paling awal; tanpa mayoritas disebut jujur). Tool
    dari jawaban vote tidak pernah dijalankan. **Biaya tokens
    kira-kira sebanyak anggota yang ditanya** — disebut saat
    aktivasi, di daftar/picker, dan di catatan giliran sebelum
    request tambahan dikirim; semua anggota tercatat di `/cost`
    (label `combo-vote`), budget habis = vote tambahan tidak
    dikirim. Vote tidak jalan di subagent/lane swarm.
  Tujuan eksplisit subagent/`/review`/`/advisor` (provider/model
  definisi atau argumen) menang atas combo induk; tanpa tujuan
  eksplisit anak ikut rantai fallback combo.
- **Tahan jaringan putus (REPL)** — prompt yang gagal terkirim
  karena jaringan diantre persisten di `~/.keya/queue.json`
  (mode `0600`, maks 20 prompt): status antre terlihat, daftar/
  batal lewat picker `/queue` tanpa argumen di terminal (Enter
  detail, Ctrl+D batalkan sesudah konfirmasi, termasuk giliran
  terputus yang menunggu lanjut otomatis) atau
  `/queue batal <nomor|id|semua>`, coba
  sekarang `/queue kirim`. Probe koneksi ringan (`GET /models`)
  dengan backoff berlipat 5→60 detik (hemat baterai/kuota);
  prompt terkirim otomatis begitu koneksi balik. Antre selamat
  antar restart, tapi prompt dari folder lain tidak dikirim
  otomatis dari folder yang salah. Giliran yang putus di tengah
  (tool sudah jalan) dilanjutkan otomatis dari riwayat tercatat —
  tool selesai tidak dieksekusi ulang; manualnya `/queue lanjut`. Tool
  yang statusnya tidak diketahui (proses mati di tengah eksekusi)
  ditanyakan dulu lalu ditandai jujur di riwayat, tidak ditebak
  dan tidak diulang diam-diam. Batas jujur: prompt bergambar dan
  delegasi agent tidak diantre (tidak bisa direplay utuh); mode
  headless `keya run`/dashboard tidak mengantre — error jaringan
  dilaporkan apa adanya. Matikan antre: `offlineQueue: false`
  atau `KEYA_OFFLINE_QUEUE=0`.
- **Mode hemat kuota (budget tokens sesi)** — mati secara bawaan.
  Atur lewat config `tokenBudget`, env `KEYA_TOKEN_BUDGET`, atau
  `/budget <angka>` (tersimpan; `/budget` menampilkan sisa,
  `/budget off` mematikan). Sisa budget tampil di kotak selesai,
  status bar/line, dan `/cost`. Di ≥80% ada peringatan sekali per
  sesi + kompresi riwayat agresif sekali per giliran (ringkasannya
  sendiri memakai token sekali — disebut di catatan). Budget habis:
  di REPL ditanya dulu (lanjut hanya giliran itu atas izinmu),
  non-interaktif berhenti jujur sebelum request berikutnya — tidak
  diam-diam lanjut boros. Hitungan memakai total tokens sesi
  `/cost` (usage asli provider, perkiraan ditandai bila provider
  tidak mengirim usage); `keya run` menghitung per proses run itu.

### Sekali jalan & headless

- `keya run "<prompt>"` menjalankan satu giliran non-interaktif
  (tulis/bash butuh `--yolo`). Prompt bisa dari stdin:
  `echo "..." | keya run` atau `keya run -`.
- `keya run --json "<prompt>"` mencetak **satu objek JSON** hasil di
  stdout (`ok`, `response`, `provider`, `model`, `tools`, `todos`,
  `usage`, `tokens`, `notes` (termasuk catatan failover/budget), `sessionFile`; gagal: `ok:false` + `error` + `notes`) —
  catatan lain pergi ke stderr, jadi aman dipipa ke `jq`/skrip.
- Pemberitahuan versi baru di REPL: cek registry npm maks sekali
  sehari di latar, satu baris, tidak menghalangi; matikan dengan
  `updateCheck: false` di config atau `KEYA_UPDATE_CHECK=0`.

### Sesi

- **`/doctor`** (juga `keya doctor`) — cek kesehatan
  config/provider/skills/agent/hook/MCP/Node/git/folder project:
  config terbaca/valid, provider aktif ada, baseURL valid, provider
  bisa dihubungi + jumlah model, model aktif ada di daftar, apiKey
  terisi (tidak pernah dicetak), skills/agent/hook/server MCP
  terpasang + status trust-nya, versi Node, folder project bisa
  ditulis, git tersedia. Doctor tidak mengubah file/config apa pun
  dan tidak men-start server MCP, tapi ia menghubungi provider
  (`GET /models`) dan menjalankan `git --version`. Offline tampil
  sebagai peringatan jujur, bukan vonis rusak.
- **`/cost`** — rincian tokens sesi per model+provider (request, masuk,
  keluar, total, dan token dari cache provider bila provider
  melaporkannya); usage asli provider bila ada, perkiraan ditandai bila
  tidak. Persisten per sesi (ikut `/resume`). Tanpa harga uang — tarif
  tiap model/provider tidak diketahui keya.
- **`/context`** — estimasi pemakaian konteks request berikutnya per
  kategori terpisah (system prompt inti, rules, indeks skill, indeks
  agent, instruksi project, todo/ringkasan, instruksi swarm, riwayat,
  argumen tool_call, hasil tool, skema tool bawaan + skema tool MCP
  yang servernya sedang jalan, gambar; ~4 char/token, gambar ~1.000
  tokens/gambar — angka kasar dan disebut estimasi; pruning riwayat
  kirim dan hematnya disebut, server MCP yang belum start memang
  tidak mengirim skema). Bila `contextWindow` diisi di config provider (atau
  `contextWindows` per model), persen terhadap window + peringatan
  kisaran 40%/60% ikut tampil; tanpa itu persen tidak dikarang.
- Sesi tersimpan otomatis, `/sessions` dan `/resume` tanpa argumen
  di terminal interaktif langsung membuka picker sesi (menu panah +
  ketik filter, pola `/models`): Enter membuka sesi terpilih,
  Ctrl+D/Delete menghapusnya sesudah konfirmasi picker (judul +
  tanggal disebut) lalu daftar refresh di tempat, Esc batal. Di
  pipa/non-TTY keduanya tetap daftar teks bernomor berpaging (8 per
  halaman, `n`/`p` pindah halaman, `d<nomor>` hapus). Dari slash: `/sessions hapus
  <nomor|id>` atau `/sessions hapus semua` (konfirmasi y/n, jalan
  juga di pipa). Sesi yang sedang aktif tidak bisa dihapus dari
  dalam dirinya; file sesi + sidecar `.meta`/`.cost` benar-benar
  terhapus dari disk.
  `/sessions cari <kata>` (atau `/sessions <kata>`) menyaring sesi
  tersimpan dari isinya; `/sessions ekspor [md|json] [path]`
  mengekspor sesi aktif ke file project (markdown terbaca atau JSON
  terstruktur, tanpa system prompt dan base64 gambar).
  File sesi menyimpan snapshot riwayat per giliran: `/rewind [n]`
  mundur n giliran percakapan, `/branch [nama]` mem-fork sesi jadi
  sesi baru tanpa mengubah asal (lihat
  [Rewind, branch, goal & review](#rewind-branch-goal--review)).
- **`/goal <kondisi>`** — loop giliran sampai model menyatakan selesai
  (baris `GOAL_DONE`) dan perintah `--check` (bila ada) kode keluar 0, dengan
  batas iterasi + budget tokens.
- **`/review [--thermos] [provider/model]`** — review read-only
  `git diff` (staged + unstaged) oleh provider/model kedua dari
  config bila ada. `--thermos` menjalankan dua reviewer paralel
  (rubrik kebenaran/keamanan: devex-breaking, feature-flag leak,
  intended-breakage; rubrik code-quality: file >1k baris
  presumptive blocker, spaghetti, code-judo) lalu sintesis dedupe.
- **`/advisor <pertanyaan>`** — checkpoint konsultasi read-only
  opt-in ke provider/model kedua sebelum keputusan besar atau saat
  stuck: briefing verbatim, verdict
  proceed/proceed-with-changes/stop + confidence. Tidak menyala
  sendiri; verdict tidak mengikat.
- Riwayat input persisten (panah ↑/↓ antar sesi), Tab melengkapi slash
  command, baris yang diketik di tengah giliran diantrekan rapi.
- Notifikasi Termux saat giliran selesai (bila `termux-notification` ada),
  salin jawaban terakhir ke clipboard dengan `/copy`.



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
  di `.keya/skills/<nama>/SKILL.md` (project menang bila nama sama dan
  secara bawaan langsung aktif; bisa dimatikan di `/trust`, dan di
  mode ketat baru aktif sesudah `/trust skills/<nama>` — sebelum itu
  tidak masuk indeks dan tidak menimpa skill global; statusnya tampil
  di `/skills`).
  Maks 200 skill terindeks, `SKILL.md` maks 256 KB; yang bermasalah
  (terlalu besar, symlink menunjuk keluar folder skills) dilewati dan
  dilaporkan di daftar skill.
- **Muat hemat tokens** — system prompt hanya memuat indeks ringkas
  (nama + deskripsi pendek). Bila tugasmu cocok dengan deskripsi sebuah
  skill, keya memanggil tool `load_skill` sebelum bekerja dan mengikuti
  isinya; skill yang sama tidak dimuat ulang dalam satu sesi. Kamu juga
  bisa memuat manual lewat `/skills` (picker panah + ketik filter:
  Enter membuka detail berisi pratinjau isi, dari sana muat skill
  atau tampilkan isi penuh; Ctrl+D menghapus skill **global**
  sesudah konfirmasi berbawaan Batal — skill project tidak dihapus
  dari picker) atau `/skills <nama>`.
- **Pasang skill** — dari CLI:

  ```sh
  keya skill add ./folder-skill-saya
  keya skill add https://example.com/repo-skill.git
  keya skill list
  keya skill remove rapikan-commit
  ```

  Repo git yang berisi banyak skill (di root atau subfolder satu level)
  akan menawarkan pilihan. Folder `.git`/`node_modules` tidak ikut
  tersalin, total maks 5 MB, nama duplikat ditolak kecuali `--force`.
  Sumber git hanya `https://…`, `ssh://…`, atau `git@host:path` —
  skema lain (`http://`, `git://`, `file://`, transport helper
  `ext::…`) dan awalan `-` ditolak sebelum git dipanggil; folder lokal
  tetap boleh. Host clone wajib **publik** (anti-SSRF yang sama
  dengan `web_fetch`): alamat privat/lokal dan hostname yang
  resolve ke alamat privat ditolak sebelum git dipanggil.
  `SKILL.md` berupa symlink ditolak tanpa membaca targetnya.
  Clone dibatasi **selama unduhan**: maks 50 MB dan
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
<!-- .keya/commands/periksa.md -->
---
description: Periksa file dengan fokus tertentu
argument-hint: "[file] [fokus]"
mode: plan
---

Periksa $1 dengan fokus $ARGUMENTS. Baca filenya dulu, laporkan temuan
per tingkat keparahan, jangan mengubah apa pun.
```

Lalu di REPL: `/periksa app.js keamanan` — atau sekali jalan:
`keya run "/periksa app.js keamanan"`. Nama contoh ini sengaja bukan
nama builtin: `/review` sudah dipakai perintah bawaan review diff,
dan custom command bernama sama dengan builtin tidak akan pernah
jalan (builtin menang, ditandai di `/commands`).

- **Lokasi** — project di `.keya/commands/<nama>.md`, global di
  `~/.keya/commands/<nama>.md`; project menang bila nama sama dan
  bawaan langsung aktif — yang dimatikan/belum dipercaya (mode ketat)
  tidak menimpa command global bernama sama. Nama
  hanya huruf/angka/`-`/`_`. Nama yang bentrok dengan builtin
  (`/help`, `/model`, …) kalah: builtin yang jalan, dan `/commands`
  menandai bentroknya. Daftar lengkap + status: `/commands` (di
  terminal picker panah + ketik filter: Enter menjalankan command
  terpilih persis seperti mengetik slash-nya, argumen ditanya dulu
  bila command memakai `argument-hint`/`$ARGUMENTS`/`$1`–`$9`;
  command bentrok builtin atau versi project yang belum dipercaya
  ditolak dengan pesan jelas; pipa daftar teks).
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
  anak. Agent tidak ditemukan / agent project dimatikan atau belum
  dipercaya di mode ketat = command ditolak jujur, tidak jalan
  sebagai prompt biasa.
- Kotak `You` menampilkan yang kamu ketik (`/periksa app.js keamanan`),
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
  `~/.keya/rules/<nama>.md`; project menang bila nama sama dan bawaan
  langsung aktif — yang dimatikan/belum dipercaya (mode ketat) tidak
  menimpa rule global bernama sama, maks 64 KB per file. Daftar +
  status: `/rules`.
- Isi rule adalah konteks/instruksi kerja, bukan izin tool — gate
  `ask`/`plan`/`yolo` tetap berlaku apa adanya.

### Trust: command, rule, agent, hook, skill, instruksi & server MCP project

> File di `.keya/` milik project — plus `AGENTS.md`/`KEYA.md` di root
> project — adalah prompt/kode pihak ketiga: repo asing bisa
> menyelipkannya. Trust-nya dua lapis: item **prompt** (command,
> rule, agent, skill, instruksi) secara **bawaan langsung aktif**
> (pilihan pemilik: awalan startup bersih), sedangkan item
> **eksekusi** (hook, server MCP) **selalu wajib izin sekali per
> hash isi** sebelum jalan/di-start — prompt ringkas satu baris saat
> pertama dipakai, non-interaktif tidak menjalankannya. Instruksi
> repo asing tetap ikut membentuk perilaku model, jadi jangan buka
> repo yang tidak kamu kenal, atau nyalakan mode ketat di bawah.

- `/trust` tanpa argumen di terminal interaktif = picker item
  project yang sedang aktif (panah + ketik filter, berkelompok per
  jenis): Enter atau Ctrl+D mencabut izin item terpilih sesudah
  konfirmasi berbawaan Batal yang menampilkan detailnya — perintah
  hook, command/URL MCP (kredensial teredaksi, nilai env/header
  tidak ditampilkan) — lalu daftar refresh di tempat. Di
  pipa/non-TTY `/trust` tetap daftar semua item project berkelompok
  per jenis + statusnya (`aktif` / `dimatikan` /
  `belum diizinkan (eksekusi)` / `belum dipercaya` di mode ketat) +
  cara mengubahnya. Startup hanya
  menampilkan satu baris ringkas
  bila ada item eksekusi yang belum diizinkan (atau item apa pun di
  mode ketat).
- Matikan per item atau semua: `/trust matikan <jenis>/<nama>`,
  `/trust matikan semua`. Item yang dimatikan tidak aktif di mode
  mana pun sampai `/trust nyalakan <jenis>/<nama>` / `nyalakan semua`.
- **Mode ketat** (`/trust ketat`, config `trustProject: false`, atau
  env `KEYA_TRUST_PROJECT=0`): item prompt pun tidak aktif sebelum
  diizinkan eksplisit per **hash isi file** di `~/.keya/trust.json`
  (mode `0600`); isi berubah = tanya lagi, startup menampilkan satu
  baris ringkas, pipa/non-interaktif menolak yang belum dipercaya.
  Hook/MCP wajib izin per hash di mode mana pun. Kembali ke bawaan:
  `/trust bawaan`. Untuk server MCP hash-nya per entri server.
- Izin per nama tetap bisa: `/trust <nama>`, `/trust commands/<nama>`,
  `/trust rules/<nama>`, `/trust agents/<nama>`, `/trust hooks`,
  `/trust skills/<nama>`, `/trust instruksi/AGENTS.md` (alias
  `/trust AGENTS.md` / `/trust agents-md`, begitu juga `KEYA.md` /
  `keya-md`), `/trust mcp/<nama>`, `/trust semua`. Bentuk tunggal
  jenisnya (`/trust command/<nama>`, `rule/`, `agent/`, `skill/`)
  juga diterima, dan nama boleh tanpa akhiran `.md`. Nama yang
  ambigu ditolak dengan daftar kandidatnya — sebut lengkap
  `<jenis>/<nama>`. Symlink yang menunjuk keluar foldernya selalu
  ditolak.
- `/trust longgar` adalah alias lama `/trust bawaan` (kembali ke dua
  lapis: prompt aktif, eksekusi tetap izin per hash) — masih diterima
  supaya kebiasaan lama tidak putus, tapi yang diajarkan di bantuan
  adalah `bawaan`.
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
  tetap minta izin (berlabel `[subagent <nama>]`). Agent project
  bawaan aktif sebagai prompt (dimatikan/belum dipercaya di mode
  ketat ditolak), tetapi definisi project yang mengalihkan
  provider/model atau membawa tool berbahaya (`bash`, `write_file`,
  `edit_file`, `multi_edit`, `install_skill`, `todo`, tool MCP)
  wajib izin sekali per hash saat spawn, dengan tujuan ditampilkan.
  Global tanpa trust.
- **Biaya** — tokens anak masuk `/cost` sebagai baris terpisah berlabel
  `subagent:<nama>`, persisten per sesi seperti baris induk.

### Mode swarm otomatis (`/swarm`)

`/swarm on` menyalakan mode swarm (tersimpan di config sebagai
`"swarm": {"enabled": true, "maxAgents": 5}`; `/swarm <2-10>`
mengatur maks lane paralel, bawaan 5; `/swarm off` mematikan; env
`KEYA_SWARM=0|1` dan `KEYA_SWARM_MAX_AGENTS` menang saat start).
Header/status menampilkan `swarm ≤N` selama aktif.

Saat aktif, tiap tugas dinilai dari prompt-nya:

- **Tugas besar/terbagi** (daftar bernomor, banyak bidang disebut,
  audit/analisis menyeluruh, prompt panjang multi-bagian) — Keya
  berperan **koordinator**: membagi tugas jadi lane yang tidak
  tumpang tindih (kontrak file/bidang jelas per lane), memanggil
  `spawn_agent` untuk semua lane **sekaligus dalam satu respons**
  sehingga lane dieksekusi **paralel** (maks `maxAgents` bersamaan,
  sisanya antre), lalu menyintesis hasilnya dan memverifikasi klaim
  penting sendiri sebelum laporan akhir. Progres tiap lane tampil
  ringkas (`swarm lane <nama>: mulai/selesai/gagal`); prompt izin
  lane diserialisasi satu per satu dengan label `[lane <nama>]`;
  gate/mode sama dengan induk; **Ctrl+C membatalkan semua lane**;
  **budget tokens sesi berlaku gabungan** semua lane; lane yang
  gagal dilaporkan apa adanya dan tidak membunuh lane lain.
- **Tugas kecil** — dikerjakan langsung tanpa subagent supaya tidak
  boros token, dan itu dinyatakan di awal giliran.

Kontrak handoff lane: laporan akhir lane wajib baris
`Verification: <live-verified|test-verified|typecheck-only|blocked|failed>`
plus `Evidence:` (perintah -> output) untuk kategori tertinggi —
tanpa bukti diturunkan, `phone-verified` ditolak dari lane (hanya
hak user), dan laporan koordinator tidak mengklaim lebih tinggi
dari kategori lane. Angka lane ditulis `Measure: label = nilai |
cmd: perintah ukur` dan diverifikasi ulang hanya bila perintahnya
read-only allowlist dan lolos gate izin bash; drift ditandai.
Kegagalan lane diklasifikasi (timeout/provider-error/tool-error/
context-exhausted/permission-denied/unknown) dengan saran retry
baku; retry otomatis sengaja tidak ada.

Tanpa definisi `.keya/agents` pun lane generik tetap jalan; agent
terdefinisi dipakai bila cocok dengan bidang lane. Beberapa
`spawn_agent` dalam satu respons model juga dieksekusi paralel di
mode ini (argumen `lane` memberi nama lane-nya).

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
  rahasia (`apiKey`, `token`, …) disembunyikan — kunci API tidak pernah
  diteruskan ke hook, termasuk lewat environment.
- **`timeout`** — detik, default 10, maks 60. Perintah jalan via
  `/bin/sh -c` di folder project.
- **Trust eksekusi** — `hooks.json` project adalah kode pihak
  ketiga: wajib izin sekali per hash isi sebelum jalan, di mode
  bawaan maupun ketat (prompt ringkas saat pertama dipakai;
  non-interaktif dan mode `plan` tidak menjalankannya). Global
  milikmu sendiri langsung jalan, kecuali di mode `plan`. Daftar +
  status: `/hooks`; `/doctor` juga menampilkan hook/agent terpasang + status trust-nya
  + status trust-nya.

## Rewind, branch, goal & review

### `/rewind [n] [--files]` dan `/branch [nama]`

File sesi (`~/.keya/sessions/*.json`) menyimpan snapshot riwayat pesan
per giliran user (format v3: `{version, messages, snapshots, branch?}`
dengan snapshot berupa offset ke riwayat, bukan salinan utuh — ukuran
file ~ukuran riwayat; maks 50 snapshot terakhir). Daftar sesi dibaca
dari sidecar `.meta` tanpa mem-parse penuh tiap file. Sesi format lama
(v2 dan array pesan polos) tetap
bisa di-`/resume` — snapshotnya diturunkan dari batas pesan user, lalu
termigrasi aditif saat disimpan lagi.

- `/rewind` tanpa argumen di terminal interaktif membuka picker
  titik rollback (snapshot giliran percakapan + checkpoint file
  folder ini; Enter memilih titik, lalu konfirmasi menyebut waktu
  titik + cakupan yang dikembalikan — percakapan saja atau sekalian
  rollback file — berbawaan Batal; batal tidak mengubah apa pun).
  `/checkpoint daftar` dan `/rollback` tanpa argumen membuka picker yang
  sama. Di pipa `/rewind` mundur 1 giliran; `/rewind 3` mundur 3
  giliran di mana pun. `n` tidak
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
  `GOAL_DONE` **dan** perintah `--check` (bila ada) kode keluar 0. Check
  gagal diteruskan outputnya ke iterasi berikut; check lulus tanpa
  `GOAL_DONE` juga belum cukup.
- Batas: `--max N` iterasi (default 10, maks 50) dan budget tokens
  loop 200.000 tokens sesi (atur `KEYA_GOAL_TOKEN_BUDGET`). Status
  tampil di baris status (`goal <iterasi>/<maks>`) dan tiap iterasi
  dicatat. <kbd>Ctrl</kbd>+<kbd>C</kbd> berhenti bersih.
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
  disebut; file rahasia (`.env`/kunci) dikecualikan dari diff dan
  disebut, isinya tidak dikirim ke provider reviewer. Diff besar
  dipotong (maks 60.000 karakter) dengan catatan.
- Temuan bernomor tingkat keparahan `[TINGGI]`/`[SEDANG]`/`[RENDAH]`,
  masuk riwayat sebagai pesan assistant supaya giliran berikut bisa
  menindaklanjutinya; biaya masuk `/cost` berlabel `review`.

## MCP & worktree

### Server MCP (`.keya/mcp.json` + `~/.keya/mcp.json`)

Keya bisa memakai tool dari server eksternal lewat protokol MCP:
stdio (JSON-RPC 2.0 newline-delimited) atau streamable HTTP
(`{ "url": "https://...", "headers": {...} }`, respons JSON/SSE,
session id diteruskan, redirect ditolak supaya header tidak bocor
ke host lain). Config project di `.keya/mcp.json`, global di
`~/.keya/mcp.json` (project menang bila nama sama sesudah
dipercaya — selama belum dipercaya versi global senama tetap aktif;
izin per hash dikelola di `/trust`):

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
- **Trust eksekusi**: server project adalah perintah pihak ketiga;
  wajib izin sekali per hash entri config sebelum di-start, di mode
  bawaan maupun ketat (config berubah = izin lagi; yang dimatikan
  tidak di-start). Global milikmu sendiri, tanpa trust. Di mode
  `plan` server tidak di-start sama sekali.
- **Env anak bersih**: hanya variabel dasar (`PATH`, `HOME`, `LANG`,
  `TERM`, `TMPDIR`, `USER`, `SHELL`) + `env` eksplisit config.
  kunci API provider tidak pernah bocor ke server MCP.
- Server mati/error/timeout dilaporkan jujur sebagai error tool,
  sesi tidak jatuh; panggilan berikut mencoba start ulang. Proses
  server dibersihkan saat keya keluar. `/mcp` tanpa argumen di
  terminal membuka picker server + status trust/OAuth (Enter aksi
  kontekstual: login OAuth bila belum login, logout sesudah
  konfirmasi bila sudah login, atau lihat detail; server project
  belum dipercaya tidak di-start dan tidak ditawari login; pipa:
  daftar teks); `/doctor` memeriksa config + status trust server
  MCP tanpa men-start server-nya (cakupan lengkapnya di bagian Sesi).
- Subagent hanya menerima tool MCP yang disebut eksplisit di
  allowlist `tools:` definisinya (nama penuh `mcp__<server>__<tool>`);
  tool default aman tidak memuat MCP.
- **OAuth 2.1 untuk streamable HTTP** — server yang meminta login
  diaktifkan dengan `"oauth": true` di entri server (atau objek
  `{ "clientId": "...", "clientSecret": "...", "scopes": [...],
  "redirectPort": 8765 }` untuk client yang didaftarkan manual;
  `redirectPort` menetapkan port callback loopback tetap).
  `/mcp login <nama>` menjalankan discovery Protected Resource
  Metadata (dari header `WWW-Authenticate` atau `.well-known`,
  resource wajib cocok dengan URL server) + metadata authorization
  server, dynamic client registration bila server mendukungnya,
  lalu authorization code + PKCE S256 (server tanpa S256 ditolak)
  dengan parameter `resource`. URL otorisasi dibuka di browser
  perangkat (Termux: `termux-open-url`) dan selalu ditampilkan;
  di terminal interaktif redirect ke `127.0.0.1` diterima
  otomatis, di jalur manual tempel URL redirect lengkap dengan
  `/mcp login <nama> <url>` (state terverifikasi; login menunggu
  berlaku 10 menit). Token + refresh token tersimpan 0600 di
  `~/.keya/mcp-oauth.json` (di luar repo), refresh berjalan
  otomatis saat token kedaluwarsa atau server membalas 401
  (rotasi refresh token disimpan; `invalid_grant` membersihkan
  token dan meminta login ulang), dan tantangan 403
  `insufficient_scope` diarahkan ke login ulang dengan scope baru.
  `/mcp logout <nama>` mencabut token — revokasi ke server bila
  endpoint-nya ada, plus hapus lokal. Status OAuth tampil di
  `/mcp` dan `/doctor`. Batasnya: endpoint OAuth wajib https
  (http hanya loopback), redirect pada request metadata/token
  ditolak, `"oauth"` tidak boleh bersamaan header `Authorization`
  statis, login ditolak di mode `plan`, dan trust eksekusi server
  project tetap wajib izin per hash sebelum request apa pun
  (discovery dan revokasi termasuk; logout server belum dipercaya
  hanya menghapus token lokal). Login interaktif tidak pernah
  dimulai diam-diam di tengah panggilan tool — 401 tanpa token
  menghasilkan error yang mengarahkan ke `/mcp login <nama>`.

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
  pernah berpindah folder. `.keya`/`worktrees` berupa symlink
  (menunjuk keluar project) ditolak di `new`/`list`/`rm` — worktree
  hanya di `.keya/worktrees` di dalam project.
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

Keya punya akses internet lewat dua tool, tanpa kunci API dan tanpa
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
  hanya menyalakan auto kategori web selama sesi ini, bukan kategori lain.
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

Pilihan tunggal (radio) — panah <kbd>↑</kbd><kbd>↓</kbd>/j/k, Enter memilih, angka langsung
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


