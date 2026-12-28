# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![License: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](https://github.com/keika-sy/agentic-keya/blob/main/LICENSE)
[![CI](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml/badge.svg)](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml)

Coding agent for terminal that at home used from HP. In Termux
its screen narrow and its keyboard open-close, so its display box
per turn that aware wide screen, not dashboard wide that
dipaksakan small.

Zero dependencies: only Node.js builtins.
Its provider free, endpoint OpenAI-compatible what even, without preset
default. Endpoint, API key, and model you that decide.

## Install

The requirement Node.js ≥ 13. In Termux: `pkg install -y nodejs` first.

```sh
npm install -g agentic-keya
keya
```

Update: `npm update -g agentic-keya`. Update not delete or
overwrites config and session in `~/.keya/`; that writing to sana only
keya yourself when you changing provider/preferensi (migrasi format
config old creating backup `.bak`). Way git clone and dokumentasi complete exists
in [repo GitHub](https://github.com/keika-sy/agentic-keya#readme).

## Quick start

```sh
keya provider   # menu provider, select Add provider
cd ~/project-saya
keya
```

Wizard menanyakan name, baseURL endpoint, API key (input
tersembunyi), then model. After that beri task in language
sehari-days.

Permission modesnya three: `ask` ask permission each action that changing something
(default), `plan` not changing project (write/edit/bash/`todo`
denied; web + read file secret still ask permission), `yolo` without
gate. Hati-hati with `yolo` — all gate skipped and shell-nya
full.

Context that sent to model only instructions fungsional netral
without persona default, so prompt default provider/model you not
clashing with persona from keya. Execution tool shown live in tree
execution when running, not after turn done.

## Core features

- Read/write/edit file, `bash`, git, search internet, image for
  model vision. Path file locked to folder project.
- Box per turn, tree execution, mini-diff, render markdown,
  syntax highlighting 18 language.
- `/models` showing model all provider grouped; picking
  model provider other moves provider at once, stored in config.
- Checkpoint + `/rollback`, `/rewind`, `/undo`, `/goal`, and
  `/review` (including `--thermos`: two rubrik parallel + sintesis).
  Steps tool per turn tak limited by default (rem:
  budget token `/budget`, Ctrl+C; limit yourself via `maxSteps`
  in config if want).
- Mode swarm (`/swarm`): task large split koordinator to lane
  subagent parallel with kontrak handoff terverifikasi; task
  small dikerjakan directly. Saran compact in `/compact`.
- Input multi-lines and paste as-is (bracketed paste +
  paste per-lines): Enter in the middle paste not sending
  setengah msgs, and paste not picking/answering yourself in
  picker or prompt permission.
- `/help` concise per category (`/help <kategori>` detail seksi,
  `/help semua` list full) and picker session `/resume` berpaging
  (`n`/`p`), muat in screen HP 40-50 column.
- Can extended: skills, custom commands, rules, subagent, hooks,
  server MCP (stdio + streamable HTTP).
- `multi_edit` atomic, tool `todo` persistent per project antar
  session (`/todo`, in `~/.keya/todos` outside repo), MCP streamable
  HTTP ber-OAuth (`"oauth": true` + `/mcp login <name>`, PKCE,
  auto-refresh, `/mcp logout <name>` for revoke token),
  diagnostik sintaks after edit,
  headless `keya run --json` + prompt stdin, cari/ekspor session.
- Failover fallback provider (`/fallback`), queue prompt offline
  (`/queue` + `/queue lanjut`), budget tokens session (`/budget`).
- Combo models (`/combo`): list model named across provider,
  strategy fallback/rotation/vote (vote cost tokens berlipat,
  stated before runs); appears in `/models`, akuntansi per member.
- `/cost` per model+provider, `/context`, and `/doctor` health check
  config/provider/skills/agent/hook/MCP/Node/git/project folder
  (not changing file; contacting provider).

## Security

Each action that changing something over gate permission per mode.
File project third-party split two layers: item prompt (skills,
commands, rules, subagent, instructions) by default directly active;
item execution (hooks, server MCP project) always required permission once
per hash content before runs/in-start. Manage via `/trust`: disable
per item/all, or enable mode strict that requires permission per
hash also for item prompt. Detailnya
in [docs/keamanan.md](https://github.com/keika-sy/agentic-keya/blob/main/docs/keamanan.md).

## Docs

- [README GitHub](https://github.com/keika-sy/agentic-keya#readme) — display and demo
- [Features](https://github.com/keika-sy/agentic-keya/blob/main/docs/fitur.md)
- [Quick start](https://github.com/keika-sy/agentic-keya/blob/main/docs/mulai-cepat.md)
- [Security](https://github.com/keika-sy/agentic-keya/blob/main/docs/keamanan.md)
- [Changelog](https://github.com/keika-sy/agentic-keya/blob/main/CHANGELOG.md)

License [MIT](https://github.com/keika-sy/agentic-keya/blob/main/LICENSE).
