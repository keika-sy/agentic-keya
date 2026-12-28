# FAQ

Question that often appears. Back to [README](../README.md).

**Provider what only that can used?**
What even that menyediakan endpoint chat OpenAI-compatible (`/chat/completions`
+ `/models`) with tool calling: service cloud, gateway/router milikmu
yourself, or server local. Content `baseURL`, API key, and name modelnya —
done.

**Why in Termux its status not nempel below screen?**
Sticky bar use scroll region terminal; in keluarga Termux that
berinteraksi bad with resize when keyboard open-close and can
mengosongkan area chat. In Termux keya automatic use status line that
mengalir. `KEYA_BAR=sticky` can memaksanya for diagnosis.

**Diff berdampingan not appears in HP saya?**
Two column needs wide ≥ 100 column. Below that diff bertumpuk rapi.
`KEYA_DIFF=side` memaksanya if you indeed want.

**Line reasoning model still bocor in start answer?**
Blok berpenanda (`<think>…</think>` and sejenisnya) filtered automatic.
Line pembuka reasoning without marker not ditebak for discarded —
delete text that valid more bad; that perilaku modelnya.

**Output pipe kok markdown-nya raw?**
Indeed deliberate: pipe for scripting/file, so its content exactly output
model. Render markdown only for terminal interactive.

**Animasi can disabled?**
Can: `KEYA_NO_ANIM=1`. `NO_COLOR`, `TERM=dumb`, and output non-TTY also
automatic statis.

**Syntax highlighting can disabled?**
Can: `/tampilan syntax off` in REPL (stored in config) or `KEYA_SYNTAX=0`.
Code then shown polos; `NO_COLOR` and pipe also always polos.

**Can work parallel use subagent automatic?**
Can: enable mode swarm with `/swarm on` (or `/swarm <2-10>`
for max lane parallel, default 5). Task large/terbagi split
koordinator so lane `spawn_agent` that runs parallel then
disintesis; task small still dikerjakan directly so that not boros
token. Disable with `/swarm off`. Detail: [feature](fitur.md).

**Why Keya not has persona in system prompt?**
Sengaja dicabut (v0.47.0). Persona/identitas/gaya language in system
prompt clashing with prompt default some model/provider —
its answer so tarik-menarik two persona. That sent to model
now only instructions fungsional netral (directory work, read
before edit, use tool, verifikasi). Name and display UI still
Agentic Keya; gaya answer mengikuti model/provider that you select
and instructions project-mu yourself (AGENTS.md/KEYA.md, rules).

**Mode `/bebas` to which?**
Didelete in v0.47.0 bersama revocation persona above. `/bebas`
(v0.46.0) first memangkas system prompt per provider that berprompt
default; after persona dicabut for all, mode that not has
function again. Config old that still has `"bebas": true` still
readable safe and diabaikan — not need cleaned manual.

**Item project (hook/MCP/skill) not running — why?**
Hook and server MCP project is code third-party: required you
allow once per sidik content via `/trust` (daftarnya showing
command/URL that will run before you setujui). Content
changed = permission again. Item prompt (command/rule/skill/agent/
instructions) default directly active, can disabled per item in
`/trust`, or mode strict (`/trust ketat`) creating semuanya required
permission per sidik content.

**Prompt saya missing when network putus?**
Not: prompt that failed sent because network diantre persistent
(`~/.keya/queue.json`) and sent automatic when connection returns.
See/cancel via `/queue`. Turn that disconnected in the middle
continued from history logged — tool that its result already
logged not dieksekusi again.

**In which melaporkan problem keamanan?**
See [SECURITY.md](../SECURITY.md).
