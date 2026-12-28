# Security

Model permission and limit keamanan Agentic Keya. Back to [README](../README.md).

## Permission modes

| Mode | Behavior |
|---|---|
| `ask` (default REPL, tanya first) | `write_file` / `edit_file` / `bash` / web / read file secret ask permission first: `[y] once · [n] tidak · [a] auto session ini` — `a` only auto for category tool that (web/write/bash/install/todo/mcp/secret) — special bash, auto berarti shell full without tanya (can reading file secret, writing outside project, changing hook/config; category other still asked tapi shell can menembusnya) until keya out, category other still asked; confirmation once-runs (trust, rollback, delete) only `[y]/[n]` |
| `--plan` | Project not changed: write/edit/bash/`todo` denied; web + read file secret ask permission (non-interactive denied) |
| `--yolo` | No permission, shell full: all tool directly runs — including read file secret (`.env`/key sent to provider without asked) |
| `run` non-interactive | Write/bash denied except `--yolo` |

## Per-path protection

| Path | Protection |
|---|---|
| Tool file (`read_file`/`write_file`/`edit_file`/`grep_search`/`@file`) | Locked folder project via `realpath` + validation fd; file secret (`.env`, key, credentials, `.keya/mcp.json`, `.git/config`, `.git-credentials`, `auth.json`, `*.ppk`/`*.ovpn`, `.docker/config.json`, `.kube/config`) ask permission category secret yourself; `.env.example` etc still free |
| `bash` / job background (`/bg`) / check `/goal` | Gate permission per mode (`plan` denying, non-interactive denying without `--yolo`); environment process child filtered from patterns secret (including `PGPASSWORD`, `*_PAT`/`*_PASS`/`*_PWD`, URI database, proxy with credentials; `PWD` and proxy without credentials still forwarded), exception explicitly `KEYA_ENV_ALLOW`/`envAllow`; outside guard path — command that you allow is shell full |
| Hook project (`.keya/hooks.json`) | Execution third-party: required permission separate once per hash content before runs, in mode default maupun strict; `plan` not running-nya; payload stdin redacted, environment without API key |
| Server MCP project (`.keya/mcp.json`) | Execution third-party: required permission separate once per hash entry before in-start/contacted (stdio maupun streamable HTTP; header HTTP also in-hash, its token not stored), in mode default maupun strict; `plan` not starts; environment allowlist basic + `env` explicitly config, without API key provider; redirect HTTP denied so that header not forwarded to host other; OAuth (`"oauth": true` + `/mcp login`) only after trust that — discovery/PKCE/refresh/revokasi not sending request what even before permission per hash, token stored 0600 in `~/.keya/mcp-oauth.json` outside repo, endpoint OAuth required https except loopback and denying IP private literal |
| Item prompt project (command/rule/agent/skill/instructions) | Default directly active (not execution); mode strict (`/trust ketat`) requires permission per hash also for item this; that disabled not active in mode any |
| Subagent | Allowlist tool definition (without definition = read-only), depth max 1, gate permission parent applies, mode `plan` inherited; definition project ber-tool dangerous (`bash`/`write_file`/`edit_file`/`multi_edit`/`install_skill`/`todo`/MCP) or redirecting provider/model required permission spawn explicitly per hash |
| Web (`web_search`/`web_fetch`) | Gate permission category web; anti-SSRF + redirect validated; query/URL sent to search engine/situs goal |
| Config (`~/.keya/config.json`) | Mode `0600`, directory `0700`, write atomic below lock; config broken not ever overwritten; API key not ever shown complete |
| `/doctor` | Not changing file/config what even and not starts server MCP; tapi it contacting provider (`GET /models`) and running `git --version` — so not without effect network same once |
| Redirect provider | Only same-origin that diikuti (max 5 hop); redirect across origin denied — body request (prompt) and API key not forwarded to host that not you select. Install address goal directly in config if valid |
| Failover provider (`fallbackProviders`) | Only trouble transient (408/425/429/5xx/network) after retry habis; backup use baseURL/model/**key miliknya yourself** — key provider main (including `KEYA_API_KEY` from env) not ever sent to address backup; `activeProvider` config not overwritten, moves only remaining turn and always with note visible; conversation that same sent to fallback provider (that core failover — set only provider that you trust) |
| Queue offline (`~/.keya/queue.json`) | Content prompt stored local mode `0600` + write atomic, only sent to provider when prompt finally runs; prompt folder other not run automatic from folder that wrong; probe `GET /models` periodic backoff (without content conversation); cancel when even via `/queue cancel` |

- **Limits project** — all tool file locked to directory work when this;
  target finished via `realpath`, so symlink that points to out
  still denied. Validasi repeated at file that really open
  (fd, before content read or file cut for written), so
  symlink that exchanged in the middle runs even tertangkap. Remaining honest:
  without `/proc` (outside Linux/Termux) pembuatan file new still has
  window race small at folder parent, and `bash`/MCP/hook that already
  you allow indeed outside guard this.
- **File secret project** — `.env` (besides `.env.example` etc), key
  (`*.pem`/`*.key`/`id_ed25519`/`*.ppk` etc), credentials, `.git/config`
  (remote bertoken), `.git-credentials`, `auth.json`, `*.ovpn`,
  `.docker/config.json`, `.kube/config`, and `.keya/mcp.json`
  not read silently: `read_file`/`grep_search` to file that ask
  permission category **secret** yourself (mode `plan` also ask, pipe
  denying, `--yolo` directly runs), grep umum melewatinya with
  note, lampiran `@.env` denied, and diff git (`git_diff`,
  `/review`, measurement swarm) mengecualikan file secret from
  diff-nya with note — its content not sent silently,
  including rename secret to name netral. Content that you allow
  still sent to provider — permission that keputusanmu.
- **Preview before setuju** — gate permission showing diff changes
  (max 200 lines, with warning honest if cut).
- **Config terproteksi** — `~/.keya/config.json` written mode `0600`,
  direktorinya `0700`; API key not ever shown complete in any.
  Config that JSON-nya valid tapi not objek (or `providers` broken)
  denied with msgs clear and not ever overwritten; field tak dikenal
  (mis. from version more new) kept when save.
- **Trust project two layers** — command/rule/agent/skill in `.keya/`
  project plus `AGENTS.md`/`KEYA.md` is prompt third-party:
  by default **directly active** (option pemilik so that awalan
  startup clean), so instructions repo asing also membentuk perilaku
  model — still do not origin open repo that not you kenal. Hooks
  and server MCP project is code third-party that really
  run: they **always required permission explicitly once per hash
  content** before runs/in-start, in mode default maupun strict; prompt
  concise one lines appears when first used, content changed =
  tanya again, pipe/non-interactive not running-nya same once.
  Pengelolaan keduanya exists in `/trust`: list + status, disable per
  item/all (`/trust matikan <jenis>/<name>`), enable again, or
  mode strict (`/trust ketat`, config `trustProject: false`, env
  `KEYA_TRUST_PROJECT=0`) that requires permission per hash also for
  item prompt. Note permission in `~/.keya/trust.json` (mode `0600`).
  Item that disabled not active in mode any. Symlink out
  folder always denied. Mode `plan` not changing project: hook
  not dieksekusi and server MCP not in-start, what even content
  command/rule/agent-nya, and inherited subagent; web + read file
  secret still ask permission and `todo` denied (mutasi persistent).
- **Subagent limited** — tool child dibatasi allowlist definition (without
  definition = read-only), `spawn_agent` dicabut from child (depth
  max 1), gate permission parent applies to child.
- **MCP diperlakukan dangerous** — tool server eksternal via gate
  permission tool write and denied in mode `plan` (servernya even not
  in-start in plan); server project that not allowed yet per hash
  or disabled not in-start;
  environment server only
  variabel basic + `env` explicitly config, without API key provider.
- **Worktree terisolasi** — subagent `isolation: "worktree"` bekerja
  in `.keya/worktrees/<name>` (branch `keya/<name>`), folder main
  untouched and not berpindah; penghapusan worktree dirty
  needs `--force`, branch only missing with `--branch`.
  `.keya`/`worktrees` symlink out project denied (realpath
  check in create/list/delete).
- **Hooks not membocorkan secret** — payload stdin hook contains args
  concise (value large cut, field secret disembunyikan) and
  environment hook without API key.
- **Zero dependencies** — missing code third-party that also runs;
  permukaan serangannya Node.js, provider that you select, and path
  out that you allow below.
- **Data local** — config, session, and history tinggal in perangkatmu.
  That sent out: request to provider that you configuration
  (prompt + context + tool results turn that). Exceptions that
  do access the network with your permission: `web_search`/`web_fetch`
  (query/URL to search engine/target site), `install_skill` from a git URL
  (clone source repo, public hosts only — anti-SSRF; `SKILL.md`
  symlink denied without reading target), server MCP that you configuration, serta
  command `bash`/hook that you allow — content that they send
  is tanggung answer command/server that yourself.

> Mode `--yolo` mematikan all gate permission, and tool `bash` is
> **akses shell full** — setara running command yourself as
> user you. Limits project only applies to tool file, not for
> `bash`, and `/undo` not covers command `bash`. Usage `--yolo`
> only in project and prompt that you trust.


