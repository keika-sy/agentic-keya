# Arsitektur

Struktur kode dan state lokal Agentic Keya. Kembali ke [README](../README.md).

## Diagram

```mermaid
flowchart LR
    U["Pengguna<br/>(terminal / Termux)"] --> R["REPL / dashboard<br/>bin/keya.js"]
    R --> A["Agent loop<br/>lib/agent.js"]
    A <--> P["Provider<br/>endpoint OpenAI-compatible"]
    A --> G{"Gate izin<br/>ask / plan / yolo"}
    G --> T["Tools<br/>file · bash · git · web"]
    G --> S["Skills · commands · rules"]
    G --> SA["Subagent · hooks"]
    G --> M["Server MCP<br/>(stdio)"]
    T --> FS["Folder project<br/>(terkunci guardPath)"]
    S -.-> TR["Trust project dua lapis<br/>lib/trust.js"]
    SA -.-> TR
    M -.-> TR
    A --> SES["Sesi + cost<br/>~/.keya/"]
```

Satu giliran mengalir kiri ke kanan: prompt masuk lewat REPL,
agent loop bertukar stream dengan provider, dan setiap aksi yang
mengubah sesuatu melewati gate izin dulu. Item prompt project pihak ketiga (skills, commands, rules,
subagent) bawaan langsung aktif; hook dan konfigurasi MCP (eksekusi)
wajib izin per hash; mode ketat mewajibkan izin per hash untuk semua.

## Arsitektur

```text
bin/keya.js            CLI + REPL + slash command + picker + subcommand provider
lib/compat.js          Shim Node 13 (fetch/AbortController/UUID/rmSync bila bawaan tidak ada)
lib/agent.js           Streaming SSE, loop tool-calling, gate izin, subagent, renderer linear
lib/tools.js           Definisi + eksekusi tool, ringkasan gate berisi diff
lib/copy.js            Microcopy terpusat: istilah, gloss, izin/auto, error provider, angka Indonesia
lib/ui.js              Tema, gradasi, kotak, status bar/line, spinner, animasi
lib/markdown.js        Render markdown streaming (mode simpel + dashboard)
lib/highlight.js       Syntax highlighting tokenizer per bahasa (blok kode + diff)
lib/tui.js             Dashboard full-screen opsional
lib/prompt.js          Prompt interaktif zero-deps (panah, filter, input tersembunyi)
lib/ask.js             Pertanyaan pilihan ask_user (validasi, radio/centang, hasil)
lib/multiline.js       Input multi-baris (bracketed paste, Alt+Enter/Ctrl+J)
lib/provider-menu.js   Menu interaktif provider
lib/provider-wizard.js Wizard tambah provider
lib/skills.js          Discovery, indeks, muat & pasang skill (SKILL.md)
lib/commands.js        Custom commands .keya/commands (template + placeholder)
lib/rules.js           Rules selalu-aktif + path-scoped (glob, suntik sekali/sesi)
lib/agents.js          Definisi subagent .keya/agents (frontmatter + allowlist)
lib/hooks.js           Hooks .keya/hooks.json (event, matcher, blokir PreToolUse)
lib/sessions.js        Format sesi v2 + snapshot per giliran (/rewind, /branch)
lib/goal.js            Loop /goal (GOAL_DONE + check + batas iterasi/tokens)
lib/review.js          /review read-only git diff (target cross-model, potong diff)
lib/mcp.js             MCP client stdio (.keya/mcp.json, trust, gate, timeout)
lib/worktree.js        Git worktree .keya/worktrees + branch keya/<nama>
lib/trust.js           Trust project dua lapis (prompt bawaan aktif, eksekusi izin per hash) + instruksi AGENTS.md/KEYA.md
lib/checkpoint.js      Snapshot checkpoint ~/.keya/checkpoints + rollback + retensi
lib/cost.js            Rincian tokens sesi per model+provider (/cost, sidecar .cost)
lib/doctor.js          Cek kesehatan read-only (/doctor, keya doctor)
lib/jobs.js            Tugas background /bg (grup proses, /jobs, batas 60 menit)
lib/redact.js          Redaksi userinfo kredensial di URL (doctor/error)
lib/env.js             Env proses anak tersaring pola rahasia (bash/job/hook/goal/git)
lib/web.js             web_search/web_fetch (anti-SSRF, redirect tervalidasi)
lib/context.js         Estimasi konteks per kategori (/context)
lib/frontmatter.js     Parser frontmatter sederhana (commands + rules + agents)
lib/md-files.js        Pemindai folder *.md (nama, symlink, batas ukuran)
lib/config.js          Config multi-provider + migrasi + env override
lib/diff.js            Diff baris (gate izin + statistik + mini-diff tree)
lib/undo.js            Stack undo/revert per folder project
lib/atfile.js          Ekspansi lampiran @file
lib/clipboard.js       Clipboard (termux / pbcopy / xclip / xsel)
lib/notify.js          Notifikasi Termux (fire-and-forget)
install.sh             Installer Termux
test/                  Suite node:test (builtin, tetap zero deps)
```

Alur satu giliran: prompt kamu (+ lampiran `@file` + instruksi project)
dikirim ke provider sebagai stream; teks jawaban dirender markdown sambil
mengalir; setiap tool call melewati gate izin, dieksekusi, hasilnya
dikembalikan ke model; loop berlanjut sampai model selesai atau batas
langkah tercapai — lalu kotak ditutup kotak selesai melengkung
(judul `selesai · durasi · langkah` di border atas, isi
`model · provider · sesi · total tokens`, semuanya terpusat)
dan sesi disimpan.
