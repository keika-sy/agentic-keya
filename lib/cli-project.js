'use strict';
// Konteks project CLI (dipisah dari bin/keya.js, v0.32.0): system
// prompt segar, manager MCP sesi, item trust project, catatan
// command, auto per kategori, validasi delegasi agent.
const { systemPrompt } = require('./agent');
const skillsLib = require('./skills');
const commandsLib = require('./commands');
const rulesLib = require('./rules');
const trustLib = require('./trust');
const agentsLib = require('./agents');
const hooksLib = require('./hooks');
const mcpLib = require('./mcp');
const todoLib = require('./todo');
const memoryLite = require('./memory-lite');
const copy = require('./copy');
const { BUILTIN_SLASH, VERSION } = require('./cli-help');
const { sanitizeTerminalText } = require('./frontmatter');
const { redactUrl } = require('./redact');

// System prompt segar: indeks skill + rules selalu-aktif terpercaya
// (v0.26.0). Bagian-bagiannya dicatat ke ctx.systemParts supaya /context
// bisa memisahkan kategori system/rules/indeks skill dengan jujur.
function buildSystemPrompt(cwd, cfg, ctx) {
  const skills = skillsLib.discoverSkills({ cwd });
  const rulesText = rulesLib.alwaysRulesText(rulesLib.discoverRules({ cwd }));
  const agentsText = agentsLib.agentIndexPrompt(agentsLib.discoverAgents({ cwd }));
  const report = {};
  // Todo persisten TIDAK disuntikkan ke sesi baru (v0.57.0): hanya
  // bila pengguna membuka /todo atau melanjutkan sesi lama
  // (/resume) di sesi ini (ctx.todoRevealed). Dibaca segar tiap
  // prompt dibangun supaya perubahan /todo ikut terlihat.
  let todoText = '';
  if (ctx && ctx.todoRevealed) {
    try { todoText = todoLib.todoPromptText(todoLib.loadTodos({ cwd, home: ctx.home }).items); } catch {}
  }
  // Session summary opt-in (v0.39.0): hanya bila user menyalakan
  // /summary on; cap 8000 char, sudah di-scrub saat ditulis.
  let summaryText = '';
  try {
    const ml = memoryLite.normalizeMemoryLite(cfg && cfg.memoryLite);
    const sum = memoryLite.loadSessionSummary({ cwd, enabled: ml.summary });
    if (sum) summaryText = '\n\nRingkasan sesi sebelumnya di project ini (opt-in /summary):\n' + sum;
  } catch {}
  const prompt = systemPrompt(cwd, skills, { webSearch: cfg && cfg.webSearch, rulesText, agentsText, report });
  // Blok yang benar-benar masuk prompt (sesudah anggaran injeksi,
  // v0.49.0) dicatat untuk /context + daftar yang terpotong jujur.
  if (ctx) ctx.systemParts = {
    rules: report.blocks ? report.blocks.rules : rulesText,
    skills: report.blocks ? report.blocks.skills : skillsLib.skillIndexPrompt(skills),
    // Kategori terpisah untuk /context (temuan 38): indeks agent +
    // instruksi project tidak lagi menempel di "system prompt inti".
    agents: report.blocks ? report.blocks.agents : agentsText,
    instructions: report.blocks ? report.blocks.instructions : '',
    extra: '',
    truncated: report.truncated || [],
  };
  // Todo + ringkasan sesi ikut anggaran: gabungan maks 8 KB.
  let extra = todoText + summaryText;
  if (extra.length > 8 * 1024) {
    extra = extra.slice(0, 8 * 1024) + `\n[todo/ringkasan sesi dipotong di ${copy.fmtKB(8)} — anggaran injeksi system prompt]`;
    if (ctx && ctx.systemParts) ctx.systemParts.truncated.push('todo/ringkasan sesi');
  }
  if (ctx && ctx.systemParts) ctx.systemParts.extra = extra;
  return prompt + extra;
}

// Manager MCP per sesi (v0.29.0): dibuat malas, server di-start malas
// pula (giliran pertama / /mcp). Proses anak dibersihkan saat keya
// keluar lewat jalur mana pun (exit hook sinkron: SIGTERM ke anak).
// State todo persisten per sesi (v0.34.0): dimuat dari
// ~/.keya/todos/<hash-project>.json, tool todo + /todo menulis
// balik atomik. Subagent tidak menerima state ini (daftar sesaat).
function getTodos(ctx) {
  if (!ctx.todosState) {
    ctx.todosState = todoLib.createTodosState({ cwd: ctx.cwd, home: ctx.home, revealed: !!(ctx && ctx.todoRevealed) });
  }
  if (ctx && ctx.todoRevealed) ctx.todosState.revealed = true;
  return ctx.todosState;
}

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
// Ringkasan APA yang akan dipercaya (temuan 42): sebelum user
// menyetujui /trust, perintah hook dan command/URL MCP harus
// terlihat — bukan cuma nama+path. Nilai env/header TIDAK
// ditampilkan (kuncinya saja); URL diredaksi kredensialnya.
function trustItemDetail(kind, item, hooks) {
  const one = (v) => sanitizeTerminalText(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim();
  if (kind === 'hooks') {
    const list = (hooks || []).filter(h => h.source === 'project');
    if (!list.length) return null;
    const shown = list.slice(0, 5).map(h =>
      `${one(h.event)}${h.matcher ? ' [' + one(h.matcher) + ']' : ''}: ${one(h.command).slice(0, 120)}`);
    if (list.length > shown.length) shown.push(`… dan ${list.length - shown.length} hook lain di file yang sama`);
    return 'akan menjalankan: ' + shown.join(' · ');
  }
  if (kind === 'mcp') {
    const parts = [];
    if (item.url) parts.push('akan menghubungi: ' + one(redactUrl(item.url)).slice(0, 160));
    else if (item.command) {
      parts.push('akan menjalankan: ' + one([item.command, ...(item.args || [])].join(' ')).slice(0, 160));
    }
    const envKeys = Object.keys(item.env || {});
    if (envKeys.length) parts.push('env: ' + envKeys.map(one).join(', ') + ' (nilai tidak ditampilkan)');
    const headerKeys = Object.keys(item.headers || {});
    if (headerKeys.length) parts.push('header: ' + headerKeys.map(one).join(', ') + ' (nilai tidak ditampilkan)');
    if (item.oauth) parts.push('OAuth: login lewat /mcp login sesudah dipercaya');
    return parts.length ? parts.join(' · ') : null;
  }
  return null;
}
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
    ...(() => {
      const discovered = hooksLib.discoverHooks({ cwd });
      return discovered.files
        .filter(f => f.source === 'project' && f.count > 0)
        .map(item => ({ kind: 'hooks', item: { ...item, detail: trustItemDetail('hooks', item, discovered.hooks) } }));
    })(),
    ...mcpLib.discoverMcp({ cwd }).servers
      .filter(m => m.source === 'project')
      .map(item => ({ kind: 'mcp', item: { ...item, detail: trustItemDetail('mcp', item) } })),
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

module.exports = { buildSystemPrompt, getMcp, getTodos, projectTrustItems, trustItemDetail, untrustedProjectItems, untrustedNotice, commandMetaNote, autoCategory, enableAutoCategory, autoBash, enableAutoBash, resolveCommandAgent };
