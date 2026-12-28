# Roadmap & status

Back to [README](../README.md).

## Status

Agentic Keya used daily in Termux and Linux, version 0.66.0, suite
test 771 green. Features in [docs/fitur.md](fitur.md) is that already
runs and tested; that not yet proven in HP user not claimed
done.

## Design decisions

- No preset provider default. Endpoint, API key, and model
  decided user yourself via wizard.
- Zero dependencies kept: only Node.js builtins and
  `fetch` default, so that install in HP still light.
- File project third-party two layers: item prompt (command, rule,
  agent, skill, instructions) default directly active; hook/server MCP
  (execution) required permission per hash. Mode strict for all item
  available in `/trust ketat`.
- Click mouse for opening diff not created: in Termux that breaks
  selection text and scroll touch. Its replacement `/expand`.
- Price money not shown in `/cost` because rates each
  model/provider unknown keya.

## Node 13 sunset criteria

Node.js ≥ 13 support kept while all three hold:

1. Real users still exist on Node 13 (old Termux that cannot
   upgrade), not merely "maybe exists".
2. Shim in `lib/compat.js` and runner `scripts/test-node13.js` still
   enough — no core feature forced to be held back or written
   twice because of it.
3. Node 13 CI still green without a special exception covering
   real failures.

Sunset considered if one of them falls, e.g. the official
Node 13 binary can no longer be downloaded in CI, or an API needed
by core features has no honest shim. Sunset is a breaking
change: upgrade requirements stated in CHANGELOG and README in that
same release, `engines` in `package.json` and the `install.sh` check
also rise, and the last version supporting Node 13 stated explicitly
so old users know where to stop. Technical details
in [docs/pengembangan.md](pengembangan.md).

## Next

Not yet built (honest, not janji date):

- MCP HTTP: stream GET server-initiated (notifikasi from server in
  outside request) not yet supported; that runs is streamable HTTP
  request/response (JSON/SSE) + session id + OAuth 2.1
  (`/mcp login`, PKCE, refresh, revokasi).
- `/sessions ekspor` mengekspor session active; ekspor session stored
  tertentu from picker none yet.
- Parameter provider (`temperature`/`maxTokens`/`topP`) set manual
  in config; wizard/menu provider not yet has UI untuknya.
- Notice version new only in REPL simple, not yet in dashboard
  and mode `run`.

Changes next dicatat in [CHANGELOG](../CHANGELOG.md) when
really rilis.
