#!/usr/bin/env node
'use strict';
const { AbortController, randomUUID } = require('../lib/compat');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { StringDecoder } = require('string_decoder');
const { loadConfig, loadStore, saveStore, persistActiveProvider, persistProviderSelection, publicConfig, providerNameError, configuredProviderNames, hasConfiguredProvider, isPlaceholderProvider, KEYA_DIR, SESSIONS_DIR, normalizeMaxSteps, resolveContextWindow, applyEnvOverrides } = require('../lib/config');
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const { systemPrompt, runTurn, runDelegatedTurn, spawnSubagent, listModels, fetchModels, splitForCompact, buildCompacted, historyStats, summarizeHistory, LinearRenderer, expandDiffText } = require('../lib/agent');
const { runBash, toolDefsFor } = require('../lib/tools');
const { expandAtFiles, userContent, imageMarker } = require('../lib/atfile');
const { runDoctor } = require('../lib/doctor');
const checkpointLib = require('../lib/checkpoint');
const costLib = require('../lib/cost');
const { JobManager, formatJobs, formatJob } = require('../lib/jobs');
const { stripImageParts } = require('../lib/agent');
const { popUndo, sessionChanges, revertPath } = require('../lib/undo');
const { copyText } = require('../lib/clipboard');
const { notify, notifyEnabled } = require('../lib/notify');
const ui = require('../lib/ui');
const { C } = ui;
const { PromptSession, CancelError, interactiveEnabled } = require('../lib/prompt');
const { BASE_URL_EXAMPLE, validateBaseURL, providerAddInteractive, pickProviderInteractive, promptFrame } = require('../lib/provider-wizard');
const { providerMenu } = require('../lib/provider-menu');
const { Tui } = require('../lib/tui');
const { renderMarkdown } = require('../lib/markdown');
const skillsLib = require('../lib/skills');
const commandsLib = require('../lib/commands');
const rulesLib = require('../lib/rules');
const trustLib = require('../lib/trust');
const contextLib = require('../lib/context');
const agentsLib = require('../lib/agents');
const hooksLib = require('../lib/hooks');
const sessionsLib = require('../lib/sessions');
const goalLib = require('../lib/goal');
const reviewLib = require('../lib/review');
const mcpLib = require('../lib/mcp');
const worktreeLib = require('../lib/worktree');
const highlightLib = require('../lib/highlight');
const { sanitizeTerminalText } = require('../lib/frontmatter');
const { baseURLWarning } = require('../lib/config');
const { InputTransformer, NL } = require('../lib/multiline');
const { PassThrough } = require('stream');
const copy = require('../lib/copy');

const VERSION = require('../package.json').version;

const HELP = `Agentic Keya v${VERSION} — coding agent clean untuk terminal (Termux/Linux)

Mulai:
Pakai:
  keya                        REPL interaktif (tampilan simpel)
  keya run "<prompt>"         Sekali jalan (non-interaktif; tulis/bash butuh --yolo)
  keya --help / -h            Bantuan ini (hanya sebagai argumen pertama)
  keya --version / -v         Versi (hanya sebagai argumen pertama)

Provider dan model:
  Provider = layanan API-nya; model = model yang dipakai di provider itu.
  Belum ada provider terkonfigurasi? keya tidak punya preset bawaan —
  tambahkan punyamu sendiri dengan keya provider add.
  keya provider               Menu interaktif provider; non-TTY: daftar + bantuan subcommand
  keya provider list          Daftar provider (nama, model, penanda aktif)
  keya provider add           Tambah provider (wizard panah/filter di TTY; flag --name --base-url --api-key --model untuk non-interaktif)
  keya provider use [nama]    Jadikan provider aktif (tanpa nama: pilih pakai panah ↑↓)
  keya provider rename <lama> <baru>  Ganti nama provider
  keya provider remove [nama] Hapus provider (konfirmasi detail di TTY; non-TTY wajib --force; tanpa nama: pilih pakai panah)
  keya models                 Daftar model dari provider aktif
  keya config                 Tampilkan semua provider (kunci API ter-mask)

Skill:
  keya skill                  Tanpa subcommand: daftar skill + bantuan subcommand
  keya skill list             Daftar skill terpasang (global ~/.keya/skills + project .keya/skills)
  keya skill show <nama>      Tampilkan isi skill
  keya skill add <folder|url-git> [--force]  Pasang skill ke ~/.keya/skills (repo banyak skill: pilih pakai panah di TTY)
  keya skill remove <nama> [--force]  Hapus skill global (konfirmasi di TTY)

Mode dan opsi sesi:
  --yolo                      Mode yolo: tanpa izin, shell penuh (semua aksi langsung jalan)
  --plan                      Mode plan: hanya baca (tulis/edit/bash ditolak)
  (tanpa flag)                Mode ask: tanya dulu sebelum aksi yang mengubah sesuatu
  --dashboard                 Dashboard TUI full-screen (opsional)
  --simple                    Sama seperti tampilan bawaan sekarang (diterima, no-op)
  --model <nama>              Ganti model untuk sesi ini saja

Cek kesehatan:
  keya doctor                 Cek config/provider/skill/lingkungan (hanya baca)

Config dan env:
  Config: ~/.keya/config.json (format v2: providers + activeProvider; config lama flat dimigrasi otomatis, backup .bak)
Env override: KEYA_PROVIDER / KEYA_BASE_URL / KEYA_API_KEY / KEYA_MODEL / KEYA_THEME / KEYA_YOLO=1 / KEYA_SIMPLE=1 / KEYA_DASHBOARD=1 / KEYA_NO_ANIM=1 (matikan animasi startup/spinner) / KEYA_NO_BOX=1 (matikan tampilan kotak per giliran, kembali ke label You ❯ / keya ❯) / KEYA_NO_BAR=1 (matikan status bar/line, kembali ke footer per-giliran) / KEYA_BAR=sticky|line (paksa mode status: sticky = bar nempel bawah layar, line = baris status mengalir; bawaan otomatis — line di Termux, sticky di terminal lain) / KEYA_NOTIFY=0|1 (paksa notifikasi Termux sesi ini) / KEYA_IDLE_TIMEOUT_MS (timeout diam provider, bawaan 60000) / KEYA_STREAM_TIMEOUT_MS (timeout absolut satu respons streaming provider, bawaan 900000) / KEYA_MAX_STEPS (batas langkah tool per giliran, bawaan 50, maks 500; mentok di REPL ditanya lanjut, berhenti = efek tool terakhir dilaporkan + satu langkah penutup tanpa tool) / KEYA_DIFF=side|stack (paksa diff izin berdampingan kiri-merah kanan-hijau atau bertumpuk; bawaan auto: side bila terminal >= 100 kolom) / KEYA_STRIP_REASONING=0|1 (0 = jangan saring blok <think> yang bocor ke jawaban) / KEYA_MARKDOWN=0|1 (0 = matikan render markdown penuh, kembali tampilan lama; pipa selalu markdown mentah) / KEYA_SYNTAX=0|1 (0 = matikan syntax highlighting blok kode + diff) / KEYA_TREE_DIFF=0|1 (0 = matikan mini-diff isi baris berubah di tree eksekusi; pipa selalu hitungan saja) / KEYA_WEB_SEARCH=0|1 (0 = matikan tool web_search/web_fetch) / KEYA_CHECKPOINT_AUTO=0|1 (0 = matikan checkpoint otomatis giliran edit besar) / KEYA_TRUST_PROJECT=0|1 (bawaan 1: item project langsung dipercaya/aktif; 0 = mode ketat, wajib /trust per hash) / KEYA_CONTEXT_WINDOW (override context window /context, angka tokens) / KEYA_GOAL_TOKEN_BUDGET (budget tokens loop /goal, bawaan 200.000) / KEYA_RETRY_MAX (retry provider transien 408/425/429/5xx/jaringan, bawaan 3 maks 5, Retry-After dihormati) / KEYA_RETRY_BASE_MS (jeda dasar backoff retry, bawaan 500) / KEYA_ENV_ALLOW (nama env tambahan yang boleh ke proses anak, pisah koma; env berpola rahasia disaring dari bash/job/hook/goal). Env boolean hanya menerima persis 0 atau 1 — nilai lain diabaikan

REPL:
  Tampilan bawaan simpel linear. Dashboard TUI (MONITORING kiri, EKSEKUSI kanan, CHAT bawah) opt-in via --dashboard / KEYA_DASHBOARD=1. Di dashboard: PgUp/PgDn scroll chat, ↑/↓ riwayat, Ctrl+L gambar ulang.
  @file menyisipkan isi file (maks 32 KB); @gambar.jpg/png/webp/gif (maks 5 MB, di dalam project) melampirkan gambar untuk model vision.
  Riwayat input persisten di ~/.keya/history (panah ↑/↓), Tab melengkapi slash command.
  Input multi-baris: tempel teks apa adanya (tempelan besar tampil sebagai [tempelan N baris]), Alt+Enter / Ctrl+J baris baru tanpa mengirim, Enter mengirim utuh. Slash command tetap satu baris.
  Di REPL ketik /help untuk daftar slash command berkelompok.
  Slash utama: /help /provider [nama] /model [nama] /models /skills /skill [nama]
    /theme [nama|nomor] /steps [n] /expand [file] /doctor
    /checkpoint [nama|file…] /checkpoint hapus <nomor|id> /checkpoints
    /rollback [id] /cost /context /commands /rules /agents /hooks
    /trust [matikan|nyalakan|ketat|bawaan|semua|<jenis>/<nama>]
    /bg <perintah> /jobs /job [stop] <id> /undo /copy /clear
    /plan /build /yolo /diff /revert <nomor|path> /compact /notify [on|off]
    /save /resume /sessions /rewind [n] [--files] /branch [nama]
    /goal <kondisi> /review [provider/model] /mcp
    /worktree [new <nama>|list|rm <nama>] /exit /quit
  Custom commands: .keya/commands/<nama>.md (project) + ~/.keya/commands/<nama>.md (global) jadi /<nama> ($ARGUMENTS, $1..$9); frontmatter agent: mendelegasikan ke subagent. Rules: .keya/rules/*.md + ~/.keya/rules/*.md (frontmatter paths: glob = khusus path itu, tanpa paths = selalu aktif). Subagent: .keya/agents/*.md + ~/.keya/agents/*.md (frontmatter name/description/model/provider/tools, isi = system prompt agent) lewat tool spawn_agent. Hooks: .keya/hooks.json + ~/.keya/hooks.json (SessionStart/PreToolUse/PostToolUse/Stop; PreToolUse bisa memblokir tool).
  Trust (kepercayaan item project): command/rule/agent/hook/skill project + instruksi AGENTS.md/KEYA.md secara bawaan langsung dipercaya/aktif; kelola di /trust (matikan per item/semua, atau /trust ketat untuk mode wajib izin per hash — sidik isi file). Global milikmu sendiri. Mode frontmatter command hanya boleh menurunkan izin mode sesi (plan<ask<yolo), tidak pernah menaikkan.
  MCP: .keya/mcp.json + ~/.keya/mcp.json ({servers:{nama:{command,args,env,timeout}}}) — tool server jadi mcp__<server>__<tool>, butuh izin, ditolak di mode plan, server project bawaan aktif, kelola di /trust.
  Worktree (folder kerja git terpisah): /worktree new <nama> (.keya/worktrees/<nama>, branch keya/<nama>); spawn_agent isolation:"worktree" menjalankan subagent terisolasi di worktree baru.`;

const SLASH_HELP = [
  ['/help', 'Bantuan ini', 'Bantuan'],
  ['/provider', 'Pilih provider aktif (menu panah; pipa: picker bernomor; tersimpan di config)', 'Provider dan model'],
  ['/provider <nama>', 'Ganti provider aktif (model ikut provider; tersimpan di config)', 'Provider dan model'],
  ['/model', 'Pilih model dari semua provider (berkelompok per provider; filter nama model/provider; pipa: bernomor)', 'Provider dan model'],
  ['/model <nama>', 'Ganti model; nama di provider lain ikut memindah provider (ambigu ditolak; bentuk <provider>/<model> diterima bila tidak bentrok)', 'Provider dan model'],
  ['/models', 'Alias /model: picker model lintas provider (pipa: daftar bernomor berkelompok)', 'Provider dan model'],
  ['/skills', 'Daftar skill terpasang + status trust project (menu panah; Enter = muat)', 'Skill dan project'],
  ['/skill [nama]', 'Muat skill manual untuk giliran berikut (tanpa nama = /skills)', 'Skill dan project'],
  ['/theme [nama|nomor]', 'Ganti tema: default (nama tema bawaan) / matrix / mono / sunset (tanpa argumen: pilih nomor/nama)', 'Tampilan'],
  ['/steps [n]', 'Batas langkah tool per giliran (bawaan 50, 1–500; mentok ditanya lanjut, berhenti = laporan efek tool terakhir + penutup tanpa tool)', 'Mode dan izin'],
  ['/markdown [on|off]', 'Render markdown penuh di jawaban (bawaan on; off = tampilan lama)', 'Tampilan'],
  ['/syntax [on|off]', 'Syntax highlighting blok kode + diff (bawaan on)', 'Tampilan'],
  ['/treediff [on|off]', 'Mini-diff isi baris berubah di tree eksekusi (bawaan on)', 'Tampilan'],
  ['/expand [file]', 'Diff perubahan terakhir tampil penuh (alias /full; hanya sesi ini)', 'Tampilan'],
  ['/doctor', 'Cek kesehatan config/provider/skills/agent/hook/MCP/Node/git/folder project (tidak mengubah file; menghubungi provider)', 'Tugas dan loop'],
  ['/checkpoint [nama|file…]', 'Checkpoint (snapshot file untuk rollback): simpan file berubah sesi ini atau file yang disebut', 'Checkpoint dan file'],
  ['/checkpoints', 'Daftar checkpoint tersimpan', 'Checkpoint dan file'],
  ['/checkpoint hapus <nomor|id>', 'Hapus checkpoint/snapshot (argumen wajib; konfirmasi detail di REPL)', 'Checkpoint dan file'],
  ['/rollback [id]', 'Balikkan file ke checkpoint (bawaan: terakhir; daftar perubahan + konfirmasi di mode ask; keadaan sekarang di-snapshot pengaman dulu)', 'Checkpoint dan file'],
  ['/cost', 'Rincian tokens sesi per model+provider', 'Sesi dan konteks'],
  ['/context', 'Estimasi pemakaian konteks per kategori (system/rules/skill/riwayat/tool/skema tool/gambar)', 'Sesi dan konteks'],
  ['/commands', 'Daftar custom command (.keya/commands + ~/.keya/commands)', 'Skill dan project'],
  ['/rules', 'Daftar rules + status aktif (.keya/rules + ~/.keya/rules)', 'Skill dan project'],
  ['/agents', 'Daftar subagent + status trust (.keya/agents + ~/.keya/agents)', 'Skill dan project'],
  ['/hooks', 'Daftar hook + status trust (.keya/hooks.json + ~/.keya/hooks.json)', 'Skill dan project'],
  ['/trust [matikan|nyalakan|ketat|bawaan|semua|<jenis>/<nama>]', 'Pengaturan trust project: bawaan langsung aktif; tanpa argumen daftar + status, matikan/nyalakan per item atau semua, ketat = wajib izin per hash (sidik isi file), bawaan = kembali percaya', 'Mode dan izin'],
  ['/bg <perintah>', 'Jalankan perintah bash di background', 'Tugas dan loop'],
  ['/jobs', 'Daftar tugas background', 'Tugas dan loop'],
  ['/job <id>', 'Output terakhir tugas background', 'Tugas dan loop'],
  ['/job stop <id>', 'Hentikan tugas background (SIGTERM, lalu SIGKILL grup bila diabaikan; ditunggu sampai mati)', 'Tugas dan loop'],
  ['/undo', 'Pulihkan perubahan file terakhir (write/edit)', 'Checkpoint dan file'],
  ['/copy', 'Salin jawaban terakhir ke clipboard', 'Tampilan'],
  ['/clear', 'Bersihkan konteks sesi ini (konfirmasi dulu; file sesi tersimpan tidak dihapus)', 'Sesi dan konteks'],
  ['/plan', 'Mode plan: hanya baca, tulis/edit/bash ditolak', 'Mode dan izin'],
  ['/build', 'Mode build: kembali ke ask (tanya dulu) atau yolo (tanpa izin)', 'Mode dan izin'],
  ['/yolo', 'Mode yolo: tanpa izin, shell penuh (ketik lagi untuk kembali ke ask)', 'Mode dan izin'],
  ['/diff', 'Daftar file berubah sesi ini (dari stack undo)', 'Tampilan'],
  ['/revert <nomor|path>', 'Kembalikan file ke isi sebelum sesi ini', 'Checkpoint dan file'],
  ['/compact', 'Ringkas riwayat sesi (hemat konteks/tokens)', 'Sesi dan konteks'],
  ['/notify [on|off]', 'Notifikasi Termux sesudah giliran selesai', 'Tampilan'],
  ['/save', 'Simpan sesi', 'Sesi dan konteks'],
  ['/resume', 'Pilih & muat sesi tersimpan (picker)', 'Sesi dan konteks'],
  ['/sessions', 'Alias /resume', 'Sesi dan konteks'],
  ['/rewind [n] [--files]', 'Mundur n giliran percakapan (bawaan 1); --files sekalian rollback file ke checkpoint bersesuaian', 'Sesi dan konteks'],
  ['/branch [nama]', 'Fork sesi sekarang jadi sesi baru (asal utuh), lanjut di branch', 'Sesi dan konteks'],
  ['/goal <kondisi>', 'Loop sampai GOAL_DONE (+ --check "<perintah>" kode keluar 0 (berhasil); --max N, bawaan 10)', 'Tugas dan loop'],
  ['/goal', 'Status goal (terakhir/aktif)', 'Tugas dan loop'],
  ['/goal clear', 'Batalkan/hapus goal', 'Tugas dan loop'],
  ['/review [provider/model]', 'Review read-only git diff (staged+unstaged), provider/model kedua bila ada', 'Tugas dan loop'],
  ['/mcp', 'Daftar server MCP + tool + status trust (.keya/mcp.json + ~/.keya/mcp.json)', 'Skill dan project'],
  ['/worktree [new <nama>|list|rm <nama> [--force] [--branch]]', 'Worktree (folder kerja git terpisah) Keya di .keya/worktrees/<nama> (branch keya/<nama>)', 'Checkpoint dan file'],
  ['/exit', 'Keluar', 'Keluar'],
  ['/quit', 'Alias /exit: keluar', 'Keluar'],
  ['/full [file]', 'Alias /expand: diff perubahan terakhir tampil penuh', 'Tampilan'],
];
// Bantuan slash berkelompok per kategori; command di baris sendiri,
// deskripsi menjorok dan dibungkus sesuai lebar terminal supaya muat
// di HP tanpa wrap berantakan (temuan 20).
function slashHelpText(width) {
  const w = Math.max(24, Math.min(width || (process.stdout.columns || 80), 100));
  const order = [];
  const groups = new Map();
  for (const [c, d, cat] of SLASH_HELP) {
    const k = cat || 'Lainnya';
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push([c, d]);
  }
  const lines = [];
  for (const cat of order) {
    if (lines.length) lines.push('');
    lines.push(cat + ':');
    for (const [c, d] of groups.get(cat)) {
      lines.push('  ' + c);
      for (const wl of ui.wrapStyled(d, Math.max(16, w - 4))) lines.push('    ' + wl);
    }
  }
  return lines.join('\n');
}

// Nama slash builtin: custom command bernama sama kalah (builtin menang)
// dan ditandai bentrok di /commands.
const BUILTIN_SLASH = [...new Set([...SLASH_HELP.map(([c]) => c.slice(1).split(' ')[0]), 'full', 'quit'])];

// System prompt segar: indeks skill + rules selalu-aktif terpercaya
// (v0.26.0). Bagian-bagiannya dicatat ke ctx.systemParts supaya /context
// bisa memisahkan kategori system/rules/indeks skill dengan jujur.
function buildSystemPrompt(cwd, cfg, ctx) {
  const skills = skillsLib.discoverSkills({ cwd });
  const rulesText = rulesLib.alwaysRulesText(rulesLib.discoverRules({ cwd }));
  const agentsText = agentsLib.agentIndexPrompt(agentsLib.discoverAgents({ cwd }));
  if (ctx) ctx.systemParts = { rules: rulesText, skills: skillsLib.skillIndexPrompt(skills) };
  return systemPrompt(cwd, skills, { webSearch: cfg && cfg.webSearch, rulesText, agentsText });
}

// Manager MCP per sesi (v0.29.0): dibuat malas, server di-start malas
// pula (giliran pertama / /mcp). Proses anak dibersihkan saat keya
// keluar lewat jalur mana pun (exit hook sinkron: SIGTERM ke anak).
function getMcp(ctx) {
  if (!ctx.mcp) {
    ctx.mcp = mcpLib.createMcpManager({ cwd: ctx.cwd, version: VERSION });
    process.once('exit', () => { try { ctx.mcp.closeAllSync(); } catch {} });
  }
  return ctx.mcp;
}

// Command/rule project yang belum dipercaya (prompt pihak ketiga yang
// Item project yang belum dipercaya (prompt pihak ketiga yang
// belum diizinkan user) — tidak aktif sampai /trust.
// Semua item project yang dikelola /trust (aktif, dimatikan, maupun
// belum dipercaya di mode ketat).
function projectTrustItems(cwd) {
  const skillResult = skillsLib.discoverSkills({ cwd });
  const cmdResult = commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH });
  const ruleResult = rulesLib.discoverRules({ cwd });
  return [
    ...[...cmdResult.commands, ...(cmdResult.untrusted || [])]
      .filter(c => c.source === 'project' && !c.conflict).map(item => ({ kind: 'commands', item })),
    ...[...ruleResult.rules, ...(ruleResult.untrusted || [])]
      .filter(r => r.source === 'project').map(item => ({ kind: 'rules', item })),
    ...agentsLib.discoverAgents({ cwd }).agents
      .filter(a => a.source === 'project').map(item => ({ kind: 'agents', item })),
    ...hooksLib.discoverHooks({ cwd }).files
      .filter(f => f.source === 'project' && f.count > 0).map(item => ({ kind: 'hooks', item })),
    ...mcpLib.discoverMcp({ cwd }).servers
      .filter(m => m.source === 'project').map(item => ({ kind: 'mcp', item })),
    ...skillResult.skills
      .filter(sk => sk.source === 'project').map(item => ({ kind: 'skills', item })),
    ...(skillResult.untrusted || []).map(item => ({ kind: 'skills', item })),
    ...trustLib.discoverProjectInstructions(cwd)
      .filter(ins => !ins.rejected).map(item => ({ kind: 'instruksi', item })),
  ];
}
function untrustedProjectItems(cwd) {
  const items = [];
  const cmdResult = commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH });
  for (const c of [...cmdResult.commands, ...(cmdResult.untrusted || [])]) {
    if (c.source === 'project' && !c.trusted && !c.conflict) items.push({ kind: 'commands', item: c });
  }
  const ruleResult = rulesLib.discoverRules({ cwd });
  for (const r of [...ruleResult.rules, ...(ruleResult.untrusted || [])]) {
    if (r.source === 'project' && !r.trusted) items.push({ kind: 'rules', item: r });
  }
  for (const a of agentsLib.discoverAgents({ cwd }).agents) {
    if (a.source === 'project' && !a.trusted) items.push({ kind: 'agents', item: a });
  }
  for (const f of hooksLib.discoverHooks({ cwd }).files) {
    if (f.source === 'project' && !f.trusted && f.count > 0) items.push({ kind: 'hooks', item: f });
  }
  for (const m of mcpLib.discoverMcp({ cwd }).servers) {
    if (m.source === 'project' && !m.trusted) items.push({ kind: 'mcp', item: m });
  }
  for (const sk of skillsLib.discoverSkills({ cwd }).untrusted || []) {
    items.push({ kind: 'skills', item: sk });
  }
  for (const ins of trustLib.discoverProjectInstructions(cwd)) {
    if (!ins.trusted && !ins.rejected) items.push({ kind: 'instruksi', item: ins });
  }
  return items;
}
// Pemberitahuan startup cukup satu baris: daftar nama lengkap ada di
// /trust. Dinding nama di bawah banner bikin awalan terlihat berantakan,
// apalagi di HP. Satu-dua item masih enak disebut namanya.
function untrustedNotice(cwd) {
  // Trust eksekusi (v0.30.1): hook/MCP project yang belum diizinkan
  // selalu disebut satu baris ringkas (tidak jalan/di-start sebelum
  // izin) — startup tetap rapih, tanpa daftar nama. Item prompt hanya
  // disebut di mode ketat; bawaan mereka langsung aktif.
  const items = untrustedProjectItems(cwd);
  const execItems = items.filter(({ kind }) => kind === 'hooks' || kind === 'mcp');
  if (trustLib.trustProjectEnabled()) {
    if (!execItems.length) return null;
    return `⚠ ${execItems.length} item eksekusi project (hook/MCP) belum diizinkan — tidak jalan sebelum izin · /trust untuk melihat`;
  }
  if (!items.length) return null;
  const names = items.length <= 2
    ? ` (${items.map(({ kind, item }) => `${kind}/${item.name}`).join(', ')})`
    : '';
  return `⚠ ${items.length} item project belum dipercaya${names} · /trust untuk melihat`;
}

// Catatan jujur saat custom command jalan: model/mode giliran itu dan
// delegasi subagent (frontmatter agent:, v0.27.0) tidak disembunyikan.
function commandMetaNote(meta) {
  if (!meta) return null;
  const parts = [`[command /${meta.name} · ${meta.source}`];
  if (meta.mode) parts.push(`${copy.modeLabel(meta.mode)} (giliran ini)`);
  if (meta.modeNote) parts.push(meta.modeNote);
  if (meta.model) parts.push(`model=${meta.model} (giliran ini)`);
  if (meta.agent) parts.push(`agent=${meta.agent} (delegasi subagent)`);
  return parts.join(' · ') + ']';
}

// Auto per kategori bash untuk prompt [a] di /bg + goal-check: sama
// seperti tool bash di lib/agent — [a] hanya menyalakan kategori bash,
// bukan semua tool. gate.auto boolean lama tetap berarti semua kategori.
function autoCategory(gate, category) {
  if (!gate) return false;
  if (gate.auto) return true;
  const cats = gate.autoCats;
  if (cats instanceof Set) return cats.has(category);
  if (cats && typeof cats === 'object') return !!cats[category];
  return false;
}
function enableAutoCategory(gate, category) {
  if (gate.autoCats instanceof Set) gate.autoCats.add(category);
  else if (gate.autoCats && typeof gate.autoCats === 'object') gate.autoCats[category] = true;
  else gate.autoCats = new Set([category]);
}
function autoBash(gate) { return autoCategory(gate, 'bash'); }
function enableAutoBash(gate) { enableAutoCategory(gate, 'bash'); }

// Validasi target delegasi custom command agent: (v0.27.0) sebelum
// giliran jalan. Return { agent } bila boleh jalan, atau { error }
// jujur: agent tidak ditemukan / agent project belum dipercaya (di
// terminal interaktif ditanya sekali, pola trust command).
async function resolveCommandAgent(custom, cwd, gate, isTTY) {
  const discovered = agentsLib.discoverAgents({ cwd });
  const agent = agentsLib.findAgent(discovered, custom.agent);
  if (!agent) {
    const names = discovered.agents.map(a => a.name);
    return { error: `[command /${custom.name}] agent "${custom.agent}" tidak ditemukan — tidak dijalankan. Agent yang tersedia: ${names.length ? names.join(', ') : '(belum ada)'} (daftar: /agents).` };
  }
  if (agent.source === 'project' && !agent.trusted) {
    if (isTTY && gate && gate.ask) {
      const summary = [
        `trust: agent project "${agent.name}" belum dipercaya`,
        `file: ${agent.path}`,
        agent.description ? `deskripsi: ${agent.description}` : null,
        'Isinya adalah system prompt dari project ini. Izinkan agent ini? Kepercayaan dicatat per hash (sidik isi file); isi berubah = tanya lagi.',
        copy.onceOnlyText(),
      ].filter(Boolean).join('\n');
      const ans = await gate.ask(summary, null, { autoCategory: null });
      if (ans !== 'y') {
        return { error: `[command /${custom.name} dibatalkan — agent "${agent.name}" belum dipercaya]` };
      }
      try { trustLib.recordTrust(agent.path, agent.hash); }
      catch (e) { return { error: '[trust] gagal mencatat kepercayaan: ' + e.message }; }
    } else {
      return { error: `[command /${custom.name}] agent project "${agent.name}" belum dipercaya — tidak dijalankan. Baca ${agent.path}, lalu izinkan dengan /trust agents/${agent.name}.` };
    }
  }
  return { agent };
}


function providersText(store) {
  const names = configuredProviderNames(store);
  if (!names.length) return '(' + copy.NO_PROVIDER_TEXT + ')';
  return names.map(n => {
    const p = store.providers[n];
    const mark = n === store.activeProvider ? copy.ACTIVE_MARK + ' ' : '';
    const line1 = `${mark}${n} — ${p.model}`;
    const line2 = C.dim(`  alamat API ${p.baseURL} · kunci API ${p.apiKey ? 'terisi' : 'kosong'}`);
    return line1 + '\n' + line2;
  }).join('\n');
}
// Detail konfirmasi hapus provider (temuan 16): objek + akibat +
// pengganti aktif, sama di CLI dan menu.
function providerRemoveDetail(store, name) {
  const p = store.providers[name] || {};
  const aktif = name === store.activeProvider;
  const pengganti = configuredProviderNames(store).find(n => n !== name);
  return `Hapus provider "${name}"? Model ${p.model || '-'} · alamat API ${p.baseURL || '-'}${aktif ? ' · sedang aktif' : ''}. `
    + 'Alamat, kunci API, dan daftar modelnya ikut terhapus dan tidak bisa dibatalkan.'
    + (aktif ? (pengganti ? ` Provider "${pengganti}" menjadi aktif.` : ' Sesudah ini belum ada provider aktif.') : '');
}
function printProviders(store) { console.log(providersText(store)); }

function flagVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

// Pembaca input wizard. TTY: raw mode per baris — mendukung input TERSEMBUNYI
// (hidden=true, untuk apiKey: echo '•' per karakter, karakter asli tidak
// pernah ditulis ke terminal). Non-TTY/pipe: antrean event 'line' readline.
function createAsker() {
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);
  if (!tty) {
    const rl = readline.createInterface({ input: process.stdin });
    const queue = [];
    const waiters = [];
    let closed = false;
    rl.on('line', l => { if (waiters.length) waiters.shift()(l); else queue.push(l); });
    rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
    const ask = (label) => new Promise(res => {
      process.stdout.write(label);
      if (queue.length) return res(queue.shift());
      if (closed) return res('');
      waiters.push(res);
    });
    return { ask, close: () => rl.close() };
  }
  const ask = (label, hidden = false) => new Promise(resolve => {
    const stdin = process.stdin;
    process.stdout.write(label);
    const wasRaw = !!stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let val = '';
    let done = false;
    const cleanup = () => { stdin.off('data', onData); try { stdin.setRawMode(wasRaw); } catch {} stdin.pause(); };
    // Audit R7: sesudah field TERSEMBUNYI (apiKey), paste multi-baris yang
    // sisa barisnya masih mengalir di stdin akan terjawab OTOMATIS ke
    // pertanyaan berikutnya (sisa paste key masuk ke field model). Karena
    // itu khusus sesudah field sensitif, stdin di-DRAIN: data dibuang
    // sampai hening 150ms (potongan paste tiba beruntun dalam hitungan ms;
    // ketikan manusia untuk pertanyaan berikut datang sesudah ia membaca
    // prompt-nya), dibatasi maks 1 detik, baru jawaban diserahkan.
    const drainThenResolve = () => {
      let silence = null;
      let cap = null;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (silence) clearTimeout(silence);
        if (cap) clearTimeout(cap);
        stdin.off('data', onDrain);
        try { stdin.setRawMode(wasRaw); } catch {}
        stdin.pause();
        resolve(val);
      };
      const arm = () => { if (silence) clearTimeout(silence); silence = setTimeout(finish, 150); };
      const onDrain = (d) => {
        if (String(d).includes('\x03')) { // Ctrl+C di tengah drain = keluar bersih
          if (silence) clearTimeout(silence);
          if (cap) clearTimeout(cap);
          stdin.off('data', onDrain);
          try { stdin.setRawMode(wasRaw); } catch {}
          process.stdout.write('\n');
          process.exit(130);
        }
        arm(); // data paste masih mengalir -> perpanjang masa buang
      };
      cap = setTimeout(finish, 1000);
      stdin.on('data', onDrain);
      arm();
    };
    const onData = (d) => {
      if (done) return;
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          done = true;
          stdin.off('data', onData);
          process.stdout.write('\n');
          if (hidden) { drainThenResolve(); return; }
          try { stdin.setRawMode(wasRaw); } catch {} stdin.pause();
          return resolve(val);
        }
        if (ch === '\x03') { cleanup(); process.stdout.write('\n'); process.exit(130); }
        if (ch === '\x7f' || ch === '\b') { if (val.length) { val = val.slice(0, -1); process.stdout.write('\b \b'); } continue; }
        if (ch >= ' ') { val += ch; process.stdout.write(hidden ? '•' : ch); }
      }
    };
    stdin.on('data', onData);
  });
  return { ask, close: () => {} };
}

async function cmdProvider(args) {
  const sub = args[0];
  const store = loadStore();
  if (!sub) {
    // v0.14.0: tanpa subcommand di TTY = menu interaktif provider.
    // Non-TTY/pipa: daftar + bantuan subcommand, tidak menggantung.
    if (interactiveEnabled()) {
      ui.setTheme(store.theme);
      try {
        await providerMenu({ store, fetchModels, reloadStore: () => loadStore(false) });
      } catch (e) {
        if (e instanceof CancelError) { console.log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
      return;
    }
    printProviders(store);
    console.log('\nSubcommand: keya provider add | use [nama] | rename <lama> <baru> | remove [nama] | list');
    return;
  }
  if (sub === 'list') return printProviders(store);
  if (sub === 'use') {
    let name = args[1];
    if (!name && interactiveEnabled() && configuredProviderNames(store).length) {
      try { ui.setTheme(store.theme);
      name = await pickProviderInteractive(store, 'Provider aktif'); }
      catch (e) {
        if (e instanceof CancelError) { console.log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
    }
    if (!name || !hasOwn(store.providers, name) || isPlaceholderProvider(name, store.providers[name])) {
      console.error('✗ Provider tidak ditemukan: ' + (name || '') + (configuredProviderNames(store).length ? '' : ' — ' + copy.NO_PROVIDER_TEXT));
      process.exitCode = 1; return;
    }
    store.activeProvider = name;
    saveStore(store);
    return console.log(`Provider aktif: ${name} · model ${store.providers[name].model}`);
  }
  if (sub === 'remove') {
    let name = args.find((a, i) => i > 0 && a !== '--force');
    const force = args.includes('--force');
    if (!name && interactiveEnabled() && configuredProviderNames(store).length) {
      try {
        ui.setTheme(store.theme);
        name = await pickProviderInteractive(store, 'Hapus provider');
      } catch (e) {
        if (e instanceof CancelError) { console.log('Dibatalkan — provider tidak dihapus.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
    }
    if (!name || !hasOwn(store.providers, name) || isPlaceholderProvider(name, store.providers[name])) {
      console.error('✗ Provider tidak ditemukan: ' + (name || '') + (configuredProviderNames(store).length ? '' : ' — ' + copy.NO_PROVIDER_TEXT));
      process.exitCode = 1; return;
    }
    // Destruktif seragam (temuan 16): TTY wajib konfirmasi detail;
    // non-TTY wajib --force eksplisit (bukan hanya provider aktif).
    if (!force) {
      if (!interactiveEnabled()) {
        console.error('✗ ' + providerRemoveDetail(store, name) + ' Jalankan di terminal interaktif untuk konfirmasi, atau tambahkan --force bila memang yakin.');
        process.exitCode = 1; return;
      }
      ui.setTheme(store.theme);
      const session = new PromptSession({ frame: promptFrame('provider') });
      let yakin;
      try {
        yakin = await session.selectList({
          title: providerRemoveDetail(store, name),
          items: [
            { label: 'Tidak, batalkan', value: false, hint: 'provider tidak berubah' },
            { label: 'Ya, hapus provider', value: true, hint: 'tidak bisa dibatalkan' },
          ],
        });
      } catch (e) {
        if (e instanceof CancelError) { console.log('Dibatalkan — provider tidak dihapus.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      } finally { session.close(); }
      if (!yakin) { console.log('Dibatalkan — provider tidak dihapus.'); return; }
    }
    const wasActive = store.activeProvider === name;
    delete store.providers[name];
    if (wasActive) store.activeProvider = configuredProviderNames(store)[0] || null;
    saveStore(store);
    return console.log(`Provider "${name}" dihapus. Penghapusan ini tidak bisa dibatalkan.${wasActive ? (store.activeProvider ? ` Provider aktif sekarang: ${store.activeProvider}.` : ' Sekarang belum ada provider aktif — tambahkan dengan keya provider add.') : ''}`);
  }
  if (sub === 'rename') {
    const oldName = args[1];
    const newName = args[2];
    if (!oldName || !newName) { console.error('✗ Pakai: keya provider rename <lama> <baru>'); process.exitCode = 1; return; }
    if (!hasOwn(store.providers, oldName) || isPlaceholderProvider(oldName, store.providers[oldName])) { console.error('✗ Provider tidak ditemukan: ' + oldName); process.exitCode = 1; return; }
    const nameErr = providerNameError(newName);
    if (nameErr) { console.error('✗ ' + nameErr); process.exitCode = 1; return; }
    if (hasOwn(store.providers, newName)) { console.error('✗ Nama provider sudah dipakai: ' + newName); process.exitCode = 1; return; }
    const rebuilt = {};
    for (const [k, v] of Object.entries(store.providers)) rebuilt[k === oldName ? newName : k] = v;
    store.providers = rebuilt;
    if (store.activeProvider === oldName) store.activeProvider = newName;
    saveStore(store);
    return console.log(`Provider diganti nama: ${oldName} → ${newName}`);
  }
  if (sub === 'add') {
    let name = flagVal(args, '--name');
    let baseURL = flagVal(args, '--base-url');
    let apiKey = flagVal(args, '--api-key');
    let model = flagVal(args, '--model');
    let fetchedModels = null; // daftar model hasil fetch wizard (disimpan ke config)
    if ((!name || !baseURL || validateBaseURL(baseURL) || !model) && interactiveEnabled()) {
      // v0.13.0: wizard interaktif penuh di TTY (panah/filter/konfirmasi).
      let hasil;
      try {
        ui.setTheme(store.theme);
        hasil = await providerAddInteractive(store, { name, baseURL, apiKey, model }, { fetchModels });
      } catch (e) {
        if (e instanceof CancelError) {
          console.log('Dibatalkan — provider tidak tersimpan.');
          process.exitCode = e.ctrlC ? 130 : 1;
          return;
        }
        throw e;
      }
      if (!hasil || hasil.cancelled) { console.log('Dibatalkan — provider tidak tersimpan.'); return; }
      ({ name, baseURL, apiKey, model, fetchedModels } = hasil);
    } else if (!name || !baseURL || validateBaseURL(baseURL) || !model) {
      // Urutan wizard teks: nama -> alamat API -> kunci API tersembunyi
      // -> model -> ringkasan yang bisa dikoreksi per field. Tidak ada
      // langkah preset; contoh yang ditampilkan generik.
      const asker = createAsker();
      const askName = async () => (await asker.ask('Nama provider (nama bebas, mis. provider-saya): ')).trim();
      const askBaseURL = async () => {
        let v = baseURL;
        for (let attempt = 0; attempt < 5 && (!v || validateBaseURL(v)); attempt++) {
          if (v) console.log(validateBaseURL(v));
          v = (await asker.ask(`Alamat API / baseURL (mis. ${BASE_URL_EXAMPLE}): `)).trim();
          if (!v) console.log(validateBaseURL(v));
        }
        return v;
      };
      const askModel = async () => {
        const want = (await asker.ask('Ambil daftar model dari provider? (Y/n): ')).trim().toLowerCase();
        if (want === '' || want === 'y' || want === 'ya' || want === 'yes' || want === 'ok') {
          try {
            fetchedModels = await fetchModels({ baseURL, apiKey: apiKey || '' });
            if (fetchedModels.length) {
              console.log('Model dari provider:');
              fetchedModels.forEach((m, i) => console.log(`  ${i + 1}) ${m}`));
              const pick = (await asker.ask('Pilih nomor model (atau ketik nama manual): ')).trim();
              if (/^\d+$/.test(pick) && fetchedModels[parseInt(pick, 10) - 1]) return fetchedModels[parseInt(pick, 10) - 1];
              if (pick) return pick;
            } else console.log('(provider tidak mengembalikan model — isi nama model manual)');
          } catch (e) { console.log('Gagal ambil daftar model: ' + e.message + ' — isi nama model manual.'); fetchedModels = null; }
        }
        return (await asker.ask('Nama model (persis seperti di provider): ')).trim();
      };
      try {
        console.log(copy.PROVIDER_MODEL_GLOSS);
        if (!name) name = await askName();
        if (!baseURL || validateBaseURL(baseURL)) baseURL = await askBaseURL();
        if (validateBaseURL(baseURL)) {
          console.error('✗ ' + validateBaseURL(baseURL));
          process.exitCode = 1;
          return;
        }
        if (apiKey === undefined) apiKey = await asker.ask('Kunci API / apiKey (boleh kosong, tampil sebagai •): ', true);
        if (!model) model = await askModel();
        // Ringkasan + koreksi per field tanpa ulang dari awal (temuan 17).
        let summaryAttempts = 0;
        for (;;) {
          console.log('Ringkasan provider — periksa sebelum simpan:');
          console.log(`  1) nama: ${name}`);
          console.log(`  2) alamat API: ${String(baseURL).replace(/\/+$/, '')}`);
          console.log(`  3) kunci API: ${apiKey ? 'terisi (***)' : 'kosong'}`);
          console.log(`  4) model: ${model}`);
          const aksi = (await asker.ask('Simpan? Ketik s untuk simpan, 1–4 untuk ubah field itu, atau q untuk batal: ')).trim().toLowerCase();
          if (aksi === 's' || aksi === 'simpan' || aksi === 'y' || aksi === 'ya') break;
          if (aksi === 'q' || aksi === 'batal' || aksi === 'n') { console.log('Dibatalkan — provider tidak tersimpan.'); return; }
          if (aksi === '1') name = await askName();
          else if (aksi === '2') { const lama = baseURL; baseURL = ''; baseURL = await askBaseURL(); if (validateBaseURL(baseURL)) baseURL = lama; fetchedModels = null; }
          else if (aksi === '3') apiKey = await asker.ask('Kunci API / apiKey baru (boleh kosong, tampil sebagai •): ', true);
          else if (aksi === '4') { model = ''; model = await askModel(); }
          else {
            summaryAttempts++;
            if (summaryAttempts >= 5) { console.log('Dibatalkan — pilihan ringkasan tidak dikenal; provider tidak tersimpan.'); return; }
            console.log('Pilihan tidak dikenal — ketik s (simpan), 1–4 (ubah field), atau q (batal).');
          }
        }
      } finally { asker.close(); }
    }
    if (!name || !baseURL || !model) { console.error('✗ Nama provider, alamat API, dan model wajib diisi.'); process.exitCode = 1; return; }
    const addNameErr = providerNameError(name);
    if (addNameErr) { console.error('✗ ' + addNameErr); process.exitCode = 1; return; }
    const baseURLError = validateBaseURL(baseURL);
    if (baseURLError) { console.error('✗ ' + baseURLError); process.exitCode = 1; return; }
    apiKey = apiKey || '';
    baseURL = String(baseURL).replace(/\/+$/, '');
    const firstProvider = !hasConfiguredProvider(store);
    const wasActive = store.activeProvider === name;
    store.providers[name] = { baseURL, apiKey, model, ...(fetchedModels && fetchedModels.length ? { models: fetchedModels } : {}) };
    if (firstProvider) {
      for (const n of Object.keys(store.providers)) {
        if (n !== name && isPlaceholderProvider(n, store.providers[n])) delete store.providers[n];
      }
      store.activeProvider = name;
    }
    saveStore(store);
    return console.log(firstProvider
      ? `Provider "${name}" tersimpan dan langsung aktif (provider pertama). Model: ${model}.`
      : wasActive
        ? `Provider "${name}" tersimpan dan tetap aktif. Model: ${model}.`
        : `Provider "${name}" tersimpan, belum aktif. Aktifkan dengan: keya provider use ${name}`);
  }
  console.error('✗ Sub-perintah provider tidak dikenal: ' + sub);
  process.exitCode = 1;
}

// --- Skill CLI (v0.18.0): keya skill list|show|add|remove ---
async function cmdSkill(args) {
  const sub = args[0];
  const cwd = process.cwd();
  const force = args.includes('--force');
  const positional = args.slice(1).filter(a => a !== '--force');
  try { ui.setTheme(loadStore(false).theme); } catch {}
  if (!sub || sub === 'list') {
    console.log(skillsLib.formatSkillList(skillsLib.discoverSkills({ cwd })));
    if (!sub) console.log('\nSubcommand: keya skill list | show <nama> | add <folder|url-git> [--force] | remove <nama> [--force]');
    return;
  }
  if (sub === 'show') {
    const name = positional[0];
    if (!name) { console.error('✗ Pakai: keya skill show <nama>'); process.exitCode = 1; return; }
    const result = skillsLib.discoverSkills({ cwd });
    const skill = skillsLib.findSkill(result, name);
    if (!skill) {
      const untrusted = (result.untrusted || []).find(s => s.name.toLowerCase() === String(name).toLowerCase());
      if (untrusted) {
        console.error(`✗ [skill ${untrusted.name}] skill project belum dipercaya — tidak ditampilkan. Baca ${untrusted.path}, lalu izinkan lewat REPL: /trust skills/${untrusted.name}.`);
        process.exitCode = 1;
        return;
      }
      const saran = skillsLib.suggestSkills(result, name);
      console.error(`✗ Skill tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}`);
      process.exitCode = 1;
      return;
    }
    const { body } = skillsLib.loadSkillBody(skill);
    console.log(`[skill: ${skill.name} (${skill.source})${skill.description ? ' — ' + skill.description : ''}]`);
    let syntax = true;
    try { syntax = loadStore(false).syntaxHighlight !== false; } catch {}
    console.log(highlightLib.highlightBlock(body, 'markdown', {
      theme: ui.getTheme(), color: ui.enabled, enabled: syntax,
    }));
    return;
  }
  if (sub === 'add') {
    const source = positional[0];
    if (!source) { console.error('✗ Pakai: keya skill add <folder|url-git> [--force]'); process.exitCode = 1; return; }
    // Repo berisi banyak skill: di TTY pilih pakai menu panah; non-TTY
    // installSkill melempar error berisi daftar nama (gagal jelas).
    const choose = interactiveEnabled() ? async (candidates) => {
      const session = new PromptSession({ frame: promptFrame('skill') });
      try {
        return await session.selectList({
          title: 'Pilih skill dari repo',
          items: candidates.map(c => ({ label: c.name, value: c, hint: c.description ? c.description.slice(0, 60) : '' })),
        });
      } finally { session.close(); }
    } : null;
    try {
      const installed = await skillsLib.installSkill(source, { cwd, force, choose });
      console.log(`Skill "${installed.name}" terpasang di ${installed.dest}${installed.description ? ' — ' + installed.description : ''}`);
      console.log('Pakai di sesi: /skill ' + installed.name + ' (atau biarkan keya memuatnya sendiri saat tugasnya cocok).');
    } catch (e) {
      if (e instanceof CancelError) { console.log('Dibatalkan — skill tidak dipasang.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
      console.error('✗ Gagal pasang skill: ' + e.message);
      process.exitCode = 1;
    }
    return;
  }
  if (sub === 'remove') {
    const name = positional[0];
    if (!name) { console.error('✗ Pakai: keya skill remove <nama> [--force]'); process.exitCode = 1; return; }
    if (!force) {
      if (!interactiveEnabled()) {
        console.error('✗ Hapus skill butuh konfirmasi: jalankan di terminal interaktif, atau tambahkan --force.');
        process.exitCode = 1;
        return;
      }
      const session = new PromptSession({ frame: promptFrame('skill') });
      let yakin;
      try {
        yakin = await session.selectList({
          title: `Hapus skill global "${name}"?`,
          items: [{ label: 'Tidak, batalkan', value: false }, { label: 'Ya, hapus', value: true }],
        });
      } catch (e) {
        if (e instanceof CancelError) { console.log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      } finally { session.close(); }
      if (!yakin) { console.log('Dibatalkan.'); return; }
    }
    try {
      const removed = skillsLib.removeSkill(name);
      console.log('Skill dihapus: ' + removed.name);
    } catch (e) { console.error('✗ ' + e.message); process.exitCode = 1; }
    return;
  }
  console.error('✗ Sub-perintah skill tidak dikenal: ' + sub + ' (list|show|add|remove)');
  process.exitCode = 1;
}

function parseFlags(argv) {
  const flags = { yolo: process.env.KEYA_YOLO === '1', plan: false, model: null, simple: process.env.KEYA_SIMPLE === '1', dashboard: process.env.KEYA_DASHBOARD === '1' };
  // Flag hanya sebelum perintah/prompt (temuan 12): parsing berhenti
  // di token non-flag pertama ("run", "config", ...). Sesudah itu
  // semuanya utuh milik perintah/prompt — `keya run halo --yolo`
  // adalah prompt "halo --yolo", bukan mode yolo. Flag sah:
  // keya --yolo --model x run "..." / keya --plan (REPL).
  let i = 0;
  for (; i < argv.length; i++) {
    if (argv[i] === '--yolo') flags.yolo = true;
    else if (argv[i] === '--plan') flags.plan = true;
    else if (argv[i] === '--dashboard') flags.dashboard = true;
    else if (argv[i] === '--simple') flags.simple = true;
    else if (argv[i] === '--model') flags.model = argv[++i];
    else break;
  }
  return { flags, rest: argv.slice(i) };
}

// File pribadi sesi/history (temuan 25): folder 0700, file 0600, tulis
// atomik tmp+rename — sesi/history memuat isi percakapan + ketikan user,
// tidak boleh terbaca user lain di perangkat bersama, dan crash di
// tengah tulis tidak meninggalkan file setengah tertulis. Folder/file
// lama 755/644 diperketat eksplisit (mode mkdir/write hanya berlaku
// saat membuat).
function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  try { fs.chmodSync(KEYA_DIR, 0o700); } catch {}
}
function writePrivateFileAtomic(file, content) {
  ensurePrivateDir(path.dirname(file));
  const tmp = file + `.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  return file;
}

// Format sesi v2 (v0.28.0): { version, messages, snapshots, branch? }.
// Format lama array polos tetap bisa di-resume (lib/sessions).
function saveSession(messages, meta = {}) {
  ensurePrivateDir(SESSIONS_DIR);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let file = path.join(SESSIONS_DIR, stamp + (meta.suffix || '') + '.json');
  for (let i = 2; fs.existsSync(file); i++) file = path.join(SESSIONS_DIR, `${stamp}${meta.suffix || ''}-${i}.json`);
  writeSessionFile(file, messages, meta);
  return file;
}

function writeSessionFile(file, messages, meta = {}) {
  stripImageParts(messages); // base64 gambar tidak masuk file sesi (v0.25.0)
  const data = sessionsLib.serializeSession({
    messages, snapshots: meta.snapshots, branch: meta.branch || null,
  });
  return writePrivateFileAtomic(file, JSON.stringify(data, null, 2));
}

// Snapshot ctx + tanda checkpoint (manual/otomatis) yang belum
// terpersist: checkpointId ditempel ke snapshot turn-nya.
function ctxSnapshots(ctx, messages) {
  const snaps = sessionsLib.mergeSnapshots(messages, ctx.snapshots);
  for (const mark of ctx.checkpointMarks || []) {
    const snap = snaps.find(x => x.turn === mark.turn);
    if (snap) snap.checkpointId = mark.id;
  }
  return snaps;
}
function markCheckpoint(ctx, messages, id) {
  if (!ctx.checkpointMarks) ctx.checkpointMarks = [];
  ctx.checkpointMarks.push({ turn: sessionsLib.userTurns(messages), id });
}

// Simpan sesi aktif REPL: satu file per sesi (dibuat saat simpan pertama,
// sesudahnya ditimpa) supaya /resume rapi — bukan satu file per giliran.
function saveCtxSession(ctx, messages) {
  ctx.snapshots = ctxSnapshots(ctx, messages);
  const meta = { snapshots: ctx.snapshots, branch: ctx.branchMeta || null };
  if (!ctx.sessionFile) ctx.sessionFile = saveSession(messages, meta);
  else writeSessionFile(ctx.sessionFile, messages, meta);
  if (ctx.sessionStats) costLib.saveCostSidecar(ctx.sessionFile, ctx.sessionStats);
  return ctx.sessionFile;
}

// Arsip backup (dipakai /compact SEBELUM riwayat diganti). Ditaruh di
// subfolder archive/ supaya tidak ikut tampil di picker /resume.
function archiveSession(messages) {
  const dir = path.join(SESSIONS_DIR, 'archive');
  ensurePrivateDir(dir);
  const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-compact.json');
  // Temuan 57: arsip dibersihkan dari base64 gambar (salinan; riwayat
  // hidup tidak diubah) — backup penuh bukan alasan menyimpan base64.
  return writePrivateFileAtomic(file, JSON.stringify(sessionsLib.stripImageData(messages), null, 2));
}

// Daftar sesi tersimpan untuk picker /resume: terbaru dulu, maks 15.
// Tiap item: { file, path, count, snippet, date }.
function listSessions() {
  let files = [];
  try { files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json')).sort().reverse(); } catch { return []; }
  const out = [];
  for (const f of files.slice(0, 15)) {
    const full = path.join(SESSIONS_DIR, f);
    let parsed = null;
    try { parsed = sessionsLib.parseSessionData(JSON.parse(fs.readFileSync(full, 'utf8'))); } catch {}
    if (!parsed) {
      // Sesi rusak ditandai di picker, tidak meruntuhkan daftar (temuan 38).
      out.push({
        file: f, path: full, count: 0, broken: true,
        snippet: '(sesi rusak — tidak bisa dimuat)',
        date: f.replace(/\.json$/, '').replace('T', ' ').slice(0, 19),
      });
      continue;
    }
    const msgs = parsed.messages;
    const firstUser = msgs.find(m => m && m.role === 'user' && typeof m.content === 'string');
    out.push({
      file: f,
      path: full,
      count: msgs.filter(m => m && m.role !== 'system').length,
      snippet: (parsed.branch ? `[branch ${parsed.branch.name}] ` : '') +
        (firstUser ? firstUser.content.replace(/\s+/g, ' ').slice(0, 50) : '(tanpa pesan user)'),
      date: f.replace(/\.json$/, '').replace('T', ' ').slice(0, 19),
    });
  }
  return out;
}

// --- Riwayat input REPL (v0.9.0) ---
// Persisten di ~/.keya/history: maks 500 baris, dimuat saat start, ditambah
// (dan langsung ditulis) tiap baris baru; baris kosong & duplikat berurutan
// tidak disimpan.
const HISTORY_PATH = path.join(KEYA_DIR, 'history');
const HISTORY_MAX = 500;
function loadHistory() {
  try { return fs.readFileSync(HISTORY_PATH, 'utf8').split('\n').map(s => s.trim()).filter(Boolean).slice(-HISTORY_MAX); }
  catch { return []; }
}
// Audit R3: ~/.keya/history menyimpan semua yang diketik — termasuk API key
// yang tidak sengaja ter-paste ke chat (bukan lewat wizard, yang inputnya
// tersembunyi dan tidak lewat sini). Baris yang TAMPAK seperti kredensial
// dilewati secara konservatif; perintah normal tidak terpengaruh.
function looksLikeSecret(s) {
  if (/^sk-[A-Za-z0-9_-]{16,}$/.test(s)) return true; // pola key OpenAI-style ter-paste polos
  if (/\bBearer\s+[A-Za-z0-9._-]{16,}/i.test(s)) return true;
  if (/\b(api[-_]?key|apikey|access[-_]?token|auth[-_]?token|password|passwd|secret)\b\s*[:=]/i.test(s)) return true;
  if (!/\s/.test(s) && /^[A-Za-z0-9_\-./+=]{40,}$/.test(s)) return true; // satu token panjang polos
  return false;
}
function appendHistory(hist, line) {
  const s = String(line).trim();
  if (!s) return hist;
  if (looksLikeSecret(s)) return hist;
  // Pesan multi-baris disimpan satu entri: newline diencode placeholder
  // yang sama dengan baris input (v0.24.0), jadi format file tetap
  // satu entri per baris dan ↑ memanggilnya utuh sebagai satu pesan.
  const enc = s.split('\n').join(NL);
  if (hist[hist.length - 1] === enc) return hist;
  hist.push(enc);
  while (hist.length > HISTORY_MAX) hist.shift();
  try { writePrivateFileAtomic(HISTORY_PATH, hist.join('\n') + '\n'); } catch {}
  return hist;
}
function flushHistory(hist) {
  try { writePrivateFileAtomic(HISTORY_PATH, hist.length ? hist.join('\n') + '\n' : ''); } catch {}
}

// Completer Tab readline: lengkapi slash command; untuk /provider, /model,
// /theme, /notify lengkapi argumen dari nama yang tersedia.
function makeCompleter(ctx) {
  return (line) => {
    if (!line.startsWith('/')) return [[], line];
    const sp = line.indexOf(' ');
    if (sp < 0) {
      let custom = [];
      try {
        custom = commandsLib.discoverCommands({ cwd: ctx.cwd, builtinNames: BUILTIN_SLASH })
          .commands.filter(c => !c.conflict).map(c => '/' + c.name);
      } catch {}
      const cmds = [...new Set([...SLASH_HELP.map(([c]) => c.split(' ')[0]), '/full', ...custom])];
      return [cmds.filter(c => c.startsWith(line)), line];
    }
    const cmd = line.slice(0, sp);
    const partial = line.slice(sp + 1);
    let pool = [];
    try {
      if (cmd === '/provider') pool = configuredProviderNames(loadStore(false));
      else if (cmd === '/model') {
        // Lintas provider: nama model semua provider + bentuk
        // provider/model, dari cache config saja (tidak menembak jaringan).
        pool = [];
        for (const pname of configuredProviderNames(loadStore(false))) { const p = loadStore(false).providers[pname];
          const models = [...new Set([...(Array.isArray(p.models) ? p.models : []), p.model].filter(Boolean).map(String))];
          for (const m of models) pool.push(m, `${pname}/${m}`);
        }
        pool = [...new Set(pool)];
      } else if (cmd === '/theme') pool = [...ui.THEMES];
      else if (cmd === '/notify' || cmd === '/markdown' || cmd === '/syntax' || cmd === '/treediff') pool = ['on', 'off'];
      else if (cmd === '/skill') pool = skillsLib.discoverSkills({ cwd: ctx.cwd }).skills.map(s => s.name);
      else if (cmd === '/goal') pool = ['clear'];
      else if (cmd === '/rewind') pool = ['--files'];
      else if (cmd === '/worktree') pool = ['new', 'list', 'rm'];
      else if (cmd === '/trust') pool = ['semua', 'matikan', 'nyalakan', 'ketat', 'bawaan', ...projectTrustItems(ctx.cwd).map(({ kind, item }) => `${kind}/${item.name}`)];
      else if (cmd === '/expand' || cmd === '/full') pool = (ctx.lastDiffs || []).map(d => d.path);
    } catch {}
    if (!pool.length) return [[], line];
    return [pool.filter(x => x.startsWith(partial)).map(x => cmd + ' ' + x), line];
  };
}

// Status notifikasi efektif sesi ini (env > config > deteksi Termux).
function notifyOn() {
  try { return notifyEnabled(loadStore(false).notify); } catch { return false; }
}

// Muat satu item sesi jadi sesi aktif ctx. Sesi yang dimuat lanjut
// tersimpan ke file yang sama (ctx.sessionFile diarahkan ke file itu).
function doResumeSession(ctx, item) {
  if (item && item.broken) return '[resume] file sesi rusak, tidak bisa dimuat: ' + item.file + ' — sesi lain tetap bisa dipilih.';
  let parsed;
  try { parsed = sessionsLib.parseSessionData(JSON.parse(fs.readFileSync(item.path, 'utf8'))); }
  catch (e) { return '[resume] gagal membaca sesi: ' + e.message; }
  if (!parsed) return '[resume] file sesi kosong/rusak: ' + item.file;
  const msgs = parsed.messages;
  ctx.snapshots = parsed.snapshots;
  ctx.branchMeta = parsed.branch;
  ctx.checkpointMarks = [];
  ctx.goal = null;
  ctx.goalLabel = null;
  ctx.setMessages(msgs);
  ctx.sessionStats = costLib.loadCostSidecar(item.path); // rincian /cost ikut sesi (v0.25.0)
  // Rule path-scoped yang sudah disuntikkan di sesi lama (penanda
  // [rule: nama] di hasil tool) tidak disuntikkan ulang (v0.26.0).
  ctx.ruleInjected = new Set();
  for (const m of msgs) {
    if (m.role === 'tool' && typeof m.content === 'string') {
      for (const hit of m.content.matchAll(/\[rule: ([A-Za-z0-9_-]+) \(/g)) ctx.ruleInjected.add(hit[1]);
    }
  }
  ctx.systemParts = null; // dihitung segar oleh /context bila perlu
  sessionsLib.resetSessionScopedState(ctx); // auto/readCache/diff sesi lama tidak ikut (temuan 35)
  ctx.sessionFile = item.path;
  ctx.resumedMessages = msgs; // REPL linear me-render ulang riwayat dalam kotak (v0.12.0)
  return `[sesi dimuat: ${item.date} · ${msgs.filter(m => m.role !== 'system').length} pesan]`;
}

// Pertanyaan pilihan ask_user (v0.22.0) di mode simpel: kotak tanya
// kuning "? keya bertanya" (nested di kotak keya bila sedang terbuka),
// menu radio/centang raw-mode PromptSession. Sesudah dijawab/dibatalkan
// kotak dibersihkan — ringkasannya lahir sebagai baris tree
// "? pertanyaan → jawaban". Return outcome | {cancelled:true} | null
// (tidak ada terminal interaktif).
async function askUserInteractive(spec, { nested = false } = {}) {
  if (!interactiveEnabled()) return null;
  let frame = null;
  if (ui.boxEnabled(process.stdout)) {
    const W = ui.boxWidth(process.stdout);
    const colors = { borderColor: ui.C.yellow, labelColor: ui.C.boldYellow };
    frame = nested
      ? { label: '? keya bertanya', width: Math.max(24, W - 4), prefix: ui.C.dim('│') + ' ', suffix: ' ' + ui.C.dim('│'), ...colors }
      : { label: '? keya bertanya', width: W, ...colors };
  }
  const session = new PromptSession({ frame });
  try { return await session.choiceList(spec); }
  catch (e) {
    if (e instanceof CancelError) return { cancelled: true };
    throw e;
  } finally {
    session.clear();
    session.close();
  }
}

async function cmdRun(prompt, cfg, flags, cwd) {
  if (flags.yolo) console.error(C.boldYellow('⚠ mode yolo (tanpa izin, shell penuh) — semua aksi langsung jalan'));
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: false, auto: false, ask: async () => 'n' };
  // run di TTY tetap bisa ditanya pilihan; pipa/tanpa TTY = hasil jujur
  // tidak-ada-terminal dari execTool (tidak menggantung).
  if (interactiveEnabled()) {
    gate.askUser = (spec) => askUserInteractive(spec, { nested: ui.boxEnabled(process.stdout) });
  }
  // Custom command (v0.26.0): keya run "/nama argumen" menjalankan
  // template .keya/commands. Non-interaktif tidak bisa meminta trust:
  // command project yang belum dipercaya ditolak jujur, tidak jalan
  // diam-diam. Mode frontmatter hanya menurunkan izin mode sesi.
  let promptText = prompt;
  let commandMeta = null;
  const slashMatch = prompt.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (slashMatch) {
    const custom = commandsLib.findCommand(
      commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH }), slashMatch[1]);
    if (custom && !custom.conflict) {
      if (custom.mode && !commandsLib.VALID_MODES.includes(custom.mode)) {
        console.error(`✗ [command /${custom.name}] mode "${custom.mode}" tidak valid (ask/plan/yolo) — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      if (!custom.trusted) {
        console.error(`✗ [command /${custom.name}] command project belum dipercaya — tidak dijalankan. Buka REPL lalu izinkan dengan /trust ${custom.name} (file: ${custom.path}).`);
        process.exitCode = 1;
        return;
      }
      if (!custom.body) {
        console.error(`✗ [command /${custom.name}] isi command kosong — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      // Delegasi agent: (v0.27.0): agent tidak ditemukan / project
      // belum dipercaya = tolak jujur, tidak jalan sebagai prompt biasa.
      if (custom.agent) {
        const resolved = await resolveCommandAgent(custom, cwd, gate, false);
        if (resolved.error) {
          console.error('✗ ' + resolved.error);
          process.exitCode = 1;
          return;
        }
      }
      promptText = commandsLib.expandCommand(custom, slashMatch[2] || '');
      // Mode command hanya menurunkan izin relatif mode sesi (flag
      // --plan/--yolo menentukan mode sesi; command tidak menaikkan).
      const modeRes = commandsLib.resolveCommandMode(gate.mode, custom.mode);
      commandMeta = {
        name: custom.name, source: custom.source, model: custom.model,
        mode: custom.mode ? modeRes.mode : null, modeNote: modeRes.note, agent: custom.agent,
      };
      if (custom.model && !custom.agent) cfg.model = custom.model;
      if (custom.mode) gate.mode = modeRes.mode;
      const note = commandMetaNote(commandMeta);
      if (note) console.error(note);
    }
  }
  const notice = untrustedNotice(cwd);
  if (notice) console.error(notice);
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) console.error(urlWarn);
  const { text, notes, images } = expandAtFiles(promptText, cwd);
  for (const n of notes) console.log('⚠ @file: ' + n);
  // Mode kotak (TTY): prompt tampil sebagai kotak "You" sebelum kotak keya.
  if (ui.boxEnabled(process.stdout)) console.log(ui.renderBox('You', prompt + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''), ui.boxWidth(process.stdout)));
  const messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }, { role: 'user', content: userContent(text, images) }];
  const jobs = new JobManager({ onDone: (j) => console.error(`[bg #${j.id} ${j.status}] ${j.command}`) });
  const ctrl = new AbortController();
  // Ctrl+C pertama membatalkan giliran; kedua memaksa keluar 130
  // (temuan 32) — giliran yang macet di hook/MCP/bash tidak bisa
  // menahan proses selamanya.
  process.on('SIGINT', () => {
    if (ctrl.signal.aborted) {
      try { jobs.killAllSync(); } catch {}
      console.error('\n[dipaksa keluar]');
      process.exit(130);
    }
    ctrl.abort();
  });
  const sessionStats = costLib.newCostStats();
  try {
    const mcp = mcpLib.createMcpManager({ cwd, version: VERSION });
    process.once('exit', () => { try { mcp.closeAllSync(); } catch {} });
    const sessionOpts = { cwd, gate, signal: ctrl.signal, jobs, ruleInjected: new Set(), sessionStats, sessionId: randomUUID(), hookState: {}, mcp, onBeforeCompact: (msgs) => archiveSession(msgs) };
    if (commandMeta && commandMeta.agent) {
      await runDelegatedTurn(cfg, messages, { ...sessionOpts, agentName: commandMeta.agent, task: text, model: commandMeta.model });
    } else {
      await runTurn(cfg, messages, sessionOpts);
    }
  } catch (e) {
    if (e.name === 'AbortError') { console.error('\n[dibatalkan]'); process.exitCode = 130; }
    else { console.error('✗ ' + e.message); process.exitCode = 1; }
  } finally {
    // Sesi + cost tetap disimpan saat abort/error (temuan 37): giliran
    // yang terpotong tidak hilang dari /resume dan /cost.
    try { costLib.saveCostSidecar(saveSession(messages), sessionStats); } catch {}
    const r = await stopJobsForExit(jobs);
    if (r) console.error(jobsExitNote(r));
  }
}

// --- Tema & provider: dipakai slash langsung maupun picker bernomor ---
// Simpan satu field preferensi ke config (temuan 41): klaim "tersimpan"
// hanya bila tulis benar-benar berhasil; gagal = peringatan jujur +
// berlaku sesi ini saja (pola sama seperti applyModel/switchProvider).
function persistSetting(key, value) {
  try {
    const store = loadStore(false);
    store[key] = value;
    saveStore(store);
    return 'tersimpan di config';
  } catch (e) {
    return `⚠ tidak tersimpan ke config (${e && e.message ? e.message : e}) — berlaku sesi ini saja`;
  }
}
// Env boolean hanya persis '0'/'1' yang berlaku (temuan 51); nilai lain
// diabaikan config, jadi catatan "dari env" pun hanya untuk 0/1.
const envBoolSet = (name) => process.env[name] === '0' || process.env[name] === '1';
const envNote = (name) => envBoolSet(name) ? ` (catatan: env ${name} sesi ini tetap menang saat start berikut)` : '';
const envFrom = (name) => envBoolSet(name) ? ` (dari env ${name})` : '';

function applyTheme(name, ctx) {
  ui.setTheme(name);
  if (ctx && ctx.cfg) ctx.cfg.theme = name;
  const note = persistSetting('theme', name);
  if (ctx && ctx.onTheme) ctx.onTheme();
  return `[tema: ${name}] ${note}` + (process.env.KEYA_THEME ? ' (catatan: env KEYA_THEME tetap menang saat start berikut)' : '');
}

// Terapkan pilihan model ke sesi + simpan permanen ke config (v0.24.8,
// lintas provider v0.29.11): memilih model provider lain memindah
// provider aktif sekalian, ditulis satu saveStore. Gagal menulis =
// peringatan jujur, pilihan tetap berlaku sesi ini, tidak crash.
function applyModelSelection(ctx, provider, name) {
  const store = loadStore(false);
  const p = hasOwn(store.providers, provider) ? store.providers[provider] : null;
  if (!p || isPlaceholderProvider(provider, p)) return { saved: false, note: `provider "${provider}" tidak ada di config`, output: `Provider tidak ditemukan: ${provider}` };
  const r = persistProviderSelection(provider, name);
  const { cfg } = ctx;
  cfg.provider = provider; cfg.activeProvider = provider;
  cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = name;
  cfg.providers = (r.store && r.store.providers) || store.providers;
  // Env override tetap menang sesi ini (temuan 61), disebut jujur.
  const envApplied = applyEnvOverrides(cfg);
  cfg.baseURL = String(cfg.baseURL || '').replace(/\/+$/, '');
  ctx.modelCache = null;
  const envNote = envApplied.length
    ? `; env ${envApplied.join('/')} tetap menang sesi ini (alamat API/kunci/model efektif dari env, bukan store)`
    : '';
  const note = r.saved
    ? 'tersimpan di config'
      + (process.env.KEYA_PROVIDER ? '; env KEYA_PROVIDER tetap menang saat start berikut' : '')
      + (process.env.KEYA_MODEL ? '; env KEYA_MODEL tetap menang saat start berikut' : '') + envNote
    : `⚠ tidak tersimpan ke config (${r.error}) — berlaku sesi ini saja` + envNote;
  return { saved: r.saved, note, output: `model: ${name} · provider: ${provider} (${note})` };
}

function applyModel(ctx, name) {
  return applyModelSelection(ctx, ctx.cfg.provider, name);
}

function switchProvider(ctx, name) {
  const store = loadStore(false);
  const p = hasOwn(store.providers, name) ? store.providers[name] : null;
  if (!p || isPlaceholderProvider(name, p)) return null;
  const r = persistActiveProvider(name);
  const { cfg } = ctx;
  cfg.provider = name; cfg.activeProvider = name;
  cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = p.model;
  cfg.providers = (r.store && r.store.providers) || store.providers;
  // Temuan 61: env override diterapkan ulang sesudah ganti provider —
  // KEYA_BASE_URL/KEYA_API_KEY/KEYA_MODEL tetap menang sesi ini juga,
  // bukan lepas diam-diam ke nilai store provider baru.
  const envApplied = applyEnvOverrides(cfg);
  cfg.baseURL = String(cfg.baseURL || '').replace(/\/+$/, '');
  ctx.modelCache = null; // list model cache sesi hangus saat provider ganti
  const envNote = envApplied.length
    ? `; env ${envApplied.join('/')} tetap menang sesi ini (alamat API/kunci/model efektif dari env, bukan store)`
    : '';
  const note = r.saved
    ? 'tersimpan di config' + (process.env.KEYA_PROVIDER ? '; env KEYA_PROVIDER tetap menang saat start berikut' : '') + envNote
    : `⚠ tidak tersimpan ke config (${r.error}) — berlaku sesi ini saja` + envNote;
  return `[provider aktif: ${name} · model ${cfg.model} · ${note}]`;
}

// Katalog model LINTAS PROVIDER (v0.29.11): semua provider terkonfigurasi,
// provider aktif duluan lalu urutan config. Daftar tiap provider dari
// cache models[] config — membuka picker tidak menembak jaringan sama
// sekali. Provider tanpa cache: model terkonfigurasinya saja yang
// tampil, plus opsi ambil daftar (refresh per provider di picker).
// overrides: hasil refresh sesi ini { namaProvider: [model...] }.
function providerCatalog(ctx, overrides = {}) {
  const store = loadStore(false);
  const names = configuredProviderNames(store);
  names.sort((a, b) => (a === ctx.cfg.provider ? -1 : b === ctx.cfg.provider ? 1 : 0));
  return names.map((name) => {
    const prov = store.providers[name] || {};
    const cached = Array.isArray(overrides[name]) ? overrides[name]
      : (Array.isArray(prov.models) ? prov.models : null);
    const models = [...new Set([...(cached || []), prov.model].filter(Boolean).map(String))];
    return { name, prov, models, cached: !!cached, cachedCount: cached ? cached.length : 0 };
  });
}

// Entri picker datar dari katalog: model tiap provider, ditutup opsi
// refresh provider itu. Nilai entri objek {provider, model} atau
// {refreshProvider} — nama model sama di dua provider tetap beda entri.
const FETCH_SENTINEL = '↻ Ambil daftar model dari provider';
function catalogEntries(catalog) {
  const entries = [];
  for (const g of catalog) {
    for (const model of g.models) entries.push({ provider: g.name, model });
    entries.push({ refreshProvider: g.name, cachedCount: g.cachedCount, cached: g.cached });
  }
  return entries;
}

// Teks picker pipa: bernomor berkelompok provider, DIBATASI tampilannya
// (v0.24.7) — nomor di luar yang tampil tetap bisa diketik karena
// ctx.picker menyimpan daftar penuh.
function modelPickerText(catalog, activeProvider, activeModel, limit = 20) {
  const entries = catalogEntries(catalog);
  const totalModels = catalog.reduce((n, g) => n + g.models.length, 0);
  const lines = [`Pilih model (${copy.fmtInt(totalModels)} model · ${copy.fmtInt(catalog.length)} provider) — ketik nomor, nama langsung, atau q/Esc untuk batal:`];
  let shown = 0;
  for (const g of catalog) {
    if (shown >= limit) break;
    lines.push(`  ${g.name}${g.name === activeProvider ? ' ' + copy.ACTIVE_MARK : ''}`);
    for (const e of entries.filter(x => x.provider === g.name || x.refreshProvider === g.name)) {
      if (shown >= limit) break;
      shown++;
      const n = entries.indexOf(e) + 1;
      if (e.refreshProvider) {
        lines.push(`   ${n}. ${FETCH_SENTINEL}${e.cached ? ` (${copy.fmtInt(e.cachedCount)} model tersimpan)` : ' (belum ada daftar tersimpan)'}`);
      } else {
        const aktif = g.name === activeProvider && e.model === activeModel;
        lines.push(`   ${n}. ${e.model}${aktif ? ' ' + copy.ACTIVE_MARK : ''}`);
      }
    }
  }
  if (entries.length > shown) lines.push(`  … ${copy.fmtInt(entries.length - shown)} pilihan lain tidak ditampilkan — ketik nomornya, nama langsung, atau /model <nama>`);
  return { text: lines.join('\n'), entries };
}

function saveProviderModels(name, models) {
  if (!name || !Array.isArray(models)) return;
  try {
    const store = loadStore(false);
    if (hasOwn(store.providers, name)) { store.providers[name].models = models; saveStore(store); }
  } catch {}
}

// Ambil daftar segar SATU provider (refresh picker). Provider aktif
// memakai cfg efektif (env override ikut); provider lain dari store.
async function refreshProviderModels(ctx, name) {
  const store = loadStore(false);
  const prov = hasOwn(store.providers, name) ? store.providers[name] : null;
  if (!prov) throw new Error(`provider "${name}" tidak ada di config`);
  const target = name === ctx.cfg.provider
    ? { baseURL: ctx.cfg.baseURL, apiKey: ctx.cfg.apiKey }
    : { baseURL: prov.baseURL, apiKey: prov.apiKey || '' };
  const models = [...new Set((await fetchModels(target, { signal: ctx.slashSignal || null })).map(String).filter(Boolean))];
  if (models.length) saveProviderModels(name, models);
  return models;
}

function modelSuggestions(name, models) {
  const q = String(name || '').toLowerCase();
  const scored = [];
  for (const id of models) {
    const low = id.toLowerCase();
    let score = -1;
    if (low === q) score = 100;
    else if (low.startsWith(q)) score = 80;
    else if (low.split('/').pop().startsWith(q)) score = 70;
    else if (low.includes(q)) score = 50;
    else {
      const parts = q.split(/[^a-z0-9]+/).filter(Boolean);
      const hits = parts.filter(part => low.includes(part)).length;
      if (hits) score = hits * 10;
    }
    if (score >= 0) scored.push({ id, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 5).map(x => x.id);
}

// Selesaikan nama model dari katalog lintas provider. Return
// {provider, model, note?} | {error}. Aturan bentrok nama ber-slash:
// kecocokan nama utuh persis di katalog menang; bentuk
// <provider>/<model> hanya dipakai bila tidak ada kecocokan utuh lain
// yang membuatnya ambigu. Nama sama di >1 provider = ambigu, tidak
// ditebak — pilih lewat picker yang membedakan kelompoknya.
function resolveModelName(catalog, name) {
  const exact = [];
  for (const g of catalog) {
    if (g.models.includes(name)) exact.push({ provider: g.name, model: name });
  }
  const slash = name.indexOf('/');
  let viaProvider = null;
  if (slash > 0) {
    const pname = name.slice(0, slash);
    const rest = name.slice(slash + 1);
    const g = catalog.find(x => x.name === pname);
    if (g && rest) {
      if (g.models.includes(rest)) viaProvider = { provider: pname, model: rest };
      else if (!g.cached) viaProvider = { provider: pname, model: rest, note: `daftar model ${pname} belum tersimpan, nama tidak bisa dicek` };
    }
  }
  const same = (a, b) => a && b && a.provider === b.provider && a.model === b.model;
  if (exact.length === 1 && (!viaProvider || same(exact[0], viaProvider))) return exact[0];
  if (!exact.length && viaProvider) return viaProvider;
  if (exact.length > 1 || (exact.length === 1 && viaProvider && !same(exact[0], viaProvider))) {
    const opts = [...exact, ...(viaProvider && !exact.some(e => same(e, viaProvider)) ? [viaProvider] : [])];
    return {
      error: `Model ambigu: ${name} ada di ${opts.map(o => `${o.provider}/${o.model}`).join(', ')} — pilih lewat /models supaya providernya jelas. Model aktif tidak berubah.`,
    };
  }
  return { error: null };
}

// /model <nama>: cari di semua provider (cache config, tanpa jaringan).
// Ketemu di provider lain = pindah sekalian. Tidak ketemu = ditolak +
// saran lintas provider; bentuk <provider>/<model> untuk provider yang
// daftarnya belum tersimpan diterima dengan catatan jujur.
async function setModelArg(ctx, name) {
  const catalog = providerCatalog(ctx);
  if (!catalog.length) return '(' + copy.NO_PROVIDER_TEXT + ')';
  const r = resolveModelName(catalog, name);
  if (r.error) return r.error;
  if (!r.provider) {
    const all = catalog.flatMap(g => g.models.map(m => `${g.name}/${m}`));
    const saran = modelSuggestions(name, all);
    const belumCache = catalog.filter(g => !g.cached).map(g => g.name);
    return `Model tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}\n`
      + `Pilih lewat /models${belumCache.length ? ` (daftar ${belumCache.join(', ')} belum tersimpan — ambil dulu dari picker, atau pakai /model <provider>/<model>)` : ''}, atau cek nama persisnya. Model aktif tidak berubah: ${ctx.cfg.model} · provider: ${ctx.cfg.provider}`;
  }
  const applied = applyModelSelection(ctx, r.provider, r.model);
  return applied.output + (r.note ? ` (${r.note})` : '');
}

function normalizePickResult(result) {
  if (!result) return { cancelled: true };
  if (typeof result === 'string') return { value: result };
  return result;
}

// Picker model interaktif bersama mode simpel + dashboard: satu daftar
// berkelompok per provider, filter menyaring nama model + provider.
// Refresh per provider membuka lagi picker; refresh gagal tampil
// sebagai notice dan picker tetap bisa dipakai provider lain.
async function chooseModelInteractive(ctx, pick, { onRefresh = null } = {}) {
  const overrides = {};
  let notice = '';
  for (;;) {
    const catalog = providerCatalog(ctx, overrides);
    if (!catalog.length) return { output: '(' + copy.NO_PROVIDER_TEXT + ')' };
    const entries = catalogEntries(catalog);
    const items = entries.map((e) => {
      if (e.refreshProvider) {
        return {
          label: FETCH_SENTINEL, value: e, group: e.refreshProvider,
          search: e.refreshProvider,
          hint: e.cached ? `${copy.fmtInt(e.cachedCount)} model tersimpan` : 'belum ada daftar tersimpan',
          summaryLabel: `${FETCH_SENTINEL} · ${e.refreshProvider}`,
        };
      }
      const aktif = e.provider === ctx.cfg.provider && e.model === ctx.cfg.model;
      return {
        label: e.model, value: e, group: e.provider, search: e.provider,
        active: aktif, hint: '',
        summaryLabel: `${e.provider} · ${e.model}`,
      };
    });
    const initial = Math.max(0, entries.findIndex(e => e.provider === ctx.cfg.provider && e.model === ctx.cfg.model));
    const result = normalizePickResult(await pick({
      title: 'Pilih model',
      items,
      initial,
      allowManual: false,
      notice,
    }));
    notice = '';
    if (result.cancelled) return { output: '[picker model dibatalkan]', summarized: result.summarized };
    const v = result.value;
    if (v && v.refreshProvider) {
      if (onRefresh) onRefresh(v.refreshProvider);
      try {
        const models = await refreshProviderModels(ctx, v.refreshProvider);
        if (!models.length) {
          notice = `⚠ ${v.refreshProvider} tidak mengembalikan model — pilihan lain tetap bisa dipakai`;
        } else {
          overrides[v.refreshProvider] = models;
          notice = `✓ ${copy.fmtInt(models.length)} model ${v.refreshProvider} diambil dan tersimpan`;
        }
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        notice = `⚠ Gagal ambil model ${v.refreshProvider}: ${e.message} — pilihan lain tetap bisa dipakai`;
      }
      continue;
    }
    if (!v || !v.provider || !v.model) return { output: '[picker model dibatalkan]', summarized: result.summarized };
    const applied = applyModelSelection(ctx, v.provider, v.model);
    return {
      output: applied.output,
      notice: applied.saved ? `✓ provider ${v.provider} · model ${v.model} · ${applied.note}` : applied.note,
      summarized: result.summarized,
    };
  }
}

async function chooseProviderInteractive(ctx, pick) {
  const store = loadStore(false);
  const names = configuredProviderNames(store);
  if (!names.length) return { output: '(' + copy.NO_PROVIDER_TEXT + ')' };
  const items = names.map(n => ({
    label: n,
    value: n,
    active: n === ctx.cfg.provider,
    hint: store.providers[n].model || '',
  }));
  const result = normalizePickResult(await pick({
    title: 'Pilih provider',
    items,
    initial: Math.max(0, names.indexOf(ctx.cfg.provider)),
    allowManual: false,
  }));
  if (result.cancelled) return { output: '[picker provider dibatalkan]', summarized: result.summarized };
  const out = switchProvider(ctx, result.value);
  const notice = out
    ? (out.includes('tidak tersimpan') ? out.slice(out.indexOf('⚠'), -1) : '✓ tersimpan di config')
    : null;
  return { output: out || ('Provider tidak ditemukan: ' + result.value), notice, summarized: result.summarized };
}

// Muat skill manual (/skill <nama> / menu /skills): isi skill masuk
// sebagai konteks giliran berikutnya dengan penanda asal yang jelas —
// riwayat lama tidak diubah diam-diam. Return teks hasil untuk user.
function loadManualSkill(ctx, name) {
  const result = skillsLib.discoverSkills({ cwd: ctx.cwd });
  const skill = skillsLib.findSkill(result, name);
  if (!skill) {
    const untrusted = (result.untrusted || []).find(s => s.name.toLowerCase() === String(name).toLowerCase());
    if (untrusted) {
      return `[skill ${untrusted.name}] skill project belum dipercaya — tidak dimuat. Baca ${untrusted.path}, lalu izinkan dengan /trust skills/${untrusted.name}.`;
    }
    const saran = skillsLib.suggestSkills(result, name);
    const names = result.skills.map(s => s.name);
    return `Skill tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}${names.length ? '\nYang tersedia: ' + names.join(', ') : '\n(belum ada skill terpasang — keya skill add <folder|url-git>)'}`;
  }
  let body;
  try { body = skillsLib.loadSkillBody(skill).body; }
  catch (e) { return '[skill] gagal memuat: ' + e.message; }
  const msgs = ctx.getMessages();
  msgs.push({
    role: 'user',
    content: `[Skill dimuat manual oleh user: ${skill.name} (${skill.source})${skill.description ? ' — ' + skill.description : ''}]\nIkuti instruksi skill berikut untuk tugas-tugas berikutnya:\n\n${body}`,
  });
  ctx.setMessages(msgs);
  if (ctx.skillCache instanceof Map) {
    try { const st = fs.statSync(skill.path); ctx.skillCache.set(skill.name, { mtimeMs: st.mtimeMs, size: st.size }); } catch {}
  }
  return `[skill ${skill.name} dimuat (${body.split('\n').length} baris) — berlaku mulai giliran berikut]`;
}

// Selesaikan input saat picker aktif (nomor / nama langsung / q).
// Audit fase 3a temuan 8: jawaban invalid dibatasi 3x — sesudah itu
// picker dilepas supaya chat biasa tidak ditelan picker basi selamanya.
// (Slash apa pun juga membersihkan picker: lihat processSlash.)
async function resolvePicker(ctx, raw) {
  const p = ctx.picker;
  if (!p) return null;
  const s = String(raw).trim();
  if (s.toLowerCase() === 'q') { ctx.picker = null; return '[picker dibatalkan]'; }
  const invalid = (msg) => {
    p.invalidAttempts = (p.invalidAttempts || 0) + 1;
    if (p.invalidAttempts >= 3) {
      ctx.picker = null;
      return msg + '\n[picker dilepas setelah 3 jawaban tidak valid — baris berikutnya jadi chat biasa]';
    }
    return msg + ` (jawaban tidak valid ${p.invalidAttempts}/3)`;
  };
  let item = null;
  if (/^\d+$/.test(s)) {
    item = p.items[parseInt(s, 10) - 1];
    if (!item) return invalid('Nomor di luar daftar — coba lagi, atau q untuk batal.');
  } else item = s;
  if (p.type === 'session') {
    if (!/^\d+$/.test(s) || !item || typeof item !== 'object') return invalid('Ketik nomor sesi dari daftar, atau q untuk batal.');
    const cur = ctx.getMessages().filter(m => m.role !== 'system').length;
    if (cur > 0) {
      ctx.picker = { type: 'confirm-resume', item };
      return `Sesi sekarang punya ${cur} pesan. Ganti sesi? (y/N)`;
    }
    ctx.picker = null;
    return doResumeSession(ctx, item);
  }
  if (p.type === 'confirm-resume') {
    ctx.picker = null;
    if (/^y(a)?$/i.test(s)) return doResumeSession(ctx, p.item);
    return '[resume dibatalkan]';
  }
  if (p.type === 'model') {
    // Ketik nama langsung: selesaikan lintas provider (ambigu ditolak).
    if (typeof item === 'string') {
      const r = resolveModelName(providerCatalog(ctx, p.overrides || {}), item);
      if (r.error) return invalid(r.error + ' Ketik nomor dari daftar, atau q untuk batal.');
      if (!r.provider) {
        const all = p.items.filter(x => x.model).map(x => `${x.provider}/${x.model}`);
        const saran = modelSuggestions(item, all);
        return invalid(`Model tidak ditemukan: ${item}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''} — ketik nomor/nama dari daftar, atau q untuk batal.`);
      }
      item = { provider: r.provider, model: r.model };
    }
    if (item && item.refreshProvider) {
      try {
        const models = await refreshProviderModels(ctx, item.refreshProvider);
        const overrides = { ...(p.overrides || {}), [item.refreshProvider]: models };
        const catalog = providerCatalog(ctx, overrides);
        const { text, entries } = modelPickerText(catalog, ctx.cfg.provider, ctx.cfg.model);
        ctx.picker = { type: 'model', items: entries, overrides };
        if (!models.length) return `⚠ ${item.refreshProvider} tidak mengembalikan model — pilihan lain tetap bisa dipakai.\n` + text;
        return `${copy.fmtInt(models.length)} model ${item.refreshProvider} diambil dari provider dan tersimpan di config.\n` + text;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        return `Gagal ambil model ${item.refreshProvider}: ${e.message} — pilihan lain tetap bisa dipakai, ketik nomor/nama lain, atau q untuk batal.`;
      }
    }
    if (!item || !item.provider || !item.model) return invalid('Ketik nomor/nama dari daftar, atau q untuk batal.');
    ctx.picker = null; return applyModelSelection(ctx, item.provider, item.model).output;
  }
  if (p.type === 'provider') {
    const out = switchProvider(ctx, item);
    if (!out) return invalid('Provider tidak ditemukan: ' + item + ' — coba lagi, atau q untuk batal.');
    ctx.picker = null;
    return out;
  }
  if (p.type === 'theme') {
    if (!ui.THEMES.includes(item)) return invalid('Tema tidak dikenal: ' + item + ' — coba lagi, atau q untuk batal.');
    ctx.picker = null;
    return applyTheme(item, ctx);
  }
  if (p.type === 'skill') {
    ctx.picker = null;
    return loadManualSkill(ctx, item);
  }
  ctx.picker = null;
  return null;
}

function snapshotPathsSafe(cwd, targets, opts) {
  try { return checkpointLib.snapshotPaths(cwd, targets, opts); }
  catch (e) { return { manifest: null, notes: [e.message] }; }
}

// Teks hasil rollback (audit fase 3a temuan 10): daftar file yang
// berubah dari keadaan sebelum rollback, hasil per file, ringkasan
// gagal, dan snapshot pengaman + cara membatalkan rollback ini.
function rollbackResultText(r) {
  if (r.error) return '[rollback] ' + r.error;
  const lines = [`[rollback ${r.manifest.id}]`];
  const planLines = checkpointLib.formatRollbackPlan(r.plan);
  if (r.plan && r.plan.changes.length) {
    lines.push('File yang berubah dari keadaan sebelum rollback:');
    lines.push(...planLines);
  } else if (planLines.length) {
    lines.push(...planLines);
  }
  lines.push(...r.actions);
  if (r.failed && r.failed.length) {
    lines.push(`⚠ ${copy.fmtInt(r.failed.length)} file gagal di-rollback (${r.failed.map(f => f.path).join(', ')}) — file lain di atas sudah berubah.`);
  }
  if (r.safety) {
    lines.push(`[snapshot pengaman ${r.safety.id} · ${r.safety.name}] keadaan sebelum rollback tersimpan — batalkan rollback ini dengan /rollback ${r.safety.id}`);
  } else if (!r.plan || !r.plan.changes.length) {
    lines.push('[rollback] tidak ada file yang berubah — snapshot pengaman tidak dibuat.');
  }
  return lines.join('\n');
}

// Hentikan semua job background dan TUNGGU sampai benar-benar mati
// sebelum keya exit (temuan 11: job abaikan SIGTERM tidak boleh jadi
// orphan). Return { before, stopped, pending } atau null bila tidak
// ada yang jalan. pending > 0 = masih hidup sesudah SIGTERM+SIGKILL.
async function stopJobsForExit(jobs) {
  if (!jobs) return null;
  const before = jobs.running().length;
  if (!before) return null;
  const stopped = await jobs.killAll();
  return { before, stopped, pending: before - stopped };
}
function jobsExitNote(r) {
  if (!r) return '';
  return r.pending > 0
    ? `[${copy.fmtInt(r.stopped)} tugas background dihentikan saat keya keluar; ${copy.fmtInt(r.pending)} belum mati sesudah SIGTERM+SIGKILL]`
    : `[${copy.fmtInt(r.stopped)} tugas background dihentikan saat keya keluar]`;
}

// Prompt konfirmasi rollback mode ask: daftar perubahan eksplisit,
// sekali tanya untuk semuanya.
function rollbackAskText(plan) {
  const m = plan.manifest;
  return `rollback: balikkan file ke checkpoint (snapshot file) ${m.id}${m.name ? ' (' + m.name + ')' : ''}? Yang akan berubah:\n`
    + checkpointLib.formatRollbackPlan(plan).join('\n')
    + '\nKeadaan sekarang di-snapshot dulu sebagai pengaman, jadi rollback ini bisa dibatalkan dengan /rollback ke snapshot pengaman itu.'
    + '\n— ' + copy.onceOnlyText();
}

// /trust = pengaturan trust project, dua lapis (v0.30.1): item prompt
// (command/rule/skill/agent/instruksi) bawaan langsung aktif; item
// eksekusi (hook/MCP) selalu wajib izin per hash isi. Di sini daftar +
// status keduanya, bisa dimatikan per item/semua, dan mode ketat
// membuat item prompt juga wajib izin per hash.
//   /trust                      daftar + status + cara mengubah
//   /trust <jenis>/<nama>       nyalakan/izinkan satu item
//   /trust semua                nyalakan/izinkan semua
//   /trust matikan <jenis>/<nama>|semua
//   /trust nyalakan <jenis>/<nama>|semua
//   /trust ketat                mode ketat (config trustProject:false)
//   /trust bawaan               kembali percaya bawaan (trustProject:true)
function processTrust(args, cwd, ctx) {
  const argv = Array.isArray(args) ? args : (args ? [args] : []);
  const all = projectTrustItems(cwd);
  const strict = !trustLib.trustProjectEnabled();
  const statusOf = ({ kind, item }) => trustLib.isDenied(item.trustPath || item.path)
    ? 'dimatikan'
    : (item.trusted ? 'aktif'
      : (kind === 'hooks' || kind === 'mcp') ? 'belum diizinkan (eksekusi)' : 'belum dipercaya');
  const labels = {
    commands: 'Command', rules: 'Rule', agents: 'Agent', hooks: 'Hook',
    skills: 'Skill', instruksi: 'Instruksi', mcp: 'Server MCP',
  };
  const findMatches = (rawWanted) => {
    const alias = { 'agents-md': 'instruksi/AGENTS.md', 'keya-md': 'instruksi/KEYA.md' }[rawWanted.toLowerCase()];
    const wanted = (alias || rawWanted).replace(/\.md$/, '');
    return all.filter(({ kind, item }) =>
      wanted === item.name.replace(/\.md$/, '') || wanted === `${kind}/${item.name}` ||
      wanted === `${kind}/${item.name.replace(/\.md$/, '')}` ||
      wanted === `${kind.slice(0, -1)}/${item.name}` || item.path.endsWith('/' + rawWanted) ||
      item.path.endsWith('/' + wanted + '.md'));
  };
  const resolveTarget = (raw) => {
    const matches = findMatches(raw.replace(/^\.keya\//, ''));
    if (!matches.length) return { error: `[trust] tidak ditemukan: ${raw} — daftarnya di /trust.` };
    if (matches.length > 1) {
      return { error: `[trust] nama "${raw}" ambigu (${matches.map(m => m.kind + '/' + m.item.name).join(', ')}) — sebut lengkap: /trust ${matches[0].kind}/${matches[0].item.name}` };
    }
    return { target: matches[0] };
  };
  const enable = ({ kind, item }) => {
    trustLib.recordTrust(item.trustPath || item.path, item.hash);
    return `[trust] ${kind}/${item.name} dipercaya (hash/sidik isi ${item.hash.slice(0, 8)}…)`;
  };
  const disable = ({ kind, item }) => {
    trustLib.recordUntrust(item.trustPath || item.path);
    return `[trust] ${kind}/${item.name} dimatikan — tidak aktif sampai dinyalakan lagi`;
  };
  const setMode = (on) => {
    const note = persistSetting('trustProject', on);
    if (ctx && ctx.cfg) ctx.cfg.trustProject = on;
    const env = process.env.KEYA_TRUST_PROJECT;
    const envNote = (env === '0' || env === '1')
      ? ` Catatan: env KEYA_TRUST_PROJECT=${env} sesi ini tetap menang.`
      : '';
    return on
      ? `[trust] mode bawaan: item prompt project langsung aktif; hook/MCP (eksekusi) tetap wajib izin per hash/sidik isi (${note}).${envNote}`
      : `[trust] mode ketat: semua item project wajib diizinkan per hash/sidik isi lewat /trust sebelum aktif (${note}).${envNote}`;
  };

  if (!argv.length) {
    const lines = [copy.trustStatusText(strict)];
    if (!all.length) {
      lines.push('Tidak ada command/rule/agent/hook/skill/instruksi/server MCP project di folder ini. Yang global di ~/.keya milikmu sendiri.');
    } else {
      for (const kind of Object.keys(labels)) {
        const group = all.filter(p => p.kind === kind);
        if (!group.length) continue;
        lines.push('', `${labels[kind]} (${copy.fmtInt(group.length)}):`);
        for (const entry of group) {
          lines.push(`  ${kind}/${entry.item.name} — ${statusOf(entry)} — ${entry.item.path}`);
          if (entry.item.description) lines.push('      ' + entry.item.description);
        }
      }
    }
    lines.push('',
      'Matikan: /trust matikan <jenis>/<nama> atau /trust matikan semua.',
      'Nyalakan: /trust nyalakan <jenis>/<nama> atau /trust nyalakan semua.',
      strict
        ? 'Kembali ke bawaan (prompt aktif, eksekusi tetap izin per hash/sidik isi): /trust bawaan.'
        : 'Mode ketat (semua item wajib izin per hash/sidik isi): /trust ketat.');
    return lines.join('\n');
  }

  const [head, ...rest] = argv;
  const sub = head.toLowerCase();
  try {
    if (sub === 'ketat') return setMode(false);
    if (sub === 'bawaan' || sub === 'longgar') return setMode(true);
    if (sub === 'matikan' || sub === 'nyalakan') {
      const fn = sub === 'matikan' ? disable : enable;
      if (!rest.length) return `Pakai: /trust ${sub} <jenis>/<nama> atau /trust ${sub} semua.`;
      if (rest[0] === 'semua') {
        if (!all.length) return '[trust] tidak ada item project — item project tinggal di .keya/ (commands/rules/agents/skills/hooks.json/mcp.json) atau AGENTS.md/KEYA.md; yang global di ~/.keya milikmu sendiri.';
        return all.map(fn).join('\n') + '\nBerlaku mulai pemakaian berikut.';
      }
      const r = resolveTarget(rest.join(' '));
      if (r.error) return r.error;
      return fn(r.target) + ' — berlaku mulai pemakaian berikut.';
    }
    if (sub === 'semua') {
      if (!all.length) return '[trust] tidak ada item project — item project tinggal di .keya/ (commands/rules/agents/skills/hooks.json/mcp.json) atau AGENTS.md/KEYA.md; yang global di ~/.keya milikmu sendiri.';
      return all.map(enable).join('\n') + '\nBerlaku mulai pemakaian berikut; isi berubah = izin lagi (eksekusi selalu, prompt di mode ketat).';
    }
    const r = resolveTarget(argv.join(' '));
    if (r.error) return r.error;
    if (statusOf(r.target) === 'aktif' && !trustLib.isDenied(r.target.item.trustPath || r.target.item.path)) {
      // Di mode bawaan item sudah aktif; tetap catat hash supaya mode
      // ketat nanti tidak menanya ulang untuk isi yang sama.
      enable(r.target);
      return `[trust] ${r.target.kind}/${r.target.item.name} sudah aktif (hash dicatat untuk mode ketat).`;
    }
    return enable(r.target) + ' — berlaku mulai pemakaian berikut; isi berubah = izin lagi (eksekusi selalu, prompt di mode ketat).';
  } catch (e) {
    return '[trust] gagal mencatat: ' + e.message;
  }
}


// --- /goal + /review eksekutor bersama REPL & dashboard (v0.28.0) ---
// io: { log(text), runGoalTurn(prompt) -> teks jawaban, getSignal(),
// setGoalLabel(label|null) }. Gate check /goal sama seperti bash:
// plan menolak, ask interaktif ditanya sekali, ask non-interaktif
// menolak jujur, yolo/auto jalan.
async function executeGoal(ctx, spec, io) {
  const { gate, cwd } = ctx;
  if (spec.check) {
    if (gate.mode === 'plan') {
      io.log('[goal] ditolak: mode plan (hanya baca), perintah --check tidak boleh jalan. Lepas --check atau ganti mode dengan /build.');
      return;
    }
    if (gate.mode === 'ask' && !autoBash(gate)) {
      if (!gate.interactive || !gate.ask || !ctx.isTTY) {
        io.log(`[goal] check "${spec.check}" butuh izin bash — di mode non-interaktif jalankan dengan --yolo. Goal tidak dijalankan.`);
        return;
      }
      const ans = await gate.ask(`bash (goal check, dijalankan tiap iterasi): ${spec.check}\n${copy.autoScopeText('bash')}`, io.getSignal ? io.getSignal() : null, { autoCategory: 'bash' });
      if (ans === 'a') enableAutoBash(gate);
      else if (ans !== 'y') { io.log('[goal dibatalkan — check tidak diizinkan]'); return; }
    }
  }
  const budget = goalLib.tokenBudget();
  ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: true, iteration: 0, result: null };
  io.log(`[goal mulai] ${spec.condition} · maks ${copy.fmtInt(spec.max)} iterasi · budget ${copy.fmtInt(budget)} tokens${spec.check ? ` · check "${spec.check}"` : ''} · selesai bila penanda ${goalLib.GOAL_DONE_MARKER}${spec.check ? ' + check kode keluar 0 (berhasil)' : ''} · Ctrl+C berhenti bersih`);
  try {
    const result = await goalLib.runGoalLoop({
      condition: spec.condition, check: spec.check, max: spec.max, budget,
      signal: io.getSignal ? io.getSignal() : null,
      getTokens: () => (ctx.sessionStats && ctx.sessionStats.total) || 0,
      onIteration: (iteration, max) => {
        ctx.goal.iteration = iteration;
        ctx.goalLabel = `${iteration}/${max}`;
        if (io.setGoalLabel) io.setGoalLabel(ctx.goalLabel);
        io.log(`[goal iterasi ${iteration}/${max}] ${spec.condition}`);
      },
      runIteration: (prompt) => io.runGoalTurn(prompt),
      runCheck: spec.check
        ? async () => {
            const r = await goalLib.runCheckCommand(cwd, spec.check, { signal: io.getSignal ? io.getSignal() : null });
            io.log(`[goal check] "${spec.check}" kode keluar ${r.code == null ? '(dibatalkan/batas waktu)' : r.code + (r.code === 0 ? ' (berhasil)' : '')}`);
            if (r.aborted) { const e = new Error('dibatalkan'); e.name = 'AbortError'; throw e; }
            return r;
          }
        : null,
    });
    ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: false, iteration: result.iterations, result };
    io.log(goalLib.formatGoalResult(result, spec));
  } catch (e) {
    ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: false, iteration: ctx.goal ? ctx.goal.iteration : 0, result: null };
    io.log('[goal gagal] ' + e.message);
  } finally {
    ctx.goalLabel = null;
    if (io.setGoalLabel) io.setGoalLabel(null);
  }
}

// /review: subagent konteks bersih, allowlist read-only + gate plan
// dipaksa di semua mode. Temuan masuk riwayat sebagai pesan assistant
// supaya giliran berikut bisa menindaklanjutinya; file tidak diubah.
async function executeReview(ctx, spec, io) {
  const { cfg, gate, cwd } = ctx;
  const { target, diffText, untracked, truncatedNote } = spec;
  io.log(`[review · ${target.label}] diff staged+unstaged, read-only${truncatedNote ? ' · ' + truncatedNote : ''}${untracked.length ? ` · untracked tidak direview: ${untracked.join(', ')}` : ''}`);
  try {
    const result = await spawnSubagent({
      cfg, cwd, gate,
      signal: io.getSignal ? io.getSignal() : null,
      agentName: null,
      task: reviewLib.reviewTask(diffText, { untracked, truncatedNote }),
      cfgOverride: { provider: target.provider, model: target.model, baseURL: target.baseURL, apiKey: target.apiKey },
      allowlistOverride: reviewLib.REVIEW_TOOLS,
      gateModeOverride: 'plan',
      costLabelOverride: 'review',
      systemOverride: 'Kamu reviewer kode read-only. Kamu tidak melihat percakapan utama dan tidak boleh mengubah file apa pun. Laporkan temuan bernomor dengan tingkat keparahan [TINGGI]/[SEDANG]/[RENDAH] dalam Bahasa Indonesia, urut dari paling parah; bila tidak ada temuan katakan eksplisit.',
      sessionStats: ctx.sessionStats, sessionId: ctx.sessionId, hookState: ctx.hookState,
      onBeforeCompact: (msgs) => archiveSession(msgs),
      jobs: ctx.jobs, mcp: getMcp(ctx), // allowlist read-only menyaring tool MCP keluar
    });
    const text = `[review · ${target.label}]\n${result.final}`;
    io.log(text);
    const msgs = ctx.getMessages();
    msgs.push({ role: 'assistant', content: text });
    ctx.setMessages(msgs);
    saveCtxSession(ctx, msgs);
  } catch (e) {
    io.log(e && e.name === 'AbortError' ? '[review dibatalkan]' : '[review gagal] ' + e.message);
  }
}

// Proses satu slash command. ctx: { cfg, gate, cwd, getMessages, setMessages, picker, modelCache, onTheme }
// Return: { handled, exit, output, runPrompt?, commandMeta? } — runPrompt
// (custom command) dijalankan pemanggil sebagai satu giliran user.

async function processSlash(input, ctx) {
  const { cfg, gate, cwd } = ctx;
  const parsed = input.slice(1).match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const cmd = parsed ? parsed[1] : '';
  const rawArgs = parsed && parsed[2] ? parsed[2] : '';
  const args = rawArgs ? rawArgs.split(/\s+/) : [];
  // Audit fase 3a temuan 8: slash APA PUN membersihkan picker basi dulu
  // (termasuk slash berargumen seperti /theme mono yang dulu
  // meninggalkan picker theme aktif menelan chat berikutnya).
  // Cabang yang membuka picker memasangnya lagi di bawah.
  ctx.picker = null;
  if (cmd === 'exit' || cmd === 'quit') return { handled: true, exit: true, output: '' };
  if (cmd === 'help') {
    let out = slashHelpText();
    const custom = commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH })
      .commands.filter(c => !c.conflict);
    if (custom.length) out += '\n\nCustom commands: ' + custom.map(c => '/' + c.name).join(' ') + ' (detail: /commands)';
    return { handled: true, output: out };
  }
  if (cmd === 'commands') {
    return { handled: true, output: commandsLib.formatCommands(commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH })) };
  }
  if (cmd === 'rules') {
    return { handled: true, output: rulesLib.formatRules(rulesLib.discoverRules({ cwd }), ctx.ruleInjected) };
  }
  if (cmd === 'agents') {
    return { handled: true, output: agentsLib.formatAgents(agentsLib.discoverAgents({ cwd })) };
  }
  if (cmd === 'hooks') {
    return { handled: true, output: hooksLib.formatHooks(hooksLib.discoverHooks({ cwd })) };
  }
  if (cmd === 'context') {
    // Bagian system prompt dicatat saat dibangun; sesi resume / belum ada
    // giliran: hitung segar dari discovery yang sama.
    let parts = ctx.systemParts;
    if (!parts) {
      const skills = skillsLib.discoverSkills({ cwd });
      parts = {
        rules: rulesLib.alwaysRulesText(rulesLib.discoverRules({ cwd })),
        skills: skillsLib.skillIndexPrompt(skills),
      };
    }
    const analysis = contextLib.analyzeContext({
      messages: ctx.getMessages(),
      contextWindow: resolveContextWindow(cfg),
      systemParts: parts,
      // Temuan 58: skema tool bawaan yang dikirim tiap request ikut
      // dihitung (MCP yang belum start dilabeli perkiraan di output).
      toolDefs: toolDefsFor(cfg),
    });
    return { handled: true, output: contextLib.formatContext(analysis, { model: cfg.model, provider: cfg.provider }) };
  }
  if (cmd === 'trust') {
    return { handled: true, output: processTrust(args, cwd, ctx) };
  }
  if (cmd === 'provider') {
    if (!args[0]) {
      const store = loadStore(false);
      const names = configuredProviderNames(store);
      if (!names.length) return { handled: true, output: '(' + copy.NO_PROVIDER_TEXT + ')' };
      ctx.picker = { type: 'provider', items: names };
      const lines = ['Pilih provider — ketik nomor, nama langsung, atau q/Esc untuk batal:'];
      names.forEach((n, i) => lines.push(`  ${i + 1}. ${n} — ${store.providers[n].model}${n === cfg.provider ? ' ' + copy.ACTIVE_MARK : ''}`));
      return { handled: true, output: lines.join('\n') };
    }
    const out = switchProvider(ctx, args[0]);
    return { handled: true, output: out || ('Provider tidak ditemukan: ' + args[0]) };
  }
  if (cmd === 'model' && args[0]) {
    return { handled: true, output: await setModelArg(ctx, args.join(' ')) };
  }
  if (cmd === 'model' || cmd === 'models') {
    // TTY mode simpel + dashboard mengintersep ini jadi menu panah/filter
    // (handleLine/replTui). Jalur ini pipa/non-TTY: daftar bernomor
    // ringkas + picker state, jadi ketik nomor memilih — bukan chat.
    const catalog = providerCatalog(ctx);
    if (!catalog.length) return { handled: true, output: '(' + copy.NO_PROVIDER_TEXT + ')' };
    const { text, entries } = modelPickerText(catalog, cfg.provider, cfg.model);
    ctx.picker = { type: 'model', items: entries, overrides: {} };
    return { handled: true, output: text };
  }
  if (cmd === 'skills' || (cmd === 'skill' && !args[0])) {
    // REPL linear TTY mengintersep ini jadi menu panah (lihat handleLine);
    // jalur ini untuk dashboard + pipa: daftar bernomor, ketik nomor/nama
    // untuk memuat, q batal.
    const result = skillsLib.discoverSkills({ cwd });
    if (!result.skills.length) {
      return { handled: true, output: skillsLib.formatSkillList(result) };
    }
    ctx.picker = { type: 'skill', items: result.skills.map(s => s.name) };
    const lines = ['Pilih skill untuk dimuat — ketik nomor, nama langsung, atau q/Esc untuk batal:'];
    result.skills.forEach((s, i) => lines.push(`  ${i + 1}. ${s.name} [${s.source}] — ${s.description ? s.description.slice(0, 80) : '(tanpa deskripsi)'}`));
    for (const line of skillsLib.formatUntrustedSkills(result)) lines.push('  ' + line);
    if (result.problems.length) {
      lines.push('Bermasalah (dilewati):');
      for (const p of result.problems) lines.push(`  ⚠ ${p.name} [${p.source}]: ${p.reason}`);
    }
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'skill') {
    return { handled: true, output: loadManualSkill(ctx, args[0]) };
  }
  if (cmd === 'theme') {
    if (args[0]) {
      let name = args[0];
      if (/^\d+$/.test(name)) name = ui.THEMES[parseInt(name, 10) - 1];
      if (!ui.THEMES.includes(name)) return { handled: true, output: 'Tema tidak dikenal: ' + args[0] + ' (pilihan: ' + ui.THEMES.join(', ') + ')' };
      return { handled: true, output: applyTheme(name, ctx) };
    }
    ctx.picker = { type: 'theme', items: [...ui.THEMES] };
    const lines = ['Pilih tema — ketik nomor, nama langsung, atau q/Esc untuk batal:'];
    ui.THEMES.forEach((t, i) => lines.push(`  ${i + 1}. ${t}${t === ui.getTheme() ? ' ' + copy.ACTIVE_MARK : ''}`));
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'steps') {
    if (!args[0]) {
      return { handled: true, output: `[steps] batas langkah per giliran: ${copy.fmtInt(cfg.maxSteps || 50)}${normalizeMaxSteps(process.env.KEYA_MAX_STEPS) ? ' (dari env KEYA_MAX_STEPS)' : ''} — ubah dengan /steps <1-500>` };
    }
    const n = normalizeMaxSteps(args[0]);
    if (!n) return { handled: true, output: 'Pakai: /steps <angka 1-500>' };
    cfg.maxSteps = n;
    const note = persistSetting('maxSteps', n);
    return { handled: true, output: `[steps] batas langkah per giliran: ${copy.fmtInt(n)} (${note}${normalizeMaxSteps(process.env.KEYA_MAX_STEPS) ? '; env KEYA_MAX_STEPS tetap menang saat start berikut' : ''})` };
  }
  if (cmd === 'markdown') {
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      cfg.markdown = arg === 'on';
      return { handled: true, output: `[markdown ${arg}] render markdown penuh ${arg === 'on' ? 'aktif' : 'mati (tampilan lama)'} — ${persistSetting('markdown', cfg.markdown)}` + envNote('KEYA_MARKDOWN') };
    }
    if (arg) return { handled: true, output: 'Pakai: /markdown [on|off]' };
    return { handled: true, output: `[markdown] ${cfg.markdown !== false ? 'aktif — render markdown penuh' : 'mati — tampilan lama'}${envFrom('KEYA_MARKDOWN')} — ubah dengan /markdown on|off` };
  }
  if (cmd === 'syntax') {
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      cfg.syntaxHighlight = arg === 'on';
      return { handled: true, output: `[syntax ${arg}] syntax highlighting blok kode + diff ${arg === 'on' ? 'aktif' : 'mati (kode polos)'} — ${persistSetting('syntaxHighlight', cfg.syntaxHighlight)}` + envNote('KEYA_SYNTAX') };
    }
    if (arg) return { handled: true, output: 'Pakai: /syntax [on|off]' };
    return { handled: true, output: `[syntax] ${cfg.syntaxHighlight !== false ? 'aktif — blok kode + diff ter-highlight' : 'mati — kode polos'}${envFrom('KEYA_SYNTAX')} — ubah dengan /syntax on|off` };
  }
  if (cmd === 'treediff') {
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      cfg.treeDiff = arg === 'on';
      return { handled: true, output: `[treediff ${arg}] mini-diff isi baris berubah di tree eksekusi ${arg === 'on' ? 'aktif' : 'mati (hitungan +n −n saja)'} — ${persistSetting('treeDiff', cfg.treeDiff)}` + envNote('KEYA_TREE_DIFF') };
    }
    if (arg) return { handled: true, output: 'Pakai: /treediff [on|off]' };
    return { handled: true, output: `[treediff] ${cfg.treeDiff !== false ? `aktif — maks ${copy.fmtInt(cfg.treeDiffLines != null ? cfg.treeDiffLines : 10)} baris berubah tampil di tree` : 'mati — hitungan +n −n saja'}${envFrom('KEYA_TREE_DIFF')} — ubah dengan /treediff on|off` };
  }
  if (cmd === 'expand' || cmd === 'full') {
    // Diff penuh giliran terakhir (v0.23.0): data di ctx.lastDiffs,
    // diisi renderer tiap giliran yang mengubah file; sesi baru kosong.
    // Lebar mengikuti kotak REPL; dashboard = teks polos di panel chat.
    const box = !ctx.dashboard && ui.boxEnabled(process.stdout) && !!process.stdin.isTTY;
    const width = box ? ui.boxWidth(process.stdout) - 4 : (process.stdout.columns || 80);
    const plain = !!(ctx.dashboard || process.env.NO_COLOR || process.env.TERM === 'dumb' || !process.stdout.isTTY);
    return {
      handled: true,
      output: expandDiffText(ctx.lastDiffs, args.join(' '), {
        width, plain, syntax: cfg.syntaxHighlight !== false, pad: !ctx.dashboard,
      }),
    };
  }
  if (cmd === 'doctor') {
    const r = await runDoctor({ cfg, cwd, fetchModelsImpl: fetchModels, signal: ctx.slashSignal || null });
    return { handled: true, output: r.text };
  }
  if (cmd === 'checkpoint') {
    if (args[0] === 'hapus') {
      // Audit fase 3a temuan 9: argumen wajib — tanpa argumen dulu
      // menghapus checkpoint terakhir diam-diam. Sekarang tampilkan
      // cara pakai + daftar singkat, tidak menghapus apa pun.
      if (!args[1]) {
        const list = checkpointLib.listCheckpoints();
        const lines = ['Pakai: /checkpoint hapus <nomor|id> — argumen wajib, tanpa argumen tidak ada yang dihapus.'];
        if (list.length) {
          lines.push('Checkpoint tersimpan (terbaru di bawah):');
          list.slice(-5).forEach((m, i) => lines.push('  ' + checkpointLib.fmtCheckpoint(m, list.length - Math.min(5, list.length) + i + 1)));
          if (list.length > 5) lines.push(`  …dan ${copy.fmtInt(list.length - 5)} lebih lama — daftar penuh: /checkpoints`);
        } else lines.push('Belum ada checkpoint tersimpan.');
        return { handled: true, output: lines.join('\n') };
      }
      const target = checkpointLib.findCheckpoint(args[1]);
      if (!target) return { handled: true, output: '[checkpoint] tidak ditemukan — lihat /checkpoints' };
      const detail = `checkpoint (snapshot file) ${target.id}${target.name ? ' "' + target.name + '"' : ''} · ${copy.fmtInt((target.files || []).length)} file${target.ts ? ' · ' + new Date(target.ts).toLocaleString('id-ID') : ''}`;
      if (ctx.isTTY && gate.mode === 'ask' && gate.interactive && gate.ask) {
        const ans = await gate.ask(`checkpoint hapus: hapus ${detail}? Snapshot ini tidak bisa lagi dipakai untuk /rollback dan penghapusannya tidak bisa dibatalkan.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') return { handled: true, output: '[checkpoint tidak dihapus]' };
      }
      const m = checkpointLib.deleteCheckpoint(args[1]);
      return { handled: true, output: m ? `[checkpoint ${m.id} dihapus — snapshot tidak bisa lagi dipakai untuk rollback dan tidak bisa dibatalkan]` : '[checkpoint] tidak ditemukan — lihat /checkpoints' };
    }
    // Argumen yang menunjuk file yang ada = path; sisanya = nama.
    const paths = [];
    const nameParts = [];
    for (const a of args) {
      let isFile = false;
      try { isFile = fs.statSync(path.resolve(cwd, a)).isFile(); } catch {}
      if (isFile) paths.push(a); else nameParts.push(a);
    }
    let targets = paths;
    if (!targets.length) {
      targets = sessionChanges(cwd, ctx.sessionStart || 0).map(g => g.path);
      if (!targets.length) return { handled: true, output: '[checkpoint] belum ada file berubah sesi ini — sebut file-nya: /checkpoint <file…> [nama]' };
    }
    const { manifest, notes } = snapshotPathsSafe(cwd, targets, { name: nameParts.join(' ') });
    if (!manifest) return { handled: true, output: '[checkpoint] gagal: ' + (notes.join('; ') || 'tidak ada file yang bisa di-snapshot') };
    markCheckpoint(ctx, ctx.getMessages(), manifest.id); // bersesuaian untuk /rewind
    if (ctx.sessionFile) saveCtxSession(ctx, ctx.getMessages());
    return { handled: true, output: `[checkpoint ${manifest.id}] ${copy.fmtInt(manifest.files.length)} file tersimpan (snapshot untuk /rollback)${manifest.name ? ' · ' + manifest.name : ''} — balikkan dengan /rollback ${manifest.id}` + (notes.length ? '\n⚠ ' + notes.join('\n⚠ ') : '') };
  }
  if (cmd === 'checkpoints') {
    const list = checkpointLib.listCheckpoints();
    if (!list.length) return { handled: true, output: '[checkpoints] belum ada. Buat dengan /checkpoint.' };
    return { handled: true, output: 'Checkpoint (snapshot file untuk rollback) tersimpan (retensi maks 20):\n' + list.map((m, i) => '  ' + checkpointLib.fmtCheckpoint(m, i + 1)).join('\n') + '\nBalikkan: /rollback <nomor|id> · hapus: /checkpoint hapus <nomor|id>' };
  }
  if (cmd === 'rollback') {
    // Tanpa argumen = checkpoint terakhir (memang desainnya; beda
    // dengan /checkpoint hapus yang wajib argumen — temuan 9).
    if (gate.mode === 'plan') return { handled: true, output: '[rollback] ditolak: mode plan (hanya baca).' };
    const plan = checkpointLib.planRollback(cwd, args[0]);
    if (plan.error) return { handled: true, output: '[rollback] ' + plan.error };
    // Temuan 10: mode ask konfirmasi sekali dengan daftar file yang
    // akan ditimpa/dihapus/dibuat ulang. Yolo/pipa tetap jalan, tapi
    // daftar + snapshot pengaman tetap tampil di output.
    if (plan.changes.length && gate.mode === 'ask' && gate.interactive && gate.ask) {
      const ans = await gate.ask(rollbackAskText(plan), ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[rollback dibatalkan — tidak ada file diubah]' };
    }
    const r = checkpointLib.rollbackCheckpoint(cwd, plan.manifest.id);
    return { handled: true, output: rollbackResultText(r) };
  }
  if (cmd === 'cost') {
    return { handled: true, output: costLib.formatCost(ctx.sessionStats) };
  }
  if (cmd === 'bg') {
    const command = args.join(' ');
    if (!command) return { handled: true, output: 'Pakai: /bg <perintah>' };
    if (gate.mode === 'plan') return { handled: true, output: '[bg] ditolak: mode plan (hanya baca).' };
    if (!ctx.jobs) return { handled: true, output: '[bg] tugas background tidak tersedia di mode ini.' };
    if (gate.mode === 'ask' && !autoBash(gate)) {
      if (!gate.interactive || !gate.ask) return { handled: true, output: '[bg] butuh izin — di mode non-interaktif jalankan dengan --yolo.' };
      const ans = await gate.ask('bash (background, batas waktu 60 menit, jalan di belakang sampai selesai/batas waktu/keya keluar): ' + command + '\n' + copy.autoScopeText('bash'), ctx.slashSignal || null, { autoCategory: 'bash' });
      if (ans === 'a') enableAutoBash(gate);
      else if (ans !== 'y') return { handled: true, output: '[bg dibatalkan]' };
    }
    const job = ctx.jobs.start(command, cwd);
    return { handled: true, output: `[bg #${job.id}] jalan di background (batas waktu 60 menit): ${command} — pantau /jobs, output /job ${job.id}` };
  }
  if (cmd === 'jobs') return { handled: true, output: formatJobs(ctx.jobs) };
  if (cmd === 'job') {
    if (!ctx.jobs) return { handled: true, output: '[job] tugas background tidak tersedia di mode ini.' };
    if (args[0] === 'stop') {
      // Temuan 11: tunggu proses benar-benar mati (SIGTERM -> grace
      // -> SIGKILL grup) sebelum melaporkan dihentikan.
      const before = ctx.jobs.get(args[1]);
      if (!before) return { handled: true, output: '[job] tidak ditemukan — lihat /jobs' };
      if (before.status !== 'jalan' && before.status !== 'menghentikan') {
        return { handled: true, output: `[job #${before.id}] sudah ${before.status}.` };
      }
      const job = await ctx.jobs.stop(args[1]);
      if (job.status === 'dihentikan') return { handled: true, output: `[job #${job.id}] dihentikan (proses terkonfirmasi mati).` };
      return { handled: true, output: `[job #${job.id}] belum mati sesudah SIGTERM+SIGKILL ke grup proses — status ${job.status}, cek lagi dengan /jobs.` };
    }
    return { handled: true, output: formatJob(ctx.jobs.get(args[0])) };
  }
  if (cmd === 'undo') {
    const r = popUndo(cwd);
    if (!r) return { handled: true, output: '[undo] tidak ada perubahan file yang bisa dibatalkan (bash tidak di-undo) — daftar perubahan sesi ini: /diff.' };
    if (r.conflict) {
      const msg = r.reason && (r.reason.includes('ditolak') || r.reason.includes('tidak valid'))
        ? `konflik: ${r.path} ${r.reason}, entry dipertahankan`
        : r.reason === 'sudah dihapus'
        ? `konflik: ${r.path} sudah dihapus sejak Keya menulisnya — undo dibatalkan, entry dipertahankan`
        : r.reason && r.reason.startsWith('restore gagal')
          ? `konflik: ${r.path} ${r.reason} — undo dibatalkan, entry dipertahankan`
          : `konflik: ${r.path} berubah sejak Keya menulisnya — undo dibatalkan, entry dipertahankan`;
      return { handled: true, output: msg };
    }
    return { handled: true, output: `[undo] ${r.path} ${r.action}` };
  }
  if (cmd === 'copy') {
    const msgs = ctx.getMessages();
    let last = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant' && msgs[i].content) { last = msgs[i].content; break; }
    }
    if (!last) return { handled: true, output: '[copy] belum ada jawaban assistant — kirim pesan dulu, lalu /copy.' };
    return { handled: true, output: copyText(last) ? `jawaban terakhir tersalin (${copy.fmtInt(last.length)} karakter)` : 'clipboard tidak tersedia di perangkat ini' };
  }
  if (cmd === 'clear') {
    const msgsNow = ctx.getMessages();
    const visible = msgsNow.filter(m => m.role !== 'system').length;
    if (ctx.isTTY && gate.interactive && gate.ask && visible > 0) {
      const ans = await gate.ask(`clear: bersihkan konteks sesi ini (${copy.fmtInt(visible)} pesan)? Konteks saat ini hilang dari percakapan dan yang belum tersimpan tidak bisa dikembalikan. File sesi yang sudah tersimpan tidak dihapus dan bisa dibuka lagi dengan /resume.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[clear dibatalkan — sesi tidak berubah]' };
    }
    ctx.snapshots = []; ctx.branchMeta = null; ctx.checkpointMarks = []; ctx.goal = null; ctx.goalLabel = null; sessionsLib.resetSessionScopedState(ctx); ctx.ruleInjected = new Set(); ctx.sessionId = randomUUID(); ctx.hookState = {}; ctx.setMessages([{ role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) }]); ctx.sessionStart = Date.now(); ctx.sessionStats = costLib.newCostStats(); ctx.sessionFile = null; return { handled: true, output: '[sesi dibersihkan — konteks lama hilang; file sesi tersimpan tidak dihapus, buka lagi dengan /resume]' }; }
  if (cmd === 'plan') { gate.mode = 'plan'; return { handled: true, output: '[mode plan — hanya baca, tulis/edit/bash ditolak]' }; }
  if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; return { handled: true, output: '[mode build — ' + copy.modeLabel(gate.mode) + ']' }; }
  if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; return { handled: true, output: '[mode ' + copy.modeLabel(gate.mode) + ']' }; }
  if (cmd === 'diff') {
    // v0.9.0: /diff = perubahan file sesi ini dari stack undo (bukan git).
    // v0.11.0 (audit S5): disaring ke entry sejak sesi ini dimulai
    // (ctx.sessionStart) — label "sesi ini" sekarang benar, bukan seluruh
    // stack persisten lintas sesi.
    const groups = sessionChanges(cwd, ctx.sessionStart || 0);
    ctx.lastDiff = groups;
    if (!groups.length) return { handled: true, output: '[diff] belum ada perubahan file terlacak sesi ini (perubahan via bash tidak terlacak) — ubah file lewat keya dulu, lalu /diff.' };
    const lines = ['Perubahan file sesi ini:'];
    groups.forEach((g, i) => lines.push(`  ${i + 1}. ${g.path} — ${copy.fmtInt(g.edits)}× diubah${g.first.backup === null ? ' (file baru)' : ''}`));
    lines.push('Balikkan dengan /revert <nomor|path>. Perubahan via bash tidak terlacak di sini.');
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'revert') {
    const arg = args.join(' ');
    if (!arg) return { handled: true, output: 'Pakai: /revert <nomor|path> — daftarnya di /diff' };
    let target = arg;
    if (/^\d+$/.test(arg)) {
      const groups = ctx.lastDiff || sessionChanges(cwd, ctx.sessionStart || 0);
      const g = groups[parseInt(arg, 10) - 1];
      if (!g) return { handled: true, output: 'Nomor di luar daftar — jalankan /diff dulu.' };
      target = g.path;
    }
    const r = revertPath(cwd, target, ctx.sessionStart || 0); // S5: hanya entry sesi ini
    if (!r) return { handled: true, output: `[revert] ${target} tidak ada di daftar perubahan sesi ini` };
    if (r.conflict) {
      if (r.reason && (r.reason.includes('ditolak') || r.reason.includes('tidak valid'))) {
        return { handled: true, output: `konflik: ${r.path} ${r.reason} — revert dibatalkan, file tidak disentuh` };
      }
      const why = r.reason === 'sudah dihapus' ? 'sudah dihapus' : (r.reason && r.reason.startsWith('restore gagal')) ? r.reason : 'berubah';
      return { handled: true, output: `konflik: ${r.path} ${why} sejak Keya menulisnya — revert dibatalkan, file tidak disentuh` };
    }
    ctx.lastDiff = sessionChanges(cwd, ctx.sessionStart || 0);
    return { handled: true, output: `[revert] ${r.path} ${r.action}` };
  }
  if (cmd === 'compact') {
    const msgs = ctx.getMessages();
    const split = splitForCompact(msgs);
    if (!split) return { handled: true, output: '[compact] sesi masih pendek (≤ 2 giliran) — belum perlu diringkas.' };
    const before = historyStats(msgs);
    if (ctx.log) ctx.log(`[compact] meringkas ${split.head.length} pesan…`);
    let summary = '';
    try { summary = await summarizeHistory(cfg, split.head, { signal: ctx.slashSignal || null }); }
    catch (e) {
      if (ctx.slashSignal && ctx.slashSignal.aborted) return { handled: true, output: '[compact dibatalkan (Ctrl+C) — riwayat tidak berubah.]' };
      return { handled: true, output: '[compact] gagal: ' + e.message + ' — riwayat tidak berubah.' };
    }
    if (!summary.trim()) return { handled: true, output: '[compact] provider membalas ringkasan kosong — riwayat tidak berubah.' };
    const backup = archiveSession(msgs); // backup penuh SEBELUM riwayat diganti
    const compacted = buildCompacted(msgs, summary);
    ctx.snapshots = []; ctx.checkpointMarks = []; // snapshot diturunkan segar dari riwayat ringkas
    ctx.setMessages(compacted);
    saveCtxSession(ctx, compacted);
    const after = historyStats(compacted);
    return { handled: true, output: `[compact] ${copy.fmtInt(before.count)} pesan (~${ui.fmtId(before.tokens)} tokens) → ${copy.fmtInt(after.count)} pesan (~${ui.fmtId(after.tokens)} tokens)\n[compact] backup riwayat penuh: ${backup}` };
  }
  if (cmd === 'notify') {
    const store = loadStore(false);
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      return { handled: true, output: `[notify ${arg}] notifikasi ${arg === 'on' ? 'aktif' : 'mati'} — ${persistSetting('notify', arg === 'on')}` + (envBoolSet('KEYA_NOTIFY') ? ' (catatan: env KEYA_NOTIFY sesi ini tetap menang)' : '') };
    }
    if (arg) return { handled: true, output: 'Pakai: /notify [on|off]' };
    const on = notifyEnabled(store.notify);
    const src = envBoolSet('KEYA_NOTIFY') ? 'env KEYA_NOTIFY' : typeof store.notify === 'boolean' ? 'config' : 'otomatis (deteksi termux-notification)';
    return { handled: true, output: `[notify] ${on ? 'aktif' : 'mati'} — sumber: ${src}` };
  }
  if (cmd === 'save') return { handled: true, output: '[tersimpan] ' + saveCtxSession(ctx, ctx.getMessages()) };
  if (cmd === 'resume' || cmd === 'sessions') {
    const list = listSessions();
    if (!list.length) return { handled: true, output: '[belum ada sesi tersimpan — sesi tersimpan otomatis sesudah giliran pertama; mulai chat dulu, lalu /resume]' };
    ctx.picker = { type: 'session', items: list };
    const lines = ['Pilih sesi — ketik nomor, atau q/Esc untuk batal:'];
    list.forEach((s, i) => lines.push(`  ${i + 1}. ${s.date} · ${copy.fmtInt(s.count)} pesan · ${s.snippet}`));
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'rewind') {
    const filesFlag = args.includes('--files');
    const positional = args.filter(a => a !== '--files');
    if (positional.length > 1 || positional.some(a => a.startsWith('--'))) {
      return { handled: true, output: 'Pakai: /rewind [n] [--files] — n bilangan bulat >= 1 (bawaan 1); --files sekalian rollback file ke checkpoint bersesuaian.' };
    }
    const n = positional.length ? Number(positional[0]) : 1;
    const msgs = ctx.getMessages();
    const plan = sessionsLib.planRewind(msgs, ctxSnapshots(ctx, msgs), n);
    if (plan.error) return { handled: true, output: plan.error };
    if (filesFlag && gate.mode === 'plan') {
      return { handled: true, output: '[rewind] ditolak: --files rollback file tidak boleh di mode plan (hanya baca) — tidak ada yang diubah (percakapan juga tidak dimundurkan).' };
    }
    const checkpoint = plan.checkpointId ? checkpointLib.findCheckpoint(plan.checkpointId) : null;
    const lines = [`[rewind] mundur ${copy.fmtInt(n)} giliran (giliran ${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Tokens sesi yang sudah terpakai tidak kembali.`];
    let doRollback = false;
    // Temuan 10: rencana perubahan file disiapkan dulu supaya
    // konfirmasi/tawaran menyebut file yang ditimpa/dihapus, dan
    // rollback-nya sendiri membuat snapshot pengaman.
    const rbPlan = checkpoint ? checkpointLib.planRollback(cwd, checkpoint.id) : null;
    if (checkpoint && filesFlag) {
      doRollback = true;
      if (rbPlan && rbPlan.error) { doRollback = false; lines.push('[rollback] ' + rbPlan.error); }
      else if (rbPlan && rbPlan.changes.length && gate.mode === 'ask' && gate.interactive && gate.ask && ctx.isTTY) {
        const ans = await gate.ask(rollbackAskText(rbPlan), ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') { doRollback = false; lines.push('[rollback file dibatalkan — percakapan tetap dimundurkan]'); }
      }
    } else if (checkpoint && gate.mode !== 'plan' && gate.interactive && gate.ask && ctx.isTTY) {
      // Terminal interaktif: tawarkan, jangan rollback diam-diam.
      const daftar = rbPlan && !rbPlan.error && rbPlan.changes.length
        ? ' Yang akan berubah:\n' + checkpointLib.formatRollbackPlan(rbPlan).join('\n')
        : ` (${copy.fmtInt(checkpoint.files.length)} file)`;
      const ans = await gate.ask(`rollback file juga ke checkpoint (snapshot file) bersesuaian ${checkpoint.id}${checkpoint.name ? ' (' + checkpoint.name + ')' : ''}?${daftar}\nKeadaan sekarang di-snapshot dulu sebagai pengaman, jadi bisa dibatalkan.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
      if (ans === 'y') doRollback = true;
      else lines.push(`[file tidak di-rollback] checkpoint bersesuaian ${checkpoint.id} tersedia — rollback kapan pun: /rollback ${checkpoint.id}`);
    } else if (checkpoint) {
      lines.push(`[file tidak di-rollback] ada checkpoint bersesuaian ${checkpoint.id}${checkpoint.name ? ' (' + checkpoint.name + ')' : ''} — rollback eksplisit: /rewind ${n} --files (sebelum rewind) atau sekarang /rollback ${checkpoint.id}`);
    } else {
      lines.push('[file tidak di-rollback] tidak ada checkpoint bersesuaian untuk giliran ini (checkpoint otomatis hanya untuk giliran edit besar; buat manual dengan /checkpoint sebelum giliran berisiko).');
    }
    if (doRollback && checkpoint) {
      lines.push(rollbackResultText(checkpointLib.rollbackCheckpoint(cwd, checkpoint.id)));
    }
    ctx.setMessages(plan.messages);
    ctx.snapshots = plan.snapshots;
    ctx.checkpointMarks = (ctx.checkpointMarks || []).filter(m => m.turn <= plan.toTurn);
    ctx.lastDiffs = [];
    ctx.ruleInjected = new Set();
    for (const m of plan.messages) {
      if (m.role === 'tool' && typeof m.content === 'string') {
        for (const hit of m.content.matchAll(/\[rule: ([A-Za-z0-9_-]+) \(/g)) ctx.ruleInjected.add(hit[1]);
      }
    }
    saveCtxSession(ctx, plan.messages);
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'branch') {
    const msgs = ctx.getMessages();
    if (sessionsLib.userTurns(msgs) < 1) {
      return { handled: true, output: '[branch] belum ada giliran di sesi ini — kirim pesan dulu, lalu /branch [nama].' };
    }
    const slug = sessionsLib.slugBranchName(rawArgs);
    if (rawArgs.trim() && !slug) {
      return { handled: true, output: '[branch] nama tidak valid — pakai huruf/angka/strip, mis. /branch coba-fitur.' };
    }
    const name = slug || 'branch';
    const asal = saveCtxSession(ctx, msgs); // asal tersimpan utuh dulu
    const branchMeta = { name, from: path.basename(asal), ts: Date.now() };
    const file = saveSession(msgs, {
      snapshots: ctx.snapshots, branch: branchMeta, suffix: '-branch-' + name,
    });
    ctx.sessionFile = file;
    ctx.branchMeta = branchMeta;
    if (ctx.sessionStats) costLib.saveCostSidecar(file, ctx.sessionStats);
    return { handled: true, output: `[branch ${name}] sesi baru: ${file}\n[branch] asal utuh: ${asal} — lanjut di branch ini; kembali ke asal lewat /resume.` };
  }
  if (cmd === 'goal') {
    const parsed = goalLib.parseGoalArgs(rawArgs);
    if (parsed.error) return { handled: true, output: parsed.error };
    if (parsed.kind === 'status') return { handled: true, output: goalLib.formatGoalStatus(ctx.goal) };
    if (parsed.kind === 'clear') {
      if (ctx.goal && ctx.goal.running) return { handled: true, output: '[goal] sedang jalan — hentikan dengan Ctrl+C.' };
      const had = !!ctx.goal;
      ctx.goal = null;
      ctx.goalLabel = null;
      return { handled: true, output: had ? '[goal clear] goal dihapus.' : '[goal] tidak ada goal aktif — mulai dengan /goal <kondisi>.' };
    }
    if (parsed.check && gate.mode === 'plan') {
      return { handled: true, output: '[goal] ditolak: mode plan (hanya baca), perintah --check tidak boleh jalan. Lepas --check atau ganti mode dengan /build.' };
    }
    return { handled: true, output: '', runGoal: parsed };
  }
  if (cmd === 'review') {
    const collected = await reviewLib.collectGitDiff(cwd);
    if (collected.error) return { handled: true, output: collected.error };
    if (collected.empty) {
      return { handled: true, output: '[review] tidak ada diff (staged+unstaged bersih) — tidak ada yang direview.' +
        (collected.untracked.length ? ` File untracked tidak masuk diff: ${collected.untracked.join(', ')}` : '') };
    }
    const target = reviewLib.resolveReviewTarget(cfg, rawArgs.trim());
    const cut = reviewLib.truncateDiff(collected.diff);
    return {
      handled: true, output: '',
      runReview: { target, diffText: cut.text, untracked: collected.untracked, truncatedNote: cut.note },
    };
  }
  if (cmd === 'mcp') {
    const mgr = getMcp(ctx);
    // Mode PLAN read-only (v0.30.1): daftar saja, server tidak di-start.
    if (gate.mode !== 'plan') await mgr.ensure(); // server terpercaya/global di-start untuk daftar tool; belum izin tidak di-start
    else mgr.discoveryOnly();
    return { handled: true, output: mcpLib.formatMcp(mgr) + (gate.mode === 'plan' ? '\n(mode plan: server MCP tidak di-start)' : '') };
  }
  if (cmd === 'worktree') {
    const sub = (args[0] || 'list').toLowerCase();
    try {
      if (sub === 'list') {
        return { handled: true, output: worktreeLib.formatWorktrees(worktreeLib.listWorktrees({ cwd })) };
      }
      if (sub === 'new') {
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] ditolak: mode plan (hanya baca).' };
        if (!args[1] || args.length > 2) return { handled: true, output: 'Pakai: /worktree new <nama> — worktree (folder kerja git terpisah) dibuat di .keya/worktrees/<nama>, branch keya/<nama>, dari HEAD (perubahan belum commit tidak ikut).' };
        const wt = worktreeLib.createWorktree({ cwd, name: args[1] });
        return { handled: true, output: `[worktree new ${wt.name}] ${wt.path} · branch ${wt.branch} — sesi utama tetap di ${cwd}. Catatan: tambahkan .keya/worktrees/ ke .gitignore supaya folder utama tidak terlihat kotor.` };
      }
      if (sub === 'rm') {
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] ditolak: mode plan (hanya baca).' };
        const force = args.includes('--force');
        const branch = args.includes('--branch');
        const positional = args.slice(1).filter(a => a !== '--force' && a !== '--branch');
        if (positional.length !== 1 || positional[0].startsWith('--')) {
          return { handled: true, output: 'Pakai: /worktree rm <nama> [--force] [--branch] — kotor ditolak tanpa --force; branch hanya dihapus dengan --branch.' };
        }
        if (ctx.isTTY && gate.mode === 'ask' && gate.ask) {
          const ans = await gate.ask(`worktree rm: hapus worktree (folder kerja git terpisah) "${positional[0]}"${force ? ' PAKSA (perubahan belum commit hilang dan tidak bisa dibatalkan)' : ''}${branch ? ' + branch keya/' + positional[0] + ' (branch ikut terhapus)' : ' (branch keya/' + positional[0] + ' tetap ada)'}?\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
          if (ans !== 'y') return { handled: true, output: '[worktree rm dibatalkan]' };
        }
        const r = worktreeLib.removeWorktree({ cwd, name: positional[0], force, branch });
        return { handled: true, output: r.text };
      }
      return { handled: true, output: 'Pakai: /worktree [new <nama>|list|rm <nama> [--force] [--branch]]' };
    } catch (e) {
      return { handled: true, output: '[worktree] ' + e.message };
    }
  }
  // Custom command (v0.26.0): bukan builtin -> cari .keya/commands +
  // ~/.keya/commands. Bentrok builtin tidak pernah sampai sini (builtin
  // di atas menang). Mode frontmatter tidak valid = tolak fail-closed
  // (typo "plna" tidak boleh diam-diam jalan di mode yang lebih longgar).
  const custom = commandsLib.findCommand(
    commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH }), cmd);
  if (custom && !custom.conflict) {
    if (custom.mode && !commandsLib.VALID_MODES.includes(custom.mode)) {
      return { handled: true, output: `[command /${custom.name}] mode "${custom.mode}" tidak valid (ask/plan/yolo) — tidak dijalankan. Perbaiki frontmatter di ${custom.path}.` };
    }
    if (!custom.body) {
      return { handled: true, output: `[command /${custom.name}] isi command kosong — tidak dijalankan.` };
    }
    if (!custom.trusted) {
      // Project = prompt pihak ketiga. Di terminal interaktif tanya
      // sekali; di pipa/non-interaktif tolak jujur (jangan jalan
      // diam-diam, jangan mengonsumsi baris pipa berikutnya sebagai
      // jawaban izin).
      if (ctx.isTTY && gate.ask) {
        const preview = commandsLib.templatePreview(custom.body);
        const summary = [
          `trust: command project /${custom.name} belum dipercaya`,
          `file: ${custom.path}`,
          custom.description ? `deskripsi: ${custom.description}` : null,
          custom.mode
            ? `mode command: ${custom.mode} (hanya boleh menurunkan izin mode sesi ${gate.mode}; tidak menaikkan)`
            : `mode command: (mengikuti mode sesi ${gate.mode})`,
          custom.model ? `model command: ${custom.model}` : null,
          preview.length ? 'awal isi template:\n' + preview.map(l => '  ' + l).join('\n') : null,
          'Isinya adalah prompt dari project ini. Izinkan command ini? Kepercayaan dicatat per hash (sidik isi file); isi berubah = tanya lagi.',
          copy.onceOnlyText(),
        ].filter(Boolean).join('\n');
        const ans = await gate.ask(summary, ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') {
          return { handled: true, output: `[command /${custom.name} dibatalkan — belum dipercaya]` };
        }
        try { trustLib.recordTrust(custom.path, custom.hash); }
        catch (e) { return { handled: true, output: '[trust] gagal mencatat kepercayaan: ' + e.message }; }
      } else {
        return { handled: true, output: `[command /${custom.name}] command project belum dipercaya — tidak dijalankan. Baca ${custom.path}, lalu izinkan dengan /trust ${custom.name}.` };
      }
    }
    // Delegasi agent: (v0.27.0): validasi target sebelum giliran —
    // agent tidak ditemukan / project belum dipercaya ditolak jujur.
    if (custom.agent) {
      const resolved = await resolveCommandAgent(custom, cwd, gate, ctx.isTTY);
      if (resolved.error) return { handled: true, output: resolved.error };
    }
    // Mode command hanya menurunkan izin relatif mode sesi saat ini.
    const modeRes = commandsLib.resolveCommandMode(gate.mode, custom.mode);
    return {
      handled: true,
      output: '',
      runPrompt: commandsLib.expandCommand(custom, rawArgs),
      commandMeta: {
        name: custom.name, source: custom.source,
        model: custom.model, mode: custom.mode ? modeRes.mode : null,
        modeNote: modeRes.note, agent: custom.agent,
      },
    };
  }
  const customNames = commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH })
    .commands.filter(c => !c.conflict).map(c => c.name);
  return { handled: true, output: copy.unknownSlashText(cmd, [...BUILTIN_SLASH, ...customNames]) };
}

async function repl(cfg, flags, cwd) {
  const gate = {
    mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask',
    interactive: true, auto: false,
    ask: null, // diisi setelah rl dibuat
  };
  let messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }];
  let rl = null; // dibuat setelah animasi startup (playStartup pegang stdin mentah dulu)
  const hist = loadHistory();
  const ctx = {
    cfg, gate, cwd, picker: null, modelCache: null, sessionStats: { total: 0 },
    sessionFile: null, lastDiff: null, lastDiffs: [], sessionStart: Date.now(), log: (m) => console.log(m),
    readCache: new Map(), // deteksi baca-ulang read_file satu sesi (v0.15.0)
    skillCache: new Map(), // cache load_skill satu sesi (v0.18.0)
    ruleInjected: new Set(), // rule path-scoped yang sudah disuntikkan sesi ini (v0.26.0)
    sessionId: randomUUID(), // identitas sesi untuk payload hook (v0.27.0)
    hookState: {}, // SessionStart hook sekali per sesi (v0.27.0)
    systemParts: null, // bagian system prompt untuk /context (v0.26.0)
    snapshots: [], branchMeta: null, checkpointMarks: [], // /rewind + /branch (v0.28.0)
    goal: null, goalLabel: null, // /goal (v0.28.0)
    isTTY: !!(process.stdin.isTTY && process.stdout.isTTY), // trust prompt hanya di terminal asli
    getMessages: () => messages, setMessages: m => { messages = m; },
    onTheme: () => { try { if (rl) rl.setPrompt(ui.promptStr()); } catch {} },
  };
  // Tugas background (v0.25.0): selesai -> pemberitahuan ringkas yang
  // tidak menyela ketikan/giliran (antrean; dicetak saat prompt bebas).
  const jobNotices = [];
  let turnActive = false;
  ctx.jobs = new JobManager({
    onDone: (j) => {
      jobNotices.push(`[bg #${j.id} ${j.status}${j.exitCode != null && j.status === 'gagal' ? ' kode keluar ' + j.exitCode : ''}] ${j.command} — output: /job ${j.id}`);
      if (notifyOn()) notify('Keya', `Tugas background #${j.id} ${j.status}`);
      flushJobNotices();
    },
  });
  const flushJobNotices = () => {
    if (!jobNotices.length || turnActive || pumping || questionPending || !rl) return;
    const lines = jobNotices.splice(0);
    process.stdout.write('\r\x1b[K');
    for (const l of lines) console.log(C.dim(l));
    showPrompt();
  };
  // Item 4 (v0.15.0): selama giliran berjalan, echo readline DIMUTE.
  // Akar bug "You ❯ nyangkut di tengah streaming": readline tetap aktif
  // selama runTurn dan mengecho ketikan user + menggambar ulang prompt di
  // posisi kursor saat itu (di dalam kotak yang sedang streaming).
  // Mute = rl.output dialihkan ke writable buang; input tetap diproses
  // (antrean T3 utuh, Ctrl+C tetap abort), hanya gambarnya yang ditahan.
  // Prompt izin / tanya-lanjut membuka mute sesaat; showPrompt membuka.
  const devNull = new (require('stream').Writable)({ write(c, e, cb) { cb(); } });
  let inputMuted = false;
  const muteInput = () => { if (rl && !inputMuted) { inputMuted = true; rl.output = devNull; } };
  const unmuteInput = () => { if (rl && inputMuted) { inputMuted = false; rl.output = process.stdout; } };
  // Penanda pertanyaan izin sedang aktif: baris jawaban user untuk
  // rl.question TIDAK boleh ikut masuk antrean input REPL (rl.question
  // berbagi event 'line' yang sama) — dipakai handler 'line' di bawah.
  let questionPending = false;
  let activeRenderer = null; // renderer giliran berjalan (kotak izin nested di dalamnya)
  // Antrean baris REPL (T3) dideklarasikan di sini supaya handler
  // SIGINT bisa membuangnya saat Ctrl+C (temuan 36).
  const pendingLines = [];
  let pumping = false;
  // Penunggu jawaban pertanyaan satu baris (izin/tanya-lanjut).
  // Pengganti rl.question (temuan 36): rl.question yang ditinggal
  // abort tetap menelan baris berikutnya sebagai jawabannya (bocor);
  // waiter ini bisa dibatalkan bersih saat Ctrl+C.
  let lineWaiter = null;
  const askLine = (prompt) => {
    let waiter;
    const promise = new Promise(res => { waiter = res; lineWaiter = res; });
    promise.cancel = () => { if (lineWaiter === waiter) lineWaiter = null; };
    try { rl.setPrompt(prompt); rl.prompt(true); } catch { try { process.stdout.write(prompt); } catch {} }
    return promise;
  };
  const restorePrompt = () => { try { rl.setPrompt(ui.promptStr()); } catch {} };
  // Input multi-baris (v0.24.0): stdin mentah melewati InputTransformer
  // (bracketed paste + Alt+Enter/Ctrl+J -> placeholder ⏎) sebelum masuk
  // readline lewat PassThrough, jadi readline tetap melihat satu baris
  // logis. Hanya TTY dua arah; pipa = jalur lama persis.
  const ttyInput = !!(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);
  let transformer = null;
  let rlInput = null;
  const pasteMode = (on) => { if (ttyInput) { try { process.stdout.write(on ? '\x1b[?2004h' : '\x1b[?2004l'); } catch {} } };
  // Menu raw-mode lain (ask_user, /skills) memegang stdin langsung:
  // forwarding ke readline dimatikan + bracketed paste dimatikan supaya
  // tombol menu tidak bocor jadi baris antrean REPL.
  const setMenuInput = (menuActive) => {
    if (!transformer) return;
    transformer.enabled = !menuActive;
    if (menuActive) transformer.reset();
    pasteMode(!menuActive);
  };
  // Prompt izin/tanya-lanjut: jawaban satu baris — newline manual dan
  // bracketed paste dimatikan sesaat supaya Enter/Ctrl+J tetap menjawab.
  const setQuestionInput = (questionActive) => {
    if (!transformer) return;
    transformer.multiline = !questionActive;
    pasteMode(!questionActive);
  };
  // Tampilan kotak (v0.12.0): hanya TTY dua arah; pipa = perilaku lama persis.
  const boxOn = () => ui.boxEnabled(process.stdout) && !!process.stdin.isTTY;
  const printBox = (label, text, opts) => console.log(ui.renderBox(label, text, ui.boxWidth(process.stdout), opts));
  gate.ask = (summary, signal, opts = {}) => new Promise(resolve => {
    const autoCategory = opts.autoCategory || null;
    summary = sanitizeTerminalText(summary); // ESC/OSC argumen model tidak memalsukan prompt izin (v0.30.1)
    const lines = String(summary).split('\n');
    const first = lines[0].replace(/^(\w+): /, '$1 — ');
    // Mode kotak (v0.13.1): kotak izin dicetak TERBUKA (tanpa border
    // bawah), prompt rl.question hidup di dalam kotak itu, dan sesudah
    // dijawab baris prompt ditimpa ringkasan ✓/✗ lalu kotak ditutup —
    // tidak ada baris giliran yang bocor ke tepi kiri di luar border.
    // Interaksi tetap ketik y/n/a + Enter lewat rl.question (bukan raw
    // mode) demi antrean REPL T3.
    let boxCtx = null; // { nested, innerW, prompt }
    if (boxOn()) {
      // Kotak pertanyaan "? keya bertanya": isi = ringkasan tool + diff
      // preview (batas 200 baris + peringatan terpotong dari summarize()).
      // Bila kotak keya sedang terbuka, kotak izin nested di dalamnya
      // supaya satu giliran tetap satu kotak keya.
      const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
      const innerW = nested ? Math.max(24, ui.boxWidth(process.stdout) - 4) : ui.boxWidth(process.stdout);
      const pOpts = { open: true, termWidth: process.stdout.columns || innerW, syntax: cfg.syntaxHighlight !== false };
      if (nested) activeRenderer._writeContent(ui.permissionBox(summary, innerW, pOpts) + '\n');
      else console.log(ui.permissionBox(summary, innerW, pOpts));
      boxCtx = { nested, innerW, prompt: ui.permissionPrompt(innerW, nested, { autoCategory }) };
    } else {
      console.log('\n' + C.yellow('⚠ izin: ' + first));
      const pathMatch = first.match(/^(?:write_file|edit_file) — (\S+)/);
      const diffLines = ui.diffStackLines(lines.slice(1), process.stdout.columns || 80, {
        path: pathMatch && pathMatch[1], syntax: cfg.syntaxHighlight !== false,
      });
      for (const l of diffLines) console.log(l);
    }
    questionPending = true;
    setQuestionInput(true);
    unmuteInput(); // prompt izin harus terlihat + echo jawaban normal
    let done = false;
    let attempts = 0;
    const finishAsk = (ans, raw = ans, aborted = false) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbortAsk);
      questionPending = false;
      setQuestionInput(false);
      muteInput(); // giliran lanjut: echo ditahan lagi sampai prompt berikut
      restorePrompt();
      const a = String(raw || '').trim().toLowerCase();
      if (boxCtx) {
        // Kursor ada di baris sesudah prompt (Enter readline). Naik ke
        // baris prompt, bersihkan, tulis ringkasan + border bawah kotak
        // izin — prompt mentah tidak tertinggal di scrollback.
        const cols = process.stdout.columns || 80;
        const rows = Math.max(1, Math.ceil((ui.visLen(boxCtx.prompt) + a.length + 1) / cols));
        let seq = aborted ? (rows > 1 ? `\x1b[${rows - 1}A` : '') : `\x1b[${rows}A`;
        for (let i = 0; i < rows; i++) seq += '\r\x1b[K' + (i < rows - 1 ? '\x1b[1B' : '');
        if (rows > 1) seq += `\x1b[${rows - 1}A`;
        process.stdout.write(seq + '\r');
        const tail = ui.permissionResultLine(ans, boxCtx.innerW, { autoCategory, aborted }) + '\n' + ui.boxBottom(boxCtx.innerW, { borderColor: C.yellow }) + '\n';
        if (boxCtx.nested && activeRenderer && activeRenderer._boxOpen) activeRenderer._writeContent(tail);
        else process.stdout.write(tail);
      } else {
        // Tanpa kotak pun hasil izin eksplisit (termasuk Ctrl+C/Esc).
        console.log(C.dim(copy.permissionResultText(ans, { autoCategory, aborted })));
      }
      resolve(ans);
    };
    let pending = null;
    const askOnce = (notice) => {
      if (done) return;
      const basePrompt = boxCtx ? boxCtx.prompt
        : copy.permissionPromptText({ width: process.stdout.columns || 80, allowAuto: !!autoCategory });
      pending = askLine(notice ? C.boldYellow(notice + ' ') + basePrompt : basePrompt);
      pending.then(raw => {
        if (done) return;
        const ans = copy.parsePermissionAnswer(raw, { allowAuto: !!autoCategory });
        if (ans) { finishAsk(ans, raw); return; }
        attempts++;
        if (attempts >= copy.PERMISSION_MAX_ATTEMPTS) {
          console.log(C.boldYellow(`Jawaban tidak dikenal sesudah ${copy.PERMISSION_MAX_ATTEMPTS} percobaan — dianggap ditolak.`));
          finishAsk('n', raw);
          return;
        }
        askOnce(copy.permissionRetryText({
          allowAuto: !!autoCategory,
          attemptsLeft: copy.PERMISSION_MAX_ATTEMPTS - attempts,
        }));
      });
    };
    const onAbortAsk = () => { if (pending) pending.cancel(); finishAsk('n', '', true); };
    if (signal) {
      if (signal.aborted) { onAbortAsk(); return; }
      signal.addEventListener('abort', onAbortAsk, { once: true });
    }
    askOnce('');
  });
  // ask_user (v0.22.0): readline di-pause selama PromptSession memegang
  // stdin raw (pola /skills) — tombol panah/spasi/Enter tidak bocor jadi
  // baris antrean REPL, echo prompt tidak muncul di tengah kotak tanya.
  gate.askUser = async (spec) => {
    if (!interactiveEnabled()) return null;
    questionPending = true;
    setMenuInput(true);
    if (rl) rl.pause();
    try {
      const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
      return await askUserInteractive(spec, { nested });
    } finally {
      questionPending = false;
      setMenuInput(false);
      if (rl) rl.resume();
      if (process.stdin.resume) process.stdin.resume();
      muteInput(); // giliran lanjut: echo ditahan lagi sampai prompt berikut
    }
  };

  let ctrl = null;
  let slashCtrl = null; // AbortController slash async berjalan (temuan 36)
  const withSlashCtrl = async (fn) => {
    slashCtrl = new AbortController();
    ctx.slashSignal = slashCtrl.signal;
    try { return await fn(); }
    finally { slashCtrl = null; ctx.slashSignal = null; }
  };
  let exiting = false; // keluar sedang menunggu job mati (temuan 11)
  let exitRequested = false; // /exit eksplisit: baris sesudahnya tidak diproses
  let bar = null; // StatusBar (sticky) / LineStatus (Termux) — dibuat setelah animasi startup
  const stopBar = () => { if (bar) { try { bar.stop(); } catch {} } };
  process.on('SIGINT', async () => {
    // Ctrl+C kedua saat pembatalan pertama belum selesai (atau saat
    // keluar sedang menunggu job) memaksa keluar 130 (temuan 32).
    if ((ctrl && ctrl.signal.aborted) || (slashCtrl && slashCtrl.signal.aborted) || exiting) {
      try { if (ctx.jobs) ctx.jobs.killAllSync(); } catch {}
      try { if (ctx.mcp) ctx.mcp.closeAllSync(); } catch {}
      stopBar(); pasteMode(false);
      console.log('\n[dipaksa keluar]');
      process.exit(130);
    }
    // Ctrl+C membatalkan yang sedang jalan DAN membuang antrean baris
    // di belakangnya (temuan 36) — baris yang diketik sebelum Ctrl+C
    // tidak boleh jalan sendiri sesudahnya.
    if (ctrl || slashCtrl) {
      const dropped = pendingLines.length;
      pendingLines.length = 0;
      if (ctrl) ctrl.abort();
      if (slashCtrl) slashCtrl.abort();
      if (!boxOn()) console.log('\n[dibatalkan]' + (dropped ? ` (${dropped} baris antrean dibuang)` : ''));
    }
    else if (!exiting) {
      exiting = true;
      stopBar(); pasteMode(false);
      const r = await stopJobsForExit(ctx.jobs);
      if (r) console.log('\n' + jobsExitNote(r));
      console.log('\nSampai jumpa.');
      process.exit(0);
    }
  });
  // Jaring pengaman: proses berakhir lewat jalur mana pun (error fatal,
  // rl.close, exit) -> scroll region WAJIB direset + baris status dibersihkan
  // secara sinkron, terminal tidak boleh tertinggal dalam keadaan sticky.
  process.once('exit', () => {
    if (ctx.jobs) ctx.jobs.killAllSync(); // jaring terakhir anti-orphan (sinkron)
    if (ttyInput) { try { fs.writeSync(1, '\x1b[?2004l'); } catch {} } // bracketed paste selalu mati saat keluar
    if (bar && bar.active && bar.mode === 'sticky') {
      try { fs.writeSync(1, `\x1b[${bar.rows};1H\x1b[2K\x1b[r`); bar.active = false; } catch {}
    }
  });

  // Animasi startup v0.7.0 (logo KEYA + sapuan gradasi) — no-op total bila
  // non-TTY / NO_COLOR / TERM=dumb / KEYA_NO_ANIM=1.
  await ui.playStartup();
  if (ttyInput) {
    transformer = new InputTransformer({
      onFlush: (s) => { if (s && rlInput) rlInput.write(s); },
    });
    rlInput = new PassThrough();
    try { process.stdin.setRawMode(true); } catch {}
    process.stdin.resume();
    const stdinDecoder = new StringDecoder('utf8'); // UTF-8 terpotong antar chunk (32)
    process.stdin.on('data', (d) => {
      // Slash async saat menu memegang stdin (fetch model): Ctrl+C
      // tidak jadi SIGINT terminal (raw mode) dan transformer mati —
      // teruskan manual supaya slash bisa dibatalkan (temuan 36).
      if (slashCtrl && !questionPending && Buffer.isBuffer(d) && d.includes(3)) process.emit('SIGINT');
      const out = transformer.feed(Buffer.isBuffer(d) ? stdinDecoder.write(d) : String(d));
      if (out) rlInput.write(out);
    });
  }
  rl = readline.createInterface({
    input: rlInput || process.stdin, output: process.stdout, prompt: ui.promptStr(),
    ...(ttyInput ? { terminal: true } : {}),
    history: hist.slice().reverse(), historySize: HISTORY_MAX,
    completer: makeCompleter(ctx),
  });
  if (ttyInput) {
    pasteMode(true); // bracketed paste aktif selama REPL hidup
    // Ctrl+C diterjemahkan readline jadi event SIGINT di interface;
    // teruskan ke handler proses (abort giliran / keluar saat idle).
    rl.on('SIGINT', () => process.emit('SIGINT'));
  }
  // Status info (v0.8.0/v0.8.1): sticky bar nempel bawah layar (scroll
  // region 1..rows-1, baris terakhir khusus bar) HANYA di terminal non-
  // Termux. Di Termux-like (ZeroTermux dll) DECSTBM mengosongkan area chat
  // saat resize keyboard -> diganti status line yang ikut mengalir.
  // Non-TTY / KEYA_NO_BAR=1 -> bar null, footer per-giliran tetap tampil.
  const bmode = ui.barMode();
  if (bmode === 'sticky') {
    bar = new ui.StatusBar(process.stdout);
    bar.start({ provider: cfg.provider, model: cfg.model, mode: gate.mode, messages: 0, total: ctx.sessionStats.total, providerConfigured: cfg.providerConfigured });
    bar.onResize = () => { try { rl.prompt(true); } catch {} };
  } else if (bmode === 'line') {
    bar = new ui.LineStatus(process.stdout);
    bar.start({ provider: cfg.provider, model: cfg.model, mode: gate.mode, messages: 0, total: ctx.sessionStats.total, providerConfigured: cfg.providerConfigured });
  }
  const syncBar = () => {
    if (!bar || !bar.active) return;
    bar.update({
      provider: cfg.provider, model: cfg.model, mode: gate.mode, providerConfigured: cfg.providerConfigured,
      messages: messages.filter(m => m.role !== 'system').length,
      total: ctx.sessionStats.total,
      goal: ctx.goalLabel || null,
    });
  };
  ctx.onTheme = () => { try { rl.setPrompt(ui.promptStr()); } catch {} syncBar(); };
  // readline memancarkan \x1b[0J (erase-below) saat menggambar prompt, yang
  // ikut menghapus baris status bar di bawah area scroll. Karena itu bar
  // SELALU digambar ulang tepat sesudah setiap rl.prompt().
  const showPrompt = () => {
    if (exiting) return; // EOF//exit: readline sudah tutup, prompt tidak digambar lagi
    unmuteInput();
    try { rl.prompt(true); } catch { return; }
    if (bar && bar.active) bar.draw();
  };
  // Batas langkah mentok (v0.15.0): tanya lanjut di dalam kotak keya.
  // y = jatah +limit langkah; n/Ctrl+C = berhenti (baris penutup S4).
  const askContinue = ({ limit, signal }) => new Promise(resolve => {
    const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
    const label = `Batas ${copy.fmtInt(limit)} langkah tercapai. Lanjut ${copy.fmtInt(limit)} langkah lagi? [y] lanjut · [n] berhenti + ringkasan penutup · Esc/Ctrl+C berhenti › `;
    let prompt = label;
    if (boxOn()) {
      prompt = (nested ? ui.C.dim('│') + ' ' : '') + ui.C.boldYellow(label);
    }
    let done = false;
    let pending = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (pending) pending.cancel(); // waiter tidak bocor menelan baris berikut (36)
      if (signal) signal.removeEventListener('abort', onAbort);
      questionPending = false;
      setQuestionInput(false);
      muteInput();
      restorePrompt();
      resolve(v);
    };
    const onAbort = () => finish(false);
    if (signal) {
      if (signal.aborted) return resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
    }
    questionPending = true;
    setQuestionInput(true);
    unmuteInput();
    let attempts = 0;
    const askOnce = (notice) => {
      pending = askLine(notice ? C.boldYellow(notice + ' ') + prompt : prompt);
      pending.then(raw => {
        if (done) return;
        const ans = copy.parsePermissionAnswer(raw, { allowAuto: false });
        if (ans) { finish(ans === 'y'); return; }
        attempts++;
        if (attempts >= copy.PERMISSION_MAX_ATTEMPTS) {
          console.log(C.boldYellow(`Jawaban tidak dikenal sesudah ${copy.PERMISSION_MAX_ATTEMPTS} percobaan — berhenti + ringkasan penutup.`));
          finish(false);
          return;
        }
        askOnce(copy.permissionRetryText({ allowAuto: false, attemptsLeft: copy.PERMISSION_MAX_ATTEMPTS - attempts }));
      });
    };
    askOnce('');
  });
  console.log(ui.banner({ version: VERSION, provider: cfg.provider, model: cfg.model, mode: gate.mode, cwd, providerConfigured: cfg.providerConfigured }));
  const trustNotice = untrustedNotice(cwd);
  if (trustNotice) {
    const pad = ' '.repeat(Math.max(0, Math.floor((ui.boxWidth(process.stdout) - ui.visLen(trustNotice)) / 2)));
    console.log(pad + C.dim(trustNotice));
  }
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) console.log(C.dim(urlWarn));
  // v0.24.5: baris status awal "sesi 0 · total 0 tok" tidak lagi
  // dicetak sesudah header — info sesi/total ada di kotak selesai.
  showPrompt();

  // Audit T3: busy-guard REPL linear. Dulu handler 'line' async tanpa
  // penjaga — baris yang diketik di tengah giliran menjalankan runTurn
  // KEDUA secara konkuren di array messages yang sama (riwayat kacau,
  // Ctrl+C bisa meng-abort controller yang salah). Sekarang baris masuk
  // antrean dan diproses BERURUTAN sesudah giliran aktif selesai (pola
  // pump() TUI). Ctrl+C hanya meng-abort giliran yang sedang jalan.
  let stdinClosed = false; // EOF pipa: keluar sesudah antrean habis, bukan di tengah slash async (/mcp, /doctor)
  async function pumpLines() {
    if (pumping) return;
    pumping = true;
    try {
      while (pendingLines.length) { const it = pendingLines.shift(); await handleLine(it.line, it.muted); }
    } finally {
      pumping = false;
      if (stdinClosed && !pendingLines.length) exitRepl();
    }
  }
  rl.on('line', line => {
    // Jawaban pertanyaan satu baris dimiliki waiter, bukan antrean.
    if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(line); return; }
    if (questionPending) return;
    // muted: baris diketik saat echo ditahan (tengah giliran) — tidak ada
    // echo prompt yang perlu dihapus saat baris ini diproses nanti.
    pendingLines.push({ line, muted: inputMuted });
    pumpLines();
  });
  // Render ulang riwayat sesi /resume dalam kotak (v0.12.0): maks 12 pesan
  // terakhir non-system; pesan tool dilewati (tool call-nya tampil di kotak
  // keya pemiliknya); isi user panjang dipotong supaya tidak membanjiri.
  function renderHistoryBoxes(msgs) {
    const rest = msgs.filter(m => m.role !== 'system' && m.role !== 'tool');
    const shown = rest.slice(-12);
    if (rest.length > shown.length) console.log(C.dim(`… ${copy.fmtInt(rest.length - shown.length)} pesan lebih lama tidak ditampilkan`));
    for (const m of shown) {
      if (m.role === 'user') {
        let t = String(m.content || '');
        if (t.length > 600) t = t.slice(0, 600) + '…';
        printBox('You', t);
      } else if (m.role === 'assistant') {
        const parts = [];
        if (m.content) {
          // Riwayat ikut ter-render markdown penuh (v0.16.0) selebar kotak.
          let rendered;
          if (cfg.markdown !== false) {
            rendered = renderMarkdown(String(m.content), { width: ui.boxWidth(process.stdout) - 4, syntax: cfg.syntaxHighlight !== false }).join('\n');
          } else {
            const md = new ui.Markdown({ gutter: false, syntax: cfg.syntaxHighlight !== false, width: ui.boxWidth(process.stdout) - 4 });
            rendered = (md.push(String(m.content) + '\n') + md.flush()).replace(/\n$/, '');
          }
          if (rendered) parts.push(rendered);
        }
        for (const c of m.tool_calls || []) {
          const fn = c.function || {};
          let a = String(fn.arguments || '').replace(/\s+/g, ' ');
          if (a.length > 60) a = a.slice(0, 59) + '…';
          parts.push(`${C.yellow('⚙')} ${C.bold(copy.toolHumanName(fn.name || '?'))}${a && a !== '{}' ? ' ' + C.dim(a) : ''}`);
        }
        if (parts.length) printBox('keya', parts.join('\n'));
      }
    }
  }
  async function handleLine(line, wasMuted = false) {
    // Placeholder ⏎/token tempelan -> teks asli multi-baris (v0.24.0).
    const restored = transformer ? transformer.restore(line) : line;
    appendHistory(hist, restored); // riwayat persisten: satu entri utuh
    const input = restored.trim();
    const multiline = input.includes('\n');
    if (!input) return showPrompt();
    if (ctx.picker && !multiline && !input.startsWith('/')) {
      // Audit R8: cabang picker dibungkus try/catch sama seperti cabang
      // slash — throw tak terduga tidak boleh jadi unhandled rejection.
      const label = { model: 'model', provider: 'provider', theme: 'theme', session: 'resume', 'confirm-resume': 'resume', skill: 'skills' }[ctx.picker.type] || 'picker';
      try {
        muteInput(); // fetch picker bisa lama: echo ditahan (item 4)
        const out = await withSlashCtrl(() => resolvePicker(ctx, input));
        if (out) { if (boxOn()) printBox(label, out); else console.log(out); }
        if (ctx.resumedMessages) {
          const msgs = ctx.resumedMessages;
          ctx.resumedMessages = null;
          if (boxOn()) renderHistoryBoxes(msgs);
        }
      } catch (e) { console.error(C.red('✗ ' + e.message)); }
      syncBar(); // pilihan picker (model/provider) langsung tercermin di status
      return showPrompt();
    }
    // Slash hanya satu baris: tempelan multi-baris yang diawali '/'
    // adalah pesan biasa, bukan perintah (v0.24.0).
    if (multiline) ctx.picker = null;
    if (!multiline && input.startsWith('/')) {
      ctx.picker = null; // slash apa pun melepas picker basi (temuan 8)
      // /model, /models, /provider di TTY = menu panah/filter (v0.24.7).
      // Dulu /models hanya mencetak daftar polos tanpa prompt, jadi angka
      // pilihan user bocor jadi pesan chat. Sekarang PromptSession
      // memegang stdin raw (readline pause + bracketed paste mati, pola
      // /skills/ask_user): semua tombol milik menu sampai Enter/Esc.
      if ((input === '/model' || input === '/models' || input === '/provider') && interactiveEnabled()) {
        const isProvider = input === '/provider';
        setMenuInput(true);
        rl.pause();
        const session = new PromptSession({ frame: promptFrame(isProvider ? 'provider' : 'models') });
        const pick = async (opts) => {
          try {
            const value = isProvider
              ? await session.selectList(opts)
              : await session.filterSelect(opts);
            return { value, summarized: true };
          } catch (e) {
            if (e instanceof CancelError) return { cancelled: true, summarized: true };
            throw e;
          }
        };
        try {
          const result = await withSlashCtrl(() => isProvider
            ? chooseProviderInteractive(ctx, pick)
            : chooseModelInteractive(ctx, pick, { onRefresh: (name) => console.log(C.dim(`Mengambil daftar model dari ${name}…`)) }));
          if (result.output && !result.summarized) {
            if (boxOn()) printBox(isProvider ? 'provider' : 'models', result.output);
            else console.log(result.output);
          } else if (result.notice) {
            // Ringkasan menu sudah tampil; baris ini memastikan status
            // simpan permanen (atau gagalnya) tetap terlihat jelas.
            console.log(result.notice.startsWith('⚠') ? C.yellow(result.notice) : C.dim(result.notice));
          }
        } catch (e) { console.error(C.red('✗ ' + e.message)); }
        finally {
          session.close();
          setMenuInput(false);
          rl.resume();
          if (process.stdin.resume) process.stdin.resume();
        }
        syncBar();
        return showPrompt();
      }
      // /skills di TTY = menu panah (v0.18.0): readline di-pause selama
      // PromptSession memegang stdin raw, lalu dilanjutkan lagi.
      if ((input === '/skills' || input === '/skill') && interactiveEnabled()) {
        const result = skillsLib.discoverSkills({ cwd });
        if (!result.skills.length) {
          if (boxOn()) printBox('skills', skillsLib.formatSkillList(result));
          else console.log(skillsLib.formatSkillList(result));
          return showPrompt();
        }
        for (const line of skillsLib.formatUntrustedSkills(result)) console.log(C.dim(line));
        setMenuInput(true);
        rl.pause();
        const session = new PromptSession({ frame: promptFrame('skills') });
        try {
          const name = await session.selectList({
            title: 'Pilih skill untuk dimuat',
            items: result.skills.map(s => ({
              label: s.name,
              value: s.name,
              hint: `[${s.source}] ${s.description ? s.description.slice(0, 60) : ''}`,
            })),
          });
          const out = loadManualSkill(ctx, name);
          if (boxOn()) printBox('skills', out); else console.log(out);
        } catch (e) {
          if (e instanceof CancelError) console.log(C.dim('[skills dibatalkan]'));
          else console.error(C.red('✗ ' + e.message));
        } finally {
          session.close();
          setMenuInput(false);
          rl.resume();
          if (process.stdin.resume) process.stdin.resume();
        }
        syncBar();
        return showPrompt();
      }
      let slashRun = null;
      let slashGoal = null;
      let slashReview = null;
      try {
        muteInput(); // slash async (/compact, /model fetch): echo ditahan
        const r = await withSlashCtrl(() => processSlash(input, ctx));
        if (r.exit) { exitRequested = true; return rl.close(); }
        if (r.runPrompt != null) slashRun = r; // custom command: jalan sebagai giliran
        else if (r.runGoal) slashGoal = r.runGoal;
        else if (r.runReview) slashReview = r.runReview;
        else if (r.output) {
          // Output slash/picker dikotakkan berlabel nama perintahnya;
          // interaksi picker (ketik nomor) tidak berubah.
          if (boxOn()) printBox(input.slice(1).split(/\s+/)[0] || 'keya', r.output);
          else console.log(r.output);
        }
      } catch (e) {
        if (e && e.name === 'AbortError') console.log(C.dim('[dibatalkan]'));
        else console.error(C.red('✗ ' + e.message));
      }
      if (slashRun) return runUserTurn(input, slashRun.runPrompt, slashRun.commandMeta, wasMuted, line);
      if (slashGoal || slashReview) {
        // Satu AbortController untuk seluruh loop/review: Ctrl+C
        // berhenti bersih, bukan keluar proses.
        ctrl = new AbortController();
        const io = {
          log: (t) => { if (boxOn()) printBox(slashGoal ? 'goal' : 'review', t); else console.log(t); },
          getSignal: () => ctrl.signal,
          setGoalLabel: () => syncBar(),
          runGoalTurn: async (prompt) => {
            if (messages[0] && messages[0].role === 'system') {
              messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
            }
            messages.push({ role: 'user', content: prompt });
            const renderer = new LinearRenderer(process.stdout, bar, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, diffStore: ctx });
            renderer.sessionStats = ctx.sessionStats;
            renderer.getMessageCount = () => messages.filter(m => m.role !== 'system').length;
            activeRenderer = renderer;
            turnActive = true;
            muteInput();
            try {
              await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, askContinue, readCache: ctx.readCache, skillCache: ctx.skillCache, jobs: ctx.jobs, ruleInjected: ctx.ruleInjected, sessionId: ctx.sessionId, hookState: ctx.hookState, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx) });
            } finally { try { saveCtxSession(ctx, messages); } catch {} activeRenderer = null; turnActive = false; }
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].role === 'assistant' && messages[i].content) return messages[i].content;
            }
            return '';
          },
        };
        try {
          if (slashGoal) await executeGoal(ctx, slashGoal, io);
          else await executeReview(ctx, slashReview, io);
        } finally { ctrl = null; }
        syncBar();
        return showPrompt();
      }
      syncBar();
      return showPrompt();
    }
    return runUserTurn(input, input, null, wasMuted, line);
  }
  // Satu giliran user: pesan biasa atau custom command (display = yang
  // diketik user, promptText = template ter-expand, meta = model/mode/
  // agent frontmatter yang berlaku giliran ini saja lalu dipulihkan).
  async function runUserTurn(display, promptText, meta, wasMuted, line) {
    const { text, notes, images } = expandAtFiles(promptText, cwd);
    for (const n of notes) console.log(C.dim('⚠ @file: ' + n));
    if (boxOn()) {
      // Ganti echo prompt "You ❯ <input>" dengan kotak "You": hapus baris
      // prompt yang baru ter-echo (perkiraan baris dari lebar terminal),
      // lalu cetak kotak berisi teks asli user.
      const cols = process.stdout.columns || 80;
      // Baris antrean dari tengah giliran (echo dimute): yang tampil hanya
      // prompt kosong 1 baris — hapus itu saja, jangan baris di atasnya.
      // Yang ter-echo adalah baris mentah readline (placeholder ⏎/token
      // tempelan), bukan teks multi-baris hasil restore — hitung dari itu.
      const rows = wasMuted ? 1 : Math.max(1, Math.ceil((ui.LABEL_W + [...line].length + 1) / cols));
      process.stdout.write(`\x1b[${rows}A\r\x1b[J`);
      printBox('You', display + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''));
      if (bar && bar.active) bar.draw();
    }
    const metaNote = commandMetaNote(meta);
    if (metaNote) console.log(C.dim(metaNote));
    // Indeks skill + rules disegarkan tiap giliran: yang baru dipasang /
    // dipercaya langsung dikenal model tanpa restart.
    if (messages[0] && messages[0].role === 'system') {
      messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
    }
    messages.push({ role: 'user', content: userContent(text, images) });
    const prevModel = cfg.model;
    const prevMode = gate.mode;
    if (meta && meta.model && !meta.agent) cfg.model = meta.model;
    if (meta && meta.mode) gate.mode = meta.mode;
    ctrl = new AbortController();
    // Renderer eksplisit supaya status bar (bila aktif) ikut mengemudi footer/fase.
    const renderer = new LinearRenderer(process.stdout, bar, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, diffStore: ctx });
    renderer.sessionStats = ctx.sessionStats;
    renderer.getMessageCount = () => messages.filter(m => m.role !== 'system').length;
    activeRenderer = renderer;
    turnActive = true;
    muteInput(); // echo ketikan di tengah giliran ditahan (item 4)
    try {
      if (meta && meta.agent) {
        await runDelegatedTurn(cfg, messages, { cwd, gate, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, jobs: ctx.jobs, sessionId: ctx.sessionId, hookState: ctx.hookState, agentName: meta.agent, task: text, model: meta.model, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx) });
      } else {
        await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, askContinue, readCache: ctx.readCache, skillCache: ctx.skillCache, jobs: ctx.jobs, ruleInjected: ctx.ruleInjected, sessionId: ctx.sessionId, hookState: ctx.hookState, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx) });
      }
      if (notifyOn()) notify('Keya', 'Selesai menjawab');
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error(C.red('✗ ' + e.message));
        if (notifyOn()) notify('Keya', 'Gagal: ' + e.message);
      }
    } finally {
      try { saveCtxSession(ctx, messages); } catch {} // abort/error pun tersimpan (37)
      ctrl = null; activeRenderer = null; turnActive = false;
      cfg.model = prevModel; gate.mode = prevMode; // meta command hanya giliran itu
    }
    syncBar();
    console.log('');
    showPrompt();
    flushJobNotices();
  }
  async function exitRepl() {
    if (exiting) return; // jalur SIGINT yang mengurus exit
    exiting = true;
    // EOF pipa: baris yang sudah terantre tetap diproses sampai habis
    // dulu (mis. /job stop yang sekarang menunggu proses mati tidak
    // boleh memotong /jobs+/exit sesudahnya). /exit eksplisit tidak
    // menguras antrean. Pertanyaan izin yang menggantung karena EOF
    // tidak akan terjawab — berhenti menunggu, langsung keluar.
    while (!exitRequested && (pumping || pendingLines.length)) {
      if (questionPending) break;
      await new Promise(r => setTimeout(r, 25));
    }
    flushHistory(hist); stopBar(); pasteMode(false);
    const r = await stopJobsForExit(ctx.jobs);
    if (r) console.log(jobsExitNote(r));
    if (ctx.mcp) ctx.mcp.closeAllSync(); // server MCP tidak ditinggal jadi zombie
    process.exit(0);
  }
  rl.on('close', () => {
    stdinClosed = true;
    if (!pumping && !pendingLines.length) exitRepl();
  });
}

async function replTui(cfg, flags, cwd) {
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: true, auto: false, ask: null };
  let messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }];
  let ctrl = null;
  let exited = false;
  const ctx = {
    cfg, gate, cwd, picker: null, modelCache: null, sessionStats: { total: 0 },
    sessionFile: null, lastDiff: null, lastDiffs: [], dashboard: true, sessionStart: Date.now(), log: null,
    readCache: new Map(),
    skillCache: new Map(),
    ruleInjected: new Set(),
    sessionId: randomUUID(),
    hookState: {},
    systemParts: null,
    snapshots: [], branchMeta: null, checkpointMarks: [],
    goal: null, goalLabel: null,
    isTTY: true, // dashboard hanya jalan di TTY
    getMessages: () => messages, setMessages: m => { messages = m; },
    onTheme: null, // dashboard: aksen header mengikuti palet C dinamis otomatis
  };
  // Slash async dashboard (temuan 36): Ctrl+C membatalkan slash yang
  // berjalan (bukan keluar proses), antrean baris dibuang di onCtrlC.
  const withSlashCtrl = async (fn) => {
    ctrl = new AbortController();
    ctx.slashSignal = ctrl.signal;
    try { return await fn(); }
    finally { ctrl = null; ctx.slashSignal = null; }
  };
  const tui = new Tui({
    version: VERSION,
    cfg,
    cwd,
    diffStore: ctx,
    getMode: () => gate.mode,
    onCtrlC: async () => {
      if ((ctrl && ctrl.signal.aborted) || exited) {
        try { if (ctx.jobs) ctx.jobs.killAllSync(); } catch {}
        try { if (ctx.mcp) ctx.mcp.closeAllSync(); } catch {}
        tui.stop(); process.exit(130);
      }
      if (ctrl) {
        const dropped = tui.lineQueue.length;
        tui.lineQueue.length = 0; // antrean dibuang, tidak jalan sesudah batal (36)
        ctrl.abort();
        tui.addChat('system', '[dibatalkan]' + (dropped ? ` (${copy.fmtInt(dropped)} baris antrean dibuang)` : ''));
      }
      else if (!exited) {
        exited = true;
        await stopJobsForExit(ctx.jobs);
        tui.stop(); process.exit(0);
      }
    },
    onExit: () => { exited = true; },
    onLine: async (input) => {
      const multiline = String(input).includes('\n');
      if (ctx.picker && !multiline && !input.startsWith('/')) {
        const out = await withSlashCtrl(() => resolvePicker(ctx, input));
        if (out) tui.addChat('system', out);
        return;
      }
      if (multiline) ctx.picker = null;
      if (!multiline && input.startsWith('/')) ctx.picker = null; // slash melepas picker basi (temuan 8)
      let promptText = input;
      let meta = null;
      if (!multiline && input.startsWith('/')) {
        // Dashboard: picker model/provider di panel EKSEKUSI (v0.24.7),
        // tombol dimiliki picker — tidak bocor jadi pesan chat.
        if (input === '/model' || input === '/models' || input === '/provider') {
          const isProvider = input === '/provider';
          try {
            const pick = (opts) => tui.waitFilterPicker(opts);
            const result = await withSlashCtrl(() => isProvider
              ? chooseProviderInteractive(ctx, pick)
              : chooseModelInteractive(ctx, pick, { onRefresh: (name) => tui.addChat('system', `Mengambil daftar model dari ${name}…`) }));
            if (result.output) tui.addChat('system', result.output);
          } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); }
          return;
        }
        try {
          const r = await withSlashCtrl(() => processSlash(input, ctx));
          if (r.exit) return 'exit';
          if (r.runGoal || r.runReview) {
            ctrl = new AbortController();
            const io = {
              log: (t) => tui.addChat('system', t),
              getSignal: () => ctrl.signal,
              setGoalLabel: (label) => { if (label) tui.setStatus('goal ' + label); },
              runGoalTurn: async (prompt) => {
                if (messages[0] && messages[0].role === 'system') {
                  messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
                }
                messages.push({ role: 'user', content: prompt });
                tui.addChat('user', prompt);
                try {
                  await runTurn(cfg, messages, {
                    cwd, gate, signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
                    readCache: ctx.readCache, skillCache: ctx.skillCache, ruleInjected: ctx.ruleInjected,
                    sessionId: ctx.sessionId, hookState: ctx.hookState, jobs: ctx.jobs,
                    onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx),
                  });
                } finally { try { saveCtxSession(ctx, messages); } catch {} tui.setStatus('idle'); }
                for (let i = messages.length - 1; i >= 0; i--) {
                  if (messages[i].role === 'assistant' && messages[i].content) return messages[i].content;
                }
                return '';
              },
            };
            try {
              if (r.runGoal) await executeGoal(ctx, r.runGoal, io);
              else await executeReview(ctx, r.runReview, io);
            } finally { ctrl = null; tui.setStatus('idle'); }
            return;
          }
          if (r.runPrompt != null) { promptText = r.runPrompt; meta = r.commandMeta; }
          else {
            if (r.output) tui.addChat('system', r.output);
            return;
          }
        } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); return; }
      }
      const { text, notes, images } = expandAtFiles(promptText, cwd);
      for (const n of notes) tui.addChat('system', '⚠ @file: ' + n);
      tui.addChat('user', input + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''));
      const metaNote = commandMetaNote(meta);
      if (metaNote) tui.addChat('system', metaNote);
      if (messages[0] && messages[0].role === 'system') {
        messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
      }
      messages.push({ role: 'user', content: userContent(text, images) });
      const prevModel = cfg.model;
      const prevMode = gate.mode;
      if (meta && meta.model && !meta.agent) cfg.model = meta.model;
      if (meta && meta.mode) gate.mode = meta.mode;
      ctrl = new AbortController();
      try {
        if (meta && meta.agent) {
          await runDelegatedTurn(cfg, messages, {
            cwd, gate, signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
            jobs: ctx.jobs, sessionId: ctx.sessionId, hookState: ctx.hookState,
            agentName: meta.agent, task: text, model: meta.model,
            onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx),
          });
        } else await runTurn(cfg, messages, {
          cwd, gate, signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
          readCache: ctx.readCache,
          skillCache: ctx.skillCache,
          ruleInjected: ctx.ruleInjected,
          sessionId: ctx.sessionId,
          hookState: ctx.hookState,
          jobs: ctx.jobs,
          onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx),
          askContinue: async ({ limit }) => {
            tui.addChat('system', `Batas ${copy.fmtInt(limit)} langkah tercapai. Lanjut ${copy.fmtInt(limit)} langkah lagi? [y] lanjut · [n] berhenti + ringkasan penutup · Esc/Ctrl+C berhenti`);
            const ans = await tui.waitPermission(
              `Batas ${copy.fmtInt(limit)} langkah tercapai — lanjut ${copy.fmtInt(limit)} lagi?`,
              ctrl ? ctrl.signal : null, { autoCategory: null });
            return ans === 'y';
          },
        });
        if (notifyOn()) notify('Keya', 'Selesai menjawab');
      } catch (e) {
        if (e.name !== 'AbortError') {
          tui.addChat('system', '✗ ' + e.message);
          if (notifyOn()) notify('Keya', 'Gagal: ' + e.message);
        }
        tui.setStatus('idle');
      } finally { try { saveCtxSession(ctx, messages); } catch {} ctrl = null; cfg.model = prevModel; gate.mode = prevMode; }
    },
  });
  ctx.log = (m) => tui.addChat('system', m);
  ctx.jobs = new JobManager({
    onDone: (j) => {
      tui.addChat('system', `[bg #${j.id} ${j.status}] ${j.command} — output: /job ${j.id}`);
      if (notifyOn()) notify('Keya', `Tugas background #${j.id} ${j.status}`);
    },
  });
  gate.ask = async (summary, signal, opts = {}) => tui.waitPermission(summary, signal, opts);
  // ask_user di dashboard: pertanyaan + pilihan tampil di panel EKSEKUSI,
  // tombol panah/spasi/Enter/Esc sama seperti mode simpel.
  gate.askUser = (spec, { signal } = {}) => tui.waitChoice(spec, signal);
  if (cfg.providerConfigured === false) tui.addChat('system', copy.NO_PROVIDER_TEXT + ' ' + copy.PROVIDER_MODEL_GLOSS);
  tui.addChat('system', '/help untuk slash commands · tempel multi-baris / Alt+Enter baris baru · PgUp/PgDn scroll chat · Ctrl+C batal/keluar');
  const trustNotice = untrustedNotice(cwd);
  if (trustNotice) tui.addChat('system', trustNotice);
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) tui.addChat('system', urlWarn);
  try {
    tui.start();
    // Tahan proses sampai /exit atau Ctrl+C (keduanya memanggil process.exit / onExit).
    await new Promise(resolve => {
      const iv = setInterval(() => { if (exited || tui.stopped) { clearInterval(iv); resolve(); } }, 100);
    });
  } finally {
    await stopJobsForExit(ctx.jobs);
    tui.stop();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  // --help/-h/--version/-v hanya sebagai argumen PERTAMA (temuan 45):
  // di posisi lain itu argumen perintah/prompt (keya run "--help" =
  // prompt, bukan bantuan).
  if (argv[0] === '--help' || argv[0] === '-h') return console.log(HELP);
  if (argv[0] === '--version' || argv[0] === '-v') return console.log(VERSION);
  if (argv[0] === 'provider') return cmdProvider(argv.slice(1));
  if (argv[0] === 'skill') return cmdSkill(argv.slice(1));
  const { flags, rest } = parseFlags(argv);
  const cfg = loadConfig();
  ui.setTheme(cfg.theme);
  if (flags.model) cfg.model = flags.model;
  const cwd = process.cwd();

  if (rest[0] === 'config') return console.log(JSON.stringify(publicConfig(cfg), null, 2));
  if (rest[0] === 'doctor') {
    const r = await runDoctor({ cfg, cwd, fetchModelsImpl: fetchModels });
    console.log(r.text);
    if (r.bad) process.exitCode = 1;
    return;
  }
  if (rest[0] === 'models') {
    if (cfg.providerConfigured === false) { console.error('✗ ' + copy.NO_PROVIDER_TEXT); process.exitCode = 1; return; }
    try {
      const models = await listModels(cfg);
      console.log(C.dim(`${copy.fmtInt(models.length)} model · provider ${cfg.provider || '-'}:`));
      if (models.length) console.log(models.join('\n'));
    }
    catch (e) { console.error('✗ ' + e.message); process.exitCode = 1; }
    return;
  }
  if (rest[0] === 'run') {
    const prompt = rest.slice(1).join(' ');
    if (!prompt) { console.error('✗ Pakai: keya run "<prompt>"'); process.exitCode = 1; return; }
    return cmdRun(prompt, cfg, flags, cwd);
  }
  if (rest.length) { console.error('✗ Perintah tidak dikenal. Lihat keya --help'); process.exitCode = 1; return; }
  // v0.4.0 "Simpel": default = REPL linear simpel. Dashboard opt-in saja.
  if (flags.dashboard && process.stdout.isTTY && process.stdin.isTTY) return replTui(cfg, flags, cwd);
  return repl(cfg, flags, cwd);
}

main().catch(e => { console.error('✗ ' + e.message); process.exit(1); });
