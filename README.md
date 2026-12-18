<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner-light.svg?v=1">
  <img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1" width="100%" alt="Agentic Keya — coding agent terminal yang betah di HP, zero dependencies, izin di tanganmu">
</picture>

# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![Versi](https://img.shields.io/badge/versi-0.29.7-blue?style=flat-square)](package.json)
[![Lisensi: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)

**[Instalasi](#-instalasi)** · **[Mulai cepat](#-mulai-cepat)** ·
**[Tampilan](#-tampilan)** · **[Fitur](#-fitur)** ·
**[Keamanan](#-keamanan)** · **[Dokumentasi](#-dokumentasi)**

</div>

Coding agent untuk terminal yang kubuat karena ingin agent yang betah
dipakai dari HP. Di Termux layarnya sempit, keyboard-nya buka-tutup,
terminalnya suka resize. Agent yang mengasumsikan monitor lebar cepat
terasa menyiksa di situ.

Jadi Keya kubangun dengan batas yang jelas: zero dependencies (hanya
Node.js builtins dan `fetch` bawaan), tampilan kotak per giliran yang
sadar lebar layar, dan izin di tangan pengguna untuk setiap aksi yang
mengubah sesuatu. Providernya bebas, endpoint OpenAI-compatible apa
pun, tanpa preset bawaan. Endpoint, API key, dan model kamu yang
menentukan.

<div align="center">

| 📱 Betah di Termux | 🔒 Izin di tanganmu | 🪶 Zero dependencies |
| :---: | :---: | :---: |
| Kotak per giliran sadar lebar layar, keyboard buka-tutup tidak merusak tampilan. | Setiap aksi yang mengubah sesuatu minta izin; file project pihak ketiga wajib dipercaya per hash. | Hanya Node.js builtins dan `fetch` bawaan. Tidak ada yang perlu diunduh selain paketnya. |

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

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📦 Instalasi

Syaratnya satu: **Node.js ≥ 18** (`node --version`). Di Termux pasang
dulu dengan `pkg install -y nodejs`. Ada dua cara, pilih salah satu.

### Cara 1 — npm (disarankan)

```sh
npm install -g agentic-keya
keya
```

Update-nya:

```sh
npm update -g agentic-keya
```

### Cara 2 — git clone

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
./install.sh   # Termux: deteksi prefix lalu install global via npm
keya
```

Di Linux, ganti `./install.sh` dengan `npm install -g .` supaya
perintah `keya` masuk PATH, atau jalankan tanpa install global:
`node bin/keya.js`. Update-nya:

```sh
git pull && ./install.sh
```

Config dan sesi di `~/.keya/` tidak tersentuh update, cara mana pun
yang dipakai.

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🚀 Mulai cepat

Sudah terpasang, tinggal sambungkan provider pertama:

```sh
keya provider   # menu provider, pilih Tambah provider
cd ~/project-saya
keya
```

Wizard provider menanyakan nama, baseURL endpoint OpenAI-compatible,
API key (input tersembunyi), lalu model. Sesudah itu beri tugas dalam
bahasa sehari-hari, misalnya "audit script ini, jangan ubah apa-apa,
aku cuma mau review".

Mode izinnya tiga: `ask` minta izin tiap aksi yang mengubah sesuatu
(bawaan), `plan` hanya membaca dan merencanakan, `yolo` tanpa gate.
Sekali jalan tanpa REPL juga bisa:

```sh
keya run "tambah fungsi halo di app.js dan tes" --yolo
```

Hati-hati dengan `--yolo`: semua gate izin dilewati dan shell-nya
penuh. Pakai hanya di folder yang memang kamu relakan diubah.
Daftar perintah lengkap, konfigurasi, dan environment variable ada
di [docs/mulai-cepat.md](docs/mulai-cepat.md).

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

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

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## ✨ Fitur

- Agent penuh: baca/tulis/edit file, `bash`, git, search internet,
  gambar untuk model vision. Path file terkunci ke folder project.
- Tampilan kotak per giliran, tree eksekusi, mini-diff, render
  markdown, dan syntax highlighting 18 bahasa. Tema ada empat.
- Provider dan model bisa diganti di tengah sesi lewat menu panah
  dengan filter ketik. Pilihan tersimpan di config.
- Sesi bisa dimundurkan: checkpoint + `/rollback`, `/rewind`,
  `/branch`, `/undo`. Ada juga `/goal` dan `/review`.
- Bisa diperluas tanpa mengubah kode: skills, custom commands,
  rules, subagent, hooks, dan server MCP.
- Jujur soal biaya dan konteks: `/cost` per model+provider,
  `/context` per kategori, `/doctor` untuk cek kesehatan.
- Input multi-baris dan tempelan apa adanya. <kbd>Alt</kbd>+<kbd>Enter</kbd>
  baris baru, Enter mengirim, <kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan
  giliran yang sedang jalan.

Detail tiap fitur, termasuk batasnya, ada di [docs/fitur.md](docs/fitur.md).
Alur satu giliran dan diagram arsitekturnya ada di
[docs/arsitektur.md](docs/arsitektur.md#diagram).

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🔒 Keamanan

Setiap aksi yang mengubah sesuatu melewati gate izin sesuai mode.
File project pihak ketiga — skills, commands, rules, subagent, hooks,
instruksi, konfigurasi MCP — tidak aktif sebelum kamu percaya per
hash lewat `/trust`; isinya berubah, kepercayaan diminta ulang.
Model izin lengkap dan batasnya ada di
[docs/keamanan.md](docs/keamanan.md).

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📌 Status

Versi 0.29.7, suite test 441 hijau. Keya dipakai harian di Termux dan
Linux. Yang belum terbukti di HP tidak diklaim selesai, dan batas tiap
fitur ditulis apa adanya di dokumennya. Keputusan yang disengaja,
misalnya tidak ada preset provider dan tidak ada klik mouse untuk
diff, dicatat di [docs/roadmap.md](docs/roadmap.md).

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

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

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📄 Lisensi

[MIT](LICENSE)

<p align="right"><a href="#agentic-keya">↑ Kembali ke atas</a></p>

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

<div align="center">

<sub>Agentic Keya — dibuat untuk terminal kecil, dipakai harian di HP. ·
[MIT](LICENSE)</sub>

</div>
