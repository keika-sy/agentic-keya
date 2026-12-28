# Quick start

Install complete, command CLI and slash, configuration, and environment variable. Path shortest exists in [README](../README.md#-quick-start).

## Install

Two way, select either one. Keduanya installs command `keya`
that same. Update not delete or overwrites config and session in
`~/.keya/`; that writing to sana only keya yourself when you
changing provider/preferensi, or migrasi format config old
(with backup `.bak`).

### Requirements

- Node.js **≥ 13** (`node --version`). In Termux:
  `pkg install -y nodejs`.
- Provider OpenAI-compatible + API key-nya (or endpoint local without key)

### Option 1 — npm (recommended)

```sh
npm install -g agentic-keya
keya
```

Update:

```sh
npm update -g agentic-keya
```

### Option 2 — git clone

```sh
git clone https://github.com/keika-sy/agentic-keya.git
cd agentic-keya
./install.sh   # Termux + Linux: cek Node >= 13 lalu install global via npm
keya
```

`install.sh` runs in Termux and Linux: in Termux it installs
`nodejs` via `pkg` if Node none yet; in kedua platform it
denying Node below 13 with msgs clear (syarat that same
with `engines` in `package.json`). Without install global also
can: `node bin/keya.js`. Update same in kedua platform:

```sh
git pull && ./install.sh
```

## First provider

```sh
keya provider        # menu provider → Add provider
```

Wizard will menanyakan four thing:

1. **Name provider** — free, mis. `utama`.
2. **baseURL** — address endpoint OpenAI-compatible, mis.
   `https://api.example.com/v1` or `http://127.0.0.1:11434/v1` for
   service local.
3. **API key** — input tersembunyi, not ever shown in screen.
4. **Model** — ambil list from provider then saring with ketikan,
   or type name model manual.

Then jalankan from folder project-mu and beri task:

```sh
cd ~/project-saya
keya
```

```text
You ❯ audit script ini, jangan ubah apa-apa, aku cuma mau review
```

Once runs without REPL (matches for scripting):

```sh
keya --yolo run "tambah fungsi halo di app.js dan tes"
```



## Commands

### CLI

| Commands | Function |
|---|---|
| `keya` | REPL interactive (display simple) |
| `keya run "<prompt>"` | Once runs, non-interactive (write/bash needs `--yolo`); flag global (`--yolo`, `--plan`, `--model`, …) only read before command — after `run` semuanya part prompt, complete |
| `keya provider` | Menu interactive provider (non-TTY: list + help) |
| `keya provider list` | List provider (name, model, that active) |
| `keya provider add` | Wizard add provider (`--name --base-url --api-key --model` for non-interactive) |
| `keya provider use [name]` | Make provider active (without name: select use arrow in terminal; in pipe/non-interactive name required stated) |
| `keya provider rename <old> <new>` | Switch name provider |
| `keya provider remove [name] [--force]` | Delete provider (terminal: confirmation, without name select use arrow; pipe/non-interactive: name + `--force` required for provider any, not only the active one) |
| `keya skill` | Without subcommand: list skill + help subcommand |
| `keya skill list` | Skills installed (global + project) |
| `keya skill show <name>` | Tampilkan content skill |
| `keya skill add <folder\|url-git> [--force]` | Install skill to `~/.keya/skills` (`--force` overwrites skill that already installed) |
| `keya skill remove <name> [--force]` | Delete skill global (terminal: confirmation; pipe/non-interactive: `--force` required) |
| `keya models` | List model from provider active |
| `keya doctor` | Health check config/provider/skills/agent/hook/MCP/Node/git/project folder (not changing file; contacting provider) |
| `keya config` | Tampilkan all provider (API key ter-mask) |
| `keya --help` / `keya -h` | Help (only as argument first) |
| `keya --version` / `keya -v` | Version (only as argument first) |

| Opsi | Function |
|:---:|---|
| `--plan` | Project not changed (write/edit/bash/`todo` denied; web + read file secret ask permission, non-interactive denied) |
| `--yolo` | Lewati all gate permission (shell full — read warning below) |
| `--dashboard` | Dashboard TUI full-screen |
| `--model <name>` | Override model for this session |
| `--simple` | Got, no-op (simple indeed default) |

### Slash commands in REPL

| Commands | Function |
|---|---|
| `/help [kategori\|semua\|/perintah]` | Help concise per category; `/help <kategori>` detail seksi, `/help semua` list full, `/help /model` detail one command |
| `/provider [name]` | Select/change provider active (menu arrow; pipe: picker numbered) — stored in config |
| `/model [name]` | Select model all provider grouped (filter name model/provider); name in provider other moves at once, ambiguous denied, form `<provider>/<model>` got if not clashing — stored in config |
| `/models` | Alias `/model`: picker model across provider (pipe: list numbered grouped; refresh per provider inside picker) |
| `/skills [name]` | Picker skill installed (arrow + type to filter, Enter = detail then muat/content full, Ctrl+D = delete skill global); with name: muat skill manual for turn berikut |
| `/theme [name\|number]` | Theme color: `default` (default) / `mint` / `ungu` / `oranye` / `merah-muda` (alias `pink`) / `matrix` / `mono` / `sunset` (without argument in terminal: live color preview picker, Enter apply, Esc cancel; pipe: pick number/name) — stored in config, `NO_COLOR` respected |
| `/banner` | Tampilkan again banner large start session |
| `/tampilan [header\|markdown\|syntax\|treediff\|notify on\|off\|full [file]]` | One picker display: header concise, toggle markdown/syntax/treediff/notify, diff full (terminal: picker toggle; pipe: list status + argument) — stored in config |
| `/live [on\|off]` | Live Trace: aktivitas real-time (reading/editing/running/cd + output mengalir) — stored in config |
| `/expand [file]` | Diff changes last shown full (only this session; same like `/tampilan full`) |
| `/doctor` | Health check config/provider/skills/agent/hook/MCP/Node/git/project folder (not changing file; contacting provider) |
| `/checkpoint [nama\|file…]` | Snapshot file for `/rollback` |
| `/checkpoint daftar` | Picker point rollback checkpoint file (terminal; pipe: list stored) |
| `/checkpoint delete <number\|id>` | Delete checkpoint (argument required) |
| `/rollback [id]` | Balikkan file to checkpoint (without argument in terminal: picker point + confirmation; pipe default last) |
| `/cost` | Rincian tokens session per model+provider (subagent berlabel `subagent:<name>`) |
| `/budget [angka\|off]` | Budget tokens session mode save kuota (down if not yet set; warning 80% + kompresi agresif, habis asked/stopped) |
| `/fallback [nama1,nama2\|off]` | Urutan fallback provider failover automatic (without argument in terminal: picker add/delete/rising-falling; provider active config unchanged; not used while combo active) |
| `/combo` | Picker combo models across provider: create/edit/delete + strategy fallback/rotation/vote (vote cost tokens berlipat, stated before runs); pipe: `/combo daftar\|buat <name> <strategi> <provider/model,...>\|delete <name>\|pakai <nama\|off>\|strategi <name> <strategi>` |
| `/queue [lanjut\|cancel <nomor\|id\|semua>\|kirim]` | Queue prompt offline (without argument in terminal: picker detail/Ctrl+D cancel; try send now `/queue kirim`); `lanjut` continuing turn disconnected without repeat tool that its result logged |
| `/context` | Estimate context per category + persen window if known |
| `/commands` | Picker custom command + status trust/clashing (Enter running; argument asked if command membutuhkannya) |
| `/rules` | List rules + status active |
| `/agents` | Picker subagent + status trust (Enter = definition concise) |
| `/hooks` | List hook + status trust |
| `/trust [matikan\|nyalakan\|ketat\|bawaan\|semua\|<kind>/<name>]` | Pengaturan trust project two layers: prompt default active, hook/MCP required permission per hash; without argument in terminal picker item active for revoke permission (confirmation contains detail hook/MCP), in pipe list + status; disable/enable per item or all, `ketat` = all item required permission per hash, `bawaan` = back to two layers (alias old `longgar` also got) |
| `/<name> [argumen]` | Custom command from `.keya/commands/<name>.md` |
| `/bg <command>` | Run command bash in background |
| `/jobs` · `/jobs <id>` · `/jobs stop <id>` | Picker (terminal) / output / hentikan task background; Enter detail, Ctrl+D hentikan |
| `/undo` | Pulihkan changes file last |
| `/diff` | List file changed this session |
| `/revert <number\|path>` | Restore file to pre-session contents |
| `/compact [advisor on\|off]` | Concise history session (save context); saran advisor shown in output, saklarnya `advisor on\|off` |
| `/copy` | Salin answer last to clipboard |
| `/resume` · `/sessions` | Picker session stored: arrow + type to filter, Enter open, Ctrl+D delete, Esc cancel |
| `/sessions cari <kata>` | Cari session stored from its content |
| `/sessions delete <nomor\|id\|semua>` | Delete session stored (confirmation y/n; session active cannot deleted) |
| `/sessions ekspor [md\|json] [path]` | Ekspor session active to file project (markdown/json) |
| `/rewind [n] [--files]` | Mundur n turn conversation (without argument in terminal: picker point rollback; pipe default 1); `--files` at once rollback file to checkpoint bersesuaian |
| `/goal <condition> [--check "<command>"] [--max N]` | Loop until `GOAL_DONE` + check exit code 0 (default max 10 iterations) |
| `/goal` · `/goal clear` | Status goal / cancel goal |
| `/review [--thermos] [provider/model]` | Review read-only git diff staged+unstaged; `--thermos` two rubrik parallel + sintesis |
| `/mcp` | Picker server MCP + status trust/OAuth (Enter login/logout/detail; pipe: list) |
| `/mcp login <name> [url-redirect\|kode]` | Login OAuth server MCP HTTP (`"oauth": true` in config): URL otorisasi opened/shown, redirect loopback or tempel manual |
| `/mcp logout <name>` | Revoke token OAuth server MCP (revokasi + delete local) |
| `/todo [tambah <text>\|mulai\|done\|buka\|delete <nomor>\|bersih]` | Todo persistent per project (`~/.keya/todos`, outside repo; without argument in terminal: picker Enter tandai/open, Ctrl+D delete); session new not menampilkannya until `/todo` opened or session old continued |
| `/swarm [on\|off\|<2-10>]` | Mode swarm automatic: task large split koordinator to lane subagent parallel (max lane, default 5), task small dikerjakan directly; stored in config |
| `/worktree [new <name>\|list\|rm <name> [--force] [--branch]]` | Git worktree Keya in `.keya/worktrees/<name>` |
| `/clear` | Bersihkan session |
| `/plan` · `/build` · `/yolo` | Switch mode permission |
| `/exit` · `/quit` | Exit |

Preferensi `/theme`, `/tampilan` (markdown/syntax/treediff/notify)
(plus `/provider`, `/model`) stored in config; session stored automatic after each turn; if
write config failed, its result names `⚠ tidak tersimpan` and option
applies this session only — not claimed stored.

<kbd>Ctrl</kbd>+<kbd>C</kbd> cancelling request that currently running (including membunuh process
`bash` that currently runs), not directly out.



## Config

All state local exists in `~/.keya/`:

| Path | Content |
|---|---|
| `~/.keya/config.json` | Provider, theme, and preferensi (mode `0600`) |
| `~/.keya/sessions/` | Session stored (one file per session, plus sidecar `<file>.cost` rincian tokens) |
| `~/.keya/backups/` | Cadangan config from menu provider |
| `~/.keya/undo/` | Stack undo write/edit per folder project |
| `~/.keya/checkpoints/` | Snapshot checkpoint (max 20 / 50 MB) |
| `~/.keya/history` | History input REPL (max 500 lines) |
| `~/.keya/skills/` | Skill global (one folder per skill, contains `SKILL.md`) |
| `.keya/skills/` | Skill special project (wins over global if name same; default active, manage in `/trust`) |
| `~/.keya/commands/` | Custom command global (`<name>.md` = `/<name>`) |
| `.keya/commands/` | Custom command project (wins over global; default active, manage in `/trust`) |
| `~/.keya/rules/` | Rules global (always active / path-scoped) |
| `.keya/rules/` | Rules project (wins over global; default active, manage in `/trust`) |
| `~/.keya/agents/` | Definition subagent global (`<name>.md`) |
| `.keya/agents/` | Definition subagent project (wins over global; default active, manage in `/trust`) |
| `~/.keya/hooks.json` | Hooks global (SessionStart/PreToolUse/PostToolUse/Stop) |
| `.keya/hooks.json` | Hooks project (required permission per hash before runs, manage in `/trust`) |
| `~/.keya/trust.json` | Note trust per item: hash that allowed (mode strict) and item that disabled (mode `0600`) |
| `~/.keya/mcp.json` | Server MCP global (`{servers:{nama:{command,args,env,timeout}}}` stdio, or `{url,headers,timeout}` streamable HTTP) |
| `.keya/mcp.json` | Server MCP project (required permission per hash before in-start, manage in `/trust`) |
| `.keya/worktrees/` | Git worktree Keya (`/worktree`, isolasi subagent) |
| `AGENTS.md` / `KEYA.md` | Instructions project in root (default loaded, manage in `/trust`) |
| `~/.keya/config.json.bak` | Cadangan config old when migrasi format (mode `0600`) |
| `~/.keya/config.json.lock` | Lock antarproses when config written (temporary; missing after write done, lock yatim taken alih) |
| `~/.keya/checkpoints/<id>/` | One checkpoint: `manifest.json` + `files/` snapshot its content |
| `~/.keya/sessions/<file>.cost` | Sidecar rincian tokens per session (beside file session-nya) |
| `~/.keya/queue.json` | Queue prompt offline REPL (mode `0600`; sent automatic when connection returns, manage `/queue`) |

Examples `config.json`:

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

Key tingkat over that dikenal version this (all opsional besides
`providers`/`activeProvider`):

| Key | Arti |
|---|---|
| `activeProvider` | Name provider active (must exists in `providers`) |
| `providers` | Peta name → provider (see key per provider below) |
| `theme` | `default` (default) / `mint` / `ungu` / `oranye` / `merah-muda` / `matrix` / `mono` / `sunset` (alias `bawaan`/`pink`/`purple`/`orange` got) |
| `notify` | Boolean notifikasi Termux after turn (without key: automatic if `termux-notification` exists) |
| `maxSteps` | Limits steps tool per turn (1–500; empty/not diisi = **tak limited** — rem: `tokenBudget`/`/budget` + Ctrl+C) |
| `stripReasoning` | Boolean saring block `<think>` bocor (default on) |
| `markdown` | Boolean render markdown answer (default on) |
| `webSearch` | Boolean tool `web_search`/`web_fetch` (default on; `false` = tool missing from list) |
| `syntaxHighlight` | Boolean highlighting block code + diff (default on) |
| `treeDiff` | Boolean mini-diff content lines changed in tree (default on) |
| `treeDiffLines` | Max lines mini-diff (0–100, default 10; 0 = down) |
| `liveTrace` | Boolean Live Trace aktivitas real-time (default on in TTY) |
| `checkpointAuto` | Boolean checkpoint automatic turn edit large (default on) |
| `trustProject` | Boolean trust two layers (default on = item prompt project directly active, hook/MCP still required permission per hash; `false` = mode strict all item required `/trust` per hash) |
| `autoCompact` | Boolean concise history automatic when context near limit (≥75% window that known — config or terdeteksi from `/models`) or denied provider because full, max 2x per turn, with notice start+result token and backup session (default on; `false` mematikan) |
| `retryMax` | Retry provider transient 408/425/429/5xx/network (0–5, default 3; env `KEYA_RETRY_MAX` wins) |
| `retryBaseMs` | Jeda basic backoff retry in ms (0–30000, default 500; env `KEYA_RETRY_BASE_MS` wins) |
| `envAllow` | Name env extra that may forwarded to process child walau berpola secret: array name or string pisah comma; digabung with `KEYA_ENV_ALLOW` |
| `updateCheck` | Boolean notice version new in REPL (default on, check npm max once sehari; `false` mematikan; env `KEYA_UPDATE_CHECK` wins) |
| `fallbackProviders` | Urutan name fallback provider failover automatic after retry transient habis (array name or string pisah comma; set `/fallback nama1,nama2`; env `KEYA_FALLBACK_PROVIDERS` wins; provider active not overwritten) |
| `tokenBudget` | Budget tokens session mode save kuota (number; not set = down; set `/budget <number>`; env `KEYA_TOKEN_BUDGET` wins, `0` = down) |
| `offlineQueue` | Boolean queue prompt when network putus in REPL (default on; `false` mematikan; env `KEYA_OFFLINE_QUEUE` wins) |
| `providerProbe` | Boolean probe save status provider: one `GET /models` when startup/change provider for point status header (default on; `false` = point from request real only; env `KEYA_PROVIDER_PROBE` wins) |
| `memoryLite` | Saran compact `{compactAdvisor}` (on default; set `/compact advisor on\|off`) |
| `combos` | Combo models named: peta name → `{strategy, members}`; `strategy` = `fallback`/`rotasi`/`vote`, `members` = array `{provider, model}` may across provider (max 20 combo, 8 member; set via `/combo`) |
| `activeCombo` | Name combo that active (must exists in `combos`; set `/combo pakai <nama|off>`; env `KEYA_MODEL`/`KEYA_PROVIDER` wins over combo session that) |
| `swarm` | Mode swarm automatic `{enabled, maxAgents}` (default down, max lane parallel 5, rentang 2–10; set `/swarm on\|off\|<2-10>`; env `KEYA_SWARM`/`KEYA_SWARM_MAX_AGENTS` wins) |

Key per provider inside `providers.<name>`:

| Key | Arti |
|---|---|
| `baseURL` | Address endpoint OpenAI-compatible |
| `apiKey` | Key API (may empty for endpoint local; not ever shown complete) |
| `model` | Model active provider this |
| `models` | Cache list model result ambil from provider (written keya when segarkan list; picker reading-nya without menembak network) |
| `contextWindow` | Size context window model in tokens, for persen + warning in `/context` |
| `contextWindows` | Peta name model → `contextWindow`, wins over `contextWindow` for model that |
| `gzipRequest` | Boolean opt-in: body request large (≥16,0 KB) sent terkompresi gzip (default down — only enable if provider receiving `Content-Encoding: gzip`; env `KEYA_GZIP_REQUEST` wins) |
| `temperature` | Parameter generasi provider (0–2), forwarded to `chat/completions` |
| `maxTokens` | Limits tokens answer provider (1–1000000; alias `max_tokens` got) |
| `topP` | Parameter generasi provider (0–1; alias `top_p` got) |

Not diisi = window unknown, persen not dikarang.
Config old without key-key this still valid as-is, and key
tak dikenal (mis. from version more new) kept when save,
not discarded silently. Config format old (flat) dimigrasi
automatic with backup `.bak`; config broken stops process
with msgs clear and not ever overwritten silently.

### Environment variables

| Variabel | Function |
|:---:|---|
| `KEYA_PROVIDER` / `KEYA_BASE_URL` / `KEYA_API_KEY` / `KEYA_MODEL` | Override provider this session |
| `KEYA_THEME` | Override theme |
| `KEYA_YOLO=1` / `KEYA_DASHBOARD=1` / `KEYA_SIMPLE=1` | Mode start |
| `KEYA_NO_ANIM=1` | Disable all animasi (startup, spinner, writing) |
| `KEYA_NO_BOX=1` | UI old berlabel `You ❯` / `keya ❯` |
| `KEYA_NO_BAR=1` | Disable status bar/line |
| `KEYA_BAR=sticky\|line` | Paksa mode status (default: line in Termux, sticky in terminal other) |
| `KEYA_DIFF=side\|stack` | Paksa diff permission berdampingan / bertumpuk |
| `KEYA_MARKDOWN=0\|1` | `0` = disable render markdown (pipe always markdown raw for script/file; render only in terminal interactive) |
| `KEYA_SYNTAX=0\|1` | `0` = disable syntax highlighting (code shown polos) |
| `KEYA_TREE_DIFF=0\|1` | `0` = disable mini-diff content lines changed in tree (hitungan only) |
| `KEYA_LIVE=0\|1` | `0` = disable Live Trace (aktivitas real-time; display concise) |
| `KEYA_MAX_STEPS` | Limits steps tool per turn 1–500 (not diisi = tak limited; mentok = asked continue, stopped = report effect tool last + 1 steps penutup no tools) |
| `KEYA_STRIP_REASONING=0\|1` | `0` = do not saring block `<think>` that bocor to answer |
| `KEYA_WEB_SEARCH=0\|1` | `0` = disable tool `web_search`/`web_fetch` |
| `KEYA_NOTIFY=0\|1` | Paksa notifikasi Termux this session |
| `KEYA_CHECKPOINT_AUTO=0\|1` | `0` = disable checkpoint automatic turn edit large |
| `KEYA_TRUST_PROJECT=0\|1` | Default `1`: item prompt project directly active (hook/MCP still permission per hash); `0` = mode strict all item required `/trust` per hash |
| `KEYA_CONTEXT_WINDOW` | Override context window for `/context` (number tokens) |
| `KEYA_GOAL_TOKEN_BUDGET` | Budget tokens loop `/goal` (default 200000) |
| `KEYA_IDLE_TIMEOUT_MS` | Timeout diam provider (default 60000) |
| `KEYA_FIRST_TOKEN_TIMEOUT_MS` | Limits text/tool first per request (default 60000, `0` = down); chunk reasoning/keepalive not meresetnya — via limit, REPL interactive menanyakan continue/change model/cancel, pipe failed honest or failover to fallback provider |
| `KEYA_STREAM_TIMEOUT_MS` | Timeout absolut one response streaming provider (default 900000) |
| `KEYA_RETRY_MAX` | Retry automatic failure provider transient 408/425/429/5xx/network (default 3, max 5; `Retry-After` respected; 4xx permanen not in-retry) |
| `KEYA_RETRY_BASE_MS` | Jeda basic backoff retry provider (default 500 ms) |
| `KEYA_ENV_ALLOW` | Name env extra that may forwarded to process child (bash/job/hook/goal), pisah comma — see note env secret below |
| `KEYA_UPDATE_CHECK=0\|1` | `0` = disable notice version new in REPL |
| `KEYA_FALLBACK_PROVIDERS` | Urutan fallback provider failover pisah comma (empty = without backup; wins over config `fallbackProviders`) |
| `KEYA_TOKEN_BUDGET` | Budget tokens session (`0` = down; wins over config `tokenBudget`) |
| `KEYA_OFFLINE_QUEUE=0\|1` | `0` = disable queue prompt offline REPL |
| `KEYA_OFFLINE_PROBE_MS` | Jeda start probe connection queue offline (default 5000 ms, backoff berlipat max 60 s) |
| `KEYA_PROVIDER_PROBE=0\|1` | `0` = disable probe save status provider when startup/change provider |
| `KEYA_GZIP_REQUEST=0\|1` | `1` = gzip body request large (provider must mendukung `Content-Encoding: gzip`) |
| `KEYA_SWARM=0\|1` | Mode swarm automatic this session (wins over config `swarm`) |
| `KEYA_SWARM_MAX_AGENTS` | Max lane parallel swarm (2–10, default 5) |

Env boolean (`KEYA_YOLO`, `KEYA_DASHBOARD`, `KEYA_SIMPLE`,
`KEYA_NO_ANIM`, `KEYA_NO_BOX`, `KEYA_NO_BAR`, and that bertanda
`0|1` above) only accept exactly `1` (on) or `0`
(off/returns to config) — other values ignored.

Process child (tool `bash`, job background, hook, check `/goal`, git)
not again receiving environment complete: variabel berpola secret
(`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, `*AUTH*`,
`*SESSION*`, URL database, dsb) filtered, that need work
(`PATH`, `HOME`, `PWD`, `SSH_AUTH_SOCK`, locale, proxy) still
via. If script-mu indeed needs one variabel tertentu,
allow explicitly: `KEYA_ENV_ALLOW="NAMA1,NAMA2"`. Server MCP
still allowlist strict + `env` explicitly from config-nya yourself.


