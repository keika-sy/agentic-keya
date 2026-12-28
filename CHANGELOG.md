# Changelog

Riwayat versi Agentic Keya, terbaru di atas. Kembali ke [README](README.md).

- **v0.66.0** — campur Inggris ringkas KESELURUHAN, sapuan penuh:
  semua teks tampilan (copy/help/slash/picker/wizard/error/header/
  live trace/tree/izin/tool result/docs/README) Inggris pendek;
  penanda `• active` → `• on`. Alias input Indonesia tetap
  diterima (`hapus`, `batal`, `/sessions hapus`, `/trust matikan`).
  Sisa Indonesia yang disengaja: komentar kode, alias input,
  nilai internal tersimpan, system prompt ke model.
- **v0.65.0** — campur Inggris ringkas keseluruhan: label/hint/
  status/tree/live trace/separator/picker/wizard/help/docs/README
  pakai istilah Inggris pendek (reading/editing/running, done,
  waiting provider, Enter select · Ctrl+D delete · Esc), penjelasan
  tetap Indonesia singkat. Durasi `1,9s`, status `ok/slow/failed/
  unknown`. Alias input Indonesia (`hapus`, `batal`) tetap diterima.
- **v0.64.0** — penyederhanaan slash gelombang 2 (51 → 46 slash):
  `/summary` dan `/learn` dicabut bersih (fitur + docs + tes;
  ringkasan session tidak lagi ditulis/dimuat, instinct tidak lagi
  disimpan — file lama di `~/.keya/memory/` tidak disentuh).
  `/steps` dicabut DAN batas steps tool per giliran kini TAK
  TERBATAS secara bawaan; `maxSteps` di config / `KEYA_MAX_STEPS`
  tetap membatasi (1–500, mentok ditanya lanjut) bila pengguna
  mengisinya sendiri — termasuk nilai lama dari `/steps` dulu.
  Rem yang tetap: budget token (`/budget`), Ctrl+C, batas token
  pertama; risiko loop + budget sebagai rem disebut jujur di docs.
  `/advisor` dicabut bersih (`/review` tetap). `/branch` dicabut
  bersih (file session branch lama tetap bisa di-`/resume`).
- **v0.63.0** — penyederhanaan slash gelombang 1 (62 → 51 slash):
  `/header`, `/markdown`, `/syntax`, `/treediff`, `/full`, dan
  `/notify` digabung jadi satu picker `/tampilan` (terminal: toggle
  di picker; pipa: daftar status + `/tampilan markdown off` dan
  sejenisnya; config tersimpan sama seperti sebelumnya:
  `markdown`/`syntaxHighlight`/`treeDiff`/`notify`; aksi lama di
  `/tampilan header` dan `/tampilan full`). Alias lama didelete
  bersih: `/skill` → `/skills [nama]`, `/job` → `/jobs [id|stop
  <id>]`, `/checkpoints` → `/checkpoint daftar`. `/compact-advisor`
  gabung `/compact` (saran advisor tampil di output `/compact`,
  saklar `/compact advisor on|off`). `/lanjut` gabung `/queue
  lanjut`. `/save` dicabut — session tersimpan otomatis sesudah tiap
  giliran. Slash lama tidak dikenal lagi (tidak ada alias diam-diam).
- **v0.62.0** — combo models: `/combo` picker buat/edit/delete
  combo bernama lintas provider + strategi, slash pipa
  `daftar|buat|delete|pakai|strategi`, combo muncul di `/models`
  (ditandai combo + strategi), header/status menampilkan combo +
  model active (elipsis muat 40 kolom), tersimpan config `combos`
  + `activeCombo` (config lama aman). Strategi `fallback`:
  anggota failed transien/slow token pertama/model hilang 404 →
  anggota berikut tanpa mengulang tool done; `rotasi`:
  bergiliran tiap giliran (state per session, giliran failed tidak
  mengacaukan urutan); `vote`: suara mayoritas deterministik
  hanya untuk jawaban teks singkat tanpa tool (maks 5 anggota,
  tool vote tidak pernah jalan, biaya tokens berlipat disebut
  sebelum jalan, budget tetap menghentikan, akuntansi per
  anggota label `combo-vote`). Anggota provider terdelete/model
  hilang ditandai + dilewati; memilih model/provider biasa
  mematikan combo; env `KEYA_MODEL`/`KEYA_PROVIDER` menang atas
  combo session itu; selama combo active rantai anggota menggantikan
  `fallbackProviders`.
- **v0.61.0** — picker `/mcp`, `/fallback`, `/rewind` (+
  `/checkpoints`, `/rollback` tanpa argumen), `/todo`, `/jobs`, dan
  `/queue` di terminal interactive (menu panah + type to filter,
  komponen yang sama dengan `/models` dan `/sessions`). `/mcp`
  menampilkan status tiap server; Enter opening aksi kontekstual
  (login OAuth bila belum login, logout sesudah konfirmasi
  berbawaan Cancel bila sudah login, atau detail) — server project
  untrusted tidak di-start dan tidak ditawari login, mode
  plan hanya discovery. `/fallback` mengatur urutan provider
  cadangan dari picker (tambah/delete/naik-turun, provider active
  ditandai, tersimpan config). `/rewind` memilih titik rollback
  snapshot giliran/checkpoint file; konfirmasi menyebut waktu +
  cakupan (percakapan saja atau sekalian file), cancel tidak
  mengubah apa pun. `/todo` Enter menandai done/opening lagi,
  Ctrl+D mengdelete sesudah konfirmasi, refresh di tempat; session
  baru tetap tidak menampilkan todo lama sampai `/todo` dibuka.
  `/jobs` + `/queue` Enter detail, Ctrl+D membatalkan/menghentikan
  item terselect sesudah konfirmasi; job done ditandai dan tidak
  bisa dibatalkan. Berlaku mode simpel dan dashboard; slash
  berargumen dan pipa/non-TTY tetap perilaku teks lama.
- **v0.60.0** — picker `/theme`, `/skills`, `/agents`, `/commands`,
  dan `/trust` di terminal interactive (menu panah + type to filter,
  komponen yang sama dengan `/models` dan `/sessions`; j/k ikut
  navigasi saat filter kosong). `/theme` berpratinjau warna
  langsung saat sorotan bergerak: Enter menerapkan + menyimpan,
  Esc membatalkan dan mengembalikan tema semula persis. `/skills`
  Enter opening detail (pratinjau isi, lalu muat atau tampilkan isi
  penuh), Ctrl+D mengdelete skill global sesudah konfirmasi
  berbawaan Cancel — skill project denied didelete dari picker
  dengan msgs jelas. `/agents` Enter menampilkan definisi ringkas
  terbungkus lebar layar. `/commands` Enter running command
  terselect persis seperti mengetik slash-nya; argumen ditanya dulu
  bila command memakai `argument-hint`/`$ARGUMENTS`/`$1`–`$9`.
  `/trust` menampilkan item project yang sedang active; Enter atau
  Ctrl+D mencabut izinnya sesudah konfirmasi yang menampilkan
  detailnya (perintah hook, command/URL MCP teredaksi), lalu daftar
  refresh di tempat. Berlaku mode simpel dan dashboard; slash
  berargumen dan pipa/non-TTY tetap perilaku teks lama.
- **v0.59.0** — `/sessions` dan `/resume` tanpa argumen di terminal
  interactive langsung opening picker session (menu panah + ketik
  filter, pola `/models`): Enter opening session terselect, Ctrl+D atau
  Delete mengdelete session terselect sesudah konfirmasi picker yang
  menyebut judul + tanggal lalu daftar refresh di tempat, Esc
  cancel. Berlaku mode simpel dan dashboard. Sub-perintah
  `cari`/`ekspor`/`delete` tidak berubah; pipa/non-TTY tetap daftar
  teks bernomor berpaging dengan `d<nomor>` delete.
- **v0.58.0** — opsi delete session tersimpan. Di picker `/resume`,
  `d<nomor>` (atau `delete <nomor>`) mengdelete session itu sesudah
  konfirmasi satu steps yang menyebut judul + tanggal; daftar
  refresh di tempat dan hint delete selalu tampil di lebar HP. Dari
  slash: `/sessions delete <nomor|id>` dan `/sessions delete semua`,
  konfirmasi y/n di lines berikut sehingga jalan juga di pipa.
  Sesi yang sedang active tidak bisa didelete dari dalam dirinya
  (msgs jelas, penanda `• active` di picker); file session + sidecar
  `.meta`/`.cost` benar-benar terdelete dari disk, dan hanya file
  `.json` langsung di folder session yang boleh didelete.
- **v0.57.0** — todo lama tidak lagi muncul di session baru. Sesi baru
  (`/clear`, start baru, `keya run`) tidak menampilkan ringkasan
  todo saat startup dan tidak menyuntikkan daftar lama ke konteks
  model. List tetap tersimpan per project dan hanya tampil bila
  dibuka lewat `/todo` (sejak itu ikut konteks session ini, lengkap
  dengan petunjuk `/todo bersih` / `/todo delete semua`) atau bila
  session lama dilanjutkan lewat `/resume`. Todo baru yang dibuat
  model di session baru tetap persisten dan digabung di disk tanpa
  menimpa sisa lama.
- **v0.56.0** — Live Trace real-time: aktivitas agent terlihat saat
  terjadi. Tiap aksi tampil saat mulai dengan kata kerja manusiawi +
  target (reading/editing/writing/running/mencari/opening,
  `cd <tujuan>` untuk `cd` di bash, lane subagent
  mulai/done), spinner + timer per steps, output bash mengalir
  langsung (tail maks 12 lines per perintah, sisanya diringkas),
  done `✓`/`✗` + durasi + hasil ringkas. Langkah menumpuk
  terlihat, tidak ditahan/dikelompokkan di TTY. Saklar `/live
  on|off` (bawaan on di TTY), config `liveTrace`, env `KEYA_LIVE`;
  mati = tampilan ringkas sebelumnya, pipa selalu bersih.
- **v0.55.0** — perbaikan audit tahap 4e (temuan RENDAH 42–49,
  penutup audit 49 temuan). (42) `/trust` menampilkan apa yang
  akan dipercaya sebelum setuju: perintah hook, command/URL MCP
  (kredensial teredaksi, nilai env/header tidak ditampilkan).
  (43) Sanitasi terminal konsisten: bidi override/isolate +
  zero-width dibuang di helper pusat; skill show, nama
  model/provider, todo/queue/jobs, dan cuplikan session bersih.
  (44) Residual keamanan: redirect provider lintas origin denied
  (body 307/308 tidak dikirim ulang ke host lain, same-origin
  diikuti maks 5 hop), body respons dibaca berbatas saat
  mengalir (compact/models/OAuth/update-check), `redactUrl`
  meredaksi query `?api_key=`/`?token=`, endpoint OAuth https ke
  IP privat literal denied, file antre rusak dicadangkan sebelum
  ditimpa, ekspor session tidak menimpa file tanpa konfirmasi/
  `--force`, scrub secret menangkap JSON `"apiKey": …`.
  (45) Spasi pertama tidak mengunci retry/fase `answering` (hanya
  teks bermakna); 429 kuota habis tidak di-retry ke provider yang
  sama (failover cadangan tetap boleh); `Retry-After` dihormati
  sampai batas wajar 120 detik, di atasnya stopped jujur bukan
  memotong wait. Putus jaringan tengah stream sebelum teks
  bermakna kini transient (retry/antre mengenalinya).
  (46) Drain antre offline + pemberitahuan tidak menyela ketikan
  (waiting lines prompt kosong); replay `/resume` cabang merah
  untuk bash `[exit]` nonzero/dibatalkan/status tak diketahui;
  finalisasi tree tidak redraw buta sesudah resize (keyboard HP);
  token pertama ganti/cancel tidak menggandakan msgs user saat
  kirim ulang; Ctrl+C/Esc menu bukan error merah; ack karangan
  compact dicabut (ringkasan berlabel jujur, tanpa persona palsu).
  (47) CHANGELOG v0.46.0 dilengkapi, FAQ menjelaskan pencabutan
  persona + `/bebas`, `SECURITY.md` ditambah. (48) Satu istilah
  per konsep (API key, You, cadangan), label tree
  multi_edit/todo/glob manusiawi, header `[tag]` konsisten,
  timeout `10s` (bukan `10d`), markdown sempit 40–50 kolom:
  tabel yang selnya terpotong jadi mode tumpuk utuh, label panjang
  lines sendiri, blockquote dibatasi. (49) Lazy require per
  perintah di `bin/keya.js` (jalur ringan tidak memuat graph
  penuh), animasi startup ±640 → ±240 ms, render markdown TUI
  inkremental per entri (bukan render ulang utuh tiap delta),
  token cache provider dilaporkan di `/cost` bila provider
  mengirimnya, skema tool jarang diringkas (±85 tokens/request
  hemat, kemampuan sama; trade-off panduan model lebih sedikit).
  Eksekusi tool tetap tampil live; persona tetap dicabut dari
  konteks model. Audit 49 temuan tuntas di versi ini.

- **v0.54.0** — perbaikan audit tahap 4d (temuan SEDANG 37–41,
  performa/konteks). (37) Riwayat kirim dipruning: hasil tool lama
  (termasuk `load_skill` 256 KB), tempelan/`@file` lama, dan argumen
  tool_call raksasa jadi cuplikan kepala+ekor berpenanda jujur di
  salinan request saja — isi penuh tetap di file session, batch tool
  terbaru + msgs user terakhir + system selalu utuh, model diberi
  tahu cara mengambil isi penuh lagi. Tempelan/`@file` besar diberi
  peringatan perkiraan tokens sebelum terkirim. Gzip body request
  besar hanya opt-in eksplisit per provider (`gzipRequest: true` /
  `KEYA_GZIP_REQUEST=1`, terverifikasi mock gunzip; bawaan mati
  karena dukungan provider tidak universal); fetch kompatibilitas
  Node lama meminta + mendekompresi respons gzip. (38) `/context`
  jujur: skema tool MCP yang sedang jalan dan instruksi swarm
  per-request ikut dihitung, kategori terpisah (system inti/rules/
  indeks skill/indeks agent/instruksi project/todo-ringkas/swarm/
  riwayat/argumen tool_call/hasil tool/skema bawaan/skema MCP),
  penanda `[gambar terlampir: N gambar]` terhitung, total adalah
  estimasi request berikutnya sesudah pruning + hematnya disebut.
  (39) Discovery per giliran di-cache tervalidasi stat
  (mtime+ctime+size+ino): isi/hash/frontmatter rules/agents/
  commands, parse hooks/mcp, instruksi project, trust.json +
  config trust (snapshot per batch, bukan parse per file) — file/
  trust/config berubah tetap terdeteksi giliran berikut tanpa
  restart (fixture kaya terukur ±37,6 → ±5,4 ms/giliran di mesin
  uji). (40) `grep_search`/`glob` memakai cache daftar file walk
  (validasi stat folder + `.gitignore`) dan cache isi file grep
  tervalidasi stat + prefilter regex; hasil identik, perubahan
  isi/file/`.gitignore` terdeteksi (grep kosong 20 ribu file
  terukur ±1.237 → ±139 ms pada panggilan berulang, glob ±102 →
  ±36 ms di mesin uji). (41) Kotak `You` me-render tempelan besar
  ringkas (kepala+ekor + penanda total lines/ukuran; isi terkirim
  tidak berubah), dan file riwayat input dicap byte: per entri
  maks 16,0 KB berpenanda potong jujur, total maks 256,0 KB —
  500 tempelan tidak lagi berpotensi ±500 MB. Eksekusi tool tetap
  tampil live; persona tetap dicabut dari konteks model.
- **v0.53.0** — perbaikan audit tahap 4c (temuan SEDANG 30–36,
  konsistensi/tampilan). (30) `--force` pipa terdokumentasi di
  `--help`/docs dengan cakupan benar (provider mana pun + skill
  add/remove, bukan hanya provider active); `provider use/remove`
  tanpa nama di pipa memberi satu msgs jujur (belum ada provider /
  nama wajib + pilihan), bukan msgs nama-kosong bertumpuk.
  (31) Error mentah Inggris dibungkus manusiawi lewat satu helper:
  JSON rusak, koneksi denied, port tidak valid, DNS/timeout/reset,
  izin/ruang disk, URL/regex tidak valid — kode teknis hanya
  keterangan ringkas dalam kurung. (32) Satu kebijakan format
  angka: satuan jumlah `tokens`, ukuran `256,0 KB`/`5,0 MB`,
  durasi terukur `65,0s`/`1m 5s` (batas kalimat penuh
  `60 menit`), confidence `0,3` — di semua permukaan.
  (33) `README.npm.md` disinkronkan fitur saat ini (plan jujur,
  konteks model tanpa persona bawaan, eksekusi tool live,
  `/review --thermos`, `/advisor`, `/swarm`, memory-lite, tempel
  aman, `/help` per kategori, picker session berpaging) dan README
  mencatat jujur paket npm masih tertinggal di 0.30.0 — publish
  npm/Release sengaja belum dilakukan, waiting perintah eksplisit.
  (34) Examples nama model/provider pribadi di komentar kode diganti
  generik; guard scan diperkuat menangkap pola ID model berprefix
  dan keluarga model/provider sekelas. (35) Pipa/`NO_COLOR`/
  `TERM=dumb` bersih ANSI (termasuk teks tak tepercaya dan catatan
  agent); banner pipa lines polos terbaca, bukan kotak lebar;
  markdown pipa tetap mentah sebagai pilihan desain skrip/file,
  kini dicatat jujur di help/docs. (36) Lebar HP 40–50 kolom:
  deskripsi/path commands/agents/trust dipotong elipsis/clip
  tengah, `/help` ringkas per kategori (`/help <kategori>`,
  `/help semua`, `/help /perintah` — isi tidak hilang), picker
  session berpaging 8/page (`n`/`p`, nomor global tetap), banner
  model+provider berbagi ruang (provider tidak dibuang utuh),
  penanda `• active` sejajar, wrap tanpa yatim/pemisah `·`
  menggantung, tree clip tengah nama file, brief bash jujur
  (`(di folder)`, `(bash -c)`, segmen tidak dibuang diam-diam).
  Eksekusi tool tetap tampil live; persona tetap dicabut dari
  konteks model.

- **v0.52.0** — perbaikan audit tahap 4b (temuan SEDANG 21–29,
  keamanan). (21) `SKILL.md` symlink denied di jalur pasang/intip/
  kandidat tanpa reading targetnya — symlink ke `.env` tidak lagi
  membocorkan lines pertamanya sebagai deskripsi ke model.
  (22) Clone `install_skill` memakai guard anti-SSRF yang sama
  dengan `web_fetch`: host privat/lokal dan hostname yang resolve
  ke alamat privat denied sebelum git dipanggil. (23) Definisi
  agent project ber-`multi_edit` (dan `todo`) kini tool berbahaya —
  wajib gate spawn eksplisit per hash, diturunkan dari daftar tool
  tulis supaya tidak drift. (24) Tool `todo` punya kategori izin
  sendiri: mode `ask` minta izin (`[a]` auto todo saja, ringkasan
  menyebut isi tugas), mode `plan` menolak mutasi persisten, dan
  teks todo disanitasi satu lines bersih (newline/escape terminal
  dibuang) saat disimpan, ditampilkan, dan disuntikkan ke prompt
  session berikut. (25) Label auto bash jujur: shell penuh yang bisa
  reading file rahasia, writing di luar project, dan mengubah
  hook/config — bukan lagi "kategori bash saja". (26) Env scrub
  proses anak diperluas: `PGPASSWORD`, `*_PAT`, `*_PASS`, `*_PWD`,
  URI database berawalan apa pun, dan proxy berkredensial dibuang;
  `PWD` dan proxy tanpa kredensial tetap diteruskan. (27)
  Klasifikasi file rahasia menambah `.git/config`,
  `.git-credentials`, `auth.json`, `*.ppk`/`*.ovpn`,
  `.docker/config.json`, dan `.kube/config` (`.env.example` dkk
  tetap bebas). (28) Worktree: `.keya`/`worktrees` symlink quit
  project denied lewat realpath check di buat/daftar/delete, dan
  dest symlink tidak didelete isinya. (29) Gloss mode `plan`
  disamakan dengan perilaku nyata di UI/docs: project tidak diubah,
  web + baca file rahasia minta izin, `todo` denied. Eksekusi
  tool tetap terlihat live, konteks model tetap tanpa persona,
  pipa/`NO_COLOR`/`TERM=dumb` tetap tanpa ANSI.
- **v0.51.0** — perbaikan audit tahap 4a (temuan SEDANG 13–20).
  (13) Parser SSE tidak lagi rapuh: `content` array part dibaca
  teksnya (bukan `[object Object]`), `tool_calls` bukan array
  diabaikan jujur, nama tool kumulatif (`ba`→`bash`) tidak jadi
  `babash`, event `data:` multi-lines digabung per event, dan
  `finish_reason: length` dicatat jujur ke pengguna + riwayat
  (jawaban terpotong tidak lagi tampil seolah utuh). (14) Tempelan
  per-lines tanpa penanda tidak lagi memilih/answering sendiri:
  Enter yang menempel karakter di picker/filter/choice dan jawaban
  izin ditahan sebentar — lines lanjutan membuktikan tempelan
  (Enter jadi pemisah/dibuang), sunyi berarti Enter manusia dan
  diteruskan apa adanya; char aksi choice (`1\r`) ikut ditahan.
  (15) Heuristik burst tidak lagi menelan Enter manusia sesudah
  chunk IME/burst (Enter mandiri ditahan lalu terkirim), kontrol
  dan ANSI di tempelan mentah dibuang (Ctrl+C/Ctrl+U tempelan
  tidak lolos; tombol manusia sebagai chunk sendiri tetap jalan),
  dan cap 1MB ditegakkan juga untuk tempelan mentah lintas chunk
  dengan penanda terpotong jujur. (16) Bracketed paste dashboard
  dibatasi cap + timeout dan Ctrl+C/Esc di dalamnya tetap
  membatalkan — tanpa penanda akhir TUI tidak lagi terkunci
  menelan input. (17) Eksekusi live untuk tool paralel dan lane
  swarm: tiap tool/lane mengumumkan mulai saat itu juga (bukan
  sesudah batch, layar tidak lagi tertahan fase provider) dan
  cabang hasil membawa durasi nyata eksekusinya. (18) Prompt
  interactive lane swarm terserialisasi satu antrean: izin,
  `ask_user`, dan prompt batas token pertama tidak lagi berebut
  stdin bersamaan. (19) MCP HTTP tidak macet permanen: session 404
  dibuang dan di-re-init sekali lalu request diulang, respons
  ber-id tidak cocok denied jujur, body dibaca berbatas 4MB saat
  mengalir, dan timeout body dibedakan dari Ctrl+C pengguna.
  (20) Compact: timeout 60 detik per kandidat provider (bukan
  satu timer untuk semua), msgs timeout menyebut batas waktu —
  bukan menyamar dibatalkan pengguna — dan kandidat cadangan
  dicoba; cap transkrip total 60KB dari v0.49.0 terverifikasi.
  Eksekusi tool tetap terlihat live, konteks model tetap tanpa
  persona, pipa/`NO_COLOR`/`TERM=dumb` tetap tanpa ANSI.

- **v0.50.0** — perbaikan audit tahap 3 (temuan 9–12, tampilan
  lebar HP 40–50 kolom). (9) Semua output CLI di luar REPL
  (`provider list`, `doctor`, error `models`, `skill list`,
  error/catatan di luar kotak giliran) kini lewat `wrapBlock` yang
  sama: menghormati lebar terminal/`COLUMNS`, hanging indent,
  sanitasi escape tak tepercaya (warna sendiri utuh); JSON
  `config`/`run --json` dan isi `skill show` sengaja tidak
  dibungkus. (10) Picker tidak lagi memotong kasar: penanda
  `• active` jadi kolom tetap di kiri, nama/hint/grup yang tidak
  muat dipotong elipsis, hint diselect per prioritas supaya
  Enter/Esc (dan posisi) selalu terlihat di 40–50 kolom. (11)
  Header dashboard mencadangkan ruang status provider +
  mode/yolo + swarm; yang menyusut elipsis adalah nama
  model/provider, lalu merek/versi — info keselamatan tidak lagi
  hilang di 40 kolom atau karena nama panjang (panel monitoring
  sama). (12) Examples `--help` diperbaiki jadi
  `keya --yolo run "jalankan tes"` (flag global hanya dibaca
  sebelum perintah) + tes yang mem-parse semua contoh help dan
  menyapu README/docs supaya urutan flag salah tidak terulang.
  Eksekusi tool tetap terlihat live, konteks model tetap tanpa
  persona, pipa/`NO_COLOR`/`TERM=dumb` tetap tanpa ANSI.

- **v0.49.0** — perbaikan audit tahap 2 (temuan 4–8, hemat token).
  (4) File session format v3: snapshot per giliran kini offset/delta ke
  riwayat, bukan salinan utuh per snapshot (fixture 169 msgs:
  4,9 MB → 146 KB, save ±263 ms → ±3 ms); format lama v2/array polos
  tetap terbaca dan termigrasi saat disimpan, `/resume`/`/rewind`
  utuh, daftar `/sessions` dibaca dari sidecar meta tanpa parse
  penuh. (5) Anggaran total injeksi system prompt 24KB: instruksi
  project gabungan maks 16KB, rules selalu-active total 8KB, indeks
  skill 8KB, indeks agent maks 50 (deskripsi 160 char), skema MCP
  dicap (deskripsi 500 char, skema >4KB dipotong longgar) — yang
  terpotong ditandai jujur di prompt dan dilaporkan di `/context`.
  (6) Auto-compact lebih awal dan terlihat: ambang 75% (dari 85%),
  boleh ulang maks 2x per giliran, pemberitahuan mulai + hasil
  ("konteks dipadatkan ~X → ~Y token"), transkrip ringkasan dicap
  total 60KB, ringkasan dibatasi `max_tokens` 2048, dan context
  window terdeteksi dari respons `/models` provider bila config
  tidak mengisi (config user tetap menang). (7) Akuntansi token
  jujur: estimasi fallback menghitung skema tool + tool_calls +
  gambar, biaya compact/retry/failover tercatat sebagai lines
  terpisah di `/cost`, dan budget memakai reservasi in-flight
  supaya lane paralel tidak lolos cek yang sama bersamaan.
  (8) Swarm dibatasi kode: total lane per giliran maks `maxAgents`
  (kelebihan denied jujur ke model, termasuk spawn berurutan),
  laporan lane masuk riwayat induk dicap 12KB. Eksekusi tool tetap
  terlihat live, konteks model tetap tanpa persona.

- **v0.48.0** — perbaikan audit tahap 1 (temuan 1–3). (1) Git diff
  tidak lagi membocorkan file rahasia: `git_diff` dan `/review`
  (termasuk `--thermos` dan briefing `/advisor`) mengecualikan path
  rahasia (`.env`/kunci/kredensial, termasuk rename rahasia ke nama
  netral) dari diff dengan catatan jujur file apa yang dikecualikan
  — isinya tidak terkirim ke provider (review: provider kedua)
  tanpa izin kategori rahasia, di semua mode termasuk `plan`; baca
  eksplisit tetap lewat `read_file` berizin rahasia, `.env.example`
  tetap tampil. (2) Measurement swarm tidak lagi running perintah
  ukur lewat shell tanpa hardening: spawn array tanpa shell, env
  tersaring, git memakai hardening yang sama dengan
  `git_status`/`git_diff` (`core.fsmonitor` repo asing tidak
  dieksekusi walau auto bash), diff ukur ikut mengecualikan file
  rahasia, dan `git show` polos/`--patch` denied allowlist ukur.
  (3) Failover provider di mode interactive hidup lagi: error
  transien (429/5xx/jaringan) failover ke fallback provider seperti
  pipa; yang ditahan hanya batas token pertama, yang tetap asking
  lanjut/ganti model/cancel sebelum pindah. Eksekusi tool tetap
  terlihat live, konteks model tetap tanpa persona.

- **v0.47.0** — persona dicabut dari konteks model, mode bebas
  dicabut. System prompt dan pengingat (subagent, swarm, compact,
  advisor/review) tidak lagi memuat identitas/bahasa/gaya persona —
  yang tersisa hanya instruksi fungsional netral (direktori kerja,
  baca sebelum edit, pakai tool, verifikasi), supaya prompt bawaan
  model/provider tidak bentrok. Mode `/bebas` v0.46.0 didelete bersih
  (perintah, config per provider, env, penanda header); config lama
  yang masih punya `"bebas": true` tetap terbaca aman dan diabaikan.
  UI UI tidak berubah.

- **v0.46.0** — mode `/bebas` per provider. Provider yang sudah
  membawa prompt/persona bawaan sendiri bisa ditandai bebas
  (`/bebas on`, config per provider, env): system prompt Keya
  dipangkas supaya tidak bentrok dengan prompt bawaan provider
  itu, penanda tampil di header. (Mode ini dicabut lagi di
  v0.47.0 — akar bentroknya persona di system prompt itu sendiri,
  jadi persona dicabut untuk semua provider dan `/bebas` tidak
  lagi diperlukan.)

- **v0.45.0** — tempelan tanpa bracketed paste tidak lagi terkirim
  per lines. Terminal yang tidak mendukung penanda tempelan mengirim
  newline tempelan sebagai Enter mentah, sehingga kata/lines pertama
  terkirim sebagai chat dan sisanya menyusul berurutan. Sekarang
  heuristik burst input cepat (newline internal dalam satu chunk,
  ≥16 karakter per 100 ms, Enter yang ditahan 100 ms sesudah ketikan
  cepat) memperlakukan seluruh tempelan sebagai satu input utuh —
  tempelan besar tetap diringkas `[tempelan N lines]`, dan msgs baru
  terkirim sesudah Enter eksplisit. Berlaku di REPL simpel dan
  dashboard; tempelan saat prompt izin/picker masuk satu lines dan
  tidak answering/memilih sendiri. Ketikan manusia normal tetap
  Enter = kirim.

- **v0.44.0** — progres eksekusi live kembali terlihat satu-satu.
  Sejak v0.42.0 cabang tool done ditahan di buffer sampai
  teks/akhir giliran demi pengelompokan ringkas, sehingga sesudah
  izin bash layar hanya animasi thinking dan eksekusi tidak tampil.
  Sekarang tiap tool muncul saat mulai (lines jalan + timer), cabang
  done `✓`/`✗` + durasi + cuplikan hasil tercetak permanen saat
  itu juga dan tetap terlihat di atas spinner waiting provider;
  pengelompokan kelompok tidak lagi menyembunyikan/menahan steps
  live (ringkasan hanya replay `/resume` dan pipa), cabang terakhir
  segmen tetap jadi `╰─`, detail utuh di `/expand steps`.

- **v0.43.0** — batas token bermakna pertama. Model reasoning yang
  mengirim chunk reasoning/keepalive terus tidak lagi bisa menahan
  giliran tanpa kepastian (timeout diam selalu tereset): per request
  ada batas 60 detik sejak request terkirim sampai teks tampil atau
  delta tool-call pertama (`KEYA_FIRST_TOKEN_TIMEOUT_MS`, `0` =
  mati). Indikator waiting menyebut lama request + batasnya, mis.
  `waiting provider… 45,0s (batas 60s)`. Lewat batas di REPL
  interactive request dihentikan dan ditanya: lanjut waiting (kirim
  ulang request yang sama), ganti model (`/models`), atau batalkan
  giliran — tool yang sudah done tercatat dan tidak diulang.
  Non-interactive/pipa: error manusiawi, atau failover ke provider
  cadangan bila terkonfigurasi. Replay `/resume` ikut dirapihkan:
  run tool-call berurutan diringkas satu kotak tree berkelompok
  (mis. `12 perintah bash · /expand steps untuk detail`, label
  terkupas `bash -c`/echo) — tidak lagi belasan kotak berisi JSON
  argumen mentah; msgs teks tetap kotak masing-masing, detail
  utuh steps di `/expand steps`.

- **v0.42.0** — penghalusan indikator + kerapihan giliran panjang.
  Label fase tenang `thinking…` selama request <3s (tidak lagi
  berganti contacting/waiting/menyusun tool tiap steps), lewat
  3s baru `waiting provider…`; timer tampil = timer giliran
  stabil. Petunjuk provider slow tidak lagi menyelinap di tengah
  tree (pendamping status bar, lines permanen sesudah tree done).
  Tree steps berulang sejenis diringkas satu cabang (mis.
  `17 perintah bash · total 1,2s`), detail utuh `/expand
  steps`; label perintah mengupas `bash -c 'echo …; …'`, cuplikan
  hasil satu lines bersih. Retry provider satu lines status yang
  diperbarui, bukan lines bertumpuk (pipa tetap tercatat ringkas).
  Error provider manusiawi pendek sebab+tindakan (kuota habis →
  `/models`), tanpa JSON mentah/request_id di layar utama; detail
  teknis hanya di `err.providerDetail` untuk debug. Separator
  rincian wait tetap seperti v0.41.0.

- **v0.41.0** — indikator fase waiting provider. Spinner/status
  tidak lagi cuma `thinking…`: `contacting provider…` (request
  terkirim, belum byte), `waiting provider…` (belum teks tampil;
  reasoning tersaring tetap waiting dengan catatan `model
  thinking`), `answering…` sejak teks pertama, timer per fase di
  kotak + status bar + dashboard, kembali contacting sesudah
  tool. Retry/failover disebut generik (`retry 2/3`, `provider
  cadangan`) tanpa nama provider. Tunggu >15s: petunjuk sekali
  per giliran `provider slow — Ctrl+C cancel, /models ganti
  model`. Kotak done menyebut rincian wait bila dominan
  (>=5s dan >= separuh durasi), muat lebar HP. Pipa/`NO_COLOR`
  nol frame/hint. Timeout diam provider tetap 60s.

- **v0.40.0** — teks bantuan berwarna mengikuti tema. `keya --help`
  di TTY: judul + judul kelompok tebal aksen tema, perintah aksen,
  variabel env tebal aksen, nilai bawaan dibedakan, peringatan
  kuning; tema dibaca dari `KEYA_THEME`/config tanpa memuat config
  penuh. Permukaan sekeluarga konsisten: `/help`, doctor
  (✓ hijau/⚠ kuning/✗ merah), daftar provider/skill, `/todo`,
  `/trust`, `/swarm`, msgs sukses/peringatan/error. Pipa,
  `NO_COLOR`, dan `TERM=dumb` tetap nol ANSI dengan teks identik;
  hasil tool ke model tetap polos. Sekalian memperbaiki warna yang
  bocor lewat spasi pemisah saat wrap.

- **v0.39.0** — memory-lite adaptasi ECC (affaan-m/ECC +
  AgentShield, MIT; pola ditulis ulang, nol kode/script mereka
  dijalankan). Secret scrubber bersama (`scrubSecrets`) sebelum
  persist apa pun: pola API key/token/password/private key/cookie/
  Bearer/JWT/URL userinfo jadi `[REDACTED]`. `/summary on|off|delete`:
  ringkasan session per project maks 8000 char, opt-in (mati bawaan),
  dimuat session berikut hanya bila active, secret di-scrub.
  `/learn [<trigger> => <pelajaran>|list|delete <nomor>]`: instinct
  atomik eksplisit (confidence awal 0.3, scope project, evidence,
  tanggal) — tidak auto-inject/auto-approve, tidak ada observer.
  `/compact-advisor on|off`: saran `/compact` manual di ambang
  50 tool-call lalu tiap 25 + ambang token sadar jendela, re-arm;
  tidak pernah memadatkan sendiri.

- **v0.38.0** — audit tampilan menyeluruh + perapihan. `keya --help`
  ditulis ulang terstruktur: berkelompok (Usage/Examples/Provider/
  Skill/Mode/REPL/Config), env satu lines per variabel berkelompok,
  ter-wrap per lebar terminal (40/50/80 kolom, `COLUMNS` dihormati
  di pipa), tanpa judul menggantung dan dinding paragraf; detail
  panjang dirujuk ke docs. `/help` REPL tidak lagi wrap ganda.
  Output slash ter-wrap hanging-indent di semua jalur dan
  disanitasi dari escape file project; `NO_COLOR` kosong dan
  `TERM=dumb` dihormati. `/context` dua lines per kategori,
  legenda simbol `/todo`, waktu checkpoint lokal, doctor tidak
  mengulang frasa, dashboard sempit menampilkan mode/yolo/swarm
  dan header memprioritaskan status di atas nama model.

- **v0.37.0** — kontrak handoff lane swarm, `/advisor`, dan
  `/review --thermos`. Adaptasi protokol dari plugin resmi
  cursor/plugins (MIT; rubrik thermos diadaptasi dari skill
  thermo-nuclear-review + thermo-nuclear-code-quality-review).
  Lane swarm kini wajib handoff `Verification:
  <live-verified|test-verified|typecheck-only|blocked|failed>`
  + `Evidence:` untuk kategori tertinggi (tanpa bukti diturunkan,
  `phone-verified` denied dari lane — hanya hak user), koordinator
  menampilkan kategori efektif per lane dan tidak mengklaim lebih
  tinggi. Angka lane (`Measure: label = nilai | cmd: perintah`)
  diverifikasi ulang hanya untuk perintah ukur read-only allowlist
  yang lolos gate izin bash; drift ditandai. Kegagalan lane
  diklasifikasi (timeout/provider-error/tool-error/
  context-exhausted/permission-denied/unknown) dengan saran retry
  baku — retry otomatis sengaja tidak ada, keputusan tetap di
  koordinator/user. `/advisor <pertanyaan>`: konsultasi read-only
  opt-in ke provider/model kedua (label jujur bila satu provider),
  briefing verbatim + verdict proceed/proceed-with-changes/stop +
  confidence, tidak menyala sendiri. `/review --thermos`: dua
  reviewer paralel (kebenaran/keamanan: devex-breaking,
  feature-flag leak, intended-breakage; code-quality: file >1k
  lines presumptive blocker, spaghetti, code-judo) lalu sintesis
  dedupe; `/review` biasa tidak berubah.
- **v0.36.0** — mode swarm otomatis (`/swarm`). Saklar session
  `/swarm [on|off|<2-10>]` tersimpan di config
  `swarm:{enabled,maxAgents}` (bawaan mati, maks lane paralel 5;
  env `KEYA_SWARM`/`KEYA_SWARM_MAX_AGENTS` menang saat start);
  header/status/dashboard menampilkan `swarm ≤N` selama active.
  Tugas besar/terbagi (heuristik prompt: daftar bernomor, banyak
  bidang, audit/analisis menyeluruh) dikerjakan koordinator: lane
  `spawn_agent` tidak tumpang tindih dipanggil sekaligus dalam satu
  respons dan dieksekusi **paralel** sungguhan (maks `maxAgents`
  bersamaan, sisanya antre), progres per lane tampil ringkas,
  prompt izin lane diserialisasi berlabel `[lane <nama>]` dengan
  gate/mode yang sama, Ctrl+C membatalkan semua lane, budget token
  session berlaku gabungan, lane failed dilaporkan apa adanya tanpa
  membunuh lane lain, lalu hasil disintesis + diverifikasi
  koordinator. Tugas kecil dikerjakan langsung tanpa subagent
  (dinyatakan di awal giliran) supaya tidak boros token. Lane
  generik jalan tanpa `.keya/agents`; agent terdefinisi dipakai
  bila cocok. Tool `spawn_agent` mendapat argumen opsional `lane`.
- **v0.35.0** — tampilan: status provider, color theme, header
  ringkas. Titik status provider di header mode simpel + dashboard
  (judul kotak banner, header ringkas, status bar/line, header +
  panel monitoring dashboard): `● ok` hijau, `● slow` kuning
  (respons pertama slow, HTTP 429, atau berhasil sesudah retry),
  `● failed` merah (jaringan putus/HTTP error), `○ unknown`
  redup bila belum ada bukti atau bukti terakhir basi > 30 menit —
  tidak pernah hijau palsu, label teks selalu menyertai titik.
  Sumbernya hasil request nyata terakhir (chat, daftar model, probe
  antre offline); satu probe hemat `GET /models` di latar saat
  startup/ganti provider (dedupe + throttle 1/menit, timeout 5
  detik, tanpa polling) mengisi titik sebelum request pertama,
  dimatikan dengan `"providerProbe": false` di config atau
  `KEYA_PROVIDER_PROBE=0`. Tema warna baru `/theme`: `mint`, `ungu`,
  `oranye`, `merah-muda` (alias `pink`; `bawaan` = `default`,
  `purple`/`orange` juga diterima) di samping `default`/`matrix`/
  `mono`/`sunset` lama; picker berlabel, argumen langsung/nomor,
  tersimpan di config, seluruh aksen mengikuti (banner, kotak, tree,
  picker, separator kotak done, dashboard, syntax highlighting),
  diff tetap hanya simbol `−`/`+` berwarna semantik, `NO_COLOR`
  dihormati. Banner besar hanya di awal session (tampilkan lagi:
  `/banner`); header berikutnya sesudah ganti provider/model/mode/
  tema, `/clear`, dan hasil probe startup adalah satu lines tipis
  terpusat `model · provider · ● status · mode` (juga `/header`),
  tidak mengulang kotak besar tiap giliran/resize. Mode simpel
  tetap bawaan.
- **v0.34.0** — todo persisten + MCP OAuth. Tool `todo` dan slash
  baru `/todo` (`tambah`/`mulai`/`done`/`buka`/`delete`/`bersih`)
  berbagi daftar yang sama, tersimpan per project di
  `~/.keya/todos/<hash-path-project>.json` (0600, tulis atomik di
  bawah lock antar-proses, di luar repo supaya folder project tidak
  dikotori; project cd = daftar baru). List selamat
  dari session baru/restart: yang belum tuntas tampil ringkas satu
  lines saat startup (REPL/dashboard/headless) dan ikut system
  prompt supaya model melanjutkan pekerjaan tersisa; file rusak
  dicadangkan (`.rusak-<waktu>`) sebelum ditimpa, bukan hilang
  diam-diam. Subagent tetap memakai daftar sesaat supaya tidak
  menimpa daftar utama. MCP streamable HTTP kini mendukung OAuth
  2.1: aktifkan `"oauth": true` (atau objek
  `{clientId, clientSecret, scopes, redirectPort}` untuk client
  manual) di config server, lalu `/mcp login <nama>` running
  discovery Protected Resource Metadata (RFC 9728, dari
  `WWW-Authenticate` atau `.well-known`) + metadata authorization
  server (RFC 8414/OIDC), dynamic client registration (RFC 7591)
  bila didukung, dan authorization code + PKCE S256 dengan
  parameter `resource` (RFC 8707); server yang tidak mengiklankan
  S256 denied. URL otorisasi dibuka di browser perangkat
  (Termux: `termux-open-url`) dan selalu ditampilkan; redirect
  loopback `127.0.0.1` diterima otomatis di terminal interactive,
  jalur manual menempel URL redirect lengkap lewat
  `/mcp login <nama> <url>` (state terverifikasi, login waiting
  berlaku 10 menit). Token + refresh token tersimpan 0600 di
  `~/.keya/mcp-oauth.json` di luar repo, refresh otomatis
  (kedaluwarsa maupun 401, rotasi disimpan, `invalid_grant`
  membersihkan token dan meminta login ulang), tantangan 403
  `insufficient_scope` diarahkan ke login ulang dengan scope baru,
  dan `/mcp logout <nama>` mencabut token (revokasi RFC 7009 bila
  server menyediakannya). Endpoint OAuth wajib https kecuali
  loopback, redirect request metadata/token denied, dan trust
  eksekusi server MCP project tetap wajib izin sekali per hash
  sebelum request apa pun — termasuk discovery dan revokasi
  (logout tanpa trust hanya mengdelete token lokal). Status OAuth
  tampil di `/mcp` dan `/doctor`; login denied di mode plan.
- **v0.33.0** — ketahanan jaringan + hemat kuota. Failover provider
  otomatis: sesudah retry transien provider utama habis
  (408/425/429/5xx/jaringan), request dicoba ke fallback provider
  berikutnya sesuai urutan config `fallbackProviders` (atur juga
  `/fallback nama1,nama2`, env `KEYA_FALLBACK_PROVIDERS`), memakai
  model + kunci milik cadangan itu; catatan pindah X→Y + alasan
  tampil di giliran dan kotak done menyebut yang melayani.
  Failover hanya sisa giliran itu — `activeProvider` config tidak
  ditimpa, giliran berikut mulai dari provider active; error
  permanen (400/401/403/404) tidak failover. Di batas request
  model, jadi tool yang sudah jalan tidak diulang. Antre offline
  REPL: prompt yang failed karena jaringan tersimpan persisten di
  `~/.keya/queue.json` (0600, maks 20), status terlihat,
  `/queue` daftar/cancel/kirim, probe `GET /models` backoff
  5→60 detik, terkirim otomatis saat koneksi balik (prompt folder
  lain tidak dikirim otomatis dari folder yang salah); giliran
  putus di tengah dilanjutkan dari riwayat tercatat tanpa
  mengulang tool (`/lanjut` manualnya), tool berstatus tidak
  diketahui ditanyakan lalu ditandai jujur. Sesi kini juga
  tersimpan di tengah giliran (throttle) supaya crash bisa
  dilanjut. Prompt bergambar/delegasi agent dan mode headless/
  dashboard tidak mengantre — batas itu disebut jujur. Matikan
  antre: `offlineQueue:false` / `KEYA_OFFLINE_QUEUE=0`. Budget
  token session (`tokenBudget` config / `KEYA_TOKEN_BUDGET` /
  `/budget <angka>`, mati bila belum diatur): sisa tampil di kotak
  done, status, dan `/cost`; ≥80% peringatan sekali per session +
  kompresi agresif sekali per giliran; habis = ditanya di REPL
  (lanjut giliran itu saja atas izin) atau stopped jujur
  non-interactive. `/doctor` melaporkan cadangan
  sah/bermasalah, budget, dan antre waiting. Output
  `keya run --json` kini menyertakan `notes` (termasuk catatan
  failover/budget).
- **v0.32.1** — temuan rendah sisa + fitur masuk akal. Bug kecil
  diperbaiki: `read_file` tidak lagi menghitung lines hantu sesudah
  newline akhir (file kosong = 0 lines); `@file` menerima nama
  berspasi lewat kutip (`@"nama file.txt"`) dan unicode, tanda baca
  kalimat di ekor token tidak ikut jadi path; parser input
  multi-lines linear (indeks berjalan, bukan slice per karakter);
  picker menggambar ulang saat terminal di-resize (SIGWINCH);
  `/expand` + mini-diff + hitungan diff mencap ops sejak pengumpulan
  (file raksasa tidak membangun array diff penuh); agent/server MCP
  project yang untrusted tidak lagi menimpa versi global
  senama (global tetap active, versi project tetap bisa di-`/trust`,
  sesudah dipercaya ia menang); restore backup config memvalidasi
  isi secara dalam sebelum konfirmasi, writing atomik, dan
  mempertahankan semua field; timer `/doctor` dibersihkan (proses
  tidak lagi tertahan sesudah done); project di root `/` tidak
  lagi menolak path anaknya sendiri. Ejaan/kotak diseragamkan
  (`terisi`, bukan `ter-set`; `bawaan` di deskripsi tool; sudut
  dashboard melengkung seperti kotak mode simpel). Features baru:
  `/sessions cari <kata>` mencari session tersimpan dari isinya dan
  `/sessions ekspor [md|json] [path]` mengekspor session active;
  parameter per provider `temperature`/`maxTokens`/`topP` dari
  config diteruskan ke provider (nilai rusak tidak diteruskan,
  dilaporkan `/doctor`); pemberitahuan versi baru opsional di REPL
  (cek npm maks sekali sehari di latar, `updateCheck:false` /
  `KEYA_UPDATE_CHECK=0` mematikan); MCP client streamable HTTP
  (`{url, headers}` di mcp.json, respons JSON/SSE, session id,
  redirect denied, trust per hash sama seperti stdio); headless
  `keya run --json` (satu objek JSON hasil di stdout) + prompt dari
  stdin (`keya run -` / pipa); tool `todo` (daftar tugas giliran
  tampil di tree), `multi_edit` atomik beberapa file dengan satu
  izin diff gabungan (failed = tidak ada file berubah, undo/checkpoint
  per file), dan diagnostik sintaks JS/JSON sesudah write/edit/
  multi_edit. Yang belum: lihat roadmap (OAuth MCP, todo persisten
  antar session, ekspor session tersimpan bukan hanya active, UI parameter
  provider di wizard).
- **v0.32.0** — refactor + performa. `bin/keya.js` (3.423 lines)
  jadi pintu masuk tipis 73 lines: logika CLI pindah ke modul
  berlapis `lib/cli-help|project|provider|session|model|slash|run|
  repl|dashboard.js`, dan `--version`/`--help` dijawab tanpa memuat
  agent/provider. `lib/agent.js` (2.652 lines) terpecah jadi
  orkestrasi giliran + `lib/agent-transport.js` (streaming
  SSE/provider), `lib/agent-permission.js` (gate izin),
  `lib/agent-render.js` (renderer/tree), `lib/agent-subagent.js`
  (subagent, runTurn disuntikkan) — ekspor publik tidak berubah.
  Lebar visual kini lebar terminal sebenarnya (`lib/width.js`):
  CJK/emoji 2 kolom, ZWJ/VS/combining/bendera/keycap benar, border
  kotak dan panel tidak jebol oleh teks campuran. Parser markdown
  linear (tanpa slice per karakter), rekursi inline dibatasi,
  tabel maks 200 lines tampil dengan catatan potong jujur. Grep
  menolak pola katastrofik lebih luas (`(a|aa)+`, `.*.*`,
  backreference, kuantifier raksasa), walk glob/grep async berbatas
  (20 ribu file) dan menghormati `.gitignore` dasar (folder yang
  disebut eksplisit tetap dicari), hasil terpotong dicatat. Tool
  read-only berurutan jalan paralel terbatas (maks 4, urutan hasil
  utuh, tanpa hook/prompt), discovery skill di-cache per
  mtime/ctime/size, skema tool diringkas 8.567→7.120 char JSON.
  Glob, briefArgs, dan daftar tema kini satu sumber
  (`lib/glob.js`, `lib/brief.js`, `lib/themes.js`); timer animasi
  lebih hemat (spinner 120ms, fase/tool 150ms, dashboard 200ms +
  frame identik tidak digambar ulang). Nama file test arkeologis
  (`v015`–`v029`, `audit-fix-*`) diganti nama deskriptif, dan
  `npm run test:coverage` tersedia opsional di Node modern
  (zero-deps, bukan syarat Node 13).
- **v0.31.2** — konsistensi + dokumentasi. Examples custom command di
  docs tidak lagi bentrok builtin (`/periksa`, bukan `/review` yang
  sudah dipakai review diff) dan contohnya diuji jalan.
  `install.sh` menerima Node ≥ 13 sesuai `engines` (sebelumnya
  menyebut ≥ 18 di jalur non-Termux), shebang-nya jalan di Termux
  dan Linux, dan contoh update sama di kedua platform. Roadmap,
  tabel keamanan (trust eksekusi, penyaringan env, jalur eksekusi),
  panduan test (runner Node 13), dan daftar kunci config
  (`webSearch`, cache `models`, `retryMax`/`retryBaseMs`,
  `autoCompact`, `trustProject`, `envAllow`) diselaraskan dengan
  kode — kunci retry/autoCompact/envAllow kini benar-benar dibaca
  dari config, env tetap menang. Klaim "config tidak tersentuh
  update" dan "`/doctor` read-only" dibuat berkualifikasi akurat
  (doctor contacting provider), cakupan doctor sama di semua docs,
  alias `/trust longgar` terdokumentasi, judul ganda dibersihkan,
  badge versi dobel dirapikan, diagram arsitektur tidak lagi
  menyiratkan gate izin melindungi pemuatan ekstensi, dan empty
  state menyebut steps berikut. Penjaga konsistensi diperluas
  (versi badge/demo/roadmap, angka suite, kunci config docs vs
  kode, contoh command, klaim Node install.sh) supaya area itu
  tidak basi lagi diam-diam. Ditambah lint ringan zero-dependencies
  (`npm run lint`), CONTRIBUTING.md, dan kriteria sunset Node 13
  tertulis di roadmap/pengembangan.
- **v0.31.1** — microcopy + pengalaman pertama. Konfirmasi
  sekali-jalan (trust, rollback, delete, worktree) hanya menampilkan
  `[y]/[n]`; `[a] auto` hanya muncul bila benar-benar menyalakan auto
  kategori itu selama session, dengan cakupan dan durasi disebut eksplisit
  — tidak ada auto yang diam-diam mencakup kategori lain. Pengguna
  baru tidak lagi melihat provider contoh seolah terkonfigurasi:
  banner/dashboard/daftar provider jujur "belum ada provider" dan
  mengarahkan ke `keya provider add`; provider pertama yang ditambah
  langsung active. Jawaban izin `yes`/`ok` diterima, typo/Enter ditanya
  ulang (maks 3 percobaan), Esc/Ctrl+C menolak dengan jelas. Wizard
  provider memakai label "API URL"/"API key", menjelaskan
  provider vs model, dan ringkasannya bisa mengoreksi tiap field.
  Error provider 401/403/404/429/5xx/jaringan dipetakan ke kalimat
  Indonesia + steps berikut (detail mentah ringkas tetap ada).
  Delete provider CLI, `/clear`, dan `/checkpoint delete` terkonfirmasi
  dengan detail akibatnya. HELP dan `/help` berkelompok per kategori
  dan muat lebar HP; slash tak dikenal memberi saran; istilah teknis
  (mode, trust, checkpoint, worktree, hash, kode quit) diberi gloss
  di titik pakai; satu konsep satu nama (bawaan, segarkan, tokens,
  kamu), angka/durasi format Indonesia, footer mengutamakan
  model/provider, nama tool manusiawi, penanda active picker seragam.
- **v0.31.0** — ketahanan giliran. Provider transien (408/425/429/
  5xx/jaringan) di-retry terbatas dengan backoff + `Retry-After`
  (`KEYA_RETRY_MAX`/`KEYA_RETRY_BASE_MS`), 4xx permanen tidak;
  konteks mendekati batas (≥85%) atau denied karena penuh
  diringkas otomatis sekali per giliran lalu dilanjut
  (`"autoCompact": false` mematikan). Ctrl+C menembus MCP, hook,
  cek `/goal`, body `web_fetch`/`web_search`, dan bash foreground
  (SIGTERM grup proses lalu SIGKILL); Ctrl+C kedua memaksa quit
  dan `keya run` yang dibatalkan exit 130. Flag global hanya dibaca
  sebelum perintah — `keya run halo --yolo` prompt-nya utuh, pakai
  `keya --yolo run "..."`. Environment proses anak (bash/job/hook/
  goal/git) disaring dari pola rahasia (`KEYA_ENV_ALLOW` untuk
  pengecualian eksplisit). Argumen tool null/bukan objek dan index
  tool_call `__proto__` tidak lagi meruntuhkan giliran/riwayat;
  lines SSE terakhir tanpa newline terbaca dan respons non-SSE
  dilaporkan jelas. Tool MCP tidak menumpuk antar giliran, `ensure`
  MCP tidak balapan, session rusak ditandai di picker, provider
  bernama `__proto__`/`constructor`/`prototype` denied jelas,
  config rusak tengah session tidak exit mendadak, snapshot
  undo/checkpoint membedakan ENOENT dari error baca lain, dan shim
  fetch Node 13 tidak meneruskan `Authorization`/`Cookie` lintas
  origin saat redirect.
- **v0.30.1** — keamanan: trust project dipisah dua lapis. Item
  prompt (skill/command/rule/agent/instruksi) tetap active bawaan,
  tetapi hook dan server MCP project — kode pihak ketiga yang
  benar-benar dijalankan — sekarang selalu wajib izin sekali per
  hash isi sebelum jalan/di-start (prompt ringkas satu lines saat
  pertama dipakai; non-interactive tidak jalan). Mode `plan`
  benar-benar read-only: hook tidak dieksekusi, MCP tidak di-start.
  File rahasia dikenali juga dari realpath targetnya (symlink nama
  netral ke `.env` ter-gate di baca/`@file`/tulis/edit; `prod.env`
  dan `.envrc` ikut rahasia). `/review` dan worktree memakai git
  hardening yang sama dengan `git_status`/`git_diff` (diff driver,
  fsmonitor, hooks repo asing mati). Escape terminal (termasuk
  OSC52) dibuang dari jawaban model dan ringkasan prompt izin.
  Auto kategori tulis tidak lagi mencakup path eksekusi
  (`.keya/hooks.json`, `.keya/mcp.json`, `.git/hooks/`,
  `.keya/agents/` dst) — selalu prompt khusus. `spawn_agent` dengan
  definisi project yang mengalihkan provider/model atau membawa
  tool berbahaya minta izin dan menampilkan tujuannya. Kecil:
  backup config `.bak` mode `0600`, hash skill divalidasi ulang
  saat dimuat, peringatan baseURL `http` non-lokal, `LC_ALL` server
  MCP tidak bisa dispoof config.
- **v0.30.0** — Node.js 13 sekarang didukung, buat HP lama yang
  Termux-nya tidak bisa naik dari v13. Sintaks `??` diturunkan dan
  API yang belum ada di Node 13 (fetch streaming, AbortController,
  randomUUID, rmSync, decode base64url) diganti shim builtins di
  `lib/compat.js`; di Node modern jalur bawaannya tidak berubah.
  Syarat resmi turun dari ≥ 18 ke ≥ 13, `/doctor` ikut melapor.
- **v0.29.11** — `/models` lintas provider: satu picker berisi model
  semua provider berkelompok per provider, filter menyaring nama
  model dan provider, memilih model provider lain memindah provider
  sekalian dan tersimpan; daftar dari cache config, refresh per
  provider di dalam picker. `/model <nama>` di provider lain ikut
  memindah, nama ambigu denied, bentuk `<provider>/<model>`
  diterima bila tidak bentrok. Trust project sekarang **bawaan
  langsung active** — awalan startup bersih tanpa lines peringatan;
  pengelolaan pindah ke `/trust` (daftar + status, matikan/nyalakan
  per item atau semua) dan mode ketat lama tersedia lewat
  `/trust ketat` / config `trustProject: false` /
  `KEYA_TRUST_PROJECT=0`.
- **v0.29.10** — pemberitahuan trust saat startup diringkas jadi satu
  lines terpusat (`⚠ N item project untrusted · /trust untuk
  melihat`), tidak lagi mendaftar semua nama di bawah banner. Detail
  lengkapnya ada di `/trust`, berkelompok per jenis. Security tidak
  berubah: yang untrusted tetap tidak active.
- **v0.29.9** — README npm dibedakan dari README GitHub. Yang di
  npm sekarang ringkas dan fokus instalasi (`README.npm.md`, ditukar
  otomatis saat `npm pack` lalu README GitHub dipulihkan); yang di
  GitHub tetap landing berhias banner dan demo. Konvensi msgs
  commit manusiawi ditulis di `docs/pengembangan.md`. Tanpa
  perubahan perilaku.
- **v0.29.8** — tombol "↑ Kembali ke atas" didelete dari README
  (sembilan tombol terasa kebanyakan); daftar isi tetap jadi
  navigasi. Tanpa perubahan perilaku.
- **v0.29.7** — README menerapkan lima pola referensi modern:
  demo visual animasi mandiri `assets/demo.svg` (teks persis renderer
  asli, bertahap, hormat `prefers-reduced-motion`), daftar isi bisa
  diklik, diagram Mermaid arsitektur di `docs/arsitektur.md`, topics
  repo GitHub, dan tautan kembali ke atas tiap seksi. Tanpa
  perubahan perilaku.
- **v0.29.6** — informasi README dirapikan: susunan mengalir
  instalasi → mulai cepat → tampilan → fitur → keamanan →
  dokumentasi → status, dan seksi Install kini menonjolkan dua
  cara eksplisit, npm (disarankan) dan git clone, disamakan di
  `docs/mulai-cepat.md`. Tanpa perubahan perilaku.
- **v0.29.5** — README dapat hiasan modern: banner hero SVG animasi
  mandiri di `assets/` (gradasi cyan→ungu identitas logo terminal,
  panel kaca gelap + varian terang yang berganti mengikuti tema
  GitHub, kursor terminal berkedip, sapuan scanline), kartu sorotan
  tiga kolom, judul seksi beremoji, pemisah gradasi, dan footer
  terpusat. Struktur landing page ringkas + `docs/` dari v0.29.4
  dipertahankan. Tanpa perubahan perilaku.
- **v0.29.4** — README dirombak jadi landing page ringkas mengikuti
  skill `readme-profesional`: detail fitur, perintah, konfigurasi,
  arsitektur, keamanan, pengembangan, dan FAQ pindah ke `docs/*.md`,
  riwayat versi pindah ke `CHANGELOG.md` ini. Tanpa perubahan
  perilaku.
- **v0.29.3** — README diperbarui + dipercantik: header terpusat,
  navigasi cepat, tabel fitur unggulan, callout keamanan/trust,
  pemisah seksi, dan riwayat versi lama dilipat. Tanpa perubahan
  perilaku.
- **v0.29.2** — perbaikan audit temuan 15–61 (lanjutan 0.29.1) +
  istilah tampilan **tokens** seragam (kotak done `total N tokens`,
  `/cost`, `/context`, help, README). Behavior yang mungkin
  mengejutkan, disebut apa adanya: command/rule/agent/hook/skill/
  instruksi/server MCP project **wajib `/trust` per hash** sebelum
  active; lampiran `@file` berbatas (maks 10 per prompt, total teks
  128KB, gambar total 10MB) dan `@.env` denied; job background
  berbatas waktu **60 menit**; file session/history/undo/checkpoint
  ditulis `0600` di folder `0700`; data yang quit bukan hanya ke
  provider — pengecualiannya `web_search`/`web_fetch` dan clone
  `install_skill` dari URL git (selain MCP/bash/hook yang kamu
  izinkan); baca `.env`/kunci project kini minta izin kategori
  rahasia sendiri. Sisanya: symlink divalidasi pada fd yang terbuka
  (anti tukar di tengah jalan), arsip `/compact` + file session bebas
  base64 gambar, `/context` menghitung skema tool, batas steps
  melaporkan efek tool terakhir + satu steps penutup tanpa tool,
  streaming berbatas buffer/argumen + timeout absolut
  (`KEYA_STREAM_TIMEOUT_MS`), dan env override
  (`KEYA_BASE_URL`/`KEYA_API_KEY`/`KEYA_MODEL`) diterapkan ulang
  sesudah ganti provider, bukan lepas diam-diam.
- **v0.29.1** — perbaikan audit Kritis+Tinggi (14 temuan): abort saat
  prompt izin tidak lagi mengeksekusi tool; web anti-SSRF (alamat
  privat/lokal/metadata + redirect ke lokal denied) dan **web di mode
  plan kini minta izin**; `git_status`/`git_diff` kebal config repo
  asing; mode frontmatter custom command hanya boleh menurunkan izin
  session; **skill project + `AGENTS.md`/`KEYA.md` wajib `/trust` sekali**
  per hash sebelum active; `install_skill` hanya menerima sumber git
  https/ssh/git@; **`[a] auto` per kategori** (web/tulis/bash/install/
  mcp), tidak lagi global; picker pipa basi tidak menelan chat;
  `/checkpoint delete` wajib argumen; rollback menampilkan konflik +
  snapshot pengaman dulu; job background yang mengabaikan SIGTERM
  di-SIGKILL dan diwait mati sebelum keya quit; menu CRLF/paste
  tidak bocor ke field berikut; paste tak tertutup bisa dibatalkan
  <kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>Esc</kbd> + berbatas; config rusak tidak ditimpa dan field tak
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
  divalidasi, kotor denied tanpa `--force`, branch tidak didelete
  diam-diam, bukan repo git denied; `spawn_agent`
  `isolation: "worktree"` running anak terisolasi di worktree
  baru, laporan menyebut path+branch, session utama tidak berpindah).
  Custom command bernama `mcp`/`worktree` kini kalah dari builtin.
- **v0.28.0** — `/rewind [n] [--files]` + `/branch [nama]` (snapshot
  riwayat per giliran di file session format v2, format lama tetap bisa
  resume + migrasi aditif; rollback file tidak pernah diam-diam —
  ditawarkan di terminal, di pipa hanya flag `--files`, mode plan
  menolak), `/goal <kondisi> [--check "<perintah>"] [--max N]` (loop
  sampai lines `GOAL_DONE` + check exit 0 lewat gate bash, default
  maks 10 iterasi + budget 200.000 tokens, Ctrl+C bersih, status di
  lines status, hasil jujur tercapai/mentok/check failed/cancel), dan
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
  akhir + ringkasan steps/tokens, biaya `/cost` label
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
  active di system prompt, dengan `paths` glob disuntikkan saat tool
  menyentuh file cocok, sekali per session; `/rules`), trust project
  (command/rule project wajib izin eksplisit `/trust` per hash isi
  file di `~/.keya/trust.json`, pipa menolak yang untrusted),
  dan `/context` (estimasi tokens per kategori, persen + peringatan
  40%/60% bila `contextWindow`/`contextWindows` diisi di config).
- **v0.25.0** — lima fitur baru: `/doctor` + `keya doctor` (cek
  keokan read-only), checkpoint file (`/checkpoint`, `/checkpoints`,
  `/rollback`, otomatis untuk giliran >3 file/>500 lines), gambar ke
  model vision lewat `@gambar.png` (maks 5MB, sekali kirim, riwayat
  bebas base64), `/cost` rincian tokens per model+provider persisten
  per session, dan tugas background (`/bg`, `/jobs`, `/job stop`, tool
  `bash` `background:true`).


<details>
<summary><strong>Riwayat versi lama (v0.24 ke bawah)</strong></summary>

- **v0.24.8** — pilihan model/provider kini tersimpan permanen:
  memilih lewat picker `/model`/`/models`, `/model <nama>`, atau
  picker `/provider` writing ke config (atomik, field lain utuh),
  jadi banner dan session berikutnya langsung memakai pilihan terakhir.
  Konfirmasi menyebut status save; failed writing config memberi
  peringatan jujur dan pilihan tetap berlaku untuk session itu.

- **v0.24.7** — bug picker model diperbaiki: `/model` dan `/models`
  di TTY opening menu panah dengan filter ketik (daftar panjang tampil
  berjendela maks 12 + indikator posisi, model active ditandai `•`),
  `/provider` ikut menu panah; tombol menu tidak lagi bocor jadi msgs
  chat. Pipa: daftar bernomor ringkas terpotong + ketik nomor memilih.
  `/model <nama>` asing denied dengan saran bila daftar model bisa
  dicek. Dashboard: picker di panel EKSEKUSI.
- **v0.24.6** — banner startup dipusatkan: blok logo KEYA + garis
  gradasi + lines versi kini di tengah selebar kotak giliran,
  sejajar kotak header di bawahnya; animasi logo berjalan di posisi
  tengah, `KEYA_NO_ANIM=1` menampilkan logo statis terpusat, pipa
  tetap teks polos.
- **v0.24.5** — header startup dirapikan jadi satu kotak melengkung
  terpusat kayak kotak done: judul
  `model · provider · mode=<mode> · cwd` di border atas, isi
  petunjuk tombol terpusat; lines dobel provider/model/mode dan
  status awal `session 0 · total 0 tok` hilang.
- **v0.24.4** — pemisah done + lines status digabung jadi satu
  kotak melengkung, semuanya terpusat: judul
  `done · durasi · steps` di border atas, isi
  `model · provider · session N msgs · total N tokens` di dalam; lines
  status lama hilang, terminal sempit provider hilang lalu model
  elipsis, judul + total tetap utuh.
- **v0.24.3** — teks pemisah done dibungkus kolom melengkung
  (pill) satu lines terpusat: `╭─ done · durasi · steps ·
  model ─╮`, border redup teks terbaca, nama model dipotong
  elipsis di terminal sempit; mode tanpa kotak + pipa pill yang sama.
- **v0.24.2** — pemisah done dirapikan: garis `─` tidak lagi
  membentang selebar terminal; kini ringkas terpusat selebar kotak
  giliran dengan garis pengapit pendek (maks 12 kolom per sisi,
  menyusut/hilang di terminal sempit, nama model dipotong elipsis
  bila perlu), redup; lines status di bawahnya berindent selaras isi
  kotak; pemisah footer mode tanpa kotak ikut pendek terpusat.
- **v0.24.1** — border blok kode dirapikan: fence `bash`/`code`/bahasa
  lain kini kotak tertutup yang inset 1 kolom dari lebar konten, sudut
  kanan atas/isi/bawah sejajar dan tidak lagi mepet border kotak luar;
  lines kode panjang wrap di dalam fence dengan hanging indent.
- **v0.24.0** — input multi-lines: bracketed paste (tempelan tidak
  pecah jadi banyak kiriman; tempelan besar tampil `[tempelan N
  lines]`, isi utuh), Alt+Enter/Ctrl+J lines baru tanpa mengirim,
  riwayat ↑/↓ satu entri utuh, antrean tengah giliran tetap satu
  msgs; mode simpel + dashboard, pipa tidak berubah.
- **v0.23.0** — `/expand [file]` (alias `/full`) menampilkan diff
  perubahan giliran terakhir secara penuh dari penanda
  `… +N lines lain · /expand untuk full` (data hanya selama session);
  lines tree dipotong elipsis selebar kotak/panel dashboard — label
  bash panjang + anak output tidak lagi menembus border, status
  `✓`/`✗` + durasi selalu utuh.
- **v0.22.0** — pertanyaan pilihan `ask_user`: keya asking lewat menu
  radio/centang + Lainnya isi bebas di kotak giliran (dashboard: panel
  EKSEKUSI), ringkasan `? pertanyaan → jawaban` di tree; Esc/Ctrl+C
  membatalkan pertanyaan saja, pipa/tanpa TTY tidak menggantung.
- **v0.21.1** — tampilan diff dirapikan: yang berwarna hanya simbol
  `−`/`+`, latar merah/hijau selebar kotak didelete (preview izin
  bertumpuk/berdampingan, mini-diff tree, dashboard); kode tetap
  ter-highlight normal, konteks redup, wrap lanjutan sejajar isi kode.
- **v0.21.0** — mini-diff isi lines berubah di tree eksekusi: sesudah
  write/edit berhasil, lines `−`/`+` tampil di bawah anak `+n −n lines`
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
  folder/git — termasuk disuruh pasang sendiri di tengah session.
- **v0.17.0** — README profesional + animasi writing kode (pena, penghitung
  lines, gradasi) di mode simpel dan dashboard.
- **v0.16.x** — render markdown penuh (simpel + dashboard); wizard provider
  tanpa preset, baseURL diisi langsung.
- **v0.15.0** — batas steps 50 + tanya lanjut, diff berdampingan, tree
  satu pohon per giliran, hemat tokens, saring reasoning berpenanda.
- **v0.14.0** — menu interactive `keya provider`.
- **v0.13.x** — wizard provider interactive penuh; rapihan segmen izin.
- **v0.12.0** — tampilan kotak per giliran.
- **v0.11.0** — hardening: 21 temuan audit diperbaiki, test regresi per temuan.
- **v0.10.0** — tampilan eksekusi tree.
- **v0.9.0** — `/compact`, picker `/resume`, fetch model otomatis,
  riwayat input + autocomplete, notifikasi Termux, `/diff` + `/revert`.
- **v0.4.0–v0.8.x** — tampilan simpel jadi default, picker, `@file`, diff di
  gate, `/undo`, tema, animasi + gradasi, status bar/line.
- **v0.1.0–v0.3.x** — fondasi agent + tool, provider kustom, dashboard.

</details>


