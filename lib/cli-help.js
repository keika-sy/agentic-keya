'use strict';
// Teks bantuan CLI + daftar slash builtin (dipisah dari bin/keya.js,
// v0.32.0). Ringan: hanya ui untuk wrap — jalur --help tidak memuat
// agent/provider. Help dirender terstruktur per lebar terminal
// (v0.38.0): berkelompok, ter-wrap, tanpa dinding paragraf — muat
// dibaca di HP 40 kolom maupun desktop.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ui = require('./ui');
const { C } = ui;
const { normalizeThemeName } = require('./themes');
const VERSION = require('../package.json').version;

// Tema untuk --help: jalur ini tidak memuat config penuh, jadi baca
// tema saja (env KEYA_THEME menang, lalu ~/.keya/config.json).
// Config rusak/hilang = tema bawaan, bantuan tetap tampil.
function resolveHelpTheme() {
  const env = normalizeThemeName(process.env.KEYA_THEME);
  if (env) return env;
  try {
    const home = process.env.HOME || os.homedir();
    const raw = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
    return normalizeThemeName(raw && raw.theme) || 'default';
  } catch { return 'default'; }
}

// Pewarna bantuan: judul kelompok tebal+aksen tema, perintah aksen,
// env tebal+aksen, nilai bawaan angka dibedakan, peringatan kuning.
// Semua lewat C ui: pipa/NO_COLOR/TERM=dumb = nol ANSI, teks polos
// persis seperti sebelumnya. Warna dipasang sebelum wrap;
// wrapStyled menghitung lebar tanpa ANSI.
const paintCmd = (s) => C.cyan(s);
const paintEnv = (s) => C.boldCyan(s);
const paintTitle = (s) => C.boldCyan(s);
function paintDesc(desc) {
  return String(desc).replace(/\((\d[\d.]*)\)/g, (m, n) => '(' + C.number(n) + ')');
}
function paintInline(text) {
  return String(text)
    .replace(/(^|\s)(\/[a-z][a-z-]*)/g, (m, pre, cmd) => pre + C.cyan(cmd))
    .replace(/(^|\s)(@[\w.]+)/g, (m, pre, f) => pre + C.cyan(f))
    .replace(/(Alt\+Enter|Ctrl\+J|Enter|Tab)/g, (m) => C.cyan(m));
}

// [perintah, keterangan] per kelompok. Keterangan pendek satu napas;
// detail panjang tinggal di docs/ (dirujuk di kaki bantuan).
const HELP_SECTIONS = [
  ['Usage', [
    ['keya', 'Interactive REPL (simple UI)'],
    ['keya run "<prompt>"', 'One-shot, non-interactive'],
    ['keya run --json "<prompt>"', 'One-shot, result as one JSON object'],
    ['echo "<prompt>" | keya run', 'Prompt from stdin'],
    ['keya --help / -h', 'This help (first arg)'],
    ['keya --version / -v', 'Version (first arg)'],
  ]],
  ['Examples', [
    ['keya provider add', 'Add your first provider'],
    ['keya', 'Then type your task, e.g. "fix the bug in app.js"'],
    ['keya --yolo run "run the tests"', 'One-shot, no permission prompts'],
  ]],
  ['Provider & model', [
    ['keya provider', 'Provider menu (pipe: list + help)'],
    ['keya provider list', 'List providers + on marker'],
    ['keya provider add', 'Add provider (wizard / flag)'],
    ['keya provider use [name]', 'Make provider active (no name: arrow menu in terminal; pipe needs a name)'],
    ['keya provider rename <old> <new>', 'Rename provider'],
    ['keya provider remove [name] [--force]', 'Delete provider (terminal: confirm; pipe: name + --force always required)'],
    ['keya models', 'List active provider models'],
    ['keya config', 'All providers, API keys masked'],
  ]],
  ['Skill', [
    ['keya skill list', 'Installed skills (global + project)'],
    ['keya skill show <name>', 'Skill contents'],
    ['keya skill add <folder|git-url> [--force]', 'Install skill to ~/.keya/skills (--force overwrites installed)'],
    ['keya skill remove <name> [--force]', 'Delete global skill (terminal: confirm; pipe: --force required)'],
  ]],
  ['Modes & options', [
    ['(no flag)', 'Ask mode: ask before changing anything'],
    ['--plan', 'Plan mode: no project changes; web + secret-file reads ask first, todo denied'],
    ['--yolo', 'Yolo mode: no permission prompts, full shell'],
    ['--dashboard', 'Full-screen TUI dashboard (optional)'],
    ['--model <name>', 'Switch model for this session only'],
    ['keya doctor', 'Health check (read-only)'],
  ]],
];

// Env override berkelompok: [nama, keterangan singkat].
const HELP_ENV = [
  ['Provider', [
    ['KEYA_PROVIDER', 'active provider'],
    ['KEYA_BASE_URL', 'provider endpoint'],
    ['KEYA_API_KEY', 'API key provider'],
    ['KEYA_MODEL', 'model this session'],
    ['KEYA_FALLBACK_PROVIDERS', 'failover fallback order (comma)'],
    ['KEYA_PROVIDER_PROBE', '0 = disable provider status probe'],
    ['KEYA_GZIP_REQUEST', '1 = gzip large request bodies (provider must support)'],
  ]],
  ['UI', [
    ['KEYA_THEME', 'color theme'],
    ['KEYA_DASHBOARD', '1 = dashboard TUI'],
    ['KEYA_SIMPLE', '1 = simple UI'],
    ['KEYA_NO_ANIM', '1 = disable animations'],
    ['KEYA_NO_BOX', '1 = disable per-turn box'],
    ['KEYA_NO_BAR', '1 = disable status bar'],
    ['KEYA_BAR', 'sticky | line'],
    ['KEYA_DIFF', 'side | stack'],
    ['KEYA_MARKDOWN', '0 = disable markdown rendering (pipe always raw for scripts/files)'],
    ['KEYA_SYNTAX', '0 = disable syntax highlighting'],
    ['KEYA_TREE_DIFF', '0 = disable tree mini-diff'],
    ['KEYA_LIVE', '0 = disable Live Trace (real-time activity)'],
    ['KEYA_NOTIFY', 'Termux notification 0 | 1'],
  ]],
  ['Behavior', [
    ['KEYA_YOLO', '1 = mode yolo'],
    ['KEYA_TRUST_PROJECT', '0 = strict per-hash trust'],
    ['KEYA_WEB_SEARCH', '0 = disable web_search/web_fetch'],
    ['KEYA_CHECKPOINT_AUTO', '0 = disable auto checkpoint'],
    ['KEYA_STRIP_REASONING', '0 = show <think> blocks'],
    ['KEYA_OFFLINE_QUEUE', '0 = disable offline prompt queue'],
    ['KEYA_OFFLINE_PROBE_MS', 'connection probe interval (ms)'],
    ['KEYA_SWARM', '1 = auto swarm mode'],
    ['KEYA_SWARM_MAX_AGENTS', 'max swarm lanes 2-10 (5)'],
    ['KEYA_UPDATE_CHECK', '0 = disable update check'],
    ['KEYA_ENV_ALLOW', 'extra env for child processes (comma)'],
  ]],
  ['Limits', [
    ['KEYA_MAX_STEPS', 'tool steps per turn 1-500 (default unlimited; brakes: token budget/Ctrl+C)'],
    ['KEYA_TOKEN_BUDGET', 'session token budget (0 = off)'],
    ['KEYA_GOAL_TOKEN_BUDGET', 'budget tokens /goal (200.000)'],
    ['KEYA_CONTEXT_WINDOW', 'override context window'],
    ['KEYA_IDLE_TIMEOUT_MS', 'provider idle timeout (60.000)'],
    ['KEYA_FIRST_TOKEN_TIMEOUT_MS', 'first text/tool limit (60.000, 0=off)'],
    ['KEYA_STREAM_TIMEOUT_MS', 'timeout streaming (900.000)'],
    ['KEYA_RETRY_MAX', 'transient provider retries (3)'],
    ['KEYA_RETRY_BASE_MS', 'retry backoff base delay (500)'],
  ]],
];

function helpWidth(width) {
  const w = width || process.stdout.columns || Number(process.env.COLUMNS) || 80;
  return Math.max(32, Math.min(w, 88));
}

// Satu entri: perintah + keterangan. Lebar cukup = dua kolom sejajar;
// sempit = perintah di lines sendiri, keterangan menjorok ter-wrap.
function helpEntry(lines, cmd, desc, w, paint = paintCmd) {
  const col = 34;
  if (w >= 64 && cmd.length + 2 <= col) {
    const first = '  ' + paint(cmd) + ' '.repeat(col - cmd.length) + paintDesc(desc);
    const wrapped = ui.wrapStyled(first, w);
    lines.push(wrapped[0]);
    for (const extra of wrapped.slice(1)) lines.push('  ' + ' '.repeat(col) + extra.trim());
    return;
  }
  for (const l of ui.wrapStyled('  ' + paint(cmd), w)) lines.push(l);
  for (const l of ui.wrapStyled(paintDesc(desc), Math.max(16, w - 4))) lines.push('    ' + l);
}

function helpText(width) {
  const w = helpWidth(width);
  const lines = [];
  const para = (text) => { for (const l of ui.wrapStyled(text, w)) lines.push(l); };
  para(C.boldCyan('Agentic Keya v' + VERSION) + ' — terminal coding agent (Termux/Linux)');
  lines.push('');
  para(C.bold('Provider') + ' = the API service; ' + C.bold('model') + ' = model used on that provider.');
  para(C.yellow('No provider configured?') + ' Start with ' + C.cyan('keya provider add') + ' — keya has no built-in presets.');
  for (const [title, entries] of HELP_SECTIONS) {
    lines.push('', paintTitle(title + ':'));
    for (const [cmd, desc] of entries) helpEntry(lines, cmd, desc, w);
  }
  lines.push('', paintTitle('In the REPL:'));
  para(paintInline('  Type /help for grouped slash commands.'));
  para(paintInline('  @file inserts file contents (max 32 KB); @image.png attaches an image (max 5 MB).'));
  para(paintInline('  Alt+Enter / Ctrl+J new line; Enter sends; Tab completes slash.'));
  para(paintInline('  Main slashes: /model /provider /theme /todo /swarm /trust /doctor /exit'));
  lines.push('', paintTitle('Config & env:'));
  para('  Config: ' + C.cyan('~/.keya/config.json'));
  para('  ' + C.yellow('Boolean env only accepts exactly 0 or 1') + ' — other values ignored.');
  for (const [group, vars] of HELP_ENV) {
    lines.push('  ' + C.bold(group + ':'));
    for (const [name, desc] of vars) helpEntry(lines, name, desc, w, paintEnv);
  }
  lines.push('', paintTitle('Full docs:'));
  para('  ' + C.cyan('https://github.com/keika-sy/agentic-keya/tree/main/docs'));
  return lines.join('\n');
}

const HELP = helpText(80);

const SLASH_HELP = [
  ['/help [category|all|/command]', 'Short help by category; /help <category> section detail, /help all full list, /help /model one command', 'Help'],
  ['/provider', 'Select active provider (arrow menu; pipe: numbered picker; saved to config)', 'Provider & model'],
  ['/provider <name>', 'Switch active provider (model follows provider; saved to config)', 'Provider & model'],
  ['/model', 'Select model from all providers (grouped by provider; filter model/provider name; pipe: numbered)', 'Provider & model'],
  ['/model <name>', 'Switch model; name on another provider moves provider too (ambiguous denied; <provider>/<model> accepted if unambiguous)', 'Provider & model'],
  ['/models', 'Alias /model: cross-provider model picker + saved combos (marked combo + strategy; pipe: grouped numbered list)', 'Provider & model'],
  ['/skills [name]', 'Installed skill picker + project trust status (arrows + type to filter; Enter detail then load/full contents, Ctrl+D delete global skill; pipe: numbered list); with name: load skill manually for next turn', 'Skills & project'],
  ['/theme [name|number]', 'Switch color theme: default / mint / ungu / oranye / merah-muda (alias pink) / matrix / mono / sunset (no arg in terminal: live color preview picker, Enter apply, Esc cancel; pipe: pick number/name; saved to config, NO_COLOR respected)', 'UI'],
  ['/banner', 'Show the big session-start banner again (model · provider · status dot · mode)', 'UI'],
  ['/tampilan [header|markdown|syntax|treediff|notify on|off|full [file]]', 'One display picker: compact header, markdown/syntax/treediff/notify toggles (saved to config), full diff; terminal no-arg toggle picker, pipe status list + args', 'UI'],
  ['/live [on|off]', 'Live Trace: activity as it happens — reading/editing/running/cd + streaming bash output (default on in TTY)', 'UI'],
  ['/expand [file|steps]', 'Full diff of last change, or last-turn tool step detail (this session only; same as /tampilan full)', 'UI'],
  ['/doctor', 'Health check config/provider/skills/agent/hook/MCP/Node/git/project folder (no file changes; contacts provider)', 'Tasks & loop'],
  ['/checkpoint [name|file…]', 'Checkpoint (file snapshot for rollback): save files changed this session or named files', 'Checkpoint & files'],
  ['/checkpoint list', 'Checkpoint rollback point picker (arrows + type to filter; Enter pick point, confirm time+scope; pipe: text list)', 'Checkpoint & files'],
  ['/checkpoint delete <number|id>', 'Delete checkpoint/snapshot (arg required; detailed confirm in REPL)', 'Checkpoint & files'],
  ['/rollback [id]', 'Restore files to checkpoint (no arg in terminal: rollback point picker + time+scope confirm; with id/pipe: latest default, change list + confirm in ask mode; current state safety-snapshotted first)', 'Checkpoint & files'],
  ['/cost', 'Session token breakdown by model+provider', 'Session & context'],
  ['/budget [number|off]', 'Session token budget (quota-saving mode; off if unset; 80% warning + aggressive compaction, exhausted asks/stops)', 'Session & context'],
  ['/fallback [name1,name2|off]', 'Auto failover provider fallback order (no arg in terminal: add/delete/reorder picker, active provider marked, saved to config; after transient retries run out; config active provider unchanged; unused while a combo is on)', 'Provider & model'],
  ['/combo', 'Combo models picker: create/edit/delete named cross-provider combos + pick fallback/rotation/vote strategy (vote = multiplied token cost, stated before running); active combo also a /models choice, saved to config', 'Provider & model'],
  ['/combo [list|create <name> <fallback|rotation|vote> <provider/model,...>|delete <name>|use <name|off>|strategy <name> <fallback|rotation|vote>]', 'Combo models text/pipe path: fallback moves member on transient failure/slow first token/missing model, rotation cycles each turn, vote majority of short text answers without tools (multiplied cost); deleted-provider/missing-model members skipped + reported', 'Provider & model'],
  ['/queue [lanjut|cancel <number|id|all>|send]', 'Offline prompt queue (no arg in terminal: picker, Enter detail, Ctrl+D cancel after confirm; auto-sent when connection returns); lanjut = resume interrupted turn without repeating recorded tools', 'Session & context'],
  ['/context', 'Context usage estimate by category (system/rules/skill/history/tool/tool schemas/images)', 'Session & context'],
  ['/commands', 'Custom command picker (.keya/commands + ~/.keya/commands; Enter runs, args asked if needed; pipe: text list)', 'Skills & project'],
  ['/rules', 'List rules + active status (.keya/rules + ~/.keya/rules)', 'Skills & project'],
  ['/agents', 'Subagent picker + trust status (.keya/agents + ~/.keya/agents; Enter short definition; pipe: text list)', 'Skills & project'],
  ['/hooks', 'List hooks + trust status (.keya/hooks.json + ~/.keya/hooks.json)', 'Skills & project'],
  ['/trust [matikan|nyalakan|ketat|bawaan|semua|<kind>/<name>]', 'Project trust settings: default on right away; no arg in terminal active-item picker (Enter/Ctrl+D revoke after confirm with hook/MCP detail), pipe list + status; matikan/nyalakan per item or all, ketat = per-hash approval required (file fingerprint), bawaan = trust again', 'Mode & permissions'],
  ['/bg <command>', 'Run bash command in background', 'Tasks & loop'],
  ['/jobs', 'Background task picker (arrows + type to filter; Enter detail, Ctrl+D stop after confirm, done jobs cannot cancel; pipe: text list)', 'Tasks & loop'],
  ['/jobs <id>', 'Latest background task output', 'Tasks & loop'],
  ['/jobs stop <id>', 'Stop background task (SIGTERM, then group SIGKILL if ignored; waits until dead)', 'Tasks & loop'],
  ['/undo', 'Restore last file change (write/edit)', 'Checkpoint & files'],
  ['/copy', 'Copy last answer to clipboard', 'UI'],
  ['/clear', 'Clear this session context (confirm first; saved session file not deleted)', 'Session & context'],
  ['/plan', 'Plan mode: no project changes, write/edit/bash/todo denied; web + secret-file reads ask first', 'Mode & permissions'],
  ['/build', 'Build mode: back to ask (ask first) or yolo (no prompts)', 'Mode & permissions'],
  ['/yolo', 'Yolo mode: no permission prompts, full shell (type again to return to ask)', 'Mode & permissions'],
  ['/diff', 'List files changed this session (from undo stack)', 'UI'],
  ['/revert <number|path>', 'Restore file to pre-session contents', 'Checkpoint & files'],
  ['/compact [advisor on|off]', 'Compact session history (save context/tokens); advisor tips in output, toggle advisor on|off (manual tips at tool-call/token thresholds, never compacts itself)', 'Session & context'],
  ['/resume', 'Saved session picker: arrows + filter, Enter open, Ctrl+D delete', 'Session & context'],
  ['/sessions [search <word>]', 'Saved session picker (arrows + filter, Enter open, Ctrl+D delete); search <word>: filter by session contents', 'Session & context'],
  ['/sessions delete <number|id|all>', 'Delete saved session (y/n confirm; active session cannot be deleted)', 'Session & context'],
  ['/sessions export [md|json] [path] [--force]', 'Export active session to project file (markdown/json, no system prompt; existing file not overwritten without confirm/--force)', 'Session & context'],
  ['/rewind [n] [--files]', 'Rewind n conversation turns (no arg in terminal: snapshot+checkpoint rollback point picker, time+scope confirm; pipe default 1); --files also rolls files back to matching checkpoint', 'Session & context'],
  ['/goal <kondisi>', 'Loop until GOAL_DONE (+ --check "<command>" exit code 0 (ok); --max N, default 10)', 'Tasks & loop'],
  ['/goal', 'Goal status (latest/active)', 'Tasks & loop'],
  ['/goal clear', 'Cancel/delete goal', 'Tasks & loop'],
  ['/review [--thermos] [provider/model]', 'Read-only git diff review (staged+unstaged), second provider/model if any; --thermos = two parallel rubrics (correctness/security + code quality) + synthesis', 'Tasks & loop'],
  ['/mcp', 'MCP server picker + trust/OAuth status (Enter contextual action: OAuth login if not, logout after confirm if logged in, or detail; pipe: text list) (.keya/mcp.json + ~/.keya/mcp.json)', 'Skills & project'],
  ['/mcp login <name> [redirect-url|code]', 'OAuth login for HTTP MCP server ("oauth": true in config): authorization URL opened/shown, loopback redirect or manual paste; token in ~/.keya/mcp-oauth.json', 'Skills & project'],
  ['/mcp logout <name>', 'Revoke MCP server OAuth token (server revocation if supported + local delete)', 'Skills & project'],
  ['/todo [add <text>|start|done|pending|delete <number>|clear]', 'Persistent per-project todo (~/.keya/todos, outside repo; no arg in terminal: picker, Enter mark done/reopen, Ctrl+D delete after confirm): same list as model todo tool; new sessions hide it until /todo opens', 'Tasks & loop'],
  ['/swarm [on|off|<2-10>]', 'Auto swarm mode: big tasks split by coordinator into parallel subagent lanes (max lanes, default 5), small tasks done directly; saved to config', 'Tasks & loop'],
  ['/worktree [new <name>|list|rm <name> [--force] [--branch]]', 'Keya worktree (separate git work folder) in .keya/worktrees/<name> (branch keya/<name>)', 'Checkpoint & files'],
  ['/exit', 'Exit', 'Exit'],
  ['/quit', 'Alias /exit: quit', 'Exit'],
];
// Help slash berkelompok per kategori (temuan 36): bawaan
// RINGKAS — indeks kategori + nama perintah saja (di HP 40 kolom
// daftar penuh 300+ lines). Isi tidak hilang: /help <kategori>
// menampilkan detail seksi itu, /help semua daftar penuh lama,
// /help /model detail satu perintah.
const HELP_CATEGORY_SLUGS = {
  Help: 'help',
  'Provider & model': 'provider',
  'Skills & project': 'skills',
  UI: 'ui',
  'Mode & permissions': 'mode',
  'Tasks & loop': 'tasks',
  'Checkpoint & files': 'checkpoint',
  'Session & context': 'session',
  Exit: 'exit',
};
const HELP_CATEGORY_ALIASES = {
  model: 'provider', project: 'skills', izin: 'mode', loop: 'tasks',
  file: 'checkpoint', konteks: 'session',
  // Alias Indonesia lama tetap diterima (tampilan kini Inggris).
  bantuan: 'help', skill: 'skills', tampilan: 'ui', tugas: 'tasks', quit: 'exit',
};
function slashHelpGroups() {
  const order = [];
  const groups = new Map();
  for (const [c, d, cat] of SLASH_HELP) {
    const k = cat || 'Other';
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push([c, d]);
  }
  return { order, groups };
}
function slashHelpDetail(w, entries) {
  const lines = [];
  for (const [c, d] of entries) {
    for (const cl of ui.wrapStyled('  ' + paintCmd(c), w)) lines.push(cl);
    for (const wl of ui.wrapStyled(paintDesc(d), Math.max(16, w - 4))) lines.push('    ' + wl);
  }
  return lines;
}
function slashHelpText(width, section) {
  const w = Math.max(24, Math.min(width || ((process.stdout.columns || Number(process.env.COLUMNS) || 80) - 4), 96)); // -4: padding kotak REPL, hindari wrap ganda
  const { order, groups } = slashHelpGroups();
  const want = String(section || '').trim().toLowerCase();
  if (want && want !== 'semua' && want !== 'all') {
    // Detail satu perintah: /help /model atau /help model yang
    // bentrok nama kategori -> kategori menang untuk kata polos,
    // bentuk /nama selalu perintah.
    if (want.startsWith('/')) {
      const name = want.slice(1).split(/\s+/)[0];
      const entries = SLASH_HELP.filter(([c]) => c.slice(1).split(' ')[0] === name)
        .map(([c, d]) => [c, d]);
      if (entries.length) return slashHelpDetail(w, entries).join('\n');
      return `Unknown slash: /${name} — category index: /help`;
    }
    const slug = HELP_CATEGORY_ALIASES[want] || want;
    const cat = order.find(k => HELP_CATEGORY_SLUGS[k] === slug || k.toLowerCase() === want);
    if (cat) {
      return [paintTitle(cat + ':'), ...slashHelpDetail(w, groups.get(cat))].join('\n');
    }
    const slugs = order.map(k => HELP_CATEGORY_SLUGS[k]).filter(Boolean).join(', ');
    return `Unknown help category: ${want} — options: ${slugs}, all, or /help /<command>.`;
  }
  if (want === 'semua' || want === 'all') {
    const lines = [];
    for (const cat of order) {
      if (lines.length) lines.push('');
      lines.push(paintTitle(cat + ':'));
      lines.push(...slashHelpDetail(w, groups.get(cat)));
    }
    return lines.join('\n');
  }
  // Indeks ringkas: kategori + nama perintah unik, ter-wrap.
  const lines = [];
  for (const l of ui.wrapStyled('Slash commands by category — detail: /help <category>, full list: /help all, one command: /help /model', w)) lines.push(l);
  for (const cat of order) {
    const slug = HELP_CATEGORY_SLUGS[cat] || cat.toLowerCase();
    const names = [...new Set(groups.get(cat).map(([c]) => '/' + c.slice(1).split(' ')[0]))];
    lines.push('', paintTitle(`${cat} (/help ${slug}):`));
    for (const l of ui.wrapStyled(names.map(n => paintCmd(n)).join(' '), Math.max(16, w - 2))) {
      lines.push('  ' + l);
    }
  }
  return lines.join('\n');
}

// Nama slash builtin: custom command bernama sama kalah (builtin menang)
// dan ditandai bentrok di /commands.
const BUILTIN_SLASH = [...new Set([...SLASH_HELP.map(([c]) => c.slice(1).split(' ')[0]), 'quit'])];

module.exports = { VERSION, HELP, helpText, HELP_SECTIONS, HELP_ENV, SLASH_HELP, slashHelpText, BUILTIN_SLASH, resolveHelpTheme, HELP_CATEGORY_SLUGS };
