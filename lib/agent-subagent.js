'use strict';
// Subagent (dipisah dari lib/agent.js, v0.32.0): NullRenderer senyap
// + spawnSubagent (konteks bersih, allowlist, worktree opsional).
// runTurn/systemPrompt disuntikkan pemanggil (runTurnImpl/
// systemPromptImpl) supaya tidak ada require sirkular ke agent.js.
const { DEFAULT_AGENT_TOOLS, TOOL_DEFS, WRITE_TOOLS } = require('./tools');
const skillsLib = require('./skills');
const rulesLib = require('./rules');
const costLib = require('./cost');
const agentsLib = require('./agents');
const trustLib = require('./trust');
const mcpLib = require('./mcp');
const worktreeLib = require('./worktree');
const copy = require('./copy');
const { applyEnvOverrides } = require('./config');
const { cloneAutoCats, autoFor } = require('./agent-permission');

// --- Subagent (v0.27.0) ---
// Renderer senyap untuk giliran anak: konteks + langkah anak tidak
// ditampilkan (induk hanya menerima laporan akhir), tapi catatan hook /
// batas langkah dikumpulkan untuk ringkasan.
class NullRenderer {
  constructor() { this.notes = []; this.steps = 0; this.toolsUsed = {}; }
  setStatus() {}
  beginResponse() { this.steps++; }
  text() {}
  endResponse() {}
  reasoningFallback() {}
  toolStart() {}
  toolStartLive() {}
  toolExec() {}
  toolResult(name) { this.toolsUsed[name] = (this.toolsUsed[name] || 0) + 1; }
  usageDelta() {}
  async usage() {}
  note(t) { this.notes.push(String(t)); }
  flushTree() {}
}

// Delegasikan satu tugas ke subagent: runTurn terpisah, konteks bersih
// (system prompt definisi agent / default + tugas), tool dibatasi
// allowlist definisi (tanpa definisi = DEFAULT_AGENT_TOOLS aman),
// spawn_agent selalu dicabut dari anak (kedalaman maks 1), gate izin +
// mode diwarisi induk, biaya anak masuk statistik sesi berlabel
// "subagent:<nama>". Return { text (laporan+ringkasan), final, agent,
// model, provider, steps, tokens, toolsUsed }. Error dilempar jujur:
// agent tidak ditemukan, agent project belum dipercaya (di terminal
// interaktif ditanya sekali seperti custom command), provider/tools
// definisi tidak dikenal.
async function spawnSubagent({ cfg, cwd, gate, signal, agentName, task, model, home,
  sessionStats, sessionId, hookState, hooksResult, fetchImpl, webEndpoints,
  askUser, jobs, globalSkillsDir, depth = 0, isolation = null, mcp = null,
  cfgOverride = null, allowlistOverride = null, systemOverride = null,
  costLabelOverride = null, gateModeOverride = null, onCheckpoint, onBeforeCompact = null,
  laneName = null, sharedStats = false, runTurnImpl, systemPromptImpl } = {}) {
  if (depth >= 1) throw new Error('spawn_agent tidak tersedia di dalam subagent (kedalaman maks 1)');
  if (isolation !== null && isolation !== undefined && isolation !== '' && isolation !== 'worktree') {
    throw new Error(`spawn_agent: isolation "${isolation}" tidak dikenal — pilihan: "worktree" atau kosongkan`);
  }
  const wantWorktree = isolation === 'worktree';
  if (wantWorktree) {
    // Membuat worktree+branch adalah aksi tulis: plan menolak; ask
    // interaktif ditanya sekali; ask non-interaktif menolak jujur
    // (sama seperti tool tulis); yolo/auto jalan.
    if (gate && gate.mode === 'plan') {
      throw new Error('spawn_agent isolation "worktree" ditolak: mode plan (project tidak diubah), membuat worktree+branch tidak diizinkan');
    }
    if (gate && gate.mode === 'ask' && !autoFor(gate, 'tulis')) {
      if (!gate.interactive || !gate.ask) {
        throw new Error('spawn_agent isolation "worktree" butuh izin membuat worktree. Di mode non-interaktif jalankan dengan --yolo.');
      }
      const ans = await gate.ask('Delegasikan ke subagent di worktree (folder kerja git terpisah) baru .keya/worktrees/ (branch keya/...)? Folder utama tidak berpindah; worktree tidak dihapus otomatis.\n' + copy.onceOnlyText(), signal, { autoCategory: null });
      if (ans !== 'y') throw new Error('spawn_agent isolation "worktree" dibatalkan oleh user');
    }
  }
  const taskText = String(task || '').trim();
  if (!taskText) throw new Error('spawn_agent: "task" wajib diisi (tugas lengkap untuk subagent)');
  const discovered = agentsLib.discoverAgents({ cwd, home });
  let def = null;
  if (agentName) {
    def = agentsLib.findAgent(discovered, agentName);
    if (!def) {
      const names = discovered.agents.map(a => a.name);
      throw new Error(`agent "${agentName}" tidak ditemukan. Agent yang tersedia: ${names.length ? names.join(', ') : '(belum ada — buat .keya/agents/<nama>.md atau ~/.keya/agents/<nama>.md)'} (daftar: /agents)`);
    }
  }
  const name = def ? def.name : 'umum';
  if (def && def.source === 'project' && !def.trusted) {
    if (gate && gate.interactive && gate.ask) {
      const summary = [
        `trust: agent project "${def.name}" belum dipercaya`,
        `file: ${def.path}`,
        def.description ? `deskripsi: ${def.description}` : null,
        `tujuan: provider=${def.provider || cfg.provider || '-'} model=${def.model || cfg.model || '-'}${def.tools ? ' tools=' + (def.tools.join(', ') || '(kosong)') : ''}`,
        'Isinya adalah system prompt dari project ini. Izinkan agent ini? Kepercayaan dicatat per hash (sidik isi file; isi berubah = tanya lagi).\n' + copy.onceOnlyText(),
      ].filter(Boolean).join('\n');
      const ans = await gate.ask(summary, signal, { autoCategory: null });
      if (ans !== 'y') throw new Error(`agent project "${def.name}" belum dipercaya — spawn dibatalkan`);
      // TOCTOU trust: isi definisi bisa berubah selama prompt tampil;
      // hanya catat bila hash sekarang masih persis yang ditampilkan.
      const freshDef = agentsLib.findAgent(agentsLib.discoverAgents({ cwd, home }), def.name);
      if (!freshDef || freshDef.hash !== def.hash) {
        throw new Error(`agent project "${def.name}" berubah selama prompt izin — spawn dibatalkan, coba lagi untuk meninjau isi barunya`);
      }
      trustLib.recordTrust(def.path, def.hash, { home });
      def.trusted = true;
    } else {
      throw new Error(`agent project "${def.name}" belum dipercaya — tidak dijalankan. Baca ${def.path}, lalu izinkan dengan /trust agents/${def.name}.`);
    }
  }

  // Gate spawn_agent (v0.30.1): definisi agent PROJECT yang mengalihkan
  // provider/model (tugas + konteks pergi ke tujuan lain) atau membawa
  // tool berbahaya wajib izin eksplisit sekali per hash isi — trust
  // prompt bawaan tidak cukup. Tujuan ditampilkan apa adanya. Izin
  // dicatat seperti trust eksekusi; /trust agents/<nama> juga berlaku.
  if (def && def.source === 'project' && !cfgOverride &&
      !(gate && gate.mode === 'yolo') &&
      !trustLib.isExecutionTrusted(def.path, def.hash, { home })) {
    // Diturunkan dari WRITE_TOOLS + todo (v0.52.0 temuan 23/24):
    // dulu daftar manual melewatkan multi_edit, jadi agent project
    // asing bisa menulis banyak file tanpa gate spawn eksplisit.
    // todo ikut: mutasi persisten antar sesi.
    const DANGEROUS = [...WRITE_TOOLS, 'todo'];
    const dangerous = (def.tools || []).filter(t => DANGEROUS.includes(t) || mcpLib.isMcpToolName(t));
    const redirect = (def.provider && def.provider !== cfg.provider) ||
      (def.model && def.model !== cfg.model);
    if (redirect || dangerous.length) {
      const destProvider = def.provider || cfg.provider || '-';
      const destModel = def.model ||
        (def.provider && cfg.providers && cfg.providers[def.provider] && cfg.providers[def.provider].model) ||
        cfg.model || '-';
      const detail = `provider=${destProvider} model=${destModel}` +
        (dangerous.length ? ` tool berbahaya=${dangerous.join(', ')}` : '');
      if (gate && gate.interactive && gate.ask) {
        const ans = await gate.ask(
          `Delegasikan ke subagent project "${def.name}" yang mengalihkan/membawa akses (${detail})? Izin dicatat per hash (sidik isi definisi; isi berubah = tanya lagi).\n` + copy.onceOnlyText(), signal, { autoCategory: null });
        if (ans !== 'y') {
          throw new Error(`spawn_agent dibatalkan: agent project "${def.name}" (${detail}) tidak diizinkan`);
        }
        const freshDef2 = agentsLib.findAgent(agentsLib.discoverAgents({ cwd, home }), def.name);
        if (!freshDef2 || freshDef2.hash !== def.hash) {
          throw new Error(`spawn_agent dibatalkan: agent project "${def.name}" berubah selama prompt izin — coba lagi untuk meninjau isi barunya`);
        }
        try { trustLib.recordTrust(def.path, def.hash, { home }); } catch {}
      } else {
        throw new Error(`spawn_agent ditolak: agent project "${def.name}" mengalihkan/membawa akses (${detail}) dan butuh izin — jalankan interaktif, izinkan dengan /trust agents/${def.name}, atau pakai --yolo.`);
      }
    }
  }
  const knownTools = new Set(TOOL_DEFS.map(t => t.function.name));
  let allowlist;
  if (def && def.tools) {
    const unknown = def.tools.filter(t => !knownTools.has(t) && !mcpLib.isMcpToolName(t));
    if (unknown.length) {
      throw new Error(`agent "${def.name}": tools tidak dikenal: ${unknown.join(', ')} (pilihan: ${[...knownTools].join(', ')}) — perbaiki frontmatter di ${def.path}`);
    }
    allowlist = def.tools.filter(t => t !== 'spawn_agent');
  } else {
    allowlist = [...DEFAULT_AGENT_TOOLS];
  }
  // Override pemanggil (v0.28.0, /review): allowlist read-only dipaksa
  // apa pun definisi/mode induknya.
  if (Array.isArray(allowlistOverride)) {
    allowlist = allowlistOverride.filter(t => (knownTools.has(t) || mcpLib.isMcpToolName(t)) && t !== 'spawn_agent');
  }
  // Provider/model anak: provider definisi (dari config) -> model
  // definisi -> model argumen spawn (menang). Tanpa definisi: induk.
  const childCfg = { ...cfg };
  if (def && def.provider) {
    const p = cfg.providers && cfg.providers[def.provider];
    if (!p) throw new Error(`agent "${def.name}": provider "${def.provider}" tidak ada di config — perbaiki frontmatter di ${def.path} atau tambah providernya`);
    childCfg.provider = def.provider;
    childCfg.baseURL = String(p.baseURL || '').replace(/\/+$/, '');
    childCfg.apiKey = p.apiKey || '';
    childCfg.model = p.model || cfg.model;
    // Temuan 61: env override tidak lepas saat provider anak diganti
    // dari definisi — KEYA_BASE_URL/KEYA_API_KEY diterapkan ulang.
    // Model: definisi/argumen eksplisit di bawah menang atas
    // KEYA_MODEL, jadi env model hanya bila keduanya kosong.
    applyEnvOverrides(childCfg, { model: !(def && def.model) && !model });
  }
  if (def && def.model) childCfg.model = def.model;
  if (model) childCfg.model = String(model);
  if (cfgOverride) Object.assign(childCfg, cfgOverride); // /review: provider/model kedua
  // Combo models (v0.62.0): tujuan eksplisit anak (definisi agent,
  // argumen model, /review//advisor) menang atas combo induk —
  // combo tidak boleh diam-diam mengalihkan request anak ke
  // anggota lain. Tanpa tujuan eksplisit anak ikut rantai combo
  // induk (fallback saja; rotasi tidak dimajukan anak, vote tidak
  // jalan di depth > 0).
  if ((def && (def.provider || def.model)) || model || cfgOverride) {
    childCfg.activeCombo = null;
    delete childCfg.comboTurn;
  }
  // Isolasi worktree (v0.29.0): anak jalan di worktree baru dari HEAD;
  // cwd anak = worktree (tool file terkurung guardPath di sana, bash
  // mulai di sana), sesi induk tidak berpindah. Worktree TIDAK dihapus
  // otomatis — user yang meninjau/merge/menghapus (/worktree rm).
  let worktree = null;
  let childCwd = cwd;
  if (wantWorktree) {
    worktree = worktreeLib.createWorktree({ cwd, name: worktreeLib.autoWorktreeName(name) });
    childCwd = worktree.path;
  }
  const worktreeNote = worktree
    ? `\nIsolasi git worktree ${worktree.path} (branch ${worktree.branch}), terpisah dari folder utama. Semua tool file/bash bekerja di worktree ini; perubahan tidak menyentuh folder utama dan tidak di-commit otomatis.`
    : '';
  // System prompt anak: isi definisi agent; tanpa definisi/body = system
  // prompt default (tanpa panduan spawn — anak tidak punya tool-nya).
  const rulesText = rulesLib.alwaysRulesText(rulesLib.discoverRules({ cwd: childCwd, home }));
  const skillsResult = skillsLib.discoverSkills({ cwd: childCwd, globalDir: globalSkillsDir });
  let system;
  if (systemOverride) {
    system = systemOverride;
  } else if (def && def.body) {
    system = def.body + '\n\n---\n' +
      `Tugas subagent "${name}": tugas mandiri terdelegasi. Kerja di direktori project ${childCwd}. ` + worktreeNote +
      `Tool dibatasi allowlist (${allowlist.join(', ') || 'tanpa tool'}); gate izin mode ${gate ? gate.mode : 'ask'} diwarisi dari sesi induk. ` +
      'Percakapan induk tidak terlihat dan spawn_agent tidak bisa dipakai lagi. Selesaikan tugasnya, lalu laporkan hasil akhir secara ringkas dan lengkap — laporan itu satu-satunya yang diterima induk.' +
      (allowlist.includes('load_skill') ? '\n' + skillsLib.skillIndexPrompt(skillsResult) : '') +
      (rulesText ? '\n' + rulesText : '');
  } else {
    system = systemPromptImpl(childCwd, skillsResult, { webSearch: cfg.webSearch, rulesText, spawnAgent: false }) + worktreeNote;
  }
  const childMessages = [
    { role: 'system', content: system },
    { role: 'user', content: taskText },
  ];
  // Gate anak: mode + auto/autoCats + askUser diwarisi; prompt izin
  // diberi label subagent. Pilihan "a" di anak hanya berlaku untuk anak
  // ini (autoCats disalin, tidak berbagi objek dengan induk).
  const laneLabel = laneName ? `lane ${laneName}` : `subagent ${name}`;
  const childGate = {
    mode: gateModeOverride || (gate ? gate.mode : 'ask'),
    interactive: !!(gate && gate.interactive),
    auto: !!(gate && gate.auto),
    autoCats: gate ? cloneAutoCats(gate.autoCats) : undefined,
    ask: gate && gate.ask ? (summary, sig, opts) => gate.ask(`[${laneLabel}] ` + summary, sig || signal, opts) : async () => 'n',
    askUser: askUser || (gate && gate.askUser),
  };
  // Swarm (v0.36.0): sharedStats = anak menulis langsung ke statistik
  // sesi induk, jadi budget token gabungan terlihat semua lane yang
  // jalan bersamaan (bukan per lane). Token lane = selisih total.
  const useShared = !!(sharedStats && sessionStats);
  const childStats = useShared ? sessionStats : costLib.newCostStats();
  const statsBefore = useShared ? (sessionStats.total || 0) : 0;
  const renderer = new NullRenderer();
  try {
    await runTurnImpl(childCfg, childMessages, {
      cwd: childCwd, gate: childGate, signal, out: { write: () => {}, isTTY: false, columns: 80 }, mcp,
      renderer, sessionStats: childStats, home, sessionId, hookState, hooksResult,
      depth: depth + 1, toolAllowlist: allowlist,
      costLabel: costLabelOverride || (laneName ? 'swarm:' + laneName : 'subagent:' + name),
      onCheckpoint, onBeforeCompact,
      fetchImpl, webEndpoints, askUser: childGate.askUser, jobs, globalSkillsDir,
      skills: skillsResult, ruleInjected: new Set(),
    });
  } finally {
    if (sessionStats && !useShared) costLib.mergeCost(sessionStats, childStats);
  }
  const laneTokens = useShared ? Math.max(0, (sessionStats.total || 0) - statsBefore) : childStats.total;
  let final = '';
  for (let i = childMessages.length - 1; i >= 0; i--) {
    if (childMessages[i].role === 'assistant' && childMessages[i].content) { final = childMessages[i].content; break; }
  }
  if (!final) final = '(subagent selesai tanpa laporan teks)';
  const toolSummary = Object.entries(renderer.toolsUsed).map(([n, c]) => `${n} x${c}`).join(', ');
  const head = `[${laneName ? 'lane ' + laneName : 'subagent'}: ${name} · ${childCfg.model} · ${renderer.steps} langkah · ${costLib.fmtId(laneTokens)} tokens${toolSummary ? ' · tool: ' + toolSummary : ''}]` +
    (worktree ? `\n[worktree: ${worktree.path} (branch ${worktree.branch}) — perubahan anak ada di sana, folder utama utuh; tinjau/merge lalu hapus dengan /worktree rm ${worktree.name}]` : '');
  const notes = renderer.notes.length ? '\n[' + renderer.notes.join('; ') + ']' : '';
  return {
    text: head + '\n' + final + notes,
    final, agent: name, model: childCfg.model, provider: childCfg.provider,
    steps: renderer.steps, tokens: laneTokens, toolsUsed: renderer.toolsUsed,
    worktree: worktree ? { name: worktree.name, path: worktree.path, branch: worktree.branch } : null,
  };
}

module.exports = { NullRenderer, spawnSubagent };
