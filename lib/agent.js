'use strict';
// Orkestrasi giliran agent (v0.32.0): system prompt, loop
// chat->tool->chat (runTurn), delegasi, trust eksekusi, compact.
// Bagian lain tinggal di modul sendiri dengan antarmuka jelas:
//   lib/agent-transport.js  streaming SSE/provider + daftar model
//   lib/agent-permission.js gate izin per kategori
//   lib/agent-render.js     renderer giliran + tree eksekusi
//   lib/agent-subagent.js   spawn subagent (runTurn disuntikkan)
// Ekspor publik file ini tidak berubah (re-export di bawah).
const { randomUUID } = require('./compat');
const path = require('path');
const { WEB_TOOLS, toolDefsFor, execTool, runBash, readGuardedFile, planMultiEdit } = require('./tools');
const { pushUndo } = require('./undo');
const skillsLib = require('./skills');
const rulesLib = require('./rules');
const costLib = require('./cost');
const checkpointLib = require('./checkpoint');
const hooksLib = require('./hooks');
const trustLib = require('./trust');
const mcpLib = require('./mcp');
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');
const { streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, ThinkStripper, stripThinkBlocks, parseModelsResponse, fetchModels, listModels } = require('./agent-transport');
const { toolCategory, autoFor, checkPermission } = require('./agent-permission');
const { LinearRenderer, briefArgs, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffDataList, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, clipStyledMiddle, splitLines, formatTree, summarizeTreeItems, writingFrame, writeLineTotal, writingShown } = require('./agent-render');
const resilience = require('./resilience');
const comboLib = require('./combo');
const subagentLib = require('./agent-subagent');
const swarmLib = require('./swarm'); const { pruneForRequest } = require('./request-history');
const { createSpawnBatch } = require('./agent-swarm');
const { autoCompactMessages, autoCompactSplit, contextUsagePercent, splitForCompact, buildCompacted, historyStats, summarizeHistory, AUTO_COMPACT_PERCENT, AUTO_COMPACT_MAX_ATTEMPTS } = require('./agent-compact');
const { NullRenderer } = subagentLib;
// Warna catatan hanya ke TTY berwarna (temuan 35): pipa/NO_COLOR/TERM=dumb polos.
const DIM = '', BOLD = '', RESET = '', CYAN = '';
function dimNote(out, text) {
  const colored = !!(out && out.isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
  return colored ? '\x1b[2m' + text + '\x1b[0m' : text;
}
// skillsResult (opsional): hasil discoverSkills — indeks ringkas nama +
// deskripsi masuk system prompt (progressive disclosure v0.18.0), isi
// penuh skill dimuat on-demand lewat tool load_skill.
// Anggaran TOTAL injeksi system prompt (v0.49.0, audit tahap 2
// temuan 5): blok suntikan (indeks skill/agent, rules, instruksi
// project) masing-masing sudah dicap per sumber, tapi gabungannya
// dulu tak terbatas dan diulang tiap langkah. Sekarang total blok
// suntikan maks 24 KB (~6k token); kelebihan dipotong dari prioritas
// terendah (indeks skill -> indeks agent -> instruksi -> rules)
// dengan penanda jujur di prompt + opts.report.truncated untuk
// /context. Instruksi inti bawaan tidak pernah dipotong.
const MAX_INJECTION_CHARS = 24 * 1024;
function capInjectionBlocks(blocks, report) {
  const order = ['skills', 'agents', 'instructions', 'rules']; // dipotong duluan -> terakhir
  const labels = { skills: 'indeks skill', agents: 'indeks agent', instructions: 'instruksi project', rules: 'rules' };
  let total = Object.values(blocks).reduce((n, t) => n + (t ? t.length : 0), 0);
  for (const key of order) {
    if (total <= MAX_INJECTION_CHARS) break;
    const text = blocks[key] || '';
    if (!text) continue;
    const excess = total - MAX_INJECTION_CHARS;
    const keep = Math.max(0, text.length - excess);
    const marker = `\n[${labels[key]} dipotong: anggaran total injeksi system prompt ${copy.fmtKB(MAX_INJECTION_CHARS / 1024)} — ${copy.fmtInt(text.length - keep)} karakter tidak dimuat]`;
    blocks[key] = keep > marker.length ? text.slice(0, keep - marker.length) + marker : marker.trim();
    total -= text.length - blocks[key].length;
    if (report) report.truncated.push(labels[key]);
  }
  return blocks;
}
function systemPrompt(cwd, skillsResult = null, opts = {}) {
  // Instruksi project AGENTS.md/KEYA.md = prompt pihak ketiga: hanya
  // dimuat bila terpercaya per hash (lib/trust, /trust instruksi/<file>),
  // gabungan maks 16 KB. Pemanggil boleh menyerahkan blok siap pakai
  // lewat opts.instructionsText; tanpa itu cek trust sendiri di sini
  // (opts.home untuk isolasi test). Belum dipercaya = tidak dimuat.
  const report = opts.report && typeof opts.report === 'object' ? opts.report : null;
  if (report && !Array.isArray(report.truncated)) report.truncated = [];
  const blocks = capInjectionBlocks({
    skills: skillsLib.skillIndexPrompt(skillsResult),
    agents: opts.agentsText || '',
    rules: opts.rulesText || '',
    instructions: opts.instructionsText !== undefined
      ? String(opts.instructionsText || '')
      : trustLib.projectInstructionsText(cwd, { home: opts.home }),
  }, report);
  if (report) report.blocks = blocks;
  return [
    'Kerja di direktori project saat ini.',
    'Aturan: baca file dulu sebelum edit; edit minimal dan tepat sasaran; jangan mengarang isi file;',
    'pakai tools untuk semua aksi file/shell; setelah mengubah kode, verifikasi pakai bash (mis. node --check, test).',
    'Untuk tugas multi-langkah, catat rencana dengan tool todo (tersimpan per project) dan perbarui statusnya tiap langkah selesai; bila daftar todo tercantum di prompt ini, itu pekerjaan yang belum tuntas. Mengubah beberapa file yang saling terkait: pakai multi_edit (atomik, satu izin) daripada edit_file beruntun. Hasil write/edit/multi_edit menyertakan diagnostik sintaks JS/JSON — perbaiki dulu bila rusak.',
    'Kalau tugas selesai, rangkum perubahan + hasil verifikasi.',
    // Pertanyaan pilihan (v0.22.0): keputusan milik user ditanyakan lewat
    // menu centang/radio, bukan ditebak; yang bisa diputuskan sendiri
    // atau dicari lewat tool jangan ditanyakan.
    'Bila ada keputusan yang memang milik user (pilihan fitur, pendekatan, konfirmasi arah), tanya lewat tool ask_user: satu pertanyaan per panggilan, opsi konkret 2-8, multi:true hanya bila jawabannya memang boleh lebih dari satu. Jangan pakai ask_user untuk hal yang bisa diputuskan sendiri atau dicari lewat tool lain. Bila user membatalkan / tidak ada terminal interaktif, lanjutkan tanpa mengarang jawaban user.',
    // Akses internet (v0.19.0): model harus tahu dia PUNYA tool web —
    // tanpa baris ini model menjawab "tidak punya akses internet".
    opts.webSearch === false ? '' :
      'Tool web_search (cari di web) dan web_fetch (ambil isi halaman) tersedia. ' +
      'Gunakan untuk info terkini, dokumentasi, atau mencari sumber skill/repo yang diminta user. ' +
      'Kutip URL sumber dalam jawaban. Bila tool web gagal, laporkan kegagalannya apa adanya — jangan mengarang hasil pencarian.',
    blocks.skills,
    // Subagent (v0.27.0): delegasi tugas mandiri lewat spawn_agent;
    // indeks agent terpercaya dari pemanggil (opts.agentsText).
    opts.spawnAgent === false ? '' :
      'Tool spawn_agent tersedia untuk mendelegasikan tugas mandiri ke subagent (konteks bersih, hasil balik laporan akhir saja). Pakai untuk review/riset/cek yang berdiri sendiri; beri tugas yang lengkap karena anak tidak melihat percakapan ini.',
    blocks.agents,
    // Rules selalu-aktif (v0.26.0): blok siap pakai dari lib/rules
    // (hanya rule terpercaya/global tanpa paths; pemanggil yang
    // menemukan + menyaringnya, di sini tinggal ditempel).
    blocks.rules,
    blocks.instructions,
  ].filter(Boolean).join('\n');
}
function makeAbortError() {
  const e = new Error('Dibatalkan oleh user');
  e.name = 'AbortError';
  return e;
}

// Satu giliran agent: loop chat -> tool -> chat sampai tidak ada tool call lagi.
// Batas langkah TAK TERBATAS secara bawaan (v0.64.0); hanya membatasi
// bila maxSteps diisi sendiri (config/KEYA_MAX_STEPS/opts, clamp 1-500).
// Rem lain tetap: budget token, Ctrl+C, batas token pertama.
// Lampiran gambar (v0.25.0): content parts image_url hanya dikirim pada
// request pertama giliran itu. Sesudah respons pertama (atau error),
// part gambar diganti penanda teks di riwayat — base64 raksasa tidak
// dikirim ulang diam-diam di langkah/giliran berikut dan tidak masuk
// file sesi.
function hasImageParts(messages) {
  return (messages || []).some(m => Array.isArray(m.content) && m.content.some(p => p && p.type === 'image_url'));
}
function stripImageParts(messages) {
  for (const m of messages || []) {
    if (!Array.isArray(m.content)) continue;
    if (!m.content.some(p => p && p.type === 'image_url')) continue;
    const texts = m.content.filter(p => p && p.type === 'text').map(p => p.text);
    const n = m.content.filter(p => p && p.type === 'image_url').length;
    m.content = texts.join('\n') + `\n[gambar terlampir: ${n} gambar — sudah dikirim ke model, tidak tersimpan di riwayat]`;
  }
}
function isVisionReject(e) {
  const msg = String((e && e.message) || e) + ' ' + String((e && e.providerDetail) || '');
  return /image|vision|multimodal|content.*(type|part)|unsupported.*(media|content)/i.test(msg)
    || /\(HTTP (400|415|422)\)/.test(msg);
}

// Catatan jujur untuk hook yang error/timeout (blokir PreToolUse bukan
// catatan — alasannya jadi hasil tool). Return array string.
function hookNotes(event, results) {
  const notes = [];
  for (const r of results || []) {
    if (r.status === 'error') {
      const why = String(r.stderr || '').trim().split('\n')[0] || `kode keluar ${r.exitCode}`;
      notes.push(`hook ${event} [${r.source}] error (${r.command}): ${why} — sesi lanjut`);
    } else if (r.status === 'aborted') {
      notes.push(`hook ${event} [${r.source}] dibatalkan (Ctrl+C)`);
    } else if (r.status === 'timeout') {
      notes.push(`hook ${event} [${r.source}] timeout ${copy.fmtSeconds(r.timeout)} (${r.command}) — sesi lanjut, tidak memblokir`);
    }
  }
  return notes;
}
function emitNotes(r, out, notes) {
  for (const n of notes || []) {
    if (r && typeof r.note === 'function') r.note(n);
    else if (r && typeof r.addChat === 'function') r.addChat('system', '[' + n + ']');
    else if (out) out.write(dimNote(out, '[' + n + ']') + '\n');
  }
}

// spawnSubagent publik: suntikkan runTurn/systemPrompt ke modul
// subagent (menghindari require sirkular).
function spawnSubagent(opts = {}) {
  return subagentLib.spawnSubagent({ ...opts, runTurnImpl: runTurn, systemPromptImpl: systemPrompt });
}

// Trust eksekusi (v0.30.1): hook + server MCP project adalah kode pihak
// ketiga — tidak pernah jalan/di-start hanya karena trust prompt
// bawaan aktif. Saat pertama dipakai di sesi interaktif, prompt ringkas
// satu baris per item; izin dicatat per hash isi (isi berubah = tanya
// lagi), penolakan tidak ditanya ulang dalam sesi yang sama. Mode plan
// dan non-interaktif: tidak ditanya, tidak jalan. Return discovery
// hooks segar (status trusted terbaru sesudah prompt).
async function ensureExecutionTrust({ cwd, home, gate, state, includeMcp = true, signal = null } = {}) {
  const st = state || {};
  if (!(st.execTrustAsked instanceof Set)) st.execTrustAsked = new Set();
  const items = [];
  const hooksNow = hooksLib.discoverHooks({ cwd, home });
  for (const f of hooksNow.files) {
    if (f.source === 'project' && !f.trusted && f.count > 0 && !trustLib.isDenied(f.path, { home })) {
      items.push({
        key: 'hooks|' + f.path + '|' + f.hash, trustPath: f.path, hash: f.hash,
        summary: `trust eksekusi: ${f.count} hook project (.keya/hooks.json) belum diizinkan — izinkan jalan? Izin dicatat per hash (sidik isi; isi berubah = tanya lagi).\n` + copy.onceOnlyText(),
      });
    }
  }
  if (includeMcp) {
    for (const m of mcpLib.discoverMcp({ cwd, home }).servers) {
      if (m.source === 'project' && !m.trusted && !trustLib.isDenied(m.trustPath, { home })) {
        const cmd = sanitizeTerminalText([m.command, ...m.args].join(' ')).slice(0, 120);
        items.push({
          key: 'mcp|' + m.trustPath + '|' + m.hash, trustPath: m.trustPath, hash: m.hash,
          summary: `trust eksekusi: server MCP project "${m.name}" (${cmd}) belum diizinkan — izinkan start? Izin dicatat per hash (sidik config; config berubah = tanya lagi).\n` + copy.onceOnlyText(),
        });
      }
    }
  }
  const canAsk = gate && gate.mode !== 'plan' && gate.interactive && typeof gate.ask === 'function';
  if (canAsk) {
    for (const item of items) {
      if (st.execTrustAsked.has(item.key)) continue;
      st.execTrustAsked.add(item.key);
      if (signal && signal.aborted) break;
      const ans = await gate.ask(item.summary, signal, { autoCategory: null });
      if (ans === 'y') {
        // TOCTOU trust: verifikasi hash masih sama sesudah prompt —
        // file yang ditukar selama prompt tampil tidak ikut terpercaya.
        let stillSame = false;
        if (item.key.startsWith('hooks|')) {
          stillSame = hooksLib.discoverHooks({ cwd, home }).files
            .some(f => f.path === item.trustPath && f.hash === item.hash);
        } else {
          stillSame = mcpLib.discoverMcp({ cwd, home }).servers
            .some(m => m.trustPath === item.trustPath && m.hash === item.hash);
        }
        if (stillSame) {
          try { trustLib.recordTrust(item.trustPath, item.hash, { home }); } catch {}
        }
      }
    }
  }
  return hooksLib.discoverHooks({ cwd, home });
}

// Satu giliran delegasi custom command agent: (v0.27.0): prompt hasil
// substitusi jadi tugas subagent, laporan anak tampil sebagai jawaban
// giliran ini dan masuk riwayat sebagai pesan assistant. SessionStart /
// Stop hook tetap berlaku (ini giliran induk). Pesan user sudah
// dimasukkan pemanggil ke messages.
async function runDelegatedTurn(cfg, messages, { cwd, gate, signal, out = process.stdout,
  renderer, sessionStats, agentName, task, model, home, sessionId, hookState,
  hooksResult, fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir, onCheckpoint, onBeforeCompact = null, mcp = null } = {}) {
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, live: cfg.liveTrace, cwd: typeof cwd !== 'undefined' ? cwd : process.cwd() });
  const stats = sessionStats || costLib.newCostStats();
  if (!stats.byKey) stats.byKey = {};
  let hooks = hooksResult || hooksLib.discoverHooks({ cwd, home });
  const hState = hookState || {};
  const sessId = sessionId || randomUUID();
  const turnT0 = Date.now();
  let status = 'selesai';
  r.setStatus('berpikir');
  if (r.providerPhase) { try { r.providerPhase('menunggu', { subagent: true }); } catch {} }
  try {
    hooks = await ensureExecutionTrust({ cwd, home, gate, state: hState, includeMcp: !!mcp, signal });
    if (!hState.sessionStarted) {
      hState.sessionStarted = true;
      const ss = await hooksLib.runHooks(hooks, 'SessionStart', { session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
      emitNotes(r, out, hookNotes('SessionStart', ss.results));
    }
    const result = await spawnSubagent({
      cfg, cwd, gate, signal, agentName, task, model, home,
      sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
      fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir, onCheckpoint, onBeforeCompact, mcp,
    });
    messages.push({ role: 'assistant', content: result.text });
    r.beginResponse();
    if (r.text) r.text(result.final + '\n');
    r.endResponse();
    await r.usage({}, { ...cfg, model: result.model, provider: result.provider }, {
      messageCount: messages.filter(m => m.role !== 'system').length,
      sessionTotal: stats.total, steps: result.steps, durationMs: Date.now() - turnT0,
    });
    return result;
  } catch (e) {
    status = e && e.name === 'AbortError' ? 'dibatalkan' : 'gagal';
    try { r.setStatus('idle'); } catch {}
    throw e;
  } finally {
    try {
      const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status }, { cwd });
      emitNotes(r, out, hookNotes('Stop', stop.results));
    } catch {}
  }
}

// Mentok (hanya bila maxSteps terisi) + model masih minta tool +
// opts.askContinue ada (REPL/TUI interaktif) -> tanya user; lanjut =
// jatah ditambah sebesar batas lagi. Berhenti = efek tool terakhir
// dilaporkan + satu langkah penutup tanpa tool (temuan 59).
async function runTurn(cfg, messages, { cwd, gate, signal, out = process.stdout, renderer, sessionStats, maxSteps, askContinue, askBudgetContinue = null, askFirstTokenTimeout = undefined, onProgress = null, readCache, skills, globalSkillsDir, skillCache, onSkillsChanged, fetchImpl, webEndpoints, askUser, jobs, rulesResult, ruleInjected, home, depth = 0, toolAllowlist = null, costLabel = null, sessionId, hookState, hooksResult, onCheckpoint, onBeforeCompact = null, mcp = null, todosState = null } = {}) {
  // Belum ada provider: jangan pernah menghubungi alamat contoh
  // seolah konfigurasi pengguna (temuan 3).
  if (cfg && cfg.providerConfigured === false) throw new Error(copy.NO_PROVIDER_TEXT);
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, live: cfg.liveTrace, cwd: typeof cwd !== 'undefined' ? cwd : process.cwd() });
  const stats = sessionStats || costLib.newCostStats(); // total + rincian token sesi (lintas giliran bila objek dibagi pemanggil)
  if (!stats.byKey) stats.byKey = {};
  const limitRaw = Math.floor(Number(maxSteps != null ? maxSteps : cfg.maxSteps));
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(500, limitRaw) : Infinity;
  const cache = readCache instanceof Map ? readCache : new Map();
  const todos = todosState && typeof todosState === 'object' ? todosState : { items: [] };
  // Failover (v0.33.0): turnCfg = provider yang melayani giliran
  // ini; cfg + activeProvider config tidak pernah diubah.
  const { combo: activeCombo, turnCfg: comboTurnCfg } =
    comboLib.prepareComboTurn(cfg, depth); // combo models v0.62.0
  let turnCfg = comboTurnCfg;
  const progress = () => {
    if (typeof onProgress === 'function') { try { onProgress(messages); } catch {} }
  };
  // State skill sesi ini (v0.18.0): indeks ditemukan segar tiap giliran
  // (kecuali pemanggil menyerahkan hasil discovery), dan diperbarui di
  // tempat sesudah install_skill berhasil — skill baru langsung bisa
  // di-load_skill pada giliran yang sama tanpa restart.
  const skillState = { result: skills || skillsLib.discoverSkills({ cwd, globalDir: globalSkillsDir }) };
  const skillCtx = {
    getSkills: () => skillState.result,
    refreshSkills: () => { skillState.result = skillsLib.discoverSkills({ cwd, globalDir: globalSkillsDir }); return skillState.result; },
    globalSkillsDir,
    skillCache: skillCache instanceof Map ? skillCache : new Map(),
    onSkillsChanged,
  };
  // Rules path-scoped (v0.26.0): discovery segar tiap giliran (kecuali
  // pemanggil menyerahkan hasilnya) supaya rule yang baru dipercaya
  // langsung aktif; ruleInjected dibagi pemanggil lintas giliran supaya
  // suntikan benar-benar sekali per sesi, bukan sekali per giliran.
  const rulesState = { result: rulesResult || rulesLib.discoverRules({ cwd, home }) };
  const injectedRules = ruleInjected instanceof Set ? ruleInjected : new Set();
  // Hooks (v0.27.0): discovery segar tiap giliran (hook yang baru
  // dipercaya langsung aktif); hookState dibagi pemanggil lintas giliran
  // supaya SessionStart benar-benar sekali per sesi.
  let hooks = hooksResult || hooksLib.discoverHooks({ cwd, home });
  const hState = hookState || {};
  const sessId = sessionId || randomUUID();
  const hookNoteList = []; // catatan hook error/timeout, ditampilkan akhir giliran
  // Tool efektif giliran ini: allowlist subagent + spawn_agent dicabut
  // dari anak (kedalaman maks 1) — ditegakkan saat eksekusi juga, bukan
  // hanya daftar yang ditawarkan ke model.
  const toolDefs = toolDefsFor(cfg, { allowlist: toolAllowlist, depth });
  // Tool MCP (v0.29.0): server terpercaya/global di-start malas di
  // sini; gagal start = tool tidak terekspos + status jujur di /mcp,
  // giliran tidak jatuh. Allowlist subagent menyaring tool MCP juga
  // (anak hanya dapat yang disebut eksplisit di definisi agent).
  // Trust eksekusi ditanya SEBELUM server MCP di-start / hook jalan.
  hooks = await ensureExecutionTrust({ cwd, home, gate, state: hState, includeMcp: !!mcp, signal });
  let mcpError = null;
  // Mode PLAN (v0.30.1): server MCP tidak di-start sama sekali —
  // tool-nya memang ditolak gate, start-nya sendiri adalah eksekusi.
  if (mcp && !(gate && gate.mode === 'plan')) {
    try {
      let defs = await mcp.toolDefs(signal);
      if (Array.isArray(toolAllowlist)) {
        const allow = new Set(toolAllowlist);
        defs = defs.filter(t => allow.has(t.function.name));
      }
      toolDefs.push(...defs);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e; // Ctrl+C saat handshake MCP
      mcpError = e;
    }
  }
  const allowedTools = new Set(toolDefs.map(t => t.function.name));
  let lastUsage = null;
  let limitHit = false;
  const turnT0 = Date.now();
  let steps = 0; // langkah model giliran ini (untuk separator selesai)
  let budget = limit;
  let lastToolEffects = []; // efek batch tool terakhir (temuan 59)
  const turnToolEffects = []; // semua tool selesai giliran ini (laporan batas token pertama)
  // Checkpoint otomatis (v0.25.0): pre-image file yang diubah giliran ini
  // dikumpulkan; bila >3 file atau >500 baris berubah, snapshot keadaan
  // SEBELUM giliran disimpan sesudah giliran (label otomatis).
  const turnPreImages = new Map(); // path -> oldContent|null (pertama)
  let turnChangedLines = 0;
  let autoCheckpointDone = false;
  const maybeAutoCheckpoint = () => {
    if (autoCheckpointDone) return;
    autoCheckpointDone = true;
    if (cfg.checkpointAuto === false) return;
    if (!(turnPreImages.size > 3 || turnChangedLines > 500)) return;
    try {
      const m = checkpointLib.createCheckpoint({
        cwd, auto: true, name: `otomatis · ${turnPreImages.size} file · ${turnChangedLines} baris`,
        entries: [...turnPreImages.entries()].map(([path, content]) => ({ path, content })),
      });
      if (onCheckpoint) { try { onCheckpoint(m); } catch {} } // /rewind: kaitkan ke snapshot giliran ini
      const skippedNote = m.skipped && m.skipped.length
        ? ` · ⚠ ${m.skipped.length} file TIDAK ikut tersimpan: ${m.skipped.join('; ')}` : '';
      const note = `[checkpoint otomatis ${m.id} — ${m.files.length} file sebelum giliran ini${skippedNote}; balikkan dengan /rollback ${m.id}]`;
      if (typeof r.note === 'function') r.note(note);
      else if (typeof r.addChat === 'function') r.addChat('system', note);
      else out.write(dimNote(out, note) + '\n');
    } catch {}
  };
  if ('_model' in r) r._model = cfg.model;
  r.tokenBudget = cfg.tokenBudget || null; // sisa budget di kotak selesai/status
  r.setStatus('berpikir');
  let turnStatus = 'selesai';
  try {
    if (depth === 0 && !hState.sessionStarted) {
      hState.sessionStarted = true;
      const ss = await hooksLib.runHooks(hooks, 'SessionStart', { session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
      emitNotes(r, out, hookNotes('SessionStart', ss.results));
    }
    if (mcpError) emitNotes(r, out, [`MCP gagal disiapkan: ${mcpError.message} — giliran lanjut tanpa tool MCP (cek /mcp)`]);
    // Auto-compact maks 2x per giliran (v0.49.0 temuan 6): boleh
    // ulang bila gagal/masih penuh, tetap tidak loop tanpa batas.
    let autoCompactAttempts = 0;
    let lastInputEstimate = 0; // estimasi input request berjalan (temuan 7)
    const noteTurn = (text) => emitNotes(r, out, [text]);
    // Fase provider jujur ke renderer (v0.41.0): menghubungi ->
    // menunggu -> menjawab (teks pertama lewat r.text).
    const onPhase = (kind, info) => {
      if (r.providerPhase) { try { r.providerPhase(kind, info); } catch {} }
    };
    const onRetry = (info) => {
      // Percobaan gagal yang di-retry tetap membakar token input di
      // provider: catat perkiraannya, baris terpisah di /cost
      // (v0.49.0 temuan 7 — dulu retry/failover tak tercatat).
      if (lastInputEstimate > 0) {
        costLib.recordCost(stats, turnCfg, null, { input: lastInputEstimate, output: 0 }, 'retry');
      }
      // Satu baris status yang diperbarui (v0.42.0), bukan catatan
      // permanen bertumpuk; renderer tanpa retryNote = catatan lama.
      if (typeof r.retryNote === 'function') { try { r.retryNote(info); return; } catch {} }
      noteTurn(`provider gangguan sementara${info.status ? ' (HTTP ' + info.status + ')' : ' (jaringan)'} — coba lagi ${info.attempt}/${info.maxRetries} dalam ${copy.fmtDurationMs(info.delayMs)}`);
    };
    const { noteFailover, onFailover } = comboLib.failoverHandlers({
      note: noteTurn, activeProvider: cfg.provider,
      recordEstimate: (info) => {
        if (lastInputEstimate > 0) costLib.recordCost(stats,
          { ...turnCfg, provider: info.from, model: info.fromModel },
          null, { input: lastInputEstimate, output: 0 }, 'failover');
      },
    });
    // Satu percobaan auto-compact + pencatatan biayanya (label
    // 'compact' di /cost). Return true bila riwayat teringkas.
    const tryAutoCompact = async (reason) => {
      if (autoCompactAttempts >= AUTO_COMPACT_MAX_ATTEMPTS) return false;
      autoCompactAttempts++;
      return autoCompactMessages(turnCfg, messages, {
        signal, toolDefs, onBeforeCompact, note: noteTurn, reason,
        onFailover: noteFailover, onServed: adoptServed,
        onUsage: (usedCfg, usage, estimate) =>
          costLib.recordCost(stats, usedCfg, usage, estimate, 'compact'),
      });
    };
    const adoptServed = (servedCfg) => {
      if (servedCfg && servedCfg !== turnCfg) {
        turnCfg = servedCfg;
        if ('_model' in r) r._model = turnCfg.model;
      }
      turnCfg = comboLib.adoptComboServed(cfg, activeCombo, servedCfg, turnCfg);
    };

    // Batas token bermakna pertama (v0.43.0): reasoning/keepalive
    // tidak lagi bisa menahan giliran tanpa kepastian. Interaktif:
    // request dihentikan lalu user memilih lanjut menunggu (request
    // yang sama dikirim ulang dengan batas baru — belum ada teks/
    // tool dari request itu, tool langkah sebelumnya tercatat dan
    // TIDAK diulang), ganti model, atau batal. Non-interaktif:
    // error manusiawi, failover cadangan bila terkonfigurasi
    // (transport). askFirstTokenTimeout eksplisit null = matikan
    // prompt (pipa/TERM dumb dari pemanggil); tanpa opsi, askUser
    // yang tersedia dipakai.
    const firstTokenAsk = askFirstTokenTimeout !== undefined
      ? askFirstTokenTimeout : (askUser || (gate && gate.askUser) || null);
    const doneStepsNote = () => {
      if (!turnToolEffects.length) return '';
      const names = turnToolEffects.map(e => `${e.name} ${e.ok ? '✓' : '✗'}`).join(', ');
      return ` Langkah yang sudah selesai tercatat di riwayat dan tidak diulang: ${names}.`;
    };
    const requestModel = async () => {
      for (;;) {
        const reqMessages = requestMessages();
        lastInputEstimate = costLib.estimateRequestInputTokens(reqMessages, toolDefs);
        // Reservasi in-flight (temuan 7): lane paralel melihat
        // budget terpakai termasuk request ini sebelum selesai.
        const release = costLib.reserveTokens(stats, lastInputEstimate);
        try {
          const res = await streamChat(turnCfg, reqMessages, {
            signal, onText: t => r.text(t), toolDefs, onRetry, onFailover, onPhase,
            // Interaktif: failover ditahan hanya untuk batas token
            // pertama (v0.48.0); combo pindah anggota otomatis.
            noFailoverOnFirstTokenTimeout: !!firstTokenAsk,
            ...comboLib.voteRequestOpts({ depth, stats, tokenBudget: cfg.tokenBudget, note: noteTurn }),
          });
          res._inputEstimate = lastInputEstimate;
          res._releaseReservation = release;
          return res;
        } catch (e) {
          release();
          if (!e || e.code !== 'KEYA_FIRST_TOKEN_TIMEOUT' ||
              (signal && signal.aborted)) throw e;
          if (!firstTokenAsk) {
            e.message += doneStepsNote();
            throw e;
          }
          const limitMs = e.firstTokenTimeoutMs || 60000;
          const secs = Math.round(limitMs / 1000);
          const limitText = secs >= 1 ? `${secs} detik` : `${limitMs} ms`;
          if (typeof r.flushTree === 'function') r.flushTree(true);
          try { r.endResponse(); } catch {}
          let outcome = null;
          try {
            outcome = await firstTokenAsk({
              question: `Provider belum mengirim teks/tool pertama dalam ${limitText}. Request sudah dihentikan supaya tidak menunggu tanpa kepastian.${doneStepsNote()} Mau bagaimana?`,
              options: [
                { label: `Lanjut menunggu ${limitText} lagi`,
                  description: 'kirim ulang request yang sama; tool yang sudah selesai tidak diulang' },
                { label: 'Ganti model (/models)',
                  description: 'hentikan giliran ini, lalu ketik /models dan kirim ulang prompt' },
                { label: 'Batalkan giliran',
                  description: 'berhenti sekarang; hasil tool yang sudah tercatat tetap di riwayat' },
              ],
              multi: false, allow_other: false,
            }, { signal });
          } catch { outcome = null; }
          if (!outcome) { // tidak ada terminal interaktif: error aslinya
            e.message += doneStepsNote();
            throw e;
          }
          const picked = Array.isArray(outcome.selected)
            ? outcome.selected[0] : null;
          if (picked && picked.startsWith('Lanjut menunggu')) {
            noteTurn(`lanjut menunggu ${limitText} lagi atas pilihanmu — request dikirim ulang, tool yang sudah selesai tidak diulang`);
            r.beginResponse();
            continue;
          }
          if (picked && picked.startsWith('Ganti model')) {
            const err = new Error(
              `Giliran dihentikan untuk ganti model — ketik /models, pilih model lain, lalu kirim ulang prompt.${doneStepsNote()}`);
            err.name = 'FirstTokenTimeoutError';
            err.code = 'KEYA_FIRST_TOKEN_TIMEOUT';
            throw err;
          }
          // Batal/Esc/Ctrl+C/tidak ada terminal: berhenti bersih,
          // tidak loop menunggu diam-diam.
          const err = new Error(
            `Giliran dibatalkan — provider belum mengirim teks/tool pertama dalam ${limitText}.${doneStepsNote()} ` +
            'Coba lagi atau ganti model lewat /models.');
          err.name = 'FirstTokenTimeoutError';
          err.code = 'KEYA_FIRST_TOKEN_TIMEOUT';
          throw err;
        }
      }
    };
    // Budget token sesi (v0.33.0): penjaga di lib/resilience;
    // kompresi agresifnya memakai auto-compact giliran ini.
    const budgetGuard = resilience.createBudgetGuard({
      stats, tokenBudget: cfg.tokenBudget, note: noteTurn,
      isAborted: () => !!(signal && signal.aborted),
      askContinue: askBudgetContinue ? async (st) => {
        if (typeof r.flushTree === 'function') r.flushTree(true);
        return askBudgetContinue({ ...st, signal });
      } : null,
      compactAggressive: async () => {
        try {
          await tryAutoCompact('budget token menipis (kompresi agresif; ringkasannya sendiri memakai token sekali)');
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          noteTurn(`kompresi agresif budget gagal (${e.message}) — lanjut dengan riwayat utuh`);
        }
      },
    });
    const checkBudget = () => budgetGuard.check();
    // Mode swarm otomatis (v0.36.0): hanya giliran induk; instruksi
    // koordinator disuntikkan per request, tidak masuk riwayat.
    const swarmTurn = swarmLib.prepareSwarmTurn(cfg, messages, depth, noteTurn);
    const swarmState = swarmTurn.state;
    const requestMessages = () => pruneForRequest(swarmTurn.requestMessages()).messages; // pruning salinan kirim (37)
    for (;;) {
      steps++;
      await checkBudget();
      r.beginResponse();
      let res;
      const sentImages = hasImageParts(messages);
      // Auto-compact preventif: estimasi >=75% window yang diketahui
      // (v0.49.0 temuan 6; window dari config atau terdeteksi /models).
      if (autoCompactAttempts < AUTO_COMPACT_MAX_ATTEMPTS && !(signal && signal.aborted)) {
        const pct = contextUsagePercent(turnCfg, messages, toolDefs);
        if (pct != null && pct >= AUTO_COMPACT_PERCENT) {
          try {
            await tryAutoCompact(`konteks ~${Math.round(pct)}% dari window`);
          } catch (e) {
            if (e && e.name === 'AbortError') throw e;
            noteTurn(`auto-compact gagal (${e.message}) — lanjut dengan riwayat utuh`);
          }
        }
      }
      // Request; provider menolak konteks penuh -> ringkas lalu ulangi
      // request yang sama, boleh sampai batas percobaan per giliran
      // (temuan 6: dulu sekali walau gagal/masih penuh).
      for (;;) {
        try {
          res = await requestModel();
          break;
        } catch (e) {
          if (autoCompactAttempts < AUTO_COMPACT_MAX_ATTEMPTS && isContextFullError(e) &&
              !(signal && signal.aborted) && e.name !== 'AbortError') {
            let compacted = false;
            try {
              compacted = await tryAutoCompact('provider menolak karena konteks penuh');
            } catch (ce) {
              if (ce && ce.name === 'AbortError') throw ce;
              noteTurn(`auto-compact gagal (${ce.message}) — riwayat tidak berubah`);
            }
            if (compacted) continue;
            try { r.endResponse(); } catch {}
            if (sentImages) stripImageParts(messages);
            throw e;
          }
          try { r.endResponse(); } catch {}
          if (sentImages) {
            stripImageParts(messages); // jangan kirim ulang gambar yang ditolak
            if (isVisionReject(e) && e.name !== 'AbortError') {
              const err = new Error(`model ini menolak gambar (${turnCfg.model}) — coba model vision lain lewat /model, atau kirim tanpa lampiran gambar. Detail provider: ${e.message}`);
              err.name = 'VisionRejectError';
              throw err;
            }
          }
          throw e;
        }
      }
      adoptServed(res.servedCfg); // failover: sisa giliran di provider cadangan
      if (sentImages) stripImageParts(messages); // cukup sekali kirim per giliran
      let { content, toolCalls, usage } = res;
      if (usage) { lastUsage = usage; if (r.usageDelta) r.usageDelta(usage); } // tiap respons, termasuk tool-only
      // /cost (v0.25.0): usage asli bila ada; perkiraan LENGKAP bila
      // tidak — termasuk skema tool + tool_calls (v0.49.0 temuan 7).
      comboLib.recordTurnCost(stats, res, turnCfg, usage, content,
        res._inputEstimate || costLib.estimateRequestInputTokens(messages, toolDefs),
        costLabel);
      if (res._releaseReservation) res._releaseReservation();
      // Fallback reasoning: content kosong + tidak ada tool call + reasoning ada isi
      // -> reasoning ditampilkan sebagai jawaban (dan masuk history). Kalau content
      // ada, reasoning dibuang (tidak ditampilkan, tidak masuk history).
      // Blok think yang disaring dari content (v0.15.0) ikut jadi kandidat
      // fallback bila content bersih jadi kosong total.
      const fbReasoning = (res.reasoning && res.reasoning.trim()) ? res.reasoning : (res.strippedThink || '');
      if (!content && !toolCalls.length && fbReasoning.trim()) {
        content = fbReasoning;
        if (r.reasoningFallback) r.reasoningFallback(content);
      }
      r.endResponse();
      // finish_reason=length (temuan 13): terpotong batas token
      // output — catatan jujur ke user + penanda di riwayat.
      if (res.truncated) {
        noteTurn('jawaban terpotong: provider berhenti karena batas token output (finish_reason=length) — teks/tool di atas belum tentu utuh; minta lanjutkan atau naikkan batas token output provider bila perlu');
        if (content) content += '\n\n[catatan sistem: jawaban di atas terpotong karena batas token output (finish_reason=length) — belum selesai]';
      }
      // Guard respons kosong total: jangan berakhir diam, jangan simpan
      // pesan assistant kosong ke history.
      if (!content && !toolCalls.length) {
        const err = new Error(`Provider membalas kosong untuk model ${turnCfg.model} — model/server provider kemungkinan mati, coba /model lain.`);
        err.name = 'EmptyResponseError';
        err.code = 'KEYA_EMPTY_RESPONSE';
        throw err;
      }
      // ID efektif tiap call dihitung SEKALI dan dipakai konsisten di pesan
      // assistant + semua pesan tool. Fallback tanpa id dari provider:
      // sertakan indeks supaya unik (audit R4 — dua call sejenis dalam satu
      // respons tidak boleh berbagi id).
      // ID duplikat dari provider (temuan 30) diberi sufiks unik —
      // dua tool_call ber-id sama membuat provider menolak riwayat
      // berikutnya dan hasil tool tidak bisa dipasangkan pasti.
      const seenIds = new Set();
      const calls = toolCalls.map((c, i) => {
        let id = c.id || `call_${c.name}_${i}`;
        if (seenIds.has(id)) {
          let n = 2;
          while (seenIds.has(`${id}-${n}`)) n++;
          id = `${id}-${n}`;
        }
        seenIds.add(id);
        return { ...c, _id: id };
      });
      const msg = { role: 'assistant', content: content || null };
      if (calls.length) {
        msg.tool_calls = calls.map(c => ({ id: c._id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }));
      }
      messages.push(msg);
      progress(); // sesi tersimpan di tengah giliran: crash/putus bisa dilanjut tanpa ulang tool
      if (!calls.length) break;
      // Penanda sisa call yang dibatalkan: pesan tool WAJIB ada untuk tiap
      // tool_call di riwayat, kalau tidak provider menolak request berikut.
      const cancelRest = (from) => {
        for (let k = from; k < calls.length; k++) {
          messages.push({ role: 'tool', tool_call_id: calls[k]._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
        }
      };
      // Tool read-only independen yang BERURUTAN jalan paralel
      // terbatas (temuan 54, maks 4 bersamaan): read/list/glob/grep/
      // git/skill/web yang tidak butuh prompt izin dan tidak punya
      // hook Pre/PostToolUse. Urutan hasil, renderer, hook, rule,
      // dan pesan tool tetap persis urutan panggilan — yang paralel
      // hanya eksekusinya. Run berhenti di tool tulis/bash/ask/
      // spawn/MCP/rahasia, jadi semantik baca-sesudah-tulis utuh.
      const PARALLEL_READONLY = new Set(['read_file', 'list_dir', 'glob', 'grep_search',
        'git_status', 'git_diff', 'list_skills', 'load_skill', 'web_search', 'web_fetch']);
      const parallelResults = new Map();
      const parallelDurations = new Map(), parallelAnnounced = new Set(); // durasi/live paralel (17)
      const parallelTried = new Set();
      const hasToolHooks = hooks && Array.isArray(hooks.hooks) &&
        hooks.hooks.some(h => h.event === 'PreToolUse' || h.event === 'PostToolUse');
      const parallelEligible = (call) => {
        if (hasToolHooks || !PARALLEL_READONLY.has(call.name)) return null;
        if (!allowedTools.has(call.name)) return null;
        let a;
        try { a = JSON.parse(call.arguments || '{}'); } catch { return null; }
        if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
        const cat = toolCategory(call.name, a, cwd);
        if (cat === 'rahasia') return null;
        if (cat && !(gate.mode === 'yolo' || autoFor(gate, cat))) return null;
        if (cat && gate.mode === 'plan') return null;
        return a;
      };
      const runParallelRun = async (from) => {
        const run = [];
        const seenKeys = new Set();
        for (let k = from; k < calls.length && run.length < 8; k++) {
          const a = parallelEligible(calls[k]);
          if (!a) break;
          // Kunci duplikat (read rentang sama/load_skill sama) tidak
          // paralel: cache sesi harus melihat hasil pertama dulu.
          const key = calls[k].name + '|' + JSON.stringify(a);
          if (seenKeys.has(key)) break;
          seenKeys.add(key);
          run.push({ k, call: calls[k], args: a });
        }
        for (const item of run) parallelTried.add(item.k);
        if (run.length < 2) return;
        let next = 0;
        const worker = async () => {
          while (next < run.length) {
            const item = run[next++];
            // Tampil live SAAT mulai (temuan 17), bukan sesudah batch.
            if (typeof r.toolStartLive === 'function') {
              try { r.toolStartLive(item.call.name, item.args, { phase: 'eksekusi paralel' }); parallelAnnounced.add(item.k); } catch {}
            }
            const toolT0 = Date.now();
            try {
              const result = await execTool(item.call.name, item.args, {
                cwd, signal, readCache: cache, fetchImpl, webEndpoints,
                askUser: askUser || gate.askUser, jobs, mcp,
                allowSecretPaths: [], ...skillCtx,
              });
              parallelDurations.set(item.k, Date.now() - toolT0); parallelResults.set(item.k, String(result));
            } catch (e) { parallelDurations.set(item.k, Date.now() - toolT0);
              parallelResults.set(item.k, e && e.name === 'AbortError'
                ? 'Dibatalkan oleh user (Ctrl+C) — tool/subagent dihentikan.'
                : '✗ ' + e.message);
            }
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
      };
      // Swarm (v0.36.0): lane spawn_agent paralel (lib/agent-swarm).
      const { runSpawnBatch, spawnResults, spawnTried, spawnDurations, spawnAnnounced } = createSpawnBatch({
        swarmState, depth, allowedTools, calls, hooks, hookNoteList, hookNotes,
        hooksLib, gate, signal, spawnSubagent, getTurnCfg: () => turnCfg,
        cwd, home, stats, sessId, hState, fetchImpl, webEndpoints,
        askUser, jobs, globalSkillsDir, onCheckpoint, onBeforeCompact, mcp, noteTurn,
        onLaneStart: (item) => { if (typeof r.toolStartLive === 'function') r.toolStartLive('spawn_agent', item.args, { phase: `lane ${item.lane}` }); },
      });
      for (let ci = 0; ci < calls.length; ci++) {
        const call = calls[ci];
        // Audit T1: sinyal abort dicek di kepala loop tool DAN sebelum
        // prompt izin — sesudah Ctrl+C tidak ada tool berikutnya yang
        // dieksekusi dan tidak ada prompt izin baru yang muncul.
        if (signal && signal.aborted) { cancelRest(ci); throw makeAbortError(); }
        if (!parallelTried.has(ci)) await runParallelRun(ci);
        if (!spawnTried.has(ci)) await runSpawnBatch(ci);
        let args = {};
        let argsError = null;
        try { args = JSON.parse(call.arguments || '{}'); } catch (e) { argsError = e; }
        if (!argsError && (!args || typeof args !== 'object' || Array.isArray(args))) {
          // Argumen null/angka/string/array (temuan 9): dulu summarize
          // melempar TypeError, giliran runtuh dan tool_calls di
          // riwayat yatim tanpa pasangan hasil. Sekarang error tool
          // biasa yang bisa dipulihkan model.
          argsError = new Error(`argumen harus objek JSON, diterima ${args === null ? 'null' : Array.isArray(args) ? 'array' : typeof args}`);
        }
        if (argsError) {
          // Audit R1: argumen JSON rusak = error jelas ke model, BUKAN {}
          // diam-diam (yang dulu bisa jadi write_file kosong "OK").
          const result = `✗ argumen tool ${call.name} bukan JSON valid (${argsError.message}) — tool tidak dijalankan. Kirim ulang argumen lengkap sebagai objek JSON valid.`;
          r.toolStart(call.name, {}, {});
          r.toolResult(call.name, result, true, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: result });
          continue;
        }
        // willAsk: tool ini akan memicu prompt izin -> renderer menahan
        // animasi tool sampai izin diputuskan (lihat LinearRenderer.toolStart).
        // ask_user juga menahan animasi: kotak tanya yang memegang layar,
        // spinner tool tidak boleh menimpanya (v0.22.0).
        const isAsk = call.name === 'ask_user';
        // willAsk memperhitungkan auto per kategori + web di mode plan
        // (plan web minta izin; tulis/bash/install di plan ditolak
        // tanpa prompt jadi tidak menahan animasi).
        const category = toolCategory(call.name, args, cwd);
        const willAsk = isAsk || (!!category && !!gate.interactive &&
          (category === 'eksekusi' ? gate.mode === 'ask' : !autoFor(gate, category)) &&
          (gate.mode === 'ask' || (gate.mode === 'plan' && (WEB_TOOLS.has(call.name) || category === 'rahasia'))));
        const liveAnnounced = parallelAnnounced.has(ci) || spawnAnnounced.has(ci);
        if (!liveAnnounced) r.toolStart(call.name, args, { willAsk, phase: isAsk ? 'menunggu jawaban' : undefined });
        if (signal && signal.aborted) {
          if (r.toolResult) r.toolResult(call.name, 'Dibatalkan oleh user (Ctrl+C).', true, args, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
          cancelRest(ci + 1);
          throw makeAbortError();
        }
        let result;
        let oldContent; // snapshot isi file sebelum write/edit (diisi di blok eksekusi)
        let oldContentKnown = true; // false = isi lama tidak terbaca (bukan file baru)
        let multiEdits = null; // rencana multi_edit tervalidasi (undo/tree/expand per file)
        let perm;
        let executed = false;
        if (parallelResults.has(ci)) {
          // Sudah dieksekusi paralel di atas (tanpa prompt/hook —
          // kelayakannya memastikan keduanya tidak berlaku).
          perm = true;
          result = parallelResults.get(ci);
          executed = true;
        } else if (spawnResults.has(ci)) {
          // Lane swarm sudah dieksekusi paralel di atas (hook Pre/Post
          // + gate lane sudah berlaku di sana).
          perm = true;
          result = spawnResults.get(ci);
          executed = true;
        } else if (!allowedTools.has(call.name)) {
          // Allowlist/kedalaman ditegakkan di eksekusi: model anak yang
          // tetap memanggil spawn_agent / tool di luar allowlist ditolak.
          result = gate && gate.mode === 'plan' && call.name.indexOf('mcp__') === 0
            ? 'Ditolak: mode plan (project tidak diubah) — tool MCP ' + call.name +
              ' tidak dijalankan dan servernya tidak di-start.'
            : depth >= 1 && call.name === 'spawn_agent'
            ? 'Ditolak: spawn_agent tidak tersedia di dalam subagent (kedalaman maks 1).'
            : `Ditolak: tool ${call.name} tidak tersedia untuk agent ini (allowlist: ${[...allowedTools].join(', ') || 'kosong'}).`;
          perm = result;
        } else {
          // Hook PreToolUse (v0.27.0) sebelum gate izin: blokir eksplisit
          // (exit nonzero / JSON decision block) = tool tidak jalan,
          // alasan sampai ke model; timeout/error hanya catatan.
          const pre = await hooksLib.runHooks(hooks, 'PreToolUse',
            { tool: call.name, args, session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
          hookNoteList.push(...hookNotes('PreToolUse', pre.results));
          if (pre.blocked) {
            result = `Ditolak: diblokir hook PreToolUse [${pre.blocked.source}]: ${pre.blocked.reason}`;
            perm = result;
          } else {
            perm = await checkPermission(gate, call.name, args, cwd, signal);
          }
        }
        // KRITIS (audit): abort yang tiba SELAMA prompt izin / hook
        // PreToolUse berjalan tidak boleh tetap mengeksekusi tool hanya
        // karena jawabannya 'y'. Cek signal tepat sebelum eksekusi:
        // tool tidak jalan, pesan dibatalkan untuk call ini + sisa,
        // giliran berhenti bersih.
        if (signal && signal.aborted) {
          if (r.toolResult) r.toolResult(call.name, 'Dibatalkan oleh user (Ctrl+C).', true, args, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
          cancelRest(ci + 1);
          throw makeAbortError();
        }
        if (perm !== true) result = perm;
        else if (parallelResults.has(ci) || spawnResults.has(ci)) {
          if (r.toolExec && !isAsk) r.toolExec();
        } else {
          executed = true;
          // ask_user: animasi tool tidak dimulai — UI pertanyaan yang tampil.
          if (r.toolExec && !isAsk) r.toolExec();
          // Rencana multi_edit dibaca sebelum eksekusi untuk undo/
          // checkpoint/tree per file; rencana tidak valid dibiarkan
          // null — execTool yang menolaknya dengan error yang sama.
          if (call.name === 'multi_edit') {
            try {
              multiEdits = planMultiEdit(cwd, args.edits, {
                allowSecretPaths: category === 'rahasia' && Array.isArray(args.edits)
                  ? args.edits.map(e => e && e.path).filter(Boolean) : [],
              });
            } catch { multiEdits = null; }
          }
          // Snapshot isi lama untuk /undo (hanya write/edit; bash tidak di-undo).
          if (call.name === 'write_file' || call.name === 'edit_file') {
            try { oldContent = readGuardedFile(cwd, args.path, 'utf8'); }
            catch (e) {
              // Hanya ENOENT = file baru (temuan 13). Error baca lain:
              // isi lama TIDAK diketahui — undo/checkpoint tidak boleh
              // mencatatnya sebagai file baru (undo akan menghapus
              // file lama). Tulis tetap jalan, catatan undo dilewati.
              if (e && e.code === 'ENOENT') oldContent = null;
              else { oldContent = undefined; oldContentKnown = false; }
            }
          }
          try {
            if (call.name === 'spawn_agent' && depth === 0 &&
                (swarmState.lanesUsed || 0) >= (swarmState.laneCap || swarmState.maxAgents)) {
              // Cap total lane per giliran (v0.49.0 temuan 8) berlaku
              // juga spawn tunggal berurutan, bukan hanya batch swarm.
              result = `Ditolak: batas total lane per giliran tercapai (maks ${swarmState.laneCap || swarmState.maxAgents} lane, sudah ${swarmState.lanesUsed} terpakai giliran ini) — subagent tidak dijalankan. Kerjakan bagian ini sendiri atau tunggu giliran berikutnya.`;
            } else if (call.name === 'spawn_agent') {
              if (depth === 0) swarmState.lanesUsed = (swarmState.lanesUsed || 0) + 1;
              // Subagent (v0.27.0): runTurn anak konteks bersih; hasil
              // balik laporan akhir + ringkasan saja.
              const sub = await spawnSubagent({
                cfg: turnCfg, cwd, gate, signal, home,
                agentName: typeof args.agent === 'string' && args.agent ? args.agent : null,
                laneName: swarmState.enabled && typeof args.lane === 'string' && args.lane.trim() ? args.lane.trim().slice(0, 40) : null,
                sharedStats: swarmState.enabled,
                task: args.task, model: typeof args.model === 'string' && args.model ? args.model : null,
                isolation: typeof args.isolation === 'string' && args.isolation ? args.isolation : null,
                sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
                fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, globalSkillsDir, depth, onCheckpoint, onBeforeCompact, mcp,
              });
              result = swarmLib.capLaneReport(sub.text);
            } else {
              result = await execTool(call.name, args, { cwd, signal, readCache: cache, fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, mcp, todosState: todos, onBashOutput: (chunk) => { if (typeof r.toolOutput === 'function') r.toolOutput(chunk); }, allowSecretPaths: category === 'rahasia' ? (call.name === 'multi_edit' && Array.isArray(args.edits) ? args.edits.map(e => e && e.path).filter(Boolean) : [args.path]) : [], ...skillCtx }); // signal: Ctrl+C membunuh proses bash anak (T2)
            }
          } catch (e) {
            // Abort (Ctrl+C di tengah subagent) jadi hasil tool supaya
            // riwayat tool_calls tetap berpasangan; kepala loop tool
            // berikutnya / request berikut yang membatalkan giliran.
            result = e && e.name === 'AbortError'
              ? 'Dibatalkan oleh user (Ctrl+C) — tool/subagent dihentikan.'
              : '✗ ' + e.message;
          }
          if (!copy.toolResultIsError(result) && oldContent !== undefined && oldContentKnown &&
              (call.name === 'write_file' || call.name === 'edit_file')) {
            // Hash isi SETELAH penulisan dicatat untuk cek konflik /undo.
            let newContent = null;
            try { newContent = readGuardedFile(cwd, args.path, 'utf8'); } catch {}
            try { pushUndo(cwd, args.path, oldContent, newContent); } catch {}
            if (!turnPreImages.has(args.path)) turnPreImages.set(args.path, oldContent);
            try { const d = diffStat(oldContent, newContent); turnChangedLines += d.add + d.del; } catch {}
          }
          if (!copy.toolResultIsError(result) && call.name === 'multi_edit' && multiEdits) {
            for (const entry of multiEdits) {
              try { pushUndo(cwd, entry.path, entry.oldContent, entry.newContent); } catch {}
              if (!turnPreImages.has(entry.path)) turnPreImages.set(entry.path, entry.oldContent);
              try { const d = diffStat(entry.oldContent, entry.newContent); turnChangedLines += d.add + d.del; } catch {}
            }
          }
        }
        if (executed && !oldContentKnown && !copy.toolResultIsError(result)) {
          hookNoteList.push(`isi lama ${args.path} tidak terbaca sebelum ditulis — undo/checkpoint untuk edit ini tidak dicatat (supaya undo tidak menghapus file lama)`);
        }
        // Rule path-scoped (v0.26.0): tool yang benar-benar jalan dan
        // menyentuh file cocok menyeret rule-nya ke hasil tool — model
        // membacanya sebelum langkah berikut (mis. sebelum mengedit file
        // yang baru dibaca). Sekali per sesi per rule; yang ditolak gate
        // tidak menyentuh apa pun, jadi tidak menyuntikkan.
        const displayResult = result; // tree menampilkan hasil asli, tanpa blok rule
        if (executed && !spawnResults.has(ci)) {
          // Hook PostToolUse (v0.27.0): hanya tool yang benar-benar
          // jalan; error/timeout hook = catatan, hasil tool utuh.
          const post = await hooksLib.runHooks(hooks, 'PostToolUse',
            { tool: call.name, args, session_id: sessId, mode: gate && gate.mode, result: String(displayResult), is_error: copy.toolResultIsError(displayResult) }, { cwd, signal });
          hookNoteList.push(...hookNotes('PostToolUse', post.results));
        }
        // Temuan 18: suntik hanya sesudah tool SUKSES. Tool yang
        // gagal (✗/Ditolak) tidak menyentuh file secara sah —
        // menyuntik di situ menandai rule "sudah" untuk sesi dan
        // menanamnya permanen di riwayat padahal belum berlaku.
        if (executed && !copy.toolResultIsError(displayResult)) {
          for (const touched of rulesLib.toolTouchedPaths(call.name, args)) {
            for (const rule of rulesLib.rulesForPath(rulesState.result, touched, injectedRules, cwd)) {
              injectedRules.add(rule.name);
              result = String(result) + rulesLib.ruleInjectionText(rule, touched, cwd);
            }
          }
        }
        const isErr = copy.toolResultIsError(displayResult);
        // Efek tool dicatat per batch (temuan 59): bila batas langkah
        // mentok sesudah batch ini, efeknya dilaporkan eksplisit —
        // bukan hilang karena model tidak sempat melihat hasilnya.
        if (ci === 0) lastToolEffects = [];
        lastToolEffects.push({
          name: call.name, ok: !isErr,
          snippet: String(displayResult).replace(/\s+/g, ' ').trim().slice(0, 120),
        });
        turnToolEffects.push({ name: call.name, ok: !isErr });
        // meta.oldContent: isi file sebelum write/edit (snapshot undo di
        // atas) — dipakai renderer untuk anak ringkasan "+n −n baris".
        r.toolResult(call.name, displayResult, isErr, args, { oldContent, oldContentUnknown: !oldContentKnown, multiEdits, live: liveAnnounced,
          durationMs: parallelDurations.has(ci) ? parallelDurations.get(ci) : spawnDurations.has(ci) ? spawnDurations.get(ci) : undefined });
        messages.push({ role: 'tool', tool_call_id: call._id, content: String(result) });
        progress();
      }
      // Jatah langkah habis dan respons terakhir masih berisi tool calls:
      // interaktif -> tanya lanjut (jatah +limit), non-interaktif -> berhenti.
      if (steps >= budget) {
        let lanjut = false;
        if (askContinue && !(signal && signal.aborted)) {
          if (typeof r.flushTree === 'function') r.flushTree(true);
          try { lanjut = !!(await askContinue({ limit, steps, signal })); } catch { lanjut = false; }
        }
        if (lanjut) budget += limit;
        else { limitHit = true; break; }
      }
    }
  } catch (e) {
    turnStatus = e && e.name === 'AbortError' ? 'dibatalkan' : 'gagal';
    maybeAutoCheckpoint();
    if (depth === 0) {
      try {
        const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status: turnStatus }, { cwd });
        hookNoteList.push(...hookNotes('Stop', stop.results));
      } catch {}
      emitNotes(r, out, hookNoteList);
    } else {
      for (const n of hookNoteList) if (typeof r.note === 'function') r.note(n);
    }
    r.setStatus('idle');
    throw e;
  }
  // Temuan 59: batas langkah = maks `limit` langkah yang boleh
  // memanggil tool. Mentok sesudah batch tool terakhir TIDAK berhenti
  // diam: efek tool terakhir dilaporkan, lalu satu langkah penutup
  // TANPA tool diminta supaya model merangkum apa yang sudah terjadi
  // dan apa yang belum selesai (langkah penutup ini di luar jatah
  // tool, tercatat di /cost seperti request biasa). Penutup gagal /
  // kosong / tetap minta tool = dicatat jujur, tidak dikarang.
  if (limitHit) {
    const effects = lastToolEffects.length
      ? lastToolEffects.map(e => `${e.name} ${e.ok ? '✓' : '✗'} ${e.snippet}`).join('; ')
      : '(tidak ada tool pada langkah terakhir)';
    const note = `Batas ${limit} langkah tercapai — tugas dihentikan di tengah jalan. Tool terakhir: ${effects}`;
    if (typeof r.addChat === 'function') r.addChat('system', note);
    else if (typeof r.note === 'function') r.note(note);
    else out.write(dimNote(out, '[' + note + ']') + '\n');
    const budgetSt = resilience.budgetStatus(stats.total, cfg.tokenBudget);
    if (budgetSt && budgetSt.level === 'habis' && !budgetGuard.overridden && !(signal && signal.aborted)) {
      const cn = `[penutup batas langkah] dilewati: budget token sesi habis (${resilience.formatBudgetLine(stats.total, cfg.tokenBudget)}) — ringkasan penutup tidak diminta supaya tidak boros, efek tool terakhir di atas adalah laporan terakhirnya.`;
      if (typeof r.addChat === 'function') r.addChat('system', cn);
      else if (typeof r.note === 'function') r.note(cn);
      else out.write(dimNote(out, cn) + '\n');
    } else if (!(signal && signal.aborted)) {
      messages.push({
        role: 'user',
        content: `[Sistem: batas ${limit} langkah tercapai dan tugas dihentikan di tengah jalan. ` +
          `Hasil tool terakhir sudah ada di riwayat di atas (${effects}). ` +
          'Beri ringkasan penutup singkat: apa yang sudah selesai/berubah, apa yang belum, dan langkah berikutnya yang disarankan. Jangan memanggil tool.]',
      });
      steps++;
      r.beginResponse();
      let closingNote = null;
      try {
        const res = await streamChat(turnCfg, pruneForRequest(messages).messages, { signal, retryMax: 0, onFailover: ({ from, to, fromModel, toModel, reason, combo }) => emitNotes(r, out, [combo ? `combo ${combo}: ${from}/${fromModel} gangguan (${reason}) — pindah ke anggota berikut ${to}/${toModel} untuk langkah penutup` : `failover: provider ${from} gangguan (${reason}) — pindah ke ${to} (model ${toModel}) untuk langkah penutup; provider aktif config tetap ${cfg.provider || from}`]), onText: t => r.text(t), toolDefs: [], onPhase: (kind, info) => { if (r.providerPhase) { try { r.providerPhase(kind, info); } catch {} } }, onRetry: (info) => { if (typeof r.retryNote === 'function') { try { r.retryNote(info); return; } catch {} } emitNotes(r, out, [`provider gangguan sementara${info.status ? ' (HTTP ' + info.status + ')' : ' (jaringan)'} — coba lagi ${info.attempt}/${info.maxRetries} dalam ${copy.fmtDurationMs(info.delayMs)}`]); } });
        if (res.usage) { lastUsage = res.usage; if (r.usageDelta) r.usageDelta(res.usage); }
        if (res.servedCfg) turnCfg = res.servedCfg;
        costLib.recordCost(stats, turnCfg, res.usage, {
          input: costLib.estimateRequestInputTokens(pruneForRequest(messages).messages, []),
          output: Math.ceil(((res.content || '').length + (res.reasoning || '').length) / 4),
        }, costLabel);
        let content = res.content;
        const fb = (res.reasoning && res.reasoning.trim()) ? res.reasoning : (res.strippedThink || '');
        if (!content && fb.trim()) {
          content = fb;
          if (r.reasoningFallback) r.reasoningFallback(content);
        }
        r.endResponse();
        if (content) messages.push({ role: 'assistant', content });
        else closingNote = 'langkah penutup membalas kosong — ringkasan penutup tidak ada, efek tool terakhir di atas adalah laporan terakhirnya';
        if (res.toolCalls && res.toolCalls.length) {
          closingNote = (closingNote ? closingNote + '; ' : '') +
            `model tetap meminta ${res.toolCalls.length} tool pada langkah penutup — permintaan itu diabaikan, tidak dijalankan`;
        }
        if (res.truncated) closingNote = (closingNote ? closingNote + '; ' : '') + 'ringkasan penutup terpotong batas token output (finish_reason=length) — belum tentu utuh';
      } catch (e) {
        try { r.endResponse(); } catch {}
        closingNote = e && e.name === 'AbortError'
          ? 'langkah penutup dibatalkan (Ctrl+C) — ringkasan penutup tidak ada'
          : `langkah penutup gagal (${e.message}) — ringkasan penutup tidak ada, efek tool terakhir di atas adalah laporan terakhirnya`;
      }
      if (closingNote) {
        const cn = `[penutup batas langkah] ${closingNote}.`;
        if (typeof r.addChat === 'function') r.addChat('system', cn);
        else if (typeof r.note === 'function') r.note(cn);
        else out.write(dimNote(out, cn) + '\n');
      }
    }
  }
  maybeAutoCheckpoint();
  if (depth === 0) {
    // Hook Stop (v0.27.0) di akhir giliran induk; catatan hook
    // error/timeout giliran ini ditampilkan jujur sebelum kotak selesai.
    try {
      const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status: limitHit ? 'batas-langkah' : turnStatus }, { cwd });
      hookNoteList.push(...hookNotes('Stop', stop.results));
    } catch {}
    emitNotes(r, out, hookNoteList);
  } else {
    for (const n of hookNoteList) if (typeof r.note === 'function') r.note(n);
  }
  await r.usage(lastUsage || {}, turnCfg, { messageCount: messages.filter(m => m.role !== 'system').length, sessionTotal: stats.total, steps, durationMs: Date.now() - turnT0 });
  return messages;
}

module.exports = { streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, autoCompactMessages, autoCompactSplit, hasImageParts, stripImageParts, isVisionReject, systemPrompt, checkPermission, toolCategory, ensureExecutionTrust, runTurn, spawnSubagent, runDelegatedTurn, NullRenderer, listModels, fetchModels, parseModelsResponse, splitForCompact, buildCompacted, historyStats, summarizeHistory, runBash, briefArgs, LinearRenderer, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffDataList, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, clipStyledMiddle, splitLines, formatTree, summarizeTreeItems, writingFrame, writeLineTotal, writingShown, ThinkStripper, stripThinkBlocks, DIM, BOLD, RESET, CYAN };
