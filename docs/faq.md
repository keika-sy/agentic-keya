# FAQ

Pertanyaan yang sering muncul. Kembali ke [README](../README.md).

**Provider apa saja yang bisa dipakai?**
Apa pun yang menyediakan endpoint chat OpenAI-compatible (`/chat/completions`
+ `/models`) dengan tool calling: layanan cloud, gateway/router milikmu
sendiri, atau server lokal. Isi `baseURL`, API key, dan nama modelnya —
done.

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
mengdelete teks yang sah lebih buruk; itu perilaku modelnya.

**Output pipa kok markdown-nya mentah?**
Memang disengaja: pipa untuk scripting/file, jadi isinya persis keluaran
model. Render markdown hanya untuk terminal interactive.

**Animasi bisa dimatikan?**
Bisa: `KEYA_NO_ANIM=1`. `NO_COLOR`, `TERM=dumb`, dan output non-TTY juga
otomatis statis.

**Syntax highlighting bisa dimatikan?**
Bisa: `/tampilan syntax off` di REPL (tersimpan di config) atau `KEYA_SYNTAX=0`.
Kode lalu tampil polos; `NO_COLOR` dan pipa juga selalu polos.

**Bisa kerja paralel pakai subagent otomatis?**
Bisa: nyalakan mode swarm dengan `/swarm on` (atau `/swarm <2-10>`
untuk maks lane paralel, bawaan 5). Tugas besar/terbagi dibagi
koordinator jadi lane `spawn_agent` yang jalan paralel lalu
disintesis; tugas kecil tetap dikerjakan langsung supaya tidak boros
token. Matikan dengan `/swarm off`. Detail: [fitur](fitur.md).

**Kenapa Keya tidak punya persona di system prompt?**
Sengaja dicabut (v0.47.0). Persona/identitas/gaya bahasa di system
prompt bentrok dengan prompt bawaan sebagian model/provider —
jawabannya jadi tarik-menarik dua persona. Yang dikirim ke model
sekarang hanya instruksi fungsional netral (direktori kerja, baca
sebelum edit, pakai tool, verifikasi). Nama dan tampilan UI tetap
Agentic Keya; gaya jawaban mengikuti model/provider yang kamu select
dan instruksi project-mu sendiri (AGENTS.md/KEYA.md, rules).

**Mode `/bebas` ke mana?**
Didelete di v0.47.0 bersama pencabutan persona di atas. `/bebas`
(v0.46.0) dulu memangkas system prompt per provider yang berprompt
bawaan; sesudah persona dicabut untuk semua, mode itu tidak punya
fungsi lagi. Config lama yang masih punya `"bebas": true` tetap
terbaca aman dan diabaikan — tidak perlu dibersihkan manual.

**Item project (hook/MCP/skill) tidak jalan — kenapa?**
Hook dan server MCP project adalah kode pihak ketiga: wajib kamu
izinkan sekali per sidik isi lewat `/trust` (daftarnya menampilkan
perintah/URL yang akan dijalankan sebelum kamu setujui). Isi
berubah = izin lagi. Item prompt (command/rule/skill/agent/
instruksi) bawaan langsung active, bisa dimatikan per item di
`/trust`, atau mode ketat (`/trust ketat`) membuat semuanya wajib
izin per sidik isi.

**Prompt saya hilang saat jaringan putus?**
Tidak: prompt yang failed terkirim karena jaringan diantre persisten
(`~/.keya/queue.json`) dan dikirim otomatis saat koneksi balik.
Lihat/batalkan lewat `/queue`. Giliran yang terputus di tengah
dilanjutkan dari riwayat tercatat — tool yang hasilnya sudah
tercatat tidak dieksekusi ulang.

**Di mana melaporkan masalah keamanan?**
Lihat [SECURITY.md](../SECURITY.md).
