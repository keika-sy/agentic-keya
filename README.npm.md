# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![License: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](https://github.com/keika-sy/agentic-keya/blob/main/LICENSE)
[![CI](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml/badge.svg)](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml)

Coding agent untuk terminal yang betah dipakai dari HP. Di Termux
layarnya sempit dan keyboard-nya buka-tutup, jadi tampilannya kotak
per giliran yang sadar lebar layar, bukan dashboard lebar yang
dipaksakan kecil.

Zero dependencies: hanya Node.js builtins.
Providernya bebas, endpoint OpenAI-compatible apa pun, tanpa preset
bawaan. Endpoint, API key, dan model kamu yang menentukan.

## Install

Syaratnya Node.js ≥ 13. Di Termux: `pkg install -y nodejs` dulu.

```sh
npm install -g agentic-keya
keya
```

Update: `npm update -g agentic-keya`. Update tidak mengdelete atau
menimpa config dan session di `~/.keya/`; yang writing ke sana hanya
keya sendiri saat kamu mengubah provider/preferensi (migrasi format
config lama membuat backup `.bak`). Cara git clone dan dokumentasi lengkap ada
di [repo GitHub](https://github.com/keika-sy/agentic-keya#readme).

## Quick start

```sh
keya provider   # menu provider, select Add provider
cd ~/project-saya
keya
```

Wizard menanyakan nama, baseURL endpoint, API key (input
tersembunyi), lalu model. Sesudah itu beri tugas dalam bahasa
sehari-hari.

Permission modesnya tiga: `ask` minta izin tiap aksi yang mengubah sesuatu
(bawaan), `plan` tidak mengubah project (tulis/edit/bash/`todo`
denied; web + baca file rahasia tetap minta izin), `yolo` tanpa
gate. Hati-hati dengan `yolo` — semua gate dilewati dan shell-nya
penuh.

Konteks yang dikirim ke model hanya instruksi fungsional netral
tanpa persona bawaan, jadi prompt bawaan provider/model kamu tidak
bentrok dengan persona dari keya. Eksekusi tool tampil live di tree
eksekusi saat berjalan, bukan sesudah giliran done.

## Core features

- Baca/tulis/edit file, `bash`, git, search internet, gambar untuk
  model vision. Path file terkunci ke folder project.
- Kotak per giliran, tree eksekusi, mini-diff, render markdown,
  syntax highlighting 18 bahasa.
- `/models` menampilkan model semua provider berkelompok; memilih
  model provider lain memindah provider sekalian, tersimpan di config.
- Checkpoint + `/rollback`, `/rewind`, `/undo`, `/goal`, dan
  `/review` (termasuk `--thermos`: dua rubrik paralel + sintesis).
  Langkah tool per giliran tak terbatas secara bawaan (rem:
  budget token `/budget`, Ctrl+C; batas sendiri lewat `maxSteps`
  di config bila mau).
- Mode swarm (`/swarm`): tugas besar dibagi koordinator ke lane
  subagent paralel dengan kontrak handoff terverifikasi; tugas
  kecil dikerjakan langsung. Saran compact di `/compact`.
- Input multi-lines dan tempelan apa adanya (bracketed paste +
  tempelan per-lines): Enter di tengah tempelan tidak mengirim
  setengah msgs, dan tempelan tidak memilih/answering sendiri di
  picker atau prompt izin.
- `/help` ringkas per kategori (`/help <kategori>` detail seksi,
  `/help semua` daftar penuh) dan picker session `/resume` berpaging
  (`n`/`p`), muat di layar HP 40-50 kolom.
- Bisa diperluas: skills, custom commands, rules, subagent, hooks,
  server MCP (stdio + streamable HTTP).
- `multi_edit` atomik, tool `todo` persisten per project antar
  session (`/todo`, di `~/.keya/todos` di luar repo), MCP streamable
  HTTP ber-OAuth (`"oauth": true` + `/mcp login <nama>`, PKCE,
  refresh otomatis, `/mcp logout <nama>` untuk cabut token),
  diagnostik sintaks sesudah edit,
  headless `keya run --json` + prompt stdin, cari/ekspor session.
- Failover fallback provider (`/fallback`), antre prompt offline
  (`/queue` + `/queue lanjut`), budget tokens session (`/budget`).
- Combo models (`/combo`): daftar model bernama lintas provider,
  strategi fallback/rotasi/vote (vote biaya tokens berlipat,
  disebut sebelum jalan); muncul di `/models`, akuntansi per anggota.
- `/cost` per model+provider, `/context`, dan `/doctor` cek keokan
  config/provider/skills/agent/hook/MCP/Node/git/folder project
  (tidak mengubah file; contacting provider).

## Security

Setiap aksi yang mengubah sesuatu melewati gate izin sesuai mode.
File project pihak ketiga dibagi dua lapis: item prompt (skills,
commands, rules, subagent, instruksi) secara bawaan langsung active;
item eksekusi (hooks, server MCP project) selalu wajib izin sekali
per hash isi sebelum jalan/di-start. Kelola lewat `/trust`: matikan
per item/semua, atau nyalakan mode ketat yang mewajibkan izin per
hash juga untuk item prompt. Detailnya
di [docs/keamanan.md](https://github.com/keika-sy/agentic-keya/blob/main/docs/keamanan.md).

## Docs

- [README GitHub](https://github.com/keika-sy/agentic-keya#readme) — tampilan dan demo
- [Features](https://github.com/keika-sy/agentic-keya/blob/main/docs/fitur.md)
- [Quick start](https://github.com/keika-sy/agentic-keya/blob/main/docs/mulai-cepat.md)
- [Security](https://github.com/keika-sy/agentic-keya/blob/main/docs/keamanan.md)
- [Changelog](https://github.com/keika-sy/agentic-keya/blob/main/CHANGELOG.md)

License [MIT](https://github.com/keika-sy/agentic-keya/blob/main/LICENSE).
