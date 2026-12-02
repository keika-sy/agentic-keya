# Agentic Keya

Coding agent untuk terminal — versi *clean* dari OpenCode. Jalan di Termux dan Linux/VM biasa.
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

File: `~/.keya/config.json` (dibuat manual; tanpa file ini pakai default di bawah)

```json
{
  "baseURL": "http://127.0.0.1:20128/v1",
  "apiKey": "ISI_KEY_KAMU",
  "model": "cpa/kilo-auto/free"
}
```

Default menunjuk ke 9Router lokal (`127.0.0.1:20128`). Provider apa pun yang
OpenAI-compatible bisa dipakai. Override tanpa edit file, lewat env:

```sh
export KEYA_BASE_URL=http://127.0.0.1:20128/v1
export KEYA_API_KEY=xxxx
export KEYA_MODEL=cpa/kilo-auto/free
```

Cek config aktif (apiKey tidak ditampilkan): `keya config`

## Pakai

```sh
keya                                   # REPL interaktif
keya run "tambah fungsi halo di app.js dan tes" --yolo
keya models                            # list model dari provider
keya --plan                            # REPL read-only
keya --model cpa/kilo-auto/free        # override model
```

### Mode izin

| Mode | Perilaku |
|---|---|
| `ask` (default REPL) | write/edit/bash minta `y` / `n` / `a` (auto sesi ini) dulu |
| `--yolo` / `KEYA_YOLO=1` | Semua tool langsung jalan |
| `--plan` | Read-only: write/edit/bash ditolak |
| `run` non-interaktif | write/edit/bash **ditolak** kecuali `--yolo` (aman untuk scripting) |

Semua path file dibatasi ke direktori kerja saat ini (cwd) — path keluar project ditolak.

### Slash commands (REPL)

`/help` `/model [nama]` `/models` `/clear` `/plan` `/build` `/yolo` `/diff` `/save` `/resume` `/exit`

Sesi otomatis tersimpan ke `~/.keya/sessions/<timestamp>.json`; `/resume` memuat sesi terakhir.
`Ctrl+C` membatalkan request yang sedang berjalan, bukan keluar.

Kalau ada `AGENTS.md` / `KEYA.md` di folder project, isinya ikut dimasukkan ke system prompt.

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
bin/keya.js     CLI + REPL + slash commands
lib/config.js   Config file + env override
lib/agent.js    Streaming SSE + loop tool-calling + permission gate
lib/tools.js    Definisi + eksekusi tools
install.sh      Installer Termux
```
