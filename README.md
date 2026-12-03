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

File: `~/.keya/config.json` — format v2 (multi-provider):

```json
{
  "activeProvider": "9router",
  "providers": {
    "9router": {
      "baseURL": "https://9router.keikanasygor.biz.id/v1",
      "apiKey": "ISI_KEY_KAMU",
      "model": "oc/deepseek-v4.1-flash-free"
    }
  }
}
```

Config lama format flat (`{baseURL, apiKey, model}`) **dimigrasi otomatis** saat
pertama dibaca: jadi provider bernama `default` (atau `9router` bila baseURL-nya
mengandung "9router"), file lama dibackup ke `config.json.bak`.

Override tanpa edit file, lewat env (prioritas tertinggi):

```sh
export KEYA_PROVIDER=9router
export KEYA_BASE_URL=http://127.0.0.1:20128/v1
export KEYA_API_KEY=xxxx
export KEYA_MODEL=cpa/kilo-auto/free
```

Cek semua provider (apiKey ter-mask): `keya config`

## Custom Provider

Provider apa pun yang OpenAI-compatible bisa ditambah, tanpa edit JSON manual:

```sh
keya provider                 # list provider, yang aktif ditandai *
keya provider add             # wizard interaktif (ada preset baseURL)
keya provider use nulla       # jadikan aktif
keya provider remove nulla    # hapus (yang aktif butuh --force)
```

Non-interaktif (buat scripting):

```sh
keya provider add --name nulla --base-url https://nulla.us.ci/v1 \
  --api-key ISI_KEY --model event/deepseek-v4.1-flash-uncensored
keya provider add --name lokal --base-url http://127.0.0.1:20128/v1 \
  --api-key ISI_KEY --model cpa/kilo-auto/free
```

Wizard `provider add` menawarkan preset baseURL: 9Router publik, 9Router lokal,
Nulla, OpenRouter, Ollama, atau Manual — preset cuma prefill, tetap bisa diedit.

Di REPL: `/provider` untuk list, `/provider <nama>` untuk ganti provider aktif
(model ikut provider itu), `/model <nama>` tetap bisa override model sesi itu.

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

`/help` `/provider [nama]` `/model [nama]` `/models` `/clear` `/plan` `/build` `/yolo` `/diff` `/save` `/resume` `/exit`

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
bin/keya.js     CLI + REPL + slash commands + sub-command provider
lib/config.js   Config v2 multi-provider + migrasi otomatis + env override
lib/agent.js    Streaming SSE + loop tool-calling + permission gate
lib/tools.js    Definisi + eksekusi tools
lib/ui.js       Tampilan terminal (banner, spinner, markdown ringan, warna ANSI)
install.sh      Installer Termux
```
