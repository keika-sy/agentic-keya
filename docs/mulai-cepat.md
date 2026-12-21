# Mulai cepat

Instalasi lengkap, perintah CLI dan slash, konfigurasi, dan environment variable. Jalur terpendek ada di [README](../README.md#-mulai-cepat).

## Instalasi

Ada dua cara, pilih salah satu. Keduanya memasang perintah `keya`
yang sama, dan config serta sesi di `~/.keya/` tidak tersentuh update.

### Prasyarat

- Node.js **≥ 13** (`node --version`). Di Termux:
  `pkg install -y nodejs`.
- Provider OpenAI-compatible + API key-nya (atau endpoint lokal tanpa key)

### Cara 1 — npm (disarankan)

```sh
npm install -g agentic-keya
keya
```

Update:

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
`node bin/keya.js`. Update:

```sh
git pull && ./install.sh
```

## Mulai cepat

```sh
keya provider        # menu provider → Tambah provider
```

Wizard akan menanyakan empat hal:

1. **Nama provider** — bebas, mis. `utama`.
2. **baseURL** — alamat endpoint OpenAI-compatible, mis.
   `https://api.example.com/v1` atau `http://127.0.0.1:11434/v1` untuk
   layanan lokal.
3. **API key** — input tersembunyi, tidak pernah tampil di layar.
4. **Model** — ambil daftar dari provider lalu saring dengan ketikan,
   atau ketik nama model manual.

Lalu jalankan dari folder project-mu dan beri tugas:

```sh
cd ~/project-saya
keya
```

```text
You ❯ audit script ini, jangan ubah apa-apa, aku cuma mau review
```

Sekali jalan tanpa REPL (cocok untuk scripting):

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```



## Perintah

### CLI

| Perintah | Fungsi |
|---|---|
| `keya` | REPL interaktif (tampilan simpel) |
| `keya run "<prompt>"` | Sekali jalan, non-interaktif (write/bash butuh `--yolo`); flag global (`--yolo`, `--plan`, `--model`, …) hanya dibaca sebelum perintah — sesudah `run` semuanya bagian prompt, utuh |
| `keya provider` | Menu interaktif provider (non-TTY: daftar + bantuan) |
| `keya provider list` | Daftar provider (nama, model, yang aktif) |
| `keya provider add` | Wizard tambah provider (`--name --base-url --api-key --model` untuk non-interaktif) |
| `keya provider use [nama]` | Jadikan provider aktif (tanpa nama: pilih pakai panah) |
| `keya provider rename <lama> <baru>` | Ganti nama provider |
| `keya provider remove [nama]` | Hapus provider (`--force` untuk yang aktif) |
| `keya skill` | Tanpa subcommand: daftar skill + bantuan subcommand |
| `keya skill list` | Daftar skill terpasang (global + project) |
| `keya skill show <nama>` | Tampilkan isi skill |
| `keya skill add <folder\|url-git> [--force]` | Pasang skill ke `~/.keya/skills` |
| `keya skill remove <nama> [--force]` | Hapus skill global |
| `keya models` | Daftar model dari provider aktif |
| `keya doctor` | Cek kesehatan config/provider/skills/lingkungan (read-only) |
| `keya config` | Tampilkan semua provider (API key ter-mask) |
| `keya --help` / `keya -h` | Bantuan (hanya sebagai argumen pertama) |
| `keya --version` / `keya -v` | Versi (hanya sebagai argumen pertama) |

| Opsi | Fungsi |
|:---:|---|
| `--plan` | Mode read-only (write/edit/bash ditolak; web minta izin) |
| `--yolo` | Lewati semua gate izin (shell penuh — baca peringatan di bawah) |
| `--dashboard` | Dashboard TUI full-screen |
| `--model <nama>` | Override model untuk sesi ini |
| `--simple` | Diterima, no-op (simpel memang default) |

### Slash command di REPL

| Perintah | Fungsi |
|---|---|
| `/help` | Bantuan |
| `/provider [nama]` | Pilih/ganti provider aktif (menu panah; pipa: picker bernomor) — tersimpan di config |
| `/model [nama]` | Pilih model semua provider berkelompok (filter nama model/provider); nama di provider lain memindah sekalian, ambigu ditolak, bentuk `<provider>/<model>` diterima bila tidak bentrok — tersimpan di config |
| `/models` | Alias `/model`: picker model lintas provider (pipa: daftar bernomor berkelompok; refresh per provider di dalam picker) |
| `/skills` | Menu skill terpasang (panah <kbd>↑</kbd><kbd>↓</kbd>, Enter = muat) |
| `/skill [nama]` | Muat skill manual untuk giliran berikut |
| `/theme [nama\|nomor]` | Tema: `default` / `matrix` / `mono` / `sunset` (tanpa argumen: pilih nomor/nama) — tersimpan di config |
| `/steps [n]` | Batas langkah tool per giliran (default 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) — tersimpan di config |
| `/markdown [on\|off]` | Render markdown penuh di jawaban — tersimpan di config |
| `/syntax [on\|off]` | Syntax highlighting blok kode + diff — tersimpan di config |
| `/treediff [on\|off]` | Mini-diff isi baris berubah di tree eksekusi — tersimpan di config |
| `/expand [file]` · `/full [file]` | Diff perubahan terakhir tampil penuh (hanya sesi ini) |
| `/doctor` | Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git |
| `/checkpoint [nama\|file…]` | Snapshot file untuk `/rollback` |
| `/checkpoints` | Daftar checkpoint tersimpan |
| `/checkpoint hapus <nomor\|id>` | Hapus checkpoint (argumen wajib) |
| `/rollback [id]` | Balikkan file ke checkpoint (default terakhir) |
| `/cost` | Rincian tokens sesi per model+provider (subagent berlabel `subagent:<nama>`) |
| `/context` | Estimasi konteks per kategori + persen window bila diketahui |
| `/commands` | Daftar custom command + status trust/bentrok |
| `/rules` | Daftar rules + status aktif |
| `/agents` | Daftar subagent + status trust |
| `/hooks` | Daftar hook + status trust |
| `/trust [matikan\|nyalakan\|ketat\|bawaan\|semua\|<jenis>/<nama>]` | Pengaturan trust project dua lapis: prompt bawaan aktif, hook/MCP wajib izin per hash; tanpa argumen daftar + status, matikan/nyalakan per item atau semua, `ketat` = semua item wajib izin per hash, `bawaan` = kembali ke dua lapis |
| `/<nama> [argumen]` | Custom command dari `.keya/commands/<nama>.md` |
| `/bg <perintah>` | Jalankan perintah bash di background |
| `/jobs` · `/job <id>` · `/job stop <id>` | Daftar / output / hentikan tugas background |
| `/undo` | Pulihkan perubahan file terakhir |
| `/diff` | Daftar file berubah sesi ini |
| `/revert <nomor\|path>` | Kembalikan file ke isi sebelum sesi ini |
| `/compact` | Ringkas riwayat sesi (hemat konteks) |
| `/copy` | Salin jawaban terakhir ke clipboard |
| `/notify [on\|off]` | Notifikasi Termux sesudah giliran |
| `/save` | Simpan sesi |
| `/resume` · `/sessions` | Pilih & muat sesi tersimpan |
| `/rewind [n] [--files]` | Mundur n giliran percakapan (default 1); `--files` sekalian rollback file ke checkpoint bersesuaian |
| `/branch [nama]` | Fork sesi jadi sesi baru (asal utuh), lanjut di branch |
| `/goal <kondisi> [--check "<perintah>"] [--max N]` | Loop sampai `GOAL_DONE` + check kode keluar 0 (bawaan maks 10 iterasi) |
| `/goal` · `/goal clear` | Status goal / batalkan goal |
| `/review [provider/model]` | Review read-only git diff staged+unstaged |
| `/mcp` | Daftar server MCP + tool + status trust |
| `/worktree [new <nama>\|list\|rm <nama> [--force] [--branch]]` | Git worktree Keya di `.keya/worktrees/<nama>` |
| `/clear` | Bersihkan sesi |
| `/plan` · `/build` · `/yolo` | Ganti mode izin |
| `/exit` · `/quit` | Keluar |

Preferensi `/theme`, `/steps`, `/markdown`, `/syntax`, `/treediff`
(plus `/notify`, `/provider`, `/model`) tersimpan di config; bila
tulis config gagal, hasilnya menyebut `⚠ tidak tersimpan` dan pilihan
berlaku sesi ini saja — tidak diklaim tersimpan.

<kbd>Ctrl</kbd>+<kbd>C</kbd> membatalkan request yang sedang berjalan (termasuk membunuh proses
`bash` yang sedang jalan), bukan langsung keluar.



## Konfigurasi

Semua state lokal ada di `~/.keya/`:

| Path | Isi |
|---|---|
| `~/.keya/config.json` | Provider, tema, dan preferensi (mode `0600`) |
| `~/.keya/sessions/` | Sesi tersimpan (satu file per sesi, plus sidecar `<file>.cost` rincian tokens) |
| `~/.keya/backups/` | Backup config dari menu provider |
| `~/.keya/undo/` | Stack undo write/edit per folder project |
| `~/.keya/checkpoints/` | Snapshot checkpoint (maks 20 / 50MB) |
| `~/.keya/history` | Riwayat input REPL (maks 500 baris) |
| `~/.keya/skills/` | Skill global (satu folder per skill, berisi `SKILL.md`) |
| `.keya/skills/` | Skill khusus project (menang atas global bila nama sama; bawaan aktif, kelola di `/trust`) |
| `~/.keya/commands/` | Custom command global (`<nama>.md` = `/<nama>`) |
| `.keya/commands/` | Custom command project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/rules/` | Rules global (selalu aktif / path-scoped) |
| `.keya/rules/` | Rules project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/agents/` | Definisi subagent global (`<nama>.md`) |
| `.keya/agents/` | Definisi subagent project (menang atas global; bawaan aktif, kelola di `/trust`) |
| `~/.keya/hooks.json` | Hooks global (SessionStart/PreToolUse/PostToolUse/Stop) |
| `.keya/hooks.json` | Hooks project (wajib izin per hash sebelum jalan, kelola di `/trust`) |
| `~/.keya/trust.json` | Catatan trust per item: hash yang diizinkan (mode ketat) dan item yang dimatikan (mode `0600`) |
| `~/.keya/mcp.json` | Server MCP global (`{servers:{nama:{command,args,env,timeout}}}`) |
| `.keya/mcp.json` | Server MCP project (wajib izin per hash sebelum di-start, kelola di `/trust`) |
| `.keya/worktrees/` | Git worktree Keya (`/worktree`, isolasi subagent) |
| `AGENTS.md` / `KEYA.md` | Instruksi project di root (bawaan dimuat, kelola di `/trust`) |
| `~/.keya/config.json.bak` | Backup config lama saat migrasi format |

Contoh `config.json`:

```json
{
  "activeProvider": "utama",
  "theme": "default",
  "providers": {
    "utama": {
      "baseURL": "https://api.example.com/v1",
      "apiKey": "ISI_KEY_KAMU",
      "model": "nama-model",
      "contextWindow": 128000,
      "contextWindows": { "model-lain": 64000 }
    }
  }
}
```

Kunci opsional: `theme`, `notify` (boolean), `maxSteps` (1–500),
`stripReasoning` (boolean), `markdown` (boolean), `syntaxHighlight`
(boolean), `treeDiff` (boolean), `treeDiffLines` (0–100, bawaan 10;
0 = mini-diff mati), `checkpointAuto` (boolean, bawaan nyala), `trustProject` (boolean, bawaan nyala = item prompt project langsung aktif, hook/MCP tetap wajib izin per hash; `false` = mode ketat semua item wajib `/trust` per hash). Per
provider boleh ada `contextWindow` (angka tokens) dan/atau
`contextWindows` (peta nama model → angka) untuk persen + peringatan
di `/context`; tidak diisi = window tidak diketahui. Config lama
tanpa field-field ini tetap valid apa adanya. Konteks yang mendekati
batas (≥85% window yang diketahui) atau ditolak provider karena
penuh diringkas otomatis sekali per giliran lalu giliran dilanjut
(ada catatan + backup sesi); matikan dengan `"autoCompact": false`. Config format lama
(flat) dimigrasi otomatis dengan backup `.bak`; config rusak menghentikan
proses dengan pesan jelas dan tidak pernah ditimpa diam-diam.

### Environment variable

| Variabel | Fungsi |
|:---:|---|
| `KEYA_PROVIDER` / `KEYA_BASE_URL` / `KEYA_API_KEY` / `KEYA_MODEL` | Override provider sesi ini |
| `KEYA_THEME` | Override tema |
| `KEYA_YOLO=1` / `KEYA_DASHBOARD=1` / `KEYA_SIMPLE=1` | Mode awal |
| `KEYA_NO_ANIM=1` | Matikan semua animasi (startup, spinner, menulis) |
| `KEYA_NO_BOX=1` | Tampilan lama berlabel `You ❯` / `keya ❯` |
| `KEYA_NO_BAR=1` | Matikan status bar/line |
| `KEYA_BAR=sticky\|line` | Paksa mode status (default: line di Termux, sticky di terminal lain) |
| `KEYA_DIFF=side\|stack` | Paksa diff izin berdampingan / bertumpuk |
| `KEYA_MARKDOWN=0\|1` | `0` = matikan render markdown (pipa selalu markdown mentah) |
| `KEYA_SYNTAX=0\|1` | `0` = matikan syntax highlighting (kode tampil polos) |
| `KEYA_TREE_DIFF=0\|1` | `0` = matikan mini-diff isi baris berubah di tree (hitungan saja) |
| `KEYA_MAX_STEPS` | Batas langkah tool per giliran (berhenti = laporan efek tool terakhir + 1 langkah penutup tanpa tool) |
| `KEYA_STRIP_REASONING=0\|1` | `0` = jangan saring blok `<think>` yang bocor ke jawaban |
| `KEYA_WEB_SEARCH=0\|1` | `0` = matikan tool `web_search`/`web_fetch` |
| `KEYA_NOTIFY=0\|1` | Paksa notifikasi Termux sesi ini |
| `KEYA_CHECKPOINT_AUTO=0\|1` | `0` = matikan checkpoint otomatis giliran edit besar |
| `KEYA_TRUST_PROJECT=0\|1` | Bawaan `1`: item prompt project langsung aktif (hook/MCP tetap izin per hash); `0` = mode ketat semua item wajib `/trust` per hash |
| `KEYA_CONTEXT_WINDOW` | Override context window untuk `/context` (angka tokens) |
| `KEYA_GOAL_TOKEN_BUDGET` | Budget tokens loop `/goal` (default 200000) |
| `KEYA_IDLE_TIMEOUT_MS` | Timeout diam provider (default 60000) |
| `KEYA_STREAM_TIMEOUT_MS` | Timeout absolut satu respons streaming provider (default 900000) |
| `KEYA_RETRY_MAX` | Retry otomatis kegagalan provider transien 408/425/429/5xx/jaringan (default 3, maks 5; `Retry-After` dihormati; 4xx permanen tidak di-retry) |
| `KEYA_RETRY_BASE_MS` | Jeda dasar backoff retry provider (default 500 ms) |
| `KEYA_ENV_ALLOW` | Nama env tambahan yang boleh diteruskan ke proses anak (bash/job/hook/goal), pisah koma — lihat catatan env rahasia di bawah |

Env boolean (`KEYA_YOLO`, `KEYA_DASHBOARD`, `KEYA_SIMPLE`,
`KEYA_NO_ANIM`, `KEYA_NO_BOX`, `KEYA_NO_BAR`, dan yang bertanda
`0|1` di atas) hanya menerima persis `1` (aktif) atau `0`
(mati/balik ke config) — nilai lain diabaikan.

Proses anak (tool `bash`, job background, hook, cek `/goal`, git)
tidak lagi menerima environment utuh: variabel berpola rahasia
(`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, `*AUTH*`,
`*SESSION*`, URL database, dsb) disaring, yang perlu kerja
(`PATH`, `HOME`, `PWD`, `SSH_AUTH_SOCK`, locale, proxy) tetap
lewat. Kalau script-mu memang butuh satu variabel tertentu,
izinkan eksplisit: `KEYA_ENV_ALLOW="NAMA1,NAMA2"`. Server MCP
tetap allowlist ketat + `env` eksplisit dari config-nya sendiri.


