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
const { resolveContextWindow } = require('./config');
const contextLib = require('./context');
const { fetchProvider, streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, ThinkStripper, stripThinkBlocks, parseModelsResponse, fetchModels, listModels } = require('./agent-transport');
const { toolCategory, autoFor, checkPermission } = require('./agent-permission');
const { LinearRenderer, briefArgs, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffDataList, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, splitLines, formatTree, writingFrame, writeLineTotal, writingShown } = require('./agent-render');
const resilience = require('./resilience');
const { redactUrlsInText } = require('./redact');
const subagentLib = require('./agent-subagent');
const { NullRenderer } = subagentLib;
const DIM = '\x1b[2m', BOLD = '\x1b[1m', RESET = '\x1b[0m', CYAN = '\x1b[36m';

// skillsResult (opsional): hasil discoverSkills — indeks ringkas nama +
// deskripsi masuk system prompt (progressive disclosure v0.18.0), isi
// penuh skill dimuat on-demand lewat tool load_skill.
function systemPrompt(cwd, skillsResult = null, opts = {}) {
  // Instruksi project AGENTS.md/KEYA.md = prompt pihak ketiga: hanya
  // dimuat bila terpercaya per hash (lib/trust, /trust instruksi/<file>),
  // maks 64KB per file. Pemanggil boleh menyerahkan blok siap pakai
  // lewat opts.instructionsText; tanpa itu cek trust sendiri di sini
  // (opts.home untuk isolasi test). Belum dipercaya = tidak dimuat.
  const extra = opts.instructionsText !== undefined
    ? String(opts.instructionsText || '')
    : trustLib.projectInstructionsText(cwd, { home: opts.home });
  return [
    'Kamu Agentic Keya, coding agent di terminal. Kerja di direktori project saat ini.',
    'Aturan: baca file dulu sebelum edit; edit minimal dan tepat sasaran; jangan mengarang isi file;',
    'pakai tools untuk semua aksi file/shell; setelah mengubah kode, verifikasi pakai bash (mis. node --check, test).',
    'Untuk tugas multi-langkah, catat rencana dengan tool todo (persisten antar sesi untuk project ini) dan perbarui statusnya tiap langkah selesai; todo tersisa dari sesi sebelumnya yang tercantum di prompt ini adalah pekerjaan yang belum tuntas. Mengubah beberapa file yang saling terkait: pakai multi_edit (atomik, satu izin) daripada edit_file beruntun. Hasil write/edit/multi_edit menyertakan diagnostik sintaks JS/JSON — perbaiki dulu bila rusak.',
    'Jawab ringkas dalam Bahasa Indonesia kecuali kode/istilah teknis. Kalau tugas selesai, rangkum perubahan + hasil verifikasi.',
    // Pertanyaan pilihan (v0.22.0): keputusan milik user ditanyakan lewat
    // menu centang/radio, bukan ditebak; yang bisa diputuskan sendiri
    // atau dicari lewat tool jangan ditanyakan.
    'Bila ada keputusan yang memang milik user (pilihan fitur, pendekatan, konfirmasi arah), tanya lewat tool ask_user: satu pertanyaan per panggilan, opsi konkret 2-8, multi:true hanya bila jawabannya memang boleh lebih dari satu. Jangan pakai ask_user untuk hal yang bisa kamu putuskan sendiri atau cari lewat tool lain. Bila user membatalkan / tidak ada terminal interaktif, lanjutkan tanpa mengarang jawaban user.',
    // Akses internet (v0.19.0): model harus tahu dia PUNYA tool web —
    // tanpa baris ini model menjawab "tidak punya akses internet".
    opts.webSearch === false ? '' :
      'Kamu PUNYA akses internet lewat tool web_search (cari di web) dan web_fetch (ambil isi halaman). ' +
      'Gunakan untuk info terkini, dokumentasi, atau mencari sumber skill/repo yang diminta user. ' +
      'Kutip URL sumber dalam jawabanmu. Bila tool web gagal, laporkan kegagalannya apa adanya — jangan mengarang hasil pencarian.',
    skillsLib.skillIndexPrompt(skillsResult),
    // Subagent (v0.27.0): delegasi tugas mandiri lewat spawn_agent;
    // indeks agent terpercaya dari pemanggil (opts.agentsText).
    opts.spawnAgent === false ? '' :
      'Kamu bisa mendelegasikan tugas mandiri ke subagent lewat tool spawn_agent (konteks bersih, hasil balik laporan akhir saja). Pakai untuk review/riset/cek yang berdiri sendiri; beri tugas yang lengkap karena anak tidak melihat percakapan ini.',
    opts.agentsText || '',
    // Rules selalu-aktif (v0.26.0): blok siap pakai dari lib/rules
    // (hanya rule terpercaya/global tanpa paths; pemanggil yang
    // menemukan + menyaringnya, di sini tinggal ditempel).
    opts.rulesText || '',
    extra,
  ].filter(Boolean).join('\n');
}

function makeAbortError() {
  const e = new Error('Dibatalkan oleh user');
  e.name = 'AbortError';
  return e;
}

// Satu giliran agent: loop chat -> tool -> chat sampai tidak ada tool call lagi.
// Batas langkah (v0.15.0): default 50 (cfg.maxSteps / opts.maxSteps, clamp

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
  const msg = String((e && e.message) || e);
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
      notes.push(`hook ${event} [${r.source}] timeout ${r.timeout}d (${r.command}) — sesi lanjut, tidak memblokir`);
    }
  }
  return notes;
}
function emitNotes(r, out, notes) {
  for (const n of notes || []) {
    if (r && typeof r.note === 'function') r.note(n);
    else if (r && typeof r.addChat === 'function') r.addChat('system', '[' + n + ']');
    else if (out) out.write(DIM + '[' + n + ']' + RESET + '\n');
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
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines });
  const stats = sessionStats || costLib.newCostStats();
  if (!stats.byKey) stats.byKey = {};
  let hooks = hooksResult || hooksLib.discoverHooks({ cwd, home });
  const hState = hookState || {};
  const sessId = sessionId || randomUUID();
  const turnT0 = Date.now();
  let status = 'selesai';
  r.setStatus('berpikir');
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


// Auto-compact (temuan 27): konteks mendekati batas window yang
// diketahui (>=85% estimasi) atau provider menolak karena konteks
// penuh -> riwayat lama diringkas otomatis SEKALI per giliran lalu
// giliran lanjut; user diberi tahu jujur, tidak loop. Window tidak
// diketahui = persen tidak dikarang, hanya jalur error provider.
// Return true bila riwayat benar-benar diganti ringkasan.
function autoCompactSplit(messages) {
  const split = splitForCompact(messages);
  if (split) return split;
  // Cadangan: <=2 giliran tapi isinya raksasa (mis. hasil tool besar
  // di giliran berjalan). Ringkas semua kecuali giliran user terakhir
  // utuh (rantai tool giliran berjalan tidak yatim).
  const system = messages.filter(m => m && m.role === 'system');
  const rest = messages.filter(m => m && m.role !== 'system');
  let lastUser = -1;
  rest.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  if (lastUser <= 0) return null;
  return { system, head: rest.slice(0, lastUser), tail: rest.slice(lastUser) };
}
async function autoCompactMessages(cfg, messages, { signal, toolDefs, onBeforeCompact, note, reason, onFailover, onServed } = {}) {
  if (cfg.autoCompact === false) return false;
  const split = autoCompactSplit(messages);
  if (!split || !split.head.length) return false;
  const before = messages.length;
  const summary = await summarizeHistory(cfg, split.head, { signal, onFailover, onServed });
  if (!summary || !summary.trim()) return false;
  let backup = null;
  if (typeof onBeforeCompact === 'function') {
    try { backup = onBeforeCompact(messages); } catch {}
  }
  const compacted = [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh auto-compact]\n' + summary.trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
  messages.splice(0, messages.length, ...compacted);
  if (typeof note === 'function') {
    note(`auto-compact: ${reason || 'konteks mendekati batas'} — riwayat lama diringkas otomatis (${before} → ${messages.length} pesan) dan giliran dilanjutkan` +
      (backup ? ` · backup riwayat penuh: ${backup}` : ''));
  }
  return true;
}
function contextUsagePercent(cfg, messages, toolDefs) {
  const win = resolveContextWindow(cfg) ||
    (Number(cfg.contextWindow) > 0 ? Math.floor(Number(cfg.contextWindow)) : null);
  if (!win) return null;
  const a = contextLib.analyzeContext({ messages, contextWindow: win, toolDefs: toolDefs || null });
  return a.percent;
}

// 1-500). Mentok + model masih minta tool + opts.askContinue ada (REPL/TUI
// interaktif) -> tanya user; lanjut = jatah ditambah sebesar batas lagi.
// Berhenti (ditolak/tanpa askContinue) = efek tool terakhir dilaporkan +
// satu langkah penutup tanpa tool untuk ringkasan (temuan 59).
// opts.readCache: Map deteksi baca-ulang read_file lintas giliran (sesi).
async function runTurn(cfg, messages, { cwd, gate, signal, out = process.stdout, renderer, sessionStats, maxSteps, askContinue, askBudgetContinue = null, onProgress = null, readCache, skills, globalSkillsDir, skillCache, onSkillsChanged, fetchImpl, webEndpoints, askUser, jobs, rulesResult, ruleInjected, home, depth = 0, toolAllowlist = null, costLabel = null, sessionId, hookState, hooksResult, onCheckpoint, onBeforeCompact = null, mcp = null, todosState = null } = {}) {
  // Belum ada provider: jangan pernah menghubungi alamat contoh
  // seolah konfigurasi pengguna (temuan 3).
  if (cfg && cfg.providerConfigured === false) throw new Error(copy.NO_PROVIDER_TEXT);
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines });
  const stats = sessionStats || costLib.newCostStats(); // total + rincian token sesi (lintas giliran bila objek dibagi pemanggil)
  if (!stats.byKey) stats.byKey = {};
  const limitRaw = Math.floor(Number(maxSteps != null ? maxSteps : cfg.maxSteps));
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(500, limitRaw) : 50;
  const cache = readCache instanceof Map ? readCache : new Map();
  const todos = todosState && typeof todosState === 'object' ? todosState : { items: [] };
  // Failover (v0.33.0): turnCfg = provider yang melayani giliran
  // ini; cfg + activeProvider config tidak pernah diubah.
  let turnCfg = cfg;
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
      else out.write(DIM + note + RESET + '\n');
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
    let autoCompactTried = false; // sekali per giliran, tidak loop (temuan 27)
    const noteTurn = (text) => emitNotes(r, out, [text]);
    const onRetry = ({ attempt, maxRetries, delayMs, status }) => {
      noteTurn(`provider gangguan sementara${status ? ' (HTTP ' + status + ')' : ' (jaringan)'} — coba lagi ${attempt}/${maxRetries} dalam ${copy.fmtDurationMs(delayMs)}`);
    };
    // Catatan failover jujur: dari mana ke mana + kenapa.
    const onFailover = ({ from, to, toModel, reason }) => {
      noteTurn(`failover: provider ${from} gangguan (${reason}) sesudah retry habis — pindah ke ${to} (model ${toModel}) untuk sisa giliran ini; provider aktif config tetap ${cfg.provider || from}`);
    };
    const adoptServed = (servedCfg) => {
      if (servedCfg && servedCfg !== turnCfg) {
        turnCfg = servedCfg;
        if ('_model' in r) r._model = turnCfg.model;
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
        if (autoCompactTried) return;
        try {
          const did = await autoCompactMessages(turnCfg, messages, {
            signal, toolDefs, onBeforeCompact, note: noteTurn, onFailover, onServed: adoptServed,
            reason: 'budget token menipis (kompresi agresif; ringkasannya sendiri memakai token sekali)',
          });
          if (did) autoCompactTried = true;
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          noteTurn(`kompresi agresif budget gagal (${e.message}) — lanjut dengan riwayat utuh`);
        }
      },
    });
    const checkBudget = () => budgetGuard.check();
    for (;;) {
      steps++;
      await checkBudget();
      r.beginResponse();
      let res;
      const sentImages = hasImageParts(messages);
      // Auto-compact preventif: estimasi >=85% window yang diketahui.
      if (!autoCompactTried && !(signal && signal.aborted)) {
        const pct = contextUsagePercent(turnCfg, messages, toolDefs);
        if (pct != null && pct >= 85) {
          autoCompactTried = true;
          try {
            await autoCompactMessages(turnCfg, messages, {
              signal, toolDefs, onBeforeCompact, note: noteTurn, onFailover, onServed: adoptServed,
              reason: `konteks ~${Math.round(pct)}% dari window`,
            });
          } catch (e) {
            if (e && e.name === 'AbortError') throw e;
            noteTurn(`auto-compact gagal (${e.message}) — lanjut dengan riwayat utuh`);
          }
        }
      }
      try {
        res = await streamChat(turnCfg, messages, { signal, onText: t => r.text(t), toolDefs, onRetry, onFailover });
      } catch (e) {
        // Provider menolak karena konteks penuh: ringkas sekali lalu
        // ulangi request yang sama (temuan 27). Gagal ringkas / masih
        // penuh = error aslinya yang dilaporkan, tidak loop.
        if (!autoCompactTried && isContextFullError(e) &&
            !(signal && signal.aborted) && e.name !== 'AbortError') {
          autoCompactTried = true;
          let compacted = false;
          try {
            compacted = await autoCompactMessages(turnCfg, messages, {
              signal, toolDefs, onBeforeCompact, note: noteTurn, onFailover, onServed: adoptServed,
              reason: 'provider menolak karena konteks penuh',
            });
          } catch (ce) {
            if (ce && ce.name === 'AbortError') throw ce;
            noteTurn(`auto-compact gagal (${ce.message}) — riwayat tidak berubah`);
          }
          if (compacted) {
            try {
              res = await streamChat(turnCfg, messages, { signal, onText: t => r.text(t), toolDefs, onRetry, onFailover });
            } catch (e2) {
              try { r.endResponse(); } catch {}
              if (sentImages) stripImageParts(messages);
              throw e2;
            }
          } else {
            try { r.endResponse(); } catch {}
            if (sentImages) stripImageParts(messages);
            throw e;
          }
        } else {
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
      // /cost (v0.25.0): usage asli bila ada, perkiraan char/4 bila tidak.
      costLib.recordCost(stats, turnCfg, usage, {
        input: Math.ceil(messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0) / 4),
        output: Math.ceil(((content || '').length + (res.reasoning || '').length) / 4),
      }, costLabel);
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
            try {
              const result = await execTool(item.call.name, item.args, {
                cwd, signal, readCache: cache, fetchImpl, webEndpoints,
                askUser: askUser || gate.askUser, jobs, mcp,
                allowSecretPaths: [], ...skillCtx,
              });
              parallelResults.set(item.k, String(result));
            } catch (e) {
              parallelResults.set(item.k, e && e.name === 'AbortError'
                ? 'Dibatalkan oleh user (Ctrl+C) — tool/subagent dihentikan.'
                : '✗ ' + e.message);
            }
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
      };
      for (let ci = 0; ci < calls.length; ci++) {
        const call = calls[ci];
        // Audit T1: sinyal abort dicek di kepala loop tool DAN sebelum
        // prompt izin — sesudah Ctrl+C tidak ada tool berikutnya yang
        // dieksekusi dan tidak ada prompt izin baru yang muncul.
        if (signal && signal.aborted) { cancelRest(ci); throw makeAbortError(); }
        if (!parallelTried.has(ci)) await runParallelRun(ci);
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
        r.toolStart(call.name, args, { willAsk, phase: isAsk ? 'menunggu jawaban' : undefined });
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
        } else if (!allowedTools.has(call.name)) {
          // Allowlist/kedalaman ditegakkan di eksekusi: model anak yang
          // tetap memanggil spawn_agent / tool di luar allowlist ditolak.
          result = gate && gate.mode === 'plan' && call.name.indexOf('mcp__') === 0
            ? 'Ditolak: mode plan (hanya baca) — tool MCP ' + call.name +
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
        else if (parallelResults.has(ci)) {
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
            if (call.name === 'spawn_agent') {
              // Subagent (v0.27.0): runTurn anak konteks bersih; hasil
              // balik laporan akhir + ringkasan saja.
              const sub = await spawnSubagent({
                cfg: turnCfg, cwd, gate, signal, home,
                agentName: typeof args.agent === 'string' && args.agent ? args.agent : null,
                task: args.task, model: typeof args.model === 'string' && args.model ? args.model : null,
                isolation: typeof args.isolation === 'string' && args.isolation ? args.isolation : null,
                sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
                fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, globalSkillsDir, depth, onCheckpoint, onBeforeCompact, mcp,
              });
              result = sub.text;
            } else {
              result = await execTool(call.name, args, { cwd, signal, readCache: cache, fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, mcp, todosState: todos, allowSecretPaths: category === 'rahasia' ? (call.name === 'multi_edit' && Array.isArray(args.edits) ? args.edits.map(e => e && e.path).filter(Boolean) : [args.path]) : [], ...skillCtx }); // signal: Ctrl+C membunuh proses bash anak (T2)
            }
          } catch (e) {
            // Abort (Ctrl+C di tengah subagent) jadi hasil tool supaya
            // riwayat tool_calls tetap berpasangan; kepala loop tool
            // berikutnya / request berikut yang membatalkan giliran.
            result = e && e.name === 'AbortError'
              ? 'Dibatalkan oleh user (Ctrl+C) — tool/subagent dihentikan.'
              : '✗ ' + e.message;
          }
          if (!/^(✗|Error|Ditolak)/.test(String(result)) && oldContent !== undefined && oldContentKnown &&
              (call.name === 'write_file' || call.name === 'edit_file')) {
            // Hash isi SETELAH penulisan dicatat untuk cek konflik /undo.
            let newContent = null;
            try { newContent = readGuardedFile(cwd, args.path, 'utf8'); } catch {}
            try { pushUndo(cwd, args.path, oldContent, newContent); } catch {}
            if (!turnPreImages.has(args.path)) turnPreImages.set(args.path, oldContent);
            try { const d = diffStat(oldContent, newContent); turnChangedLines += d.add + d.del; } catch {}
          }
          if (!/^(✗|Error|Ditolak)/.test(String(result)) && call.name === 'multi_edit' && multiEdits) {
            for (const entry of multiEdits) {
              try { pushUndo(cwd, entry.path, entry.oldContent, entry.newContent); } catch {}
              if (!turnPreImages.has(entry.path)) turnPreImages.set(entry.path, entry.oldContent);
              try { const d = diffStat(entry.oldContent, entry.newContent); turnChangedLines += d.add + d.del; } catch {}
            }
          }
        }
        if (executed && !oldContentKnown && !/^(✗|Error|Ditolak)/.test(String(result))) {
          hookNoteList.push(`isi lama ${args.path} tidak terbaca sebelum ditulis — undo/checkpoint untuk edit ini tidak dicatat (supaya undo tidak menghapus file lama)`);
        }
        // Rule path-scoped (v0.26.0): tool yang benar-benar jalan dan
        // menyentuh file cocok menyeret rule-nya ke hasil tool — model
        // membacanya sebelum langkah berikut (mis. sebelum mengedit file
        // yang baru dibaca). Sekali per sesi per rule; yang ditolak gate
        // tidak menyentuh apa pun, jadi tidak menyuntikkan.
        const displayResult = result; // tree menampilkan hasil asli, tanpa blok rule
        if (executed) {
          // Hook PostToolUse (v0.27.0): hanya tool yang benar-benar
          // jalan; error/timeout hook = catatan, hasil tool utuh.
          const post = await hooksLib.runHooks(hooks, 'PostToolUse',
            { tool: call.name, args, session_id: sessId, mode: gate && gate.mode, result: String(displayResult), is_error: /^(✗|Error|Ditolak)/.test(String(displayResult)) }, { cwd, signal });
          hookNoteList.push(...hookNotes('PostToolUse', post.results));
        }
        // Temuan 18: suntik hanya sesudah tool SUKSES. Tool yang
        // gagal (✗/Ditolak) tidak menyentuh file secara sah —
        // menyuntik di situ menandai rule "sudah" untuk sesi dan
        // menanamnya permanen di riwayat padahal belum berlaku.
        if (executed && !/^(✗|Error|Ditolak)/.test(String(displayResult))) {
          for (const touched of rulesLib.toolTouchedPaths(call.name, args)) {
            for (const rule of rulesLib.rulesForPath(rulesState.result, touched, injectedRules, cwd)) {
              injectedRules.add(rule.name);
              result = String(result) + rulesLib.ruleInjectionText(rule, touched, cwd);
            }
          }
        }
        const isErr = /^(✗|Error|Ditolak)/.test(String(displayResult));
        // Efek tool dicatat per batch (temuan 59): bila batas langkah
        // mentok sesudah batch ini, efeknya dilaporkan eksplisit —
        // bukan hilang karena model tidak sempat melihat hasilnya.
        if (ci === 0) lastToolEffects = [];
        lastToolEffects.push({
          name: call.name, ok: !isErr,
          snippet: String(displayResult).replace(/\s+/g, ' ').trim().slice(0, 120),
        });
        // meta.oldContent: isi file sebelum write/edit (snapshot undo di
        // atas) — dipakai renderer untuk anak ringkasan "+n −n baris".
        r.toolResult(call.name, displayResult, isErr, args, { oldContent, oldContentUnknown: !oldContentKnown, multiEdits });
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
    else out.write(DIM + '[' + note + ']' + RESET + '\n');
    const budgetSt = resilience.budgetStatus(stats.total, cfg.tokenBudget);
    if (budgetSt && budgetSt.level === 'habis' && !budgetGuard.overridden && !(signal && signal.aborted)) {
      const cn = `[penutup batas langkah] dilewati: budget token sesi habis (${resilience.formatBudgetLine(stats.total, cfg.tokenBudget)}) — ringkasan penutup tidak diminta supaya tidak boros, efek tool terakhir di atas adalah laporan terakhirnya.`;
      if (typeof r.addChat === 'function') r.addChat('system', cn);
      else if (typeof r.note === 'function') r.note(cn);
      else out.write(DIM + cn + RESET + '\n');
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
        const res = await streamChat(turnCfg, messages, { signal, retryMax: 0, onFailover: ({ from, to, toModel, reason }) => emitNotes(r, out, [`failover: provider ${from} gangguan (${reason}) — pindah ke ${to} (model ${toModel}) untuk langkah penutup; provider aktif config tetap ${cfg.provider || from}`]), onText: t => r.text(t), toolDefs: [], onRetry: ({ attempt, maxRetries, delayMs, status }) => emitNotes(r, out, [`provider gangguan sementara${status ? ' (HTTP ' + status + ')' : ' (jaringan)'} — coba lagi ${attempt}/${maxRetries} dalam ${copy.fmtDurationMs(delayMs)}`]) });
        if (res.usage) { lastUsage = res.usage; if (r.usageDelta) r.usageDelta(res.usage); }
        if (res.servedCfg) turnCfg = res.servedCfg;
        costLib.recordCost(stats, turnCfg, res.usage, {
          input: Math.ceil(messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0) / 4),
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
        else out.write(DIM + cn + RESET + '\n');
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

// --- /compact (v0.9.0) ---
// Bagi riwayat jadi { system, head, tail }: tail = maksimal 2 giliran
// terakhir UTUH (dipotong di batas pesan user supaya rantai tool tidak
// yatim), head = sisanya yang akan diringkas. Return null bila riwayat
// masih pendek (<= 2 giliran) — tidak ada yang layak diringkas.
function splitForCompact(messages) {
  const system = messages.filter(m => m.role === 'system');
  const rest = messages.filter(m => m.role !== 'system');
  const userIdx = [];
  rest.forEach((m, i) => { if (m.role === 'user') userIdx.push(i); });
  if (userIdx.length <= 2) return null;
  const cut = userIdx[userIdx.length - 2];
  if (cut <= 0) return null;
  return { system, head: rest.slice(0, cut), tail: rest.slice(cut) };
}

// Susun riwayat baru hasil compact: system + pesan ringkasan + ack singkat
// + tail utuh. Helper murni.
function buildCompacted(messages, summary) {
  const split = splitForCompact(messages);
  if (!split) return messages;
  return [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh /compact]\n' + String(summary).trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
}

// Estimasi kasar ukuran riwayat: jumlah pesan non-system + token (~char/4).
function historyStats(messages) {
  let chars = 0, count = 0;
  for (const m of messages) {
    if (m.role === 'system') continue;
    count++;
    if (typeof m.content === 'string') chars += m.content.length;
  }
  return { count, tokens: Math.ceil(chars / 4) };
}

const COMPACT_PROMPT = [
  'Ringkas percakapan antara user dan coding agent berikut ini dalam Bahasa Indonesia.',
  'Pertahankan: tujuan tugas, fakta penting, path file yang dibuat/diubah beserta isinya secara garis besar, keputusan yang sudah diambil, error penting, dan hal yang belum selesai.',
  'Buang: basa-basi, output tool yang panjang (cukup sebut hasilnya), dan pengulangan.',
  'Tulis sebagai catatan padat beberapa paragraf / poin. Jangan menambah informasi baru.',
].join(' ');

// Minta model aktif meringkas head riwayat (non-streaming). Return teks
// ringkasan; error dilempar (pemanggil membatalkan compact tanpa mengubah
// riwayat).
async function summarizeHistory(cfg, head, { signal = null, onFailover = null, onServed = null } = {}) {
  const lines = [];
  // Content parts (gambar): hanya teks + penanda yang masuk transkrip
  // ringkasan — base64 tidak dikirim ulang ke provider (temuan 57).
  const textOf = (content) => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const texts = content.filter(part => part && part.type === 'text').map(part => part.text);
      const n = content.filter(part => part && part.type === 'image_url').length;
      return texts.join('\n') + (n ? `\n[gambar terlampir: ${n} gambar]` : '');
    }
    return '';
  };
  for (const m of head) {
    // Cap per pesan: transkrip ringkasan sendiri tidak boleh
    // melebihi window yang sedang diselamatkan (temuan 27).
    const cap = (t) => t.length > 4000 ? t.slice(0, 4000) + '…[dipotong]' : t;
    if (m.role === 'user') lines.push('USER: ' + cap(textOf(m.content)));
    else if (m.role === 'assistant') {
      let s = 'KEYA: ' + cap(textOf(m.content));
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        s += ' [memanggil tool: ' + m.tool_calls.map(c => (c.function && c.function.name) || '?').join(', ') + ']';
      }
      lines.push(s);
    } else if (m.role === 'tool') lines.push('HASIL TOOL: ' + String(m.content || '').slice(0, 500));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  // Failover ringkasan (v0.33.0): gangguan transien provider utama
  // dicoba ke cadangan berikutnya; error permanen berhenti jujur.
  const candidates = resilience.providerCandidates(cfg);
  let lastError = null;
  try {
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    try {
      const text = await summarizeOnce(cand, lines, ctrl.signal);
      if (typeof onServed === 'function') { try { onServed(cand); } catch {} }
      return text;
    } catch (e) {
      lastError = e;
      const next = candidates[i + 1];
      if (!next || (signal && signal.aborted) || ctrl.signal.aborted ||
          !resilience.isFailoverEligible(e)) throw e;
      if (typeof onFailover === 'function') {
        try {
          onFailover({
            from: cand.provider || '-', to: next.provider || '-',
            fromModel: cand.model, toModel: next.model,
            status: e.status || null, reason: resilience.failoverReason(e),
          });
        } catch {}
      }
    }
  }
  throw lastError;
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onOuterAbort); }
}

async function summarizeOnce(cfg, lines, signal) {
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        messages: [{ role: 'user', content: COMPACT_PROMPT + '\n\n--- TRANSKRIP ---\n' + lines.join('\n') }],
      }),
    });
    // Body (res.text/res.json) dibaca SEBELUM clearTimeout (audit S1):
    // header tiba bukan berarti selesai — body menggantung harus kena
    // timeout yang sama, bukan hang selamanya.
    if (!res.ok) {
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText((await res.text()).slice(0, 300)), { model: cfg.model }));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
      throw err;
    }
    const j = await res.json();
    const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return typeof content === 'string' ? content : '';
}
module.exports = { streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, autoCompactMessages, autoCompactSplit, hasImageParts, stripImageParts, isVisionReject, systemPrompt, checkPermission, toolCategory, ensureExecutionTrust, runTurn, spawnSubagent, runDelegatedTurn, NullRenderer, listModels, fetchModels, parseModelsResponse, splitForCompact, buildCompacted, historyStats, summarizeHistory, runBash, briefArgs, LinearRenderer, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffDataList, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, splitLines, formatTree, writingFrame, writeLineTotal, writingShown, ThinkStripper, stripThinkBlocks, DIM, BOLD, RESET, CYAN };
