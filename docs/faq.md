# FAQ

Pertanyaan yang sering muncul. Kembali ke [README](../README.md).

**Provider apa saja yang bisa dipakai?**
Apa pun yang menyediakan endpoint chat OpenAI-compatible (`/chat/completions`
+ `/models`) dengan tool calling: layanan cloud, gateway/router milikmu
sendiri, atau server lokal. Isi `baseURL`, API key, dan nama modelnya —
selesai.

**Provider saya sudah punya prompt bawaan, tapi di Keya konteksnya ngaco?**
Nyalakan `/bebas on` untuk provider itu. Mode bebas membuat Keya
seminimal mungkin ikut campur: system prompt Keya diganti satu baris
netral, tanpa injeksi instruksi project/skill/rules/todo/ringkasan/
pengingat, dan hanya tool inti coding yang ditawarkan — prompt
bawaan model itu yang bekerja. Tersimpan per provider; `/bebas off`
kembali normal. Batasnya: perilaku agent sepenuhnya dari model itu,
Keya hanya menjalankan tool + gate izin. Detail: [fitur](fitur.md).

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

**Bisa kerja paralel pakai subagent otomatis?**
Bisa: nyalakan mode swarm dengan `/swarm on` (atau `/swarm <2-10>`
untuk maks lane paralel, bawaan 5). Tugas besar/terbagi dibagi
koordinator jadi lane `spawn_agent` yang jalan paralel lalu
disintesis; tugas kecil tetap dikerjakan langsung supaya tidak boros
token. Matikan dengan `/swarm off`. Detail: [fitur](fitur.md).


