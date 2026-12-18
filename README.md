<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner-light.svg?v=1">
  <img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1" width="100%" alt="Agentic Keya — coding agent terminal yang betah di HP, zero dependencies, izin di tanganmu">
</picture>

# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![Versi](https://img.shields.io/badge/versi-0.29.5-blue?style=flat-square)](package.json)
[![Lisensi: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)

**[Tampilan](#-tampilan)** · **[Isinya](#-isinya)** · **[Mulai cepat](#-mulai-cepat)** ·
**[Catatan](#-catatan)** · **[Dokumentasi](#-dokumentasi)** · **[Lisensi](#-lisensi)**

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

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🖥️ Tampilan

Satu giliran = satu kotak. Pesanmu, jawaban, eksekusi tool, dan prompt izin
semuanya tinggal di dalam kotak yang sama — tidak ada baris yang bocor ke
tepi layar (contoh di bawah dihasilkan renderer aslinya pada
lebar 68 kolom, warna ANSI dihilangkan):

```text
                          █▄▀ █▀▀ ▀▄▀ ▄▀█
                          █▀▄ ██▄  █  █▀█
                          ▀ ▀ ▀▀▀  ▀  ▀ ▀
                          ━━━━━━━━━━━━━━━
                        Agentic Keya v0.29.5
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

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## ✨ Isinya

- Agent penuh: baca/tulis/edit file, `bash`, git, search internet,
  gambar untuk model vision. Path file terkunci ke folder project.
- Tampilan kotak per giliran, tree eksekusi, mini-diff, render
  markdown, dan syntax highlighting 18 bahasa. Tema ada empat.
- Provider dan model bisa diganti di tengah sesi lewat menu panah
  dengan filter ketik. Pilihan tersimpan di config.
- Sesi bisa dimundurkan: checkpoint + `/rollback`, `/rewind`,
  `/branch`, `/undo`. Ada juga `/goal` dan `/review`.
- Bisa diperluas tanpa mengubah kode: skills, custom commands,
  rules, subagent, hooks, dan server MCP. File project pihak ketiga
  wajib dipercaya per hash sebelum aktif.
- Jujur soal biaya dan konteks: `/cost` per model+provider,
  `/context` per kategori, `/doctor` untuk cek kesehatan.
- Input multi-baris dan tempelan apa adanya. <kbd>Alt</kbd>+<kbd>Enter</kbd>
  baris baru, Enter mengirim, <kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan
  giliran yang sedang jalan.

Detail tiap fitur, termasuk batasnya, ada di [docs/fitur.md](docs/fitur.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🚀 Mulai cepat

Butuh Node.js ≥ 18. Di Termux pasang dulu dengan
`pkg install -y nodejs`, lalu:

```sh
npm install -g agentic-keya
keya provider   # menu provider, pilih Tambah provider
cd ~/project-saya
keya
```

Wizard provider menanyakan nama, baseURL, API key (input tersembunyi),
lalu model. Sesudah itu beri tugas dalam bahasa sehari-hari, misalnya
"audit script ini, jangan ubah apa-apa, aku cuma mau review".

Sekali jalan tanpa REPL juga bisa:

```sh
keya run "tambah fungsi halo di app.js dan tes" --yolo
```

Hati-hati dengan `--yolo`: semua gate izin dilewati dan shell-nya
penuh. Pakai hanya di folder yang memang kamu relakan diubah.
Instalasi dari source, daftar perintah lengkap, konfigurasi, dan
environment variable ada di [docs/mulai-cepat.md](docs/mulai-cepat.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📌 Catatan

Versi 0.29.5, suite test 441 hijau. Keya dipakai harian di Termux dan
Linux. Yang belum terbukti di HP tidak diklaim selesai, dan batas tiap
fitur ditulis apa adanya di dokumennya. Keputusan yang disengaja,
misalnya tidak ada preset provider dan tidak ada klik mouse untuk
diff, dicatat di [docs/roadmap.md](docs/roadmap.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📚 Dokumentasi

- [Fitur](docs/fitur.md) — kemampuan lengkap per kelompok
- [Mulai cepat](docs/mulai-cepat.md) — instalasi, perintah, konfigurasi, env
- [Arsitektur](docs/arsitektur.md) — struktur kode dan state lokal
- [Keamanan](docs/keamanan.md) — model izin dan batasnya
- [Pengembangan](docs/pengembangan.md) — test dan konvensi
- [FAQ](docs/faq.md)
- [Roadmap & status](docs/roadmap.md)
- [Changelog](CHANGELOG.md)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📄 Lisensi

[MIT](LICENSE)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

<div align="center">

<sub>Agentic Keya — dibuat untuk terminal kecil, dipakai harian di HP. ·
[MIT](LICENSE)</sub>

</div>
