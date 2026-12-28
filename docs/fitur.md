# Features

Detail all capability Agentic Keya. Its overview exists in [README](../README.md).

## Overview

| Kemampuan | Ringkasnya |
|---|---|
| **Agent full** | Read/write/edit file, `bash`, git, search internet, image vision — path locked to project |
| **Can extended** | [Skills](#skills), [custom commands & rules](#custom-commands--rules), [subagent & hooks](#subagent--hooks), [server MCP](#mcp--worktree) |
| **Session that can rewound** | [Checkpoint + rollback](#overview), `/rewind`, `/undo`, `/goal`, `/review` |
| **Provider free** | Endpoint OpenAI-compatible what even, menu + wizard interactive, change model in the middle session |
| **Honest about cost & context** | `/cost` per model+provider, `/context` per category, `/doctor` health check config/provider/skills/agent/hook/MCP/Node/git/project folder |

### UI

- **Box per turn** — box `You` and one box `keya` per turn,
  border membulat, wrap aware wide terminal and ANSI.
- **Tree execution live one pohon** — each tool appears when start
  (lines runs + timer), then cabangnya `├─`/`╰─` tercetak permanen
  when done with `✓`/`✗`, durasi, and child summary result
  (`+n −n lines`, latest output, hitungan matches): steps visible
  increasing one-one while turn running and still visible in
  over spinner waiting for provider, not held back/dilipat demi
  summary group. Detail complete also via `/expand steps`;
  label command mengupas pembungkus
  `bash -c 'echo …; …'` so command actually, cuplikan result one
  lines clean (output long = hitungan lines). After `write_file`/`edit_file` succeeded,
  content lines that changed also shown as mini-diff below hitungan
  that (max 10 lines, sisanya diringkas `… +N lines other · /expand for
  full`; lines long cut elipsis; that berwarna only simbol
  `−`/`+`, code ter-highlight normal without latar). `/expand [file]`
  (or `/tampilan full`) showing diff changes turn last secara
  full — all file that changed, or one file only; data only
  stored while session running. Line tree (label tool + child
  summary) always cut elipsis selebar box/panel, status
  `✓`/`✗` + durasi still complete in screen HP narrow.
  Disable mini-diff with `/tampilan treediff off` or `KEYA_TREE_DIFF=0`;
  pipe output is always hitungan only so that log scripting clean.
- **Live Trace real-time** — aktivitas visible when terjadi, not
  report afterwards: each action shown when start with kata work
  manusiawi + target (`reading lib/agent.js`, `editing …`,
  `running npm test`, `cd lib` for `cd`, lane
  subagent start/done), spinner + timer while runs, and output
  bash mengalir directly (tail max 12 lines per command, sisanya
  diringkas) before cabang `✓`/`✗` + durasi + result concise.
  Steps sequential stacking visible, not held back/grouped.
  Default on in TTY; disable with `/live off`, `liveTrace: false`
  in config, or `KEYA_LIVE=0` (back display concise). Output
  pipe always clean one lines per steps.
- **Render markdown full** — heading, bold/italic/coret, code inline,
  block code berlabel language, list bullet/nomor/checkbox bersarang,
  kutipan, garis pemisah, tautan, and tabel that kolomnya disejajarkan
  (shrinks, then stacking, in screen narrow). This option design that
  deliberate: render only in terminal interactive; pipe output is always
  raw markdown exactly as model output, safe for script/file
  (see FAQ). In terminal `NO_COLOR`/`TERM=dumb` its structure still
  rendered without ANSI.
- **Syntax highlighting full** — tokenizer yourself (zero deps) for
  JavaScript/TypeScript, Python, Bash, JSON, HTML, CSS, Go, Rust, PHP,
  SQL, YAML, TOML, Markdown, C/C++, Java, and Kotlin: kata key, string,
  number, komentar, function, tipe, properti, and dekorator each
  berwarna mengikuti theme. Applies in block code answer (mode simple +
  dashboard), preview diff permission (only simbol `−`/`+` berwarna,
  without latar lines full), and history session. Komentar block/template literal across lines still
  correct when streaming. Disable with `/tampilan syntax off` or
  `KEYA_SYNTAX=0`; language asing shown polos as-is.
- **Animasi writing code** — pena + penghitung lines when `write_file` /
  `edit_file` running; spinner fase provider disapu gradasi theme.
- **Indikator fase provider** — label shown calm `thinking…`
  while one request running below 3 s (not berganti
  contacting/waiting each steps tool), via that new honest
  `waiting provider…` (none yet text answer; reasoning that
  filtered still fase this, diberi note `model thinking`), and
  `answering…` sejak text first shown. Timer that shown is
  timer turn that stabil, not reset each request. Tunggu via
  15 s showing petunjuk once per turn (`provider
  slow — Ctrl+C cancel, /models change model`) as pendamping
  status bar while tree running, lines permanennya after tree
  done — not ever menyelinap in the middle tree. Retry provider
  one lines status that diperbarui (`retry n/m`), not lines
  new each percobaan; in pipe still logged concise. Error
  provider manusiawi pendek (cause + tindakan, mis. kuota habis →
  change model/provider via `/models`), without JSON raw or
  request_id in screen main. Limits token bermakna first 60 s
  per request (`KEYA_FIRST_TOKEN_TIMEOUT_MS`, `0` = down): chunk
  reasoning/keepalive not meresetnya, indikator names
  `waiting provider… 45,0s (batas 60s)`, and via limit
  REPL interactive menanyakan continue waiting / change model
  (`/models`) / cancel turn (tool that already done not
  repeated); pipe failed honest or failover to fallback provider.
  Replay `/resume` merangkum run tool-call sequential so one
  box tree grouped without JSON raw (detail in
  `/expand steps`); msgs text still box each. Box done names rincian wait
  if dominan, mis. `done · 33,5s (provider wait 31,0s)
  · 1 steps`. Applies in mode simple, status bar, and dashboard;
  pipe/`NO_COLOR` clean without frame animasi.
- **Diff permission that honest** — preview diff berwarna before you menyetujui
  changes; in terminal ≥ 100 column berdampingan kiri-merah kanan-green.
- **Theme color** `/theme`: `default` (default) / `mint` / `ungu` /
  `oranye` / `merah-muda` (alias `pink`) / `matrix` / `mono` / `sunset`,
  stored in config. Without argument in terminal interactive, `/theme`
  opening picker with pratinjau color directly when sorotan
  bergerak (not yet stored): Enter menerapkan + saving, Esc
  cancelling and mengembalikan theme semula exactly. In pipe still
  list numbered that dijawab nomor/name; seluruh aksen mengikuti (banner, box, tree,
  picker, separator box done, dashboard, syntax highlighting,
  text help `keya --help` + `/help`, doctor, list
  provider/skill, `/todo`, `/trust`, `/swarm`),
  diff still only simbol `−`/`+` that berwarna, `NO_COLOR` respected.
  Judul gradasi, logo startup, status bar nempel in terminal normal and
  status line mengalir in Termux (scroll region indeed not used
  in Termux — that deliberate).
- **Point status provider** in header mode simple + dashboard:
  `● ok` green / `● slow` kuning (response slow, HTTP 429, or
  succeeded after retry) / `● failed` merah / `○ unknown`
  redup — from result request real last, not polling. One
  probe save `GET /models` when startup/change provider (dedupe +
  throttle, without polling agresif; disable with
  `"providerProbe": false` or `KEYA_PROVIDER_PROBE=0`) so that point
  not green palsu; bukti basi (> 30 min) back unknown.
- **Header concise**: banner large only in start session (or `/banner`);
  header next — after change provider/model/mode/theme, `/clear`,
  result probe startup — one lines tipis terpusat
  `model · provider · ● status · mode` (also `/tampilan header`), not
  repeat box large each turn/resize. Mode simple still default.
  In pipe/non-TTY banner shown as lines polos readable (not
  box wide assumes terminal), and model + provider berbagi
  ruang judul narrow — provider not discarded complete. `/help` concise
  per category; `/help <kategori>` detail seksi, `/help semua`
  list full.
- **Dashboard opsional** — TUI full-screen (monitoring | execution / chat /
  input) via `--dashboard`; default still display simple linear.
- **Input multi-lines** — tempel text multi-lines as-is (bracketed
  paste): newline paste not sending, seluruh text so one msgs
  when Enter. Terminal without bracketed paste (newline paste tiba
  as Enter raw) dikenali via heuristik burst input fast:
  seluruh paste still in as one input complete and new
  sent after Enter explicitly; ketikan manusia normal not
  changed. Paste small shown inline with marker `⏎`,
  paste large diringkas `[tempelan N lines]` in lines input (content
  still complete sent). <kbd>Alt</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>J</kbd> menyisipkan lines
  new without sending; Enter normal sending. Box `You` showing
  all lines-nya, history ↑/↓ memanggil msgs multi-lines as one
  entry, and paste when turn running in queue as one
  msgs. Slash command still one lines — paste multi-lines that
  diawali `/` sent as msgs normal. Applies in mode simple and
  dashboard; pipe/non-TTY unchanged. In menu/wizard paste discarded
  complete (its content not answering option/field next), and paste
  without marker final not menelan input selamanya: <kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>Esc</kbd> always
  so runs out, exists limit size 1 MB (excess marked cut
  honestly) and limit durasi.

### Agent & tools

- Tool default: `read_file`, `write_file`, `edit_file`, `multi_edit`,
  `todo`, `list_dir`, `glob`, `grep_search`, `bash`, `git_status`,
  `git_diff`, `list_skills`, `load_skill`, `install_skill`,
  `web_search`, `web_fetch`, `spawn_agent`, `ask_user` — all path
  file locked to directory project, aware symlink. Tool server MCP
  (`mcp__<server>__<tool>`) ditambahkan dinamis if server MCP
  terkonfigurasi + dipercaya.
- **`multi_edit`** changing some file atomic with one permission
  (diff gabungan shown in prompt): all edit divalidasi first, one
  failed = missing file that changed. **`todo`** record list
  task (pending/in_progress/done) that shown in tree execution and
  **persistent per project antar session**: stored in
  `~/.keya/todos/<hash-path-project>.json` (0600, write atomic +
  lock antar-process, outside repo — folder project not dikotori;
  project cd berarti list new). Manage manual via
  `/todo` (`tambah <text>`, `mulai|done|buka|delete <nomor>`,
  `bersih` delete that done, `delete semua`); without argument in
  terminal interactive `/todo` opening picker (Enter menandai
  done/opening again, Ctrl+D delete after confirmation,
  list refresh in place; pipe still list text). List that same
  used tool `todo` model. Tool `todo` tunduk gate permission category
  **todo** yourself (mode `ask` ask permission, `[a]` auto todo only;
  mode `plan` denying because mutasi persistent; `/todo` manual olehmu
  not via gate). Text todo always one lines clean — newline
  and escape terminal discarded when stored/shown/disuntikkan
  to prompt. Session new clean from todo old: not shown when
  startup and not disuntikkan to context model — list only
  appears if you opening `/todo` (sejak that also context session
  this) or continuing session old via `/resume`; `/clear`
  menutupnya again. Todo new that created model in session new still
  stored without overwrites remaining old. File todo
  broken dicadangkan before overwritten. Subagent use list
  sesaat, not overwrites list main. After `write_file`/`edit_file`/`multi_edit`, file
  JS/JSON that changed dicek sintaksnya and its result stated concise
  in tool results (modul ESM reported skipped, not alarm palsu).
- **Steps tak limited by default** — missing limit steps
  tool per turn except you mengisi `maxSteps` yourself in config
  (1–500) or `KEYA_MAX_STEPS`. Honest about risikonya: model that
  berputar-putar can continuously memanggil tool and membakar tokens
  until you menghentikannya — rem that still exists is budget
  token session (`/budget`, down if not yet set — enable as
  rem), <kbd>Ctrl</kbd>+<kbd>C</kbd>, and limit token first
  provider. If `maxSteps` filled and mentok, in REPL you asked
  want continue; stopped not diam: effect tool last reported,
  then one steps penutup no tools merangkum what that done
  and not yet.
- **Save tokens** — `read_file` 500 lines once read with info rentang,
  rentang that same not read again, tool results very long cut
  tengahnya, `/compact` meringkas history long (with backup).
  History that sent each steps dipruning: tool results/paste/`@file`
  old that large so cuplikan kepala+ekor berpenanda in salinan send
  (content full still in file session; batch tool terbaru and msgs user
  last always complete), and paste/`@file` large diberi warning
  perkiraan tokens before sent. Body request large can in-gzip
  only if diaktifkan explicitly per provider (`"gzipRequest": true`
  in objek provider or `KEYA_GZIP_REQUEST=1`) — default down because
  not all provider receiving `Content-Encoding: gzip`.
- **Lampiran `@file`** — token `@path` in prompt menyisipkan file content
  (max 32 KB per file, max 10 lampiran and total text 128 KB per
  prompt; excess denied with note honest) as context.
  Name berspasi use kutip (`@"nama file.txt"`), name unicode may,
  tanda read kalimat in ekor token not also so path. File secret
  (`.env`, key, credentials) not dilampirkan — `.env.example`
  still free.
  **Image** `@layar.png` (jpg/png/webp/gif,
  max 5 MB per image and total 10 MB per prompt, must inside
  project) dilampirkan for model vision
  as `image_url`; box `You` showing marker
  `[gambar: nama · ukuran]`. Image only sent once — history and
  file session saving marker text, not base64; model that denying
  image giving error honest and session still ok.
- **Undo & revert** — each write/edit that disetujui dibackup;
  `/undo` mundur sesteps, `/diff` + `/revert` mengembalikan file to content
  before this session, with check konflik hash.
- **Checkpoint** — `/checkpoint [nama|file…]` men-snapshot file that
  changed this session (or file that stated) to `~/.keya/checkpoints/`;
  `/checkpoint daftar` opening picker point rollback in terminal
  (pipe: list text), `/rollback [id]` membalikkan semuanya
  sekaligus (default checkpoint last; file that created after
  checkpoint deleted — list file that overwritten/deleted/created again
  shown and dikonfirmasi once in mode ask, and state
  now automatic in-snapshot as checkpoint pengaman
  `rollback-<id>-<jam>` before rollback runs, so edit manual
  after checkpoint can dikembalikan with `/rollback <id
  pengaman>`), `/checkpoint delete <nomor|id>` delete (argument
  required — without argument only showing way use + list).
  Turn that changing >3 file or >500 lines automatic creating checkpoint state before
  turn (`checkpointAuto`, disable with `KEYA_CHECKPOINT_AUTO=0`).
  Retensi max 20 checkpoint / 50 MB.
- **Task background** — `/bg <command>` (or tool `bash` with
  `background:true`) running command old behind; keya still
  can diajak ngobrol. `/jobs` in terminal opening picker
  (status + durasi; Enter detail output, Ctrl+D stops
  after confirmation, job done marked and cannot
  cancelled; pipe: list text), `/jobs <id>`
  latest output, `/jobs stop <id>` stops (SIGTERM to grup
  process, eskalasi SIGKILL if diabaikan, and diwait until
  process really down before status `dihentikan`; out from
  keya also waiting all job down, not meninggalkan orphan).
  Job berbatas time max 60 min (argument `timeout` tool `bash`
  respected until limit that; summary permission names background +
  its limits) — over limit stopped with status `timeout`.
  Done exists notice concise (+ notifikasi Termux if active) without menyela
  ketikan; that still runs stopped when keya out. Mode ask still
  ask permission, mode plan denying.
- Instructions project from `AGENTS.md` / `KEYA.md` in system prompt
  by default (max 64 KB per file); can disabled in `/trust`,
  and in mode strict new loaded after allowed per hash.
- **Search internet** — tool `web_search` + `web_fetch` without API key:
  keya can mencari info terkini/dokumentasi and fetching content page,
  then cites URL its sources (see [Search internet](#search-internet)).
- **Skills** — instructions special stored as folder `SKILL.md`; indeks
  ringkasnya dikenal model, content penuhnya loaded only when its task matches
  (see [Skills](#skills)). Keya also can **told installing skill
  yourself** from folder local or URL git in the middle session.
- **Custom commands** — file `.keya/commands/<name>.md` (project) or
  `~/.keya/commands/<name>.md` (global) becomes slash command `/<name>`
  contains template prompt (`$ARGUMENTS`, `$1`–`$9`), with frontmatter
  opsional `description`/`argument-hint`/`model`/`mode`/`agent`
  (see [Custom commands & rules](#custom-commands--rules)).
- **Rules** — instructions work stored in `.keya/rules/*.md` /
  `~/.keya/rules/*.md`: without `paths` always active in system prompt,
  with `paths: <glob>` disuntikkan when tool menyentuh file that
  matches, once per session.
- **Choice questions** — for decision that indeed milikmu, keya
  asking via menu radio/centang (`ask_user`) inside box turn,
  not guess (see [Choice questions](#choice-questions)).
- **Subagent** — definition agent in `.keya/agents/*.md` /
  `~/.keya/agents/*.md` (frontmatter `name`/`description`/`model`/
  `provider`/`tools`, file content = system prompt agent) didelegasikan
  via tool `spawn_agent`: context clean separate, tool child dibatasi
  allowlist, gate permission + mode inherited, depth max 1, result returns
  only report final + summary steps/tokens. Frontmatter `agent:`
  in custom command mendelegasikan prompt-nya to agent that. Cost child
  in `/cost` berlabel `subagent:<name>`. List: `/agents`
  (in terminal picker arrow + type to filter, Enter showing
  definition concise terbungkus wide screen; pipe list text)
  (see [Subagent & hooks](#subagent--hooks)).
- **Hooks** — command shell in `.keya/hooks.json` /
  `~/.keya/hooks.json` at event `SessionStart`, `PreToolUse` (can
  memblokir tool), `PostToolUse`, and `Stop`, with `matcher` patterns
  name tool and input JSON via stdin. List: `/hooks`
  (see [Subagent & hooks](#subagent--hooks)).
- **MCP client** — server eksternal from `.keya/mcp.json` /
  `~/.keya/mcp.json` (stdio, JSON-RPC) terekspos to model as tool
  `mcp__<server>__<tool>` with schema from servernya; via gate permission
  that same like tool write and **denied in mode plan**. Server
  project required permission once per hash config before in-start. List: `/mcp`
  (see [MCP & worktree](#mcp--worktree)).
- **Worktree** — `/worktree new <name>` creating git worktree in
  `.keya/worktrees/<name>` (branch `keya/<name>`); `spawn_agent`
  with `isolation: "worktree"` running subagent terisolasi in
  worktree new, folder main untouched
  (see [MCP & worktree](#mcp--worktree)).

### Provider

- **Provider what even that OpenAI-compatible** — address endpoint (`baseURL`),
  API key, and model you that decide; no preset default.
  Parameter generasi per provider can set in config:
  `temperature` (0–2), `maxTokens`, `topP` (0–1) forwarded to
  provider; value outside rentang not forwarded and reported
  `/doctor`. Without parameter that, default provider that applies.
- **Provider menu interactive** — `keya provider` opening menu arrow <kbd>↑</kbd><kbd>↓</kbd>:
  list, add, use, change model, delete, change name, change API key,
  tes connection (latensi + count model), segarkan list model, cari model
  across provider, backup/pulihkan config, validation config.
- **Wizard add provider** — name → baseURL → API key (input tersembunyi)
  → model (ambil list from provider then saring with ketikan, or
  type manual) → summary before save.
- Many provider sekaligus in one config. `/models` showing
  model **all provider** grouped per provider (from cache
  `models[]` config, without menembak network when opened; refresh
  per provider exists inside picker) — picking model provider other
  moves provider active at once and stored. Filter menyaring
  name model and name provider. `/model <name>` existing in provider
  other also moves; name same in some provider denied as
  ambiguous, form `/model <provider>/<model>` got if not
  clashing with name model ber-slash. `/provider` still exists.

### Resilience & quota

- **Failover provider automatic** — after retry transient provider
  main habis (408/425/429/5xx/network putus), request that same
  tried to fallback provider next per urutan config
  `fallbackProviders` (array name; set also via picker
  `/fallback` without argument in terminal — see urutan now,
  add/delete/rising-falling, provider active marked, stored
  config — or `/fallback nama1,nama2`, kosongkan `/fallback off`, env
  `KEYA_FALLBACK_PROVIDERS` pisah comma wins). Cadangan use
  model + key miliknya yourself. Note honest shown in turn
  (moves from X to Y + reason) and box done names provider
  that really melayani. Failover only for remaining turn that:
  `activeProvider` in config **not** overwritten silently, turn
  berikut start again from provider active pilihanmu. Error permanen
  (400/401/403/404, mis. key wrong/model missing) not
  failover — stopped honest. Failover terjadi in limit request
  model: tool that already ran not repeated, history tool still
  berpasangan. Name backup that unknown/same with active
  skipped and reported `/doctor` + `/fallback`.
- **Combo models** — list model named (may across provider)
  with strategy, created/changed/deleted via picker `/combo` in
  terminal (name → strategy → member from katalog model; Enter
  add/delete member, Ctrl+D delete combo after confirmation)
  or pipe: `/combo create <name> <fallback|rotation|vote>
  <provider/model,provider/model>`, `/combo list`,
  `/combo pakai <nama|off>`, `/combo strategi <name> <strategi>`,
  `/combo delete <name>`. Tersave config `combos` + `activeCombo`
  (max 20 combo, 8 member); combo active also appears as
  option in `/models` (marked combo + strategy) and header/
  status showing combo + model that melayani (elipsis muat 40
  column). Picking model/provider normal mematikan combo; env
  `KEYA_MODEL`/`KEYA_PROVIDER` wins over combo session that
  (stated in `/combo` + `/doctor`). While combo active, rantai
  anggotanya menggantikan `fallbackProviders`. Member provider
  terdelete/incomplete/model missing in list stored
  provider marked honest and skipped when runs; combo without
  member that can used denying request with msgs clear,
  not silently use provider other. Akuntansi `/cost` still
  per member that really answering, budget still
  stops. Strategy:
  - `fallback` — member first failed transient (408/425/429/
    5xx/network, after retry), over limit token bermakna
    first 60 s, or modelnya missing in server (404) →
    member berikut in turn that same, without repeat tool
    that already done. Limits token first moves member
    automatic (not held back prompt interactive) while still exists
    member berikut; member last that slow still memicu
    prompt continue/change/cancel like normal.
  - `rotasi` — each turn start from member next
    taking turns (state per session, start member first when session/
    aktivasi; turn failed not mengacaukan urutan), failed
    transient in the middle turn continue to member berikut
    melingkar. Subagent not memajukan rotation.
  - `vote` — only answer text short (≤4000 chars) without
    tool that divote: member first asked with tool like
    normal; if it asking tool or its answer long, vote
    not running and turn normal. If text short, member
    other (max 5 total, minimal 2) asked no tools secara
    parallel and votes majority deterministik wins (seri:
    member most start; without majority stated honest). Tool
    from answer vote not ever run. **Cost tokens
    roughly sebanyak member that asked** — stated when
    aktivasi, in list/picker, and in note turn before
    request extra sent; all member logged in `/cost`
    (label `combo-vote`), budget habis = vote extra not
    sent. Vote not running in subagent/lane swarm.
  Goal explicitly subagent/`/review` (provider/model
  definition or argument) wins over combo parent; without goal
  explicitly child also rantai fallback combo.
- **Tahan network putus (REPL)** — prompt that failed sent
  because network diantre persistent in `~/.keya/queue.json`
  (mode `0600`, max 20 prompt): status queue visible, list/
  cancel via picker `/queue` without argument in terminal (Enter
  detail, Ctrl+D cancel after confirmation, including turn
  disconnected that waiting continue automatic) or
  `/queue cancel <nomor|id|semua>`, try
  now `/queue kirim`. Probe connection light (`GET /models`)
  with backoff berlipat 5→60 s (save baterai/kuota);
  prompt sent automatic begitu connection returns. Queue selamat
  antar restart, tapi prompt from folder other not sent
  automatic from folder that wrong. Turn that putus in the middle
  (tool already ran) continued automatic from history logged —
  tool done not dieksekusi again; manualnya `/queue lanjut`. Tool
  that its status unknown (process down in the middle execution)
  asked first then marked honest in history, not ditebak
  and not repeated silently. Limits honest: prompt bergambar and
  delegasi agent not diantre (cannot direplay complete); mode
  headless `keya run`/dashboard not mengantre — error network
  reported as-is. Disable queue: `offlineQueue: false`
  or `KEYA_OFFLINE_QUEUE=0`.
- **Mode save kuota (budget tokens session)** — down by default.
  Set via config `tokenBudget`, env `KEYA_TOKEN_BUDGET`, or
  `/budget <number>` (stored; `/budget` showing remaining,
  `/budget off` mematikan). Remaining budget shown in box done,
  status bar/line, and `/cost`. In ≥80% exists warning once per
  session + kompresi history agresif once per turn (ringkasannya
  yourself use token once — stated in note). Budget exhausted:
  in REPL asked first (continue only turn that over izinmu),
  non-interactive stopped honest before request next — not
  silently continue boros. Hitungan use total tokens session
  `/cost` (usage asli provider, perkiraan marked if provider
  not sending usage); `keya run` counting per process run that.

### One-shot & headless

- `keya run "<prompt>"` running one turn non-interactive
  (write/bash needs `--yolo`). Prompt can from stdin:
  `echo "..." | keya run` or `keya run -`.
- `keya run --json "<prompt>"` mencetak **one objek JSON** result in
  stdout (`ok`, `response`, `provider`, `model`, `tools`, `todos`,
  `usage`, `tokens`, `notes` (including note failover/budget), `sessionFile`; failed: `ok:false` + `error` + `notes`) —
  note other pergi to stderr, so safe dipipa to `jq`/script.
- Notice version new in REPL: check registry npm max once
  sehari in latar, one lines, not menghalangi; disable with
  `updateCheck: false` in config or `KEYA_UPDATE_CHECK=0`.

### Sessions

- **`/doctor`** (also `keya doctor`) — health check
  config/provider/skills/agent/hook/MCP/Node/git/project folder:
  config readable/valid, provider active exists, baseURL valid, provider
  can contacted + count model, model active exists in list, apiKey
  filled (not ever dicetak), skills/agent/hook/server MCP
  installed + status trust-nya, version Node, folder project can
  written, git available. Doctor not changing file/config what even
  and not starts server MCP, tapi it contacting provider
  (`GET /models`) and running `git --version`. Offline shown
  as warning honest, not verdict broken.
- **`/cost`** — rincian tokens session per model+provider (request, in,
  out, total, and token from provider cache if provider
  melaporkannya); usage asli provider if exists, perkiraan marked if
  not. Persistent per session (also `/resume`). Without price money — rates
  each model/provider unknown keya.
- **`/context`** — estimate pemakaian context request next per
  category separate (system prompt core, rules, indeks skill, indeks
  agent, instructions project, todo/summary, instructions swarm, history,
  tool_call arguments, tool results, tool schema default + tool schema MCP
  that servernya currently runs, image; ~4 char/token, image ~1.000
  tokens/image — number rough and stated estimate; pruning history
  send and hematnya stated, server MCP that not yet start indeed
  not sending schema). If `contextWindow` diisi in config provider (or
  `contextWindows` per model), persen terhadap window + warning
  kisaran 40%/60% also shown; without that persen not dikarang.
- Session stored automatic, `/sessions` and `/resume` without argument
  in terminal interactive directly opening picker session (menu arrow +
  type to filter, patterns `/models`): Enter opening session terselect,
  Ctrl+D/Delete menghapusnya after confirmation picker (judul +
  date stated) then list refresh in place, Esc cancel. In
  pipe/non-TTY keduanya still list text numbered berpaging (8 per
  page, `n`/`p` moves page, `d<nomor>` delete). From slash: `/sessions delete
  <nomor|id>` atau `/sessions delete all` (confirmation y/n, runs
  also in pipe). Session that currently active cannot deleted from
  in dirinya; file session + sidecar `.meta`/`.cost` really
  terdelete from disk.
  `/sessions cari <kata>` (or `/sessions <kata>`) menyaring session
  stored from its content; `/sessions ekspor [md|json] [path]`
  mengekspor session active to file project (markdown readable or JSON
  terstruktur, without system prompt and base64 image).
  File session saving snapshot history per turn: `/rewind [n]`
  mundur n turn conversation (see
  [Rewind, goal & review](#rewind-goal--review)).
- **`/goal <condition>`** — loop turn until model declared done
  (lines `GOAL_DONE`) and command `--check` (if exists) exit code 0, with
  limit iterations + budget tokens.
- **`/review [--thermos] [provider/model]`** — review read-only
  `git diff` (staged + unstaged) by provider/model kedua from
  config if exists. `--thermos` running two reviewer parallel
  (rubrik kebenaran/keamanan: devex-breaking, feature-flag leak,
  intended-breakage; rubrik code-quality: file >1k lines
  presumptive blocker, spaghetti, code-judo) then sintesis dedupe.
- History input persistent (arrow ↑/↓ antar session), Tab melengkapi slash
  command, lines that diketik in the middle turn diantrekan rapi.
- Notifikasi Termux when turn done (if `termux-notification` exists),
  salin answer last to clipboard with `/copy`.



## Skills

Skill is instructions work stored that can used again: one folder
contains `SKILL.md` with frontmatter sederhana.

```markdown
---
name: rapikan-commit
description: Usage saat user minta commit dirapikan atau msgs commit ditulis ulang.
---

# Rapikan commit

1. Baca `git status` dan `git diff` dulu.
2. Kelompokkan perubahan per topik, satu commit per topik.
3. Commit messages: awalan jenis perubahan + ringkasan satu lines.
```

- **Location** — global in `~/.keya/skills/<name>/SKILL.md`, special project
  in `.keya/skills/<name>/SKILL.md` (project wins if name same and
  by default directly active; can disabled in `/trust`, and in
  mode strict new active after `/trust skills/<name>` — before that
  not in indeks and not overwrites skill global; its status shown
  in `/skills`).
  Max 200 skill indexed, `SKILL.md` max 256 KB; that problematic
  (too large, symlink points to out folder skills) skipped and
  reported in list skill.
- **Muat save tokens** — system prompt only loading indeks concise
  (name + deskripsi pendek). If tugasmu matches with deskripsi sebuah
  skill, keya memanggil tool `load_skill` before bekerja and mengikuti
  its content; skill that same not loaded again in one session. You also
  can loading manual via `/skills` (picker arrow + type to filter:
  Enter opening detail contains pratinjau content, from sana muat skill
  or tampilkan content full; Ctrl+D delete skill **global**
  after confirmation berbawaan Cancel — skill project not deleted
  from picker) or `/skills <name>`.
- **Install skill** — from CLI:

  ```sh
  keya skill add ./folder-skill-saya
  keya skill add https://example.com/repo-skill.git
  keya skill list
  keya skill remove rapikan-commit
  ```

  Repo git that contains many skill (in root or subfolder one level)
  will menawarkan option. Folder `.git`/`node_modules` not also
  tersalin, total max 5 MB, name duplikat denied except `--force`.
  Source git only `https://…`, `ssh://…`, or `git@host:path` —
  schema other (`http://`, `git://`, `file://`, transport helper
  `ext::…`) and awalan `-` denied before git dipanggil; folder local
  still may. Host clone required **publik** (anti-SSRF that same
  with `web_fetch`): address private/local and hostname that
  resolve to address private denied before git dipanggil.
  `SKILL.md` berupa symlink denied without reading targetnya.
  Clone dibatasi **while download**: max 50 MB and
  120 s — over limit, process git dibunuh and folder
  temporary cleaned, missing skill setengah installed.
- **Disuruh install yourself** — inside session you also can menyuruh keya
  directly, e.g.: *"install skill from folder `./skill-baru` then
  use for task this"* or *"install skill from
  https://example.com/repo-skill.git"*. Keya use tool
  `install_skill` (tunduk gate permission like tool write other: mode `ask`
  asking persetujuanmu first, `--plan` denying), then skill barunya
  directly can loaded without restart.
- Content skill is context/instructions work from file lokalmu yourself —
  not permission tool. Gate `ask`/`plan`/`yolo` still applies as-is.

## Custom commands & rules

### Custom commands

One file markdown = one slash command. File content is template
prompt; name file (without `.md`) is name command-nya:

```markdown
<!-- .keya/commands/periksa.md -->
---
description: Periksa file dengan fokus tertentu
argument-hint: "[file] [fokus]"
mode: plan
---

Periksa $1 dengan fokus $ARGUMENTS. Read filenya dulu, laporkan temuan
per tingkat keparahan, jangan mengubah apa pun.
```

Then in REPL: `/periksa app.js keamanan` — or once runs:
`keya run "/periksa app.js keamanan"`. Name example this sengaja not
name builtin: `/review` already used command default review diff,
and custom command named same with builtin not will ever
runs (builtin wins, marked in `/commands`).

- **Location** — project in `.keya/commands/<name>.md`, global in
  `~/.keya/commands/<name>.md`; project wins if name same and
  default directly active — that disabled/untrusted (mode strict)
  not overwrites command global named same. Name
  only huruf/number/`-`/`_`. Name that clashing with builtin
  (`/help`, `/model`, …) kalah: builtin that runs, and `/commands`
  menandai bentroknya. List complete + status: `/commands` (in
  terminal picker arrow + type to filter: Enter running command
  terselect exactly like mengetik slash-nya, argument asked first
  if command use `argument-hint`/`$ARGUMENTS`/`$1`–`$9`;
  command clashing builtin or version project that untrusted
  denied with msgs clear; pipe list text).
- **Placeholder** — `$ARGUMENTS` = seluruh argument as-is,
  `$1`–`$9` = argument posisional (argument berkutip `"dua kata"` counted
  one; that missing so empty). Template without placeholder still
  receiving argument: ditempel in final prompt, not missing silently.
  Token `@file` in template still diekspansi like prompt normal.
- **Frontmatter** (all opsional) — `description` and `argument-hint`
  for list `/commands`; `model` and `mode` (`ask`/`plan`/`yolo`)
  applies to turn command that only then restored (mode not
  valid denied, not silently runs in mode other). Mode command
  only may **menurunkan** permission relatif mode session when this
  (`plan` < `ask` < `yolo`): command `mode: yolo` in session `plan`/`ask`
  still runs in mode session with note honest, not ever
  menaikkan permission; `agent`
  mendelegasikan prompt result substitusi to subagent named that
  (see [Subagent & hooks](#subagent--hooks)) — `model` command
  wins over model definition agent for turn that, `mode` inherited
  child. Agent not found / agent project disabled or not yet
  dipercaya in mode strict = command denied honest, not running
  as prompt normal.
- Box `You` showing that you type (`/periksa app.js keamanan`),
  history session saving prompt result ekspansi.

### Rules

Instructions work that always also, without need repeated each session:

```markdown
<!-- ~/.keya/rules/gaya.md — tanpa paths: selalu active -->
Jawab ringkas dalam Bahasa Indonesia. Commit message satu lines.
```

```markdown
<!-- .keya/rules/js.md — path-scoped -->
---
paths:
  - "**/*.js"
  - "src/**/*.ts"
---

Tanpa semicolon. Fungsi baru wajib ada test-nya.
```

- **Without `paths`** — rule always active: its content in system prompt
  each turn.
- **With `paths`** — rule path-scoped: disuntikkan to context when
  tool (`read_file`/`write_file`/`edit_file`/`list_dir`/`grep_search`)
  menyentuh file that matches with glob-nya, **once per session per
  rule**, dilampirkan to tool results that so that model reading-nya before
  steps next (only after tool that sukses; path
  dinormalisasi, absolut inside project matches, outside project
  not). `paths` may list YAML, list comma
  (`paths: "**/*.css, **/*.scss"`), or inline (`paths: ["**/*.md"]`).
  Glob mendukung `**`, `*`, `?`, `{a,b}`; patterns without `/` (mis. `*.md`)
  matches with basename in folder any.
- **Location** — project `.keya/rules/<name>.md`, global
  `~/.keya/rules/<name>.md`; project wins if name same and default
  directly active — that disabled/untrusted (mode strict) not
  overwrites rule global named same, max 64 KB per file. List +
  status: `/rules`.
- Content rule is context/instructions work, not permission tool — gate
  `ask`/`plan`/`yolo` still applies as-is.

### Trust: command, rule, agent, hook, skill, instructions & project MCP server

> File in `.keya/` milik project — plus `AGENTS.md`/`KEYA.md` in root
> project — is prompt/code third-party: repo asing can
> menyelipkannya. Trust-nya two layers: item **prompt** (command,
> rule, agent, skill, instructions) secara **default directly active**
> (option pemilik: awalan startup clean), while item
> **execution** (hook, server MCP) **always required permission once per
> hash content** before runs/in-start — prompt concise one lines when
> first used, non-interactive not running-nya. Instructions
> repo asing still also membentuk perilaku model, so do not open
> repo that not you kenal, or enable mode strict below.

- `/trust` without argument in terminal interactive = picker item
  project that currently active (arrow + type to filter, grouped per
  jenis): Enter or Ctrl+D mencabut permission item terselect after
  confirmation berbawaan Cancel that showing detailnya — command
  hook, command/URL MCP (credentials redacted, value env/header
  not shown) — then list refresh in place. In
  pipe/non-TTY `/trust` still list all item project grouped
  per jenis + its status (`active` / `dimatikan` /
  `belum diizinkan (eksekusi)` / `untrusted` in mode strict) +
  way mengubahnya. Startup only
  showing one lines concise
  if exists item execution that not allowed yet (or item what even in
  mode strict).
- Disable per item or all: `/trust matikan <jenis>/<name>`,
  `/trust matikan semua`. Item that disabled not active in mode
  any until `/trust nyalakan <jenis>/<name>` / `nyalakan semua`.
- **Mode strict** (`/trust ketat`, config `trustProject: false`, or
  env `KEYA_TRUST_PROJECT=0`): item prompt even not active before
  allowed explicitly per **hash file content** in `~/.keya/trust.json`
  (mode `0600`); content changed = tanya again, startup showing one
  lines concise, pipe/non-interactive denying that untrusted.
  Hook/MCP required permission per hash in mode any. Back to default:
  `/trust bawaan`. For server MCP hash-nya per entry server.
- Permission per name still can: `/trust <name>`, `/trust commands/<name>`,
  `/trust rules/<name>`, `/trust agents/<name>`, `/trust hooks`,
  `/trust skills/<name>`, `/trust instruksi/AGENTS.md` (alias
  `/trust AGENTS.md` / `/trust agents-md`, begitu also `KEYA.md` /
  `keya-md`), `/trust mcp/<name>`, `/trust semua`. Form tunggal
  jenisnya (`/trust command/<name>`, `rule/`, `agent/`, `skill/`)
  also got, and name may without akhiran `.md`. Name that
  ambiguous denied with list kandidatnya — sebut complete
  `<jenis>/<name>`. Symlink that points to out its folder always
  denied.
- `/trust longgar` is alias old `/trust bawaan` (back to two
  layers: prompt active, execution still permission per hash) — still got
  so that kebiasaan old not putus, tapi that diajarkan in help
  is `bawaan`.
- File global in `~/.keya/` milikmu yourself, not need trust.

## Subagent & hooks

### Subagent

One file markdown = one definition agent. File content is system
prompt agent; frontmatter-nya opsional:

```markdown
<!-- .keya/agents/reviewer.md -->
---
description: Review kode, read-only
model: nama-model-cepat
tools: [read_file, grep_search, git_diff]
---

Kamu reviewer kode. Read file yang disebut, cari bug dan risiko
keamanan, laporkan temuan per tingkat keparahan. Jangan mengubah apa
pun.
```

Model parent mendelegasikan via tool **`spawn_agent`**
(`{agent?, task, model?}`) — or you via custom command
berfrontmatter `agent: reviewer`. Child runs with **context clean**
(system prompt definition + task only, not seeing conversation parent)
and parent only receiving **report final + summary steps/tokens**,
so context parent still ramping.

- **Location** — project `.keya/agents/<name>.md`, global
  `~/.keya/agents/<name>.md`; project wins if name same. `name`
  frontmatter wins over name file. List + status trust: `/agents`.
  Agent terpercaya dikenalkan to model in system prompt.
- **Frontmatter** — `description` for list/indeks; `provider`
  (name provider in config) and `model` picking provider/model child
  (argument `model` when spawn wins over keduanya); `tools` is
  **allowlist** tool child (list YAML/comma/inline; `tools: []` = without
  tool same once; name tool asing = error honest, spawn denied).
  Without `tools` — and without definition agent same once (`spawn_agent`
  only with `task`) — child use **tool default safe** read-only:
  `read_file`, `list_dir`, `glob`, `grep_search`, `git_status`,
  `git_diff`, `list_skills`, `load_skill`, `web_search`, `web_fetch`,
  `ask_user`.
- **Security** — `spawn_agent` always dicabut from child (**depth
  max 1**, ditegakkan in list tool and when execution, allowlist even
  cannot mengembalikannya). Gate permission + mode session **inherited**:
  mode `plan` parent = child read-only, mode `ask` = tool write child
  still ask permission (berlabel `[subagent <name>]`). Agent project
  default active as prompt (disabled/untrusted in mode
  strict denied), but definition project that mengalihkan
  provider/model or carrying tool dangerous (`bash`, `write_file`,
  `edit_file`, `multi_edit`, `install_skill`, `todo`, tool MCP)
  required permission once per hash when spawn, with goal shown.
  Global without trust.
- **Cost** — tokens child in `/cost` as lines separate berlabel
  `subagent:<name>`, persistent per session like lines parent.

### Automatic swarm mode (`/swarm`)

`/swarm on` menyalakan mode swarm (stored in config as
`"swarm": {"enabled": true, "maxAgents": 5}`; `/swarm <2-10>`
mengatur max lane parallel, default 5; `/swarm off` mematikan; env
`KEYA_SWARM=0|1` and `KEYA_SWARM_MAX_AGENTS` wins when start).
Header/status showing `swarm ≤N` while active.

When active, each task assessed from prompt-nya:

- **Task large/terbagi** (list numbered, many bidang stated,
  audit/analisis menyeluruh, prompt long multi-part) — Keya
  berperan **koordinator**: membagi task so lane that not
  tumpang tindih (kontrak file/bidang clear per lane), memanggil
  `spawn_agent` for all lane **sekaligus in one response**
  sehingga lane dieksekusi **parallel** (max `maxAgents` bersamaan,
  sisanya queue), then menyintesis its result and memverifikasi claim
  important yourself before report final. Progres each lane shown
  concise (`swarm lane <name>: mulai/done/failed`); prompt permission
  lane diserialisasi one by one with label `[lane <name>]`;
  gate/mode same with parent; **Ctrl+C cancelling all lane**;
  **budget tokens session applies gabungan** all lane; lane that
  failed reported as-is and not membunuh lane other.
- **Task small** — dikerjakan directly without subagent so that not
  boros token, and that declared in start turn.

Kontrak handoff lane: report final lane required lines
`Verification: <live-verified|test-verified|typecheck-only|blocked|failed>`
plus `Evidence:` (command -> output) for category tertinggi —
without bukti lowered, `phone-verified` denied from lane (only
hak user), and report koordinator not mengklaim more tinggi
from category lane. Number lane written `Measure: label = value |
cmd: command ukur` and diverifikasi again only if perintahnya
read-only allowlist and lolos gate permission bash; drift marked.
Failure lane diklasifikasi (timeout/provider-error/tool-error/
context-exhausted/permission-denied/unknown) with saran retry
baku; retry automatic sengaja missing.

Without definition `.keya/agents` even lane generik still runs; agent
terdefinisi used if matches with bidang lane. Some
`spawn_agent` in one response model also dieksekusi parallel in
mode this (argument `lane` giving name lane-nya).

### Hooks

Commands shell that runs at event session, didefinisikan in
`.keya/hooks.json` (project) and/or `~/.keya/hooks.json` (global) —
keduanya runs, global first then project:

```json
{
  "hooks": {
    "SessionStart": [{ "command": "echo session mulai >> .keya/hook.log" }],
    "PreToolUse": [
      { "matcher": "bash", "command": "./cek-bash.sh", "timeout": 5 },
      { "matcher": "^(write|edit)_file$", "command": "./cek-tulis.sh" }
    ],
    "PostToolUse": [{ "command": "./catat-tool.sh" }],
    "Stop": [{ "command": "echo giliran done >> .keya/hook.log" }]
  }
}
```

- **Event** — `SessionStart` once per session before turn first;
  `PreToolUse` before tool runs; `PostToolUse` after tool that
  really runs; `Stop` in final each turn (payload carrying
  `status`: `done`/`failed`/`dibatalkan`/`batas-steps`). Hook also
  applies to tool subagent.
- **`matcher`** (Pre/PostToolUse only) — patterns name tool: glob sederhana
  if contains `*`/`?` (`write_*`), besides that regex
  (`^(write|edit)_file$`); without matcher = all tool.
- **Blokir PreToolUse** — exit nonzero, or stdout JSON
  `{"decision":"block","reason":"..."}`: tool not running and alasannya
  disampaikan to model as-is. Hook that **timeout/error not
  memblokir and not menjatuhkan session** — only blokir explicitly that
  stops tool; kegagalannya dicatat as note honest.
- **Input stdin** — JSON `{event, tool, args, cwd, session_id, mode}`
  (PostToolUse extra `result` concise + `is_error`; Stop extra
  `status`). `args` diringkas: value large cut, field named
  secret (`apiKey`, `token`, …) disembunyikan — API key not ever
  forwarded to hook, including via environment.
- **`timeout`** — s, default 10, max 60. Commands runs via
  `/bin/sh -c` in folder project.
- **Trust execution** — `hooks.json` project is code pihak
  ketiga: required permission once per hash content before runs, in mode
  default maupun strict (prompt concise when first used;
  non-interactive and mode `plan` not running-nya). Global
  milikmu yourself directly runs, except in mode `plan`. List +
  status: `/hooks`; `/doctor` also showing hook/agent installed + status trust-nya
  + status trust-nya.

## Rewind, goal & review

### `/rewind [n] [--files]`

File session (`~/.keya/sessions/*.json`) saving snapshot history msgs
per turn user (format v3: `{version, messages, snapshots, branch?}`
with snapshot berupa offset to history, not salinan complete — size
file ~size history; max 50 snapshot last). List session read
from sidecar `.meta` without mem-parse full each file. Session format old
(v2 and array msgs polos) still
can in-`/resume` — snapshotnya lowered from limit msgs user, then
termigrasi aditif when stored again.

- `/rewind` without argument in terminal interactive opening picker
  point rollback (turn snapshot conversation + checkpoint file
  this folder; Enter picking point, then confirmation names time
  point + cakupan that dikembalikan — conversation only or at once
  rollback file — berbawaan Cancel; cancel not changing what even).
  `/checkpoint daftar` and `/rollback` without argument opening picker that
  same. In pipe `/rewind` mundur 1 turn; `/rewind 3` mundur 3
  turn in any. `n` not
  valid or over start session denied honest, nothing changed.
  Token session that already used not back.
- File **not** ever in-rollback silently. If exists checkpoint
  bersesuaian (checkpoint manual that created in point goal, or
  checkpoint automatic pre-image turn that rewound), terminal
  interactive menawarkannya; in pipe rollback file only terjadi with
  flag explicitly `/rewind [n] --files`. In mode `plan`, `--files`
  denied (read-only). Without checkpoint bersesuaian, that stated
  as-is — create `/checkpoint` before turn risky.
- File session old that created as branch still can loaded
  via `/resume` (label `[branch <name>]` in picker); creating
  branch new already missing.

### `/goal <condition> [--check "<command>"] [--max N]`

Loop turn for one condition done, e.g.
`/goal semua tes hijau --check "npm test" --max 5`:

- Done only if model ends answer with lines exactly
  `GOAL_DONE` **and** command `--check` (if exists) exit code 0. Check
  failed forwarded its output to iterations berikut; check passed without
  `GOAL_DONE` also not yet enough.
- Limits: `--max N` iterations (default 10, max 50) and budget tokens
  loop 200.000 tokens session (set `KEYA_GOAL_TOKEN_BUDGET`). Status
  shown in lines status (`goal <iterasi>/<maks>`) and each iterations
  dicatat. <kbd>Ctrl</kbd>+<kbd>C</kbd> stopped clean.
- Commands check via gate permission that same like `bash`: mode
  `ask` interactive asked once, `ask` non-interactive denying
  honest (use `--yolo`), mode `plan` denying `--check`.
- `/goal` without argument = status goal active/last, `/goal clear`
  menghapusnya. Result final always honest: reached, mentok iterations,
  check failed, mentok budget tokens, or cancelled.

### `/review [provider/model]`

Review read-only over `git diff` staged + unstaged by subagent
context clean: tool-nya dibatasi allowlist read-only
(`read_file`/`list_dir`/`glob`/`grep_search`/`git_status`/`git_diff`)
and gate-nya dipaksa `plan` in all mode — file not changed, and
mode `plan` still may running review.

- Without argument, provider kedua from config (with modelnya) used
  if exists — cross-model real. One provider only = model that
  same with context clean, dilabeli honest **not cross-model**.
- `/review provider/model` picking explicitly; segmen first that
  not name provider considered name model complete in provider active
  (name model often contains `/`).
- Repo clean reported "missing diff" without memanggil model;
  not repo git denied honest. File untracked not in diff and
  stated; file secret (`.env`/key) dikecualikan from diff and
  stated, its content not sent to provider reviewer. Large diff
  cut (max 60.000 chars) with note.
- Temuan numbered tingkat keparahan `[TINGGI]`/`[SEDANG]`/`[RENDAH]`,
  in history as msgs assistant so that turn berikut can
  menindaklanjutinya; cost in `/cost` berlabel `review`.

## MCP & worktree

### MCP server (`.keya/mcp.json` + `~/.keya/mcp.json`)

Keya can use tool from server eksternal via protokol MCP:
stdio (JSON-RPC 2.0 newline-delimited) or streamable HTTP
(`{ "url": "https://...", "headers": {...} }`, response JSON/SSE,
session id forwarded, redirect denied so that header not bocor
to host other). Config project in `.keya/mcp.json`, global in
`~/.keya/mcp.json` (project wins if name same after
dipercaya — while untrusted version global senama still active;
permission per hash managed in `/trust`):

```json
{
  "servers": {
    "catatan": {
      "command": "node",
      "args": ["server-catatan.js"],
      "env": { "CATATAN_DIR": "/data/catatan" },
      "timeout": 30
    }
  }
}
```

- `command` + `args` run directly without shell; `env` opsional
  forwarded to server; `timeout` per panggilan in s (default
  30, max 300). Entri broken skipped + reported in `/mcp`, server
  other still runs.
- Tool server terekspos to model as `mcp__<server>__<tool>`
  (name disanitasi to huruf/number/`-`/`_`), schema parameternya from
  `inputSchema` server. Server in-start malas (turn first that
  membutuhkannya or `/mcp`), handshake `initialize` +
  `notifications/initialized` + `tools/list`, then `tools/call`.
- **Gate permission same like tool write**: mode `ask` prompt per
  panggilan (name tool + argument shown), mode `plan` **denying
  all tool MCP** — server eksternal cannot dibuktikan
  read-only, so diperlakukan dangerous secara default — and
  `run` non-interactive denying without `--yolo`.
- **Trust execution**: server project is command third-party;
  required permission once per hash entry config before in-start, in mode
  default maupun strict (config changed = permission again; that disabled
  not in-start). Global milikmu yourself, without trust. In mode
  `plan` server not in-start same once.
- **Env child clean**: only variabel basic (`PATH`, `HOME`, `LANG`,
  `TERM`, `TMPDIR`, `USER`, `SHELL`) + `env` explicitly config.
  API key provider not ever bocor to server MCP.
- Server down/error/timeout reported honest as error tool,
  session not falling; panggilan berikut trying start again. Process
  server cleaned when keya out. `/mcp` without argument in
  terminal opening picker server + status trust/OAuth (Enter action
  kontekstual: login OAuth if not yet login, logout after
  confirmation if already login, or see detail; server project
  untrusted not in-start and not ditawari login; pipe:
  list text); `/doctor` checking config + status trust server
  MCP without starts server-nya (cakupan lengkapnya in part Session).
- Subagent only receiving tool MCP that stated explicitly in
  allowlist `tools:` definisinya (name full `mcp__<server>__<tool>`);
  tool default safe not loading MCP.
- **OAuth 2.1 for streamable HTTP** — server that asking login
  diaktifkan with `"oauth": true` in entry server (or objek
  `{ "clientId": "...", "clientSecret": "...", "scopes": [...],
  "redirectPort": 8765 }` for client that didaftarkan manual;
  `redirectPort` menetapkan port callback loopback still).
  `/mcp login <name>` running discovery Protected Resource
  Metadata (from header `WWW-Authenticate` or `.well-known`,
  resource required matches with URL server) + metadata authorization
  server, dynamic client registration if server mendukungnya,
  then authorization code + PKCE S256 (server without S256 denied)
  with parameter `resource`. URL otorisasi opened in browser
  perangkat (Termux: `termux-open-url`) and always shown;
  in terminal interactive redirect to `127.0.0.1` got
  automatic, in path manual tempel URL redirect complete with
  `/mcp login <name> <url>` (state terverifikasi; login waiting
  applies 10 min). Token + refresh token stored 0600 in
  `~/.keya/mcp-oauth.json` (outside repo), refresh running
  automatic when token expires or server membalas 401
  (rotation refresh token stored; `invalid_grant` membersihkan
  token and asking login again), and tantangan 403
  `insufficient_scope` directed to login again with scope new.
  `/mcp logout <name>` mencabut token — revokasi to server if
  endpoint-nya exists, plus delete local. Status OAuth shown in
  `/mcp` and `/doctor`. Limitsnya: endpoint OAuth required https
  (http only loopback), redirect at request metadata/token
  denied, `"oauth"` must not bersamaan header `Authorization`
  statis, login denied in mode `plan`, and trust execution server
  project still required permission per hash before request what even
  (discovery and revokasi including; logout server untrusted
  only delete token local). Login interactive not ever
  started silently in the middle panggilan tool — 401 without token
  menghasilkan error that mengarahkan to `/mcp login <name>`.

### Worktree (`/worktree` + subagent isolation)

- `/worktree new <name>` creating git worktree in
  `.keya/worktrees/<name>` with branch `keya/<name>`, from `HEAD`
  (changes not yet commit in folder main not also). Name
  divalidasi strict (huruf/number/`-`/`_`/`.`, without `../`/spasi).
  Name/branch that already exists denied honest; not repo git denied.
  Addkan `.keya/worktrees/` to `.gitignore` so that folder main
  not visible dirty.
- `/worktree list` mendaftar worktree Keya + branch + status
  clean/dirty. `/worktree rm <name>` denying worktree dirty without
  `--force`; branch only deleted with `--branch` explicitly
  (`git branch -d` — branch not yet merge kept + reported,
  not dipaksa). Mode `plan` denying `new`/`rm`. Session main not
  ever bercd. `.keya`/`worktrees` berupa symlink
  (points to out project) denied in `new`/`list`/`rm` — worktree
  only in `.keya/worktrees` inside project.
- **Isolasi subagent**: tool `spawn_agent` with
  `isolation: "worktree"` running child in worktree new
  (`.keya/worktrees/sub-<agent>-<acak>`, branch `keya/...`): cwd child
  = worktree, tool file child terkurung in sana by guard path that
  same, `bash` child start in sana (bash still shell full — its limits
  sejauh mekanisme existing). Report child names path + branch;
  worktree **not deleted automatic** — you that meninjau, merge,
  then `/worktree rm <name>`. Creating worktree is action write:
  mode `plan` denying, mode `ask` interactive asking permission once,
  non-interactive denying without `--yolo`. Allowlist tool child still
  applies (agent without definition still read-only, walau terisolasi).

## Search internet

Keya has akses internet via two tool, without API key and without
dependensi extra:

- **`web_search`** — mencari in web and mengembalikan list result
  (judul, URL asli, snippet). Usage for info terkini, dokumentasi,
  or mencari source skill/repo, e.g.: *"search skill caveman in
  internet then install"*.
- **`web_fetch`** — fetching content page `http`/`https` as text
  readable (script/style/navigasi discarded, max ~12.000 chars with
  marker if cut).

Keya cites URL source in its answer, and if pencarian failed it
melaporkan kegagalannya as-is — result not dikarang.

- **Permission** — in mode `ask` and `plan` each panggilan
  `web_search`/`web_fetch` asking persetujuanmu first (query/URL shown
  in prompt permission; web mengakses internet, so `plan` not free);
  `plan` non-interactive denying, `yolo` directly runs. Answering `a`
  only menyalakan auto category web while this session, not category other.
- **Anti-SSRF** — address private/local/reserved (`127.0.0.1`, `10/8`,
  `172.16/12`, `192.168/16`, link-local, CGNAT, `localhost`, `*.local`,
  IPv6 loopback/ULA/link-local/mapped, and sejenisnya) denied before
  fetch, including hostname that resolve DNS to address private and goal
  redirect (diikuti manual max 5 hop, each hop divalidasi).
- **Disable** — `"webSearch": false` in `config.json` or
  `KEYA_WEB_SEARCH=0`; kedua tool missing from list and keya not
  again mengaku has akses internet.
- **Limits honest** — pencarian use endpoint HTML publik search engine
  (Bing, then DuckDuckGo as fallback), not API official. Format
  page result can changed and akses can diblokir/dibatasi
  sewaktu-time by penyedianya; from network tertentu endpoint can
  not terjangkau same once. Halaman that needs JavaScript/login
  maybe not menghasilkan text readable via `web_fetch`.

## Choice questions

If exists decision that indeed milikmu — option feature, pendekatan,
confirmation direction — keya not guess: it memanggil tool `ask_user` and
its question shown as box tanya inside box turn (in
dashboard: in panel EKSEKUSI). One question per panggilan, 2–8 opsi
konkret, always exists opsi **Other…** for answer free except model
mematikannya.

Selectan tunggal (radio) — arrow <kbd>↑</kbd><kbd>↓</kbd>/j/k, Enter picking, number directly
picking:

```
╭─ ? keya asking ───────────────────────────────╮
│ Usage pendekatan yang mana?                      │
│ ❯ (•) 1. Cepat  — patch minimal                  │
│   ( ) 2. Rapi   — refactor sekalian              │
│   ( ) 3. Lainnya…  — isi jawaban sendiri         │
│ ↑↓ gerak · Enter select · angka langsung · Esc cancel │
╰──────────────────────────────────────────────────╯
```

Selectan centang (`multi`) — spasi mencentang/melepas, Enter sending
all that tercentang (minimal one):

```
│ Features mana saja yang ditambahkan?                │
│ ❯ [✓] 1. Search internet                         │
│   [ ] 2. Skills                                  │
│   [✓] 3. Syntax highlighting                     │
│   [ ] 4. Lainnya…  — isi jawaban sendiri         │
│ ↑↓ gerak · spasi centang · Enter kirim · Esc cancel │
```

After dijawab, box tanya shrinks so one lines summary in tree
execution, e.g. `╰─ ? Usage pendekatan yang mana? → Cepat ✓`.
Esc/Ctrl+C cancelling question only (session and turn continue; keya
diberi tahu honest bahwa missing answer, not dikarang). In pipe /
`run` without TTY question not shown and not menggantung —
keya memutuskan yourself or asking via text. `ask_user` always
may in mode `ask`/`plan`/`yolo`: this asking, not action, so not
exists prompt permission extra.


