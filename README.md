<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner-light.svg?v=1">
  <img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1" width="100%" alt="Agentic Keya — coding agent terminal yang betah di HP, zero dependencies, izin di tanganmu">
</picture>

# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![License: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)
[![CI](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml/badge.svg)](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml)

**[Install](#-install)** · **[Quick start](#-quick-start)** ·
**[UI](#-ui)** · **[Features](#-features)** ·
**[Security](#-security)** · **[Docs](#-docs)**

</div>

Coding agent untuk terminal yang kubuat karena ingin agent yang betah dipakai dari HP. Di Termux layarnya sempit, keyboard-nya buka-tutup,
terminalnya suka resize. Agent yang mengasumsikan monitor lebar cepat
terasa menyiksa di situ.

Jadi Keya kubangun dengan batas yang jelas: zero dependencies (hanya
Node.js builtins saja), tampilan kotak per giliran yang
sadar lebar layar, dan izin di tangan pengguna: aksi yang mengubah
sesuatu melewati gate izin, kode pihak ketiga yang benar-benar
dijalankan (hook/server MCP project) wajib izin terpisah per hash
isi, sedangkan item prompt project secara bawaan langsung active —
jadi bukan semua hal ditanyakan, dan batasnya disebut apa adanya. Providernya bebas, endpoint OpenAI-compatible apa
pun, tanpa preset bawaan. Endpoint, API key, dan model kamu yang
menentukan.

<div align="center">

| 📱 Betah di Termux | 🔒 Izin di tanganmu | 🪶 Zero dependencies |
| :---: | :---: | :---: |
| Kotak per giliran sadar lebar layar, keyboard buka-tutup tidak merusak tampilan. | Aksi yang mengubah sesuatu minta izin; izin terpisah per hash khusus eksekusi pihak ketiga (hook/MCP project); item prompt project active bawaan; kelola di `/trust`. | Hanya Node.js builtins. Tidak ada yang perlu diunduh selain paketnya. |

</div>

## 📑 Contents

- [📦 Install](#-install) — npm atau git clone
- [🚀 Quick start](#-quick-start) — provider pertama + mode izin
- [🖥️ UI](#-ui) — demo session + kotak per giliran
- [✨ Features](#-features)
- [🔒 Security](#-security) — gate izin + trust per hash
- [📌 Status](#-status)
- [📚 Docs](#-docs)
- [📄 License](#-license)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📦 Install

Syaratnya satu: **Node.js ≥ 13** (`node --version`). Di Termux pasang dulu dengan `pkg install -y nodejs`. Ada dua cara, select salah satu.

### Option 1 — npm

```sh
npm install -g agentic-keya
keya
```

Update-nya:

```sh
npm update -g agentic-keya
```

Catatan jujur: paket npm masih tertinggal di 0.30.0; fitur README ini adalah keadaan repo/git yang jauh lebih baru — untuk versi terbaru pakai Option 2 (git clone) sampai publish npm berikutnya.

### Option 2 — git clone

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

Update tidak mengdelete atau menimpa config dan session di `~/.keya/`.
Yang bisa writing ke sana adalah keya sendiri saat kamu mengubah
provider/preferensi, atau migrasi format config lama (dengan backup
`.bak`) — bukan proses update-nya.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🚀 Quick start

Sudah terpasang, tinggal sambungkan provider pertama:

```sh
keya provider   # menu provider, select Add provider
cd ~/project-saya
keya
```

Wizard provider menanyakan nama, baseURL endpoint OpenAI-compatible,
API key (input tersembunyi), lalu model. Sesudah itu beri tugas dalam
bahasa sehari-hari, misalnya "audit script ini, jangan ubah apa-apa,
aku cuma mau review".

Permission modesnya tiga: `ask` minta izin tiap aksi yang mengubah sesuatu
(bawaan), `plan` tidak mengubah project (tulis/edit/bash/`todo` denied; web + baca file rahasia tetap minta izin), `yolo` tanpa gate.
Sekali jalan tanpa REPL juga bisa:

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```

Hati-hati dengan `--yolo`: semua gate izin dilewati dan shell-nya
penuh. Usage hanya di folder yang memang kamu relakan diubah.
List perintah lengkap, konfigurasi, dan environment variable ada
di [docs/mulai-cepat.md](docs/mulai-cepat.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🖥️ UI

Satu giliran = satu kotak. Pesanmu, jawaban, eksekusi tool, dan prompt izin
semuanya tinggal di dalam kotak yang sama — tidak ada lines yang bocor ke
tepi layar, ditutup kotak done yang menyebut total tokens session.
Demo di bawah dihasilkan renderer aslinya, teksnya persis:

<div align="center">

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/demo.svg?v=1" width="100%" alt="Demo session Agentic Keya: banner terpusat, kotak header, kotak You, tree eksekusi dengan prompt izin, dan kotak done melengkung terpusat">

</div>

Jawaban dirender sebagai markdown sungguhan saat mengalir — heading,
**bold**, daftar, tabel, dan blok kode berpagar tampil terformat, bukan
penanda mentah. Saat keya writing kode, cabang eksekusinya hidup: pena
bergerak, label `writing <file>` disapu gradasi, dan penghitung lines naik
menuju totalnya sebelum ditutup cabang final `✓`.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## ✨ Features

- Agent penuh: baca/tulis/edit file, `bash`, git, search internet,
  gambar untuk model vision. Path file terkunci ke folder project.
- UI kotak per giliran, tree eksekusi, mini-diff, render
  markdown, dan syntax highlighting 18 bahasa. Tema warna `/theme`:
  bawaan, mint, ungu, oranye, merah muda, matrix, mono, sunset.
- Titik status provider di header (`● ok`/`● slow`/`● failed`/
  `○ unknown`) dari request nyata + satu probe hemat saat
  startup/ganti provider — tanpa polling. Banner besar hanya awal
  session; header berikutnya ringkas satu lines (`/banner`, `/tampilan header`).
- Provider/model diganti di tengah session lewat menu panah + filter ketik (tersimpan di config);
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
  persisten per project antar session (`/todo`, tersimpan di
  `~/.keya/todos` di luar repo), dan diagnostik sintaks JS/JSON
  sesudah edit. Server MCP streamable HTTP ber-OAuth didukung:
  `"oauth": true` + `/mcp login <nama>` (discovery, PKCE,
  refresh otomatis; token di `~/.keya/mcp-oauth.json` 0600,
  cabut dengan `/mcp logout <nama>`). Headless:
  `keya run --json` + prompt stdin. Sesi bisa dicari dari isinya
  (`/sessions cari`), diekspor (`/sessions ekspor md|json`), dan didelete
  (picker `/sessions`: Enter buka, Ctrl+D delete).
- Tahan jaringan putus: failover otomatis ke fallback provider
  (`/fallback`), prompt offline diantre persisten dan terkirim saat
  koneksi balik (`/queue`, `/queue lanjut` tanpa mengulang tool), budget
  token session mode hemat kuota (`/budget`, mati bila belum diatur). Combo models (`/combo`): daftar model bernama lintas provider, strategi fallback/rotasi/vote (vote = suara mayoritas teks singkat tanpa tool, biaya tokens berlipat disebut sebelum jalan); muncul di `/models`, header combo + model active, `/cost` per anggota.
- Jujur soal biaya dan konteks: `/cost` per model+provider,
  `/context` per kategori, `/doctor` cek keokan
  config/provider/skills/agent/hook/MCP/Node/git/folder project
  (tidak mengubah file; contacting provider).
- Input multi-lines dan tempelan apa adanya. <kbd>Alt</kbd>+<kbd>Enter</kbd>
  lines baru, Enter mengirim, <kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan
  giliran yang sedang jalan.

Detail tiap fitur, termasuk batasnya, ada di [docs/fitur.md](docs/fitur.md).
Alur satu giliran dan diagram arsitekturnya ada di
[docs/arsitektur.md](docs/arsitektur.md#diagram).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🔒 Security

Setiap aksi yang mengubah sesuatu melewati gate izin sesuai mode.
File project pihak ketiga dibagi dua lapis. Item prompt — skills,
commands, rules, subagent, instruksi — secara bawaan langsung active,
jadi awalan startup bersih. Item eksekusi — hooks dan server MCP
project, kode yang benar-benar dijalankan — selalu wajib izin sekali
per hash isi sebelum jalan/di-start, di mode apa pun. Pengelolaan
keduanya ada di `/trust`: matikan per item/semua, atau nyalakan mode
ketat yang mewajibkan izin per hash juga untuk item prompt.
Model izin lengkap dan batasnya ada di
[docs/keamanan.md](docs/keamanan.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📌 Status

Versi 0.65.0, suite test 769 hijau. Keya dipakai harian di Termux dan Linux. Yang belum terbukti di HP tidak diklaim done, dan batas tiap
fitur ditulis apa adanya di dokumennya. Design decisions,
misalnya tidak ada preset provider dan tidak ada klik mouse untuk
diff, dicatat di [docs/roadmap.md](docs/roadmap.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📚 Docs

- [Features](docs/fitur.md) — kemampuan lengkap per kelompok
- [Quick start](docs/mulai-cepat.md) — instalasi dua cara, perintah, konfigurasi, env
- [Architecture](docs/arsitektur.md) — struktur kode dan state lokal
- [Security](docs/keamanan.md) — model izin dan batasnya
- [Development](docs/pengembangan.md) — test dan konvensi
- [FAQ](docs/faq.md)
- [Roadmap & status](docs/roadmap.md)
- [Changelog](CHANGELOG.md)
- [Berkontribusi](CONTRIBUTING.md)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📄 License

[MIT](LICENSE)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

<div align="center">

<sub>Agentic Keya — dibuat untuk terminal kecil, dipakai harian di HP. ·
[MIT](LICENSE)</sub>

</div>
