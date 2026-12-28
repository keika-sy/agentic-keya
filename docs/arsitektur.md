# Architecture

Code layout and state local Agentic Keya. Back to [README](../README.md).

## Diagram

```mermaid
flowchart LR
    U["Pengguna<br/>(terminal / Termux)"] --> R["REPL / dashboard<br/>lib/cli-repl.js · cli-dashboard.js"]
    R --> A["Agent loop<br/>lib/agent.js"]
    A <--> P["Provider<br/>endpoint OpenAI-compatible"]
    A --> G{"Gate izin tool<br/>ask / plan / yolo"}
    G --> T["Tools<br/>file · bash · git · web"]
    T --> FS["Folder project<br/>(terkunci guardPath)"]
    S["Item prompt project<br/>skills · commands · rules · subagent"] -.->|"bawaan langsung active<br/>(mode ketat: izin per hash)"| A
    A --> SA["Hooks"]
    A --> M["Server MCP<br/>(stdio / streamable HTTP)"]
    TR{"Izin trust eksekusi<br/>per hash isi<br/>lib/trust.js"} -->|"wajib sebelum jalan/di-start"| SA
    TR -->|"wajib sebelum jalan/di-start"| M
    A --> SES["Sesi + cost<br/>~/.keya/"]
```

One turn mengalir kiri to kanan: prompt in via REPL,
agent loop bertukar stream with provider, and each action tool
that changing something over gate permission first. Gate that not
melindungi pemuatan ekstensi project: item prompt third-party
(skills, commands, rules, subagent, instructions) by default
directly active and in context without gate, while hook and
server MCP project is execution third-party that jalurnya
separate — required permission trust per hash content before runs/in-start,
in mode what even. Mode strict requires permission per hash also for
item prompt.

## Code layout

```text
bin/keya.js            Pintu masuk tipis (--version/--help tanpa require berat)
lib/cli-help.js        Teks bantuan + slash builtin
lib/cli-project.js     Konteks project: system prompt, trust, MCP session, delegasi
lib/cli-provider.js    Subcommand provider + skill
lib/cli-session.js     Sesi, riwayat input, completer, resume
lib/history-replay.js  Replay /resume: run tool-call diringkas satu kotak tree
lib/cli-model.js       Provider/model/tema session + picker model/provider/session
lib/cli-picker.js      Picker tema/skills/agents/commands/trust/mcp/fallback/rewind/todo/jobs/queue/combo
lib/combo.js           Combo models: normalisasi config, status anggota, rantai kandidat, vote mayoritas
lib/cli-slash.js       Slash command + /trust + /goal + /review
lib/cli-run.js         Mode sekali jalan (keya run, --json, prompt stdin)
lib/cli-repl.js        REPL linear simpel
lib/cli-dashboard.js   Wiring dashboard TUI opt-in
lib/agent.js           Orkestrasi giliran: loop tool-calling, delegasi, compact
lib/agent-transport.js Streaming SSE/provider, think-strip, daftar model
lib/agent-permission.js Gate izin per kategori (ask/plan/yolo)
lib/agent-render.js    Renderer giliran + tree eksekusi + mini-diff
lib/agent-subagent.js  Spawn subagent (runTurn disuntikkan, anti sirkular)
lib/agent-swarm.js     Eksekusi lane swarm paralel (semaphore, prompt izin terserialisasi)
lib/agent-compact.js   Compact/auto-compact riwayat + persen konteks
lib/swarm.js           Mode swarm otomatis: config/env, heuristik tugas besar, instruksi koordinator
lib/width.js           Lebar visual terminal (CJK/emoji/ZWJ/VS)
lib/glob.js            Satu semantik glob + .gitignore dasar
lib/brief.js           Overview argumen tool (tree + dashboard)
lib/live-trace.js      Live Trace: label kata kerja, deteksi cd, tail output bash
lib/themes.js          Satu sumber daftar tema + palet + gradasi
lib/provider-status.js Status keokan provider (titik header) + probe hemat
lib/compat.js          Shim Node 13 (fetch/AbortController/UUID/rmSync bila bawaan tidak ada)
lib/tools.js           Definisi + eksekusi tool, ringkasan gate berisi diff
lib/copy.js            Microcopy terpusat: istilah, gloss, izin/auto, error provider, angka Indonesia
lib/ui.js              Tema, gradasi, kotak, status bar/line, spinner, animasi
lib/markdown.js        Render markdown streaming (mode simpel + dashboard)
lib/highlight.js       Syntax highlighting tokenizer per bahasa (blok kode + diff)
lib/tui.js             Dashboard full-screen opsional
lib/prompt.js          Prompt interactive zero-deps (panah, filter, input tersembunyi)
lib/ask.js             Choice questions ask_user (validasi, radio/centang, hasil)
lib/multiline.js       Input multi-lines (bracketed paste, Alt+Enter/Ctrl+J)
lib/provider-menu.js   Menu interactive provider
lib/provider-wizard.js Wizard tambah provider
lib/skills.js          Discovery, indeks, muat & pasang skill (SKILL.md)
lib/commands.js        Custom commands .keya/commands (template + placeholder)
lib/rules.js           Rules selalu-active + path-scoped (glob, suntik sekali/session)
lib/agents.js          Definisi subagent .keya/agents (frontmatter + allowlist)
lib/hooks.js           Hooks .keya/hooks.json (event, matcher, blokir PreToolUse)
lib/sessions.js        Format session v3 (snapshot offset/delta) per giliran (/rewind) + cari/ekspor session
lib/goal.js            Loop /goal (GOAL_DONE + check + batas iterasi/tokens)
lib/review.js          /review read-only git diff (target cross-model, potong diff, rubrik --thermos)
lib/lane-handoff.js    Kontrak handoff lane swarm: kategori Verification, failure taxonomy, measurements terverifikasi
lib/memory-lite.js     Saran compact advisor saja (adaptasi ECC, MIT)
lib/mcp.js             MCP client stdio + streamable HTTP (.keya/mcp.json, trust, gate, timeout)
lib/mcp-oauth.js       OAuth 2.1 MCP HTTP: discovery PRM/AS, registrasi client, PKCE, refresh, revokasi, token ~/.keya/mcp-oauth.json
lib/todo.js            Todo persisten per project (~/.keya/todos, atomik + lock antar-proses) untuk tool todo + /todo
lib/update-check.js    Pemberitahuan versi baru (cek npm sekali sehari, cache, bisa dimatikan)
lib/resilience.js      Ketahanan jaringan: failover provider, antre offline persisten, probe koneksi, lanjut giliran terputus, budget tokens session
lib/worktree.js        Git worktree .keya/worktrees + branch keya/<name>
lib/trust.js           Trust project dua lapis (prompt bawaan active, eksekusi izin per hash) + instruksi AGENTS.md/KEYA.md
lib/checkpoint.js      Snapshot checkpoint ~/.keya/checkpoints + rollback + retensi
lib/cost.js            Rincian tokens session per model+provider (/cost, sidecar .cost)
lib/doctor.js          Cek keokan (/doctor, keya doctor; tidak mengubah file, contacting provider)
lib/jobs.js            Tugas background /bg (grup proses, /jobs, batas 60 menit)
lib/redact.js          Redaksi userinfo kredensial di URL (doctor/error)
lib/env.js             Env proses anak tersaring pola rahasia (bash/job/hook/goal/git)
lib/web.js             web_search/web_fetch (anti-SSRF, redirect tervalidasi)
lib/context.js         Estimasi konteks per kategori (/context)
lib/request-history.js Pruning riwayat kirim + peringatan token tempelan/@file besar
lib/frontmatter.js     Parser frontmatter sederhana (commands + rules + agents)
lib/md-files.js        Pemindai folder *.md (nama, symlink, batas ukuran)
lib/config.js          Config multi-provider + migrasi + env override
lib/diff.js            Diff lines (gate izin + statistik + mini-diff tree)
lib/undo.js            Stack undo/revert per folder project
lib/atfile.js          Ekspansi lampiran @file
lib/clipboard.js       Clipboard (termux / pbcopy / xclip / xsel)
lib/notify.js          Notifikasi Termux (fire-and-forget)
install.sh             Installer Termux + Linux (cek Node >= 13)
scripts/pack-readme.js Tukar README GitHub <-> README npm saat npm pack
scripts/test-node13.js Runner suite penuh di Node 13 (shim node:test)
scripts/lint.js        Lint ringan zero-deps (npm run lint)
test/                  Suite node:test (builtin, tetap zero deps)
```

Alur one turn: prompt you (+ lampiran `@file` + instructions project)
sent to provider as stream; text answer dirender markdown sambil
mengalir; each tool call over gate permission, dieksekusi, its result
dikembalikan to model; loop berlanjut until model done or limit
steps reached — then box closed box done melengkung
(judul `done · durasi · steps` in border over, content
`model · provider · session · total tokens`, semuanya terpusat)
and session stored.
