<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner-light.svg?v=1">
  <img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/banner.svg?v=1" width="100%" alt="Agentic Keya — coding agent terminal that at home in HP, zero dependencies, permission in your hands">
</picture>

# Agentic Keya

[![npm](https://img.shields.io/npm/v/agentic-keya?style=flat-square)](https://www.npmjs.com/package/agentic-keya)
[![License: MIT](https://img.shields.io/badge/lisensi-MIT-green?style=flat-square)](LICENSE)
[![CI](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml/badge.svg)](https://github.com/keika-sy/agentic-keya/actions/workflows/main.yml)

**[Install](#-install)** · **[Quick start](#-quick-start)** ·
**[UI](#-ui)** · **[Features](#-features)** ·
**[Security](#-security)** · **[Docs](#-docs)**

</div>

Coding agent for terminal that I made because want agent that at home used from HP. In Termux its screen narrow, its keyboard open-close,
its terminal tends to resize. Agent that assumes monitor wide fast
feels painful in there.

So Keya I built with limit that clear: zero dependencies (only
Node.js builtins only), display box per turn that
aware wide screen, and permission in hand user: action that changing
something over gate permission, code third-party that really
run (hook/server MCP project) required permission separate per hash
content, while item prompt project by default directly active —
so not all thing asked, and its limits stated as-is. Its provider free, endpoint OpenAI-compatible what
even, without preset default. Endpoint, API key, and model you that
decide.

<div align="center">

| 📱 At home in Termux | 🔒 Permission in your hands | 🪶 Zero dependencies |
| :---: | :---: | :---: |
| Box per turn aware wide screen, keyboard open-close not breaks display. | Action that changing something ask permission; separate per-hash permission for execution only third-party (hook/MCP project); item prompt project active default; manage in `/trust`. | Only Node.js builtins. Nothing need downloaded besides its package. |

</div>

## 📑 Contents

- [📦 Install](#-install) — npm or git clone
- [🚀 Quick start](#-quick-start) — provider first + mode permission
- [🖥️ UI](#-ui) — demo session + box per turn
- [✨ Features](#-features)
- [🔒 Security](#-security) — gate permission + trust per hash
- [📌 Status](#-status)
- [📚 Docs](#-docs)
- [📄 License](#-license)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📦 Install

The requirement one: **Node.js ≥ 13** (`node --version`). In Termux install first with `pkg install -y nodejs`. Two way, select either one.

### Option 1 — npm

```sh
npm install -g agentic-keya
keya
```

Update-nya:

```sh
npm update -g agentic-keya
```

Honest note: npm package still lags at 0.30.0; features in this README are the much newer repo/git state — for the latest version use Option 2 (git clone) until the next npm publish.

### Option 2 — git clone

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
./install.sh   # Termux + Linux: cek Node >= 13 lalu install global via npm
keya
```

`install.sh` runs in Termux and Linux (in Termux it installs
`nodejs` via `pkg` if Node none yet). Without install global
also can: `node bin/keya.js`. Update-nya same in kedua platform:

```sh
git pull && ./install.sh
```

Update not delete or overwrites config and session in `~/.keya/`.
That can writing to sana is keya yourself when you changing
provider/preferensi, or migrasi format config old (with backup
`.bak`) — not process update-nya.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🚀 Quick start

Already installed, tinggal sambungkan provider first:

```sh
keya provider   # menu provider, select Add provider
cd ~/project-saya
keya
```

Wizard provider menanyakan name, baseURL endpoint OpenAI-compatible,
API key (input tersembunyi), then model. After that beri task in
language sehari-days, e.g. "audit script this, do not change what-what,
aku cuma want review".

Permission modesnya three: `ask` ask permission each action that changing something
(default), `plan` not changing project (write/edit/bash/`todo` denied; web + read file secret still ask permission), `yolo` without gate.
Once runs without REPL also can:

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```

Hati-hati with `--yolo`: all gate permission skipped and shell-nya
full. Usage only in folder that indeed you relakan changed.
List command complete, configuration, and environment variable exists
in [docs/mulai-cepat.md](docs/mulai-cepat.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🖥️ UI

One turn = one box. Pesanmu, answer, execution tool, and prompt permission
semuanya tinggal inside box that same — missing lines that bocor to
edge screen, closed box done that names total tokens session.
Demo below dihasilkan renderer aslinya, teksnya exactly:

<div align="center">

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/demo.svg?v=1" width="100%" alt="Demo session Agentic Keya: banner terpusat, box header, box You, tree execution with prompt permission, and box done melengkung terpusat">

</div>

Answer dirender as markdown real when mengalir — heading,
**bold**, list, tabel, and block code berpagar shown terformat, not
marker raw. When keya writing code, cabang eksekusinya hidup: pena
bergerak, label `writing <file>` disapu gradasi, and penghitung lines rising
menuju totalnya before closed cabang final `✓`.

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## ✨ Features

- Agent full: read/write/edit file, `bash`, git, search internet,
  image for model vision. Path file locked to folder project.
- UI box per turn, tree execution, mini-diff, render
  markdown, and syntax highlighting 18 language. Theme color `/theme`:
  default, mint, purple, oranye, merah young, matrix, mono, sunset.
- Point status provider in header (`● ok`/`● slow`/`● failed`/
  `○ unknown`) from request real + one probe save when
  startup/change provider — without polling. Banner large only start
  session; header next concise one lines (`/banner`, `/tampilan header`).
- Provider/model replaced in the middle session via menu arrow + filter type (stored in config);
  picker that same for `/theme` (pratinjau directly), `/skills`, `/agents`, `/commands`, `/trust`, `/mcp`, `/fallback`, `/rewind` + checkpoint, `/todo`, `/jobs`, `/queue`, `/combo`.
- Session can rewound: checkpoint + `/rollback`, `/rewind`, `/undo`.
  Exists also `/goal` and `/review` (including `--thermos`: two rubrik parallel
  + sintesis). Mode swarm (`/swarm`) membagi task large to lane subagent
  parallel with kontrak handoff terverifikasi: category bukti per lane,
  number lane dicek again, failure diklasifikasi. Saran compact in
  `/compact`. Steps tool per turn tak limited by default (rem:
  budget token `/budget`, Ctrl+C; limit yourself via `maxSteps` config).
- Can extended without changing code: skills, custom commands,
  rules, subagent, hooks, and server MCP (stdio + streamable HTTP).
- `multi_edit` atomic some file one permission, tool `todo`
  persistent per project antar session (`/todo`, stored in
  `~/.keya/todos` outside repo), and diagnostik sintaks JS/JSON
  after edit. Server MCP streamable HTTP ber-OAuth supported:
  `"oauth": true` + `/mcp login <name>` (discovery, PKCE,
  auto-refresh; token in `~/.keya/mcp-oauth.json` 0600,
  revoke with `/mcp logout <name>`). Headless:
  `keya run --json` + prompt stdin. Session can dicari from its content
  (`/sessions cari`), diekspor (`/sessions ekspor md|json`), and deleted
  (picker `/sessions`: Enter open, Ctrl+D delete).
- Tahan network putus: failover automatic to fallback provider
  (`/fallback`), prompt offline diantre persistent and sent when
  connection returns (`/queue`, `/queue lanjut` without repeat tool), budget
  token session mode save kuota (`/budget`, down if not yet set). Combo models (`/combo`): list model named across provider, strategy fallback/rotation/vote (vote = votes majority text short no tools, cost tokens berlipat stated before runs); appears in `/models`, header combo + model active, `/cost` per member.
- Honest about cost and context: `/cost` per model+provider,
  `/context` per category, `/doctor` health check
  config/provider/skills/agent/hook/MCP/Node/git/project folder
  (not changing file; contacting provider).
- Input multi-lines and paste as-is. <kbd>Alt</kbd>+<kbd>Enter</kbd>
  lines new, Enter sending, <kbd>Ctrl</kbd>+<kbd>C</kbd> cancelling
  turn that currently runs.

Detail each feature, including its limits, exists in [docs/fitur.md](docs/fitur.md).
Alur one turn and diagram arsitekturnya exists in
[docs/arsitektur.md](docs/arsitektur.md#diagram).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 🔒 Security

Each action that changing something over gate permission per mode.
File project third-party split two layers. Item prompt — skills,
commands, rules, subagent, instructions — by default directly active,
so awalan startup clean. Item execution — hooks and server MCP
project, code that really run — always required permission once
per hash content before runs/in-start, in mode what even. Pengelolaan
keduanya exists in `/trust`: disable per item/all, or enable mode
strict that requires permission per hash also for item prompt.
Model permission complete and its limits exists in
[docs/keamanan.md](docs/keamanan.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📌 Status

Version 0.66.0, suite test 771 green. Keya used daily in Termux and Linux. What is not yet proven on a phone is not claimed done, and each limit
feature written as-is in dokumennya. Design decisions,
e.g. no preset provider and no click mouse for
diff, dicatat in [docs/roadmap.md](docs/roadmap.md).

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📚 Docs

- [Features](docs/fitur.md) — complete capability per group
- [Quick start](docs/mulai-cepat.md) — instalasi two way, command, configuration, env
- [Architecture](docs/arsitektur.md) — struktur code and state local
- [Security](docs/keamanan.md) — model permission and its limits
- [Development](docs/pengembangan.md) — test and konvensi
- [FAQ](docs/faq.md)
- [Roadmap & status](docs/roadmap.md)
- [Changelog](CHANGELOG.md)
- [Berkontribusi](CONTRIBUTING.md)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

## 📄 License

[MIT](LICENSE)

<img src="https://raw.githubusercontent.com/keika-sy/agentic-keya/main/assets/divider.svg?v=1" width="100%" alt="">

<div align="center">

<sub>Agentic Keya — created for terminal small, used daily in HP. ·
[MIT](LICENSE)</sub>

</div>
