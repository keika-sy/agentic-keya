<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner-light.svg?v=1">
  <img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1" width="100%" alt="Agentic Keya — coding agent terminal yang betah di HP, zero dependencies, izin di tanganmu">
</picture>

# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![Lisensi: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)
[![CI](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml/badge.svg)](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml)

**[Instalasi](#-instalasi)** · **[Mulai cepat](#-mulai-cepat)** ·
**[Tampilan](#-tampilan)** · **[Fitur](#-fitur)** ·
**[Keamanan](#-keamanan)** · **[Dokumentasi](#-dokumentasi)**

</div>

Coding agent untuk terminal yang kubuat karena ingin agent yang betah dipakai dari HP. Di Termux layarnya sempit, keyboard-nya buka-tutup,
terminalnya suka resize. Agent yang mengasumsikan monitor lebar cepat
terasa menyiksa di situ.

Jadi Keya kubangun dengan batas yang jelas: zero dependencies (hanya
Node.js builtins saja), tampilan kotak per giliran yang
sadar lebar layar, dan izin di tangan pengguna: aksi yang mengubah
sesuatu melewati gate izin, kode pihak ketiga yang benar-benar
dijalankan (hook/server MCP project) wajib izin terpisah per hash
isi, sedangkan item prompt project secara bawaan langsung aktif —
jadi bukan semua hal ditanyakan, dan batasnya disebut apa adanya. Providernya bebas, endpoint OpenAI-compatible apa
pun, tanpa preset bawaan. Endpoint, kunci API, dan model kamu yang
menentukan.

<div align="center">

| 📱 Betah di Termux | 🔒 Izin di tanganmu | 🪶 Zero dependencies |
| :---: | :---: | :---: |
| Kotak per giliran sadar lebar layar, keyboard buka-tutup tidak merusak tampilan. | Aksi yang mengubah sesuatu minta izin; izin terpisah per hash khusus eksekusi pihak ketiga (hook/MCP project); item prompt project aktif bawaan; kelola di `/trust`. | Hanya Node.js builtins. Tidak ada yang perlu diunduh selain paketnya. |

</div>

## 📑 Daftar isi

- [📦 Instalasi](#-instalasi) — npm atau git clone
- [🚀 Mulai cepat](#-mulai-cepat) — provider pertama + mode izin
- [🖥️ Tampilan](#-tampilan) — demo sesi + kotak per giliran
- [✨ Fitur](#-fitur)
- [🔒 Keamanan](#-keamanan) — gate izin + trust per hash
- [📌 Status](#-status)
- [📚 Dokumentasi](#-dokumentasi)
- [📄 Lisensi](#-lisensi)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📦 Instalasi

Syaratnya satu: **Node.js ≥ 13** (`node --version`). Di Termux pasang dulu dengan `pkg install -y nodejs`. Ada dua cara, pilih salah satu.

### Cara 1 — npm

```sh
npm install -g agentic-keya
keya
```

Update-nya:

```sh
npm update -g agentic-keya
```

Catatan jujur: paket npm masih tertinggal di 0.30.0; fitur README ini adalah keadaan repo/git yang jauh lebih baru — untuk versi terbaru pakai Cara 2 (git clone) sampai publish npm berikutnya.

### Cara 2 — git clone

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
./install.sh   # Termux + Linux: cek Node >= 13 lalu install global via npm
keya
```

`install.sh` jalan di Termux dan Linux (di Termux ia memasang
`nodejs` lewat `pkg` bila Node belum ada). Tanpa install global
juga bisa: `node bin/keya.js`. Update-nya sama di kedua platform:

```sh
git pull && ./install.sh
```

Update tidak menghapus atau menimpa config dan sesi di `~/.keya/`.
Yang bisa menulis ke sana adalah keya sendiri saat kamu mengubah
provider/preferensi, atau migrasi format config lama (dengan backup
`.bak`) — bukan proses update-nya.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🚀 Mulai cepat

Sudah terpasang, tinggal sambungkan provider pertama:

```sh
keya provider   # menu provider, pilih Tambah provider
cd ~/project-saya
keya
```

Wizard provider menanyakan nama, baseURL endpoint OpenAI-compatible,
kunci API (input tersembunyi), lalu model. Sesudah itu beri tugas dalam
bahasa sehari-hari, misalnya "audit script ini, jangan ubah apa-apa,
aku cuma mau review".

Mode izinnya tiga: `ask` minta izin tiap aksi yang mengubah sesuatu
(bawaan), `plan` tidak mengubah project (tulis/edit/bash/`todo` ditolak; web + baca file rahasia tetap minta izin), `yolo` tanpa gate.
Sekali jalan tanpa REPL juga bisa:

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```

Hati-hati dengan `--yolo`: semua gate izin dilewati dan shell-nya
penuh. Pakai hanya di folder yang memang kamu relakan diubah.
Daftar perintah lengkap, konfigurasi, dan environment variable ada
di [docs/mulai-cepat.md](docs/mulai-cepat.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🖥️ Tampilan

Satu giliran = satu kotak. Pesanmu, jawaban, eksekusi tool, dan prompt izin
semuanya tinggal di dalam kotak yang sama — tidak ada baris yang bocor ke
tepi layar, ditutup kotak selesai yang menyebut total tokens sesi.
Demo di bawah dihasilkan renderer aslinya, teksnya persis:

<div align="center">

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/demo.svg?v=1" width="100%" alt="Demo sesi Agentic Keya: banner terpusat, kotak header, kotak You, tree eksekusi dengan prompt izin, dan kotak selesai melengkung terpusat">

</div>

Jawaban dirender sebagai markdown sungguhan saat mengalir — heading,
**bold**, daftar, tabel, dan blok kode berpagar tampil terformat, bukan
penanda mentah. Saat keya menulis kode, cabang eksekusinya hidup: pena
bergerak, label `menulis <file>` disapu gradasi, dan penghitung baris naik
menuju totalnya sebelum ditutup cabang final `✓`.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## ✨ Fitur

- Agent penuh: baca/tulis/edit file, `bash`, git, search internet,
  gambar untuk model vision. Path file terkunci ke folder project.
- Tampilan kotak per giliran, tree eksekusi, mini-diff, render
  markdown, dan syntax highlighting 18 bahasa. Tema warna `/theme`:
  bawaan, mint, ungu, oranye, merah muda, matrix, mono, sunset.
- Titik status provider di header (`● sehat`/`● lambat`/`● gagal`/
  `○ belum diketahui`) dari request nyata + satu probe hemat saat
  startup/ganti provider — tanpa polling. Banner besar hanya awal
  sesi; header berikutnya ringkas satu baris (`/banner`, `/tampilan header`).
- Provider/model diganti di tengah sesi lewat menu panah + filter ketik (tersimpan di config);
  picker yang sama untuk `/theme` (pratinjau langsung), `/skills`, `/agents`, `/commands`, `/trust`, `/mcp`, `/fallback`, `/rewind` + checkpoint, `/todo`, `/jobs`, `/queue`, `/combo`.
- Sesi bisa dimundurkan: checkpoint + `/rollback`, `/rewind`, `/undo`.
  Ada juga `/goal` dan `/review` (termasuk `--thermos`: dua rubrik paralel
  + sintesis). Mode swarm (`/swarm`) membagi tugas besar ke lane subagent
  paralel dengan kontrak handoff terverifikasi: kategori bukti per lane,
  angka lane dicek ulang, kegagalan diklasifikasi. Saran compact di
  `/compact`. Langkah tool per giliran tak terbatas secara bawaan (rem:
  budget token `/budget`, Ctrl+C; batas sendiri lewat `maxSteps` config).
- Bisa diperluas tanpa mengubah kode: skills, custom commands,
  rules, subagent, hooks, dan server MCP (stdio + streamable HTTP).
- `multi_edit` atomik beberapa file satu izin, tool `todo`
  persisten per project antar sesi (`/todo`, tersimpan di
  `~/.keya/todos` di luar repo), dan diagnostik sintaks JS/JSON
  sesudah edit. Server MCP streamable HTTP ber-OAuth didukung:
  `"oauth": true` + `/mcp login <nama>` (discovery, PKCE,
  refresh otomatis; token di `~/.keya/mcp-oauth.json` 0600,
  cabut dengan `/mcp logout <nama>`). Headless:
  `keya run --json` + prompt stdin. Sesi bisa dicari dari isinya
  (`/sessions cari`), diekspor (`/sessions ekspor md|json`), dan dihapus
  (picker `/sessions`: Enter buka, Ctrl+D hapus).
- Tahan jaringan putus: failover otomatis ke provider cadangan
  (`/fallback`), prompt offline diantre persisten dan terkirim saat
  koneksi balik (`/queue`, `/queue lanjut` tanpa mengulang tool), budget
  token sesi mode hemat kuota (`/budget`, mati bila belum diatur). Combo models (`/combo`): daftar model bernama lintas provider, strategi fallback/rotasi/vote (vote = suara mayoritas teks singkat tanpa tool, biaya tokens berlipat disebut sebelum jalan); muncul di `/models`, header combo + model aktif, `/cost` per anggota.
- Jujur soal biaya dan konteks: `/cost` per model+provider,
  `/context` per kategori, `/doctor` cek kesehatan
  config/provider/skills/agent/hook/MCP/Node/git/folder project
  (tidak mengubah file; menghubungi provider).
- Input multi-baris dan tempelan apa adanya. <kbd>Alt</kbd>+<kbd>Enter</kbd>
  baris baru, Enter mengirim, <kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan
  giliran yang sedang jalan.

Detail tiap fitur, termasuk batasnya, ada di [docs/fitur.md](docs/fitur.md).
Alur satu giliran dan diagram arsitekturnya ada di
[docs/arsitektur.md](docs/arsitektur.md#diagram).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🔒 Keamanan

Setiap aksi yang mengubah sesuatu melewati gate izin sesuai mode.
File project pihak ketiga dibagi dua lapis. Item prompt — skills,
commands, rules, subagent, instruksi — secara bawaan langsung aktif,
jadi awalan startup bersih. Item eksekusi — hooks dan server MCP
project, kode yang benar-benar dijalankan — selalu wajib izin sekali
per hash isi sebelum jalan/di-start, di mode apa pun. Pengelolaan
keduanya ada di `/trust`: matikan per item/semua, atau nyalakan mode
ketat yang mewajibkan izin per hash juga untuk item prompt.
Model izin lengkap dan batasnya ada di
[docs/keamanan.md](docs/keamanan.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📌 Status

Versi 0.64.0, suite test 766 hijau. Keya dipakai harian di Termux dan Linux. Yang belum terbukti di HP tidak diklaim selesai, dan batas tiap
fitur ditulis apa adanya di dokumennya. Keputusan yang disengaja,
misalnya tidak ada preset provider dan tidak ada klik mouse untuk
diff, dicatat di [docs/roadmap.md](docs/roadmap.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📚 Dokumentasi

- [Fitur](docs/fitur.md) — kemampuan lengkap per kelompok
- [Mulai cepat](docs/mulai-cepat.md) — instalasi dua cara, perintah, konfigurasi, env
- [Arsitektur](docs/arsitektur.md) — struktur kode dan state lokal
- [Keamanan](docs/keamanan.md) — model izin dan batasnya
- [Pengembangan](docs/pengembangan.md) — test dan konvensi
- [FAQ](docs/faq.md)
- [Roadmap & status](docs/roadmap.md)
- [Changelog](CHANGELOG.md)
- [Berkontribusi](CONTRIBUTING.md)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📄 Lisensi

[MIT](LICENSE)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

<div align="center">

<sub>Agentic Keya — dibuat untuk terminal kecil, dipakai harian di HP. ·
[MIT](LICENSE)</sub>

</div>
