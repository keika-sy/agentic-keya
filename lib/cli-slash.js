'use strict';
// Slash command REPL (dipisah dari bin/keya.js, v0.32.0):
// processSlash + /trust + eksekusi /goal dan /review + rollback.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('./compat');
const { loadStore, configuredProviderNames, normalizeMaxSteps, resolveContextWindow } = require('./config');
const { spawnSubagent, splitForCompact, buildCompacted, historyStats, summarizeHistory, expandDiffText, fetchModels } = require('./agent');
const { toolDefsFor } = require('./tools');
const { runDoctor } = require('./doctor');
const checkpointLib = require('./checkpoint');
const costLib = require('./cost');
const { formatJobs, formatJob } = require('./jobs');
const { popUndo, sessionChanges, revertPath } = require('./undo');
const { copyText } = require('./clipboard');
const { notify, notifyEnabled } = require('./notify');
const ui = require('./ui');
const { C } = ui;
const skillsLib = require('./skills');
const commandsLib = require('./commands');
const rulesLib = require('./rules');
const trustLib = require('./trust');
const contextLib = require('./context');
const agentsLib = require('./agents');
const hooksLib = require('./hooks');
const sessionsLib = require('./sessions');
const goalLib = require('./goal');
const resilience = require('./resilience');
const reviewLib = require('./review');
const advisorLib = require('./advisor');
const mcpLib = require('./mcp');
const todoLib = require('./todo');
const swarmLib = require('./swarm');
const memoryLite = require('./memory-lite');
const worktreeLib = require('./worktree');
const copy = require('./copy');
const { BUILTIN_SLASH, slashHelpText, VERSION } = require('./cli-help');
const providerStatus = require('./provider-status');
const { cutWord, clipMiddle } = require('./brief');
const { buildSystemPrompt, getMcp, getTodos, projectTrustItems, autoCategory, autoBash, enableAutoBash, resolveCommandAgent } = require('./cli-project');
const { saveSession, saveCtxSession, archiveSession, listSessions, ctxSnapshots, markCheckpoint, stopJobsForExit, jobsExitNote } = require('./cli-session');
const { persistSetting, applyTheme, switchProvider, providerCatalog, modelPickerText, comboPickerList, applyComboSelection, deactivateCombo, setModelArg, loadManualSkill, envBoolSet, envNote, envFrom, sessionPickerText, sessionLabel, SESSION_PAGE_SIZE } = require('./cli-model');
const comboLib = require('./combo');
const hasOwnCombo = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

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
        lines.push('', C.boldCyan(`${labels[kind]} (${copy.fmtInt(group.length)}):`));
        for (const entry of group) {
          const st = statusOf(entry);
          const paintSt = st === 'aktif' ? C.green(st) : st === 'dimatikan' ? C.red(st) : C.yellow(st);
          lines.push(`  ${C.cyan(kind + '/' + entry.item.name)} — ${paintSt} — ${C.dim(clipMiddle(String(entry.item.path || ''), 48))}`);
          if (entry.item.description) lines.push('      ' + C.dim(cutWord(String(entry.item.description).replace(/\s+/g, ' '), 100)));
          // Temuan 42: apa yang akan dijalankan/dihubungi terlihat
          // SEBELUM user menyetujui /trust <item>/semua.
          if (entry.item.detail) lines.push('      ' + C.yellow(cutWord(String(entry.item.detail), 220)));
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
      io.log('[goal] ditolak: mode plan (project tidak diubah), perintah --check tidak boleh jalan. Lepas --check atau ganti mode dengan /build.');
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
      getTokens: () => costLib.effectiveTotal(ctx.sessionStats), // + reservasi in-flight (temuan 7)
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
  const { target, diffText, untracked, truncatedNote, thermos, secretExcluded = [] } = spec;
  io.log(`[review${thermos ? ' --thermos' : ''} · ${target.label}] diff staged+unstaged, read-only${thermos ? ' · dua rubrik paralel + sintesis' : ''}${truncatedNote ? ' · ' + truncatedNote : ''}${untracked.length ? ` · untracked tidak direview: ${untracked.join(', ')}` : ''}${secretExcluded.length ? ` · file rahasia dikecualikan dari diff: ${secretExcluded.join(', ')}` : ''}`);
  const spawnReviewer = (task) => spawnSubagent({
    cfg, cwd, gate,
    signal: io.getSignal ? io.getSignal() : null,
    agentName: null,
    task,
    cfgOverride: { provider: target.provider, model: target.model, baseURL: target.baseURL, apiKey: target.apiKey },
    allowlistOverride: reviewLib.REVIEW_TOOLS,
    gateModeOverride: 'plan',
    costLabelOverride: 'review',
    systemOverride: 'Review kode read-only. Percakapan utama tidak terlihat; jangan mengubah file apa pun. Laporkan temuan bernomor dengan tingkat keparahan [TINGGI]/[SEDANG]/[RENDAH], urut dari paling parah; bila tidak ada temuan katakan eksplisit.',
    sessionStats: ctx.sessionStats, sessionId: ctx.sessionId, hookState: ctx.hookState,
    onBeforeCompact: (msgs) => archiveSession(msgs),
    jobs: ctx.jobs, mcp: getMcp(ctx), // allowlist read-only menyaring tool MCP keluar
  });
  try {
    let final;
    if (thermos) {
      const [kebenaran, kualitas] = await Promise.all(
        reviewLib.thermosTasks(diffText, { untracked, truncatedNote, secretExcluded }).map(spawnReviewer));
      const sintesis = await spawnReviewer(
        reviewLib.thermosSynthesisTask(kebenaran.final, kualitas.final));
      final = sintesis.final;
    } else {
      final = (await spawnReviewer(reviewLib.reviewTask(diffText, { untracked, truncatedNote, secretExcluded }))).final;
    }
    const text = `[review${thermos ? ' --thermos' : ''} · ${target.label}]\n${final}`;
    io.log(text);
    const msgs = ctx.getMessages();
    msgs.push({ role: 'assistant', content: text });
    ctx.setMessages(msgs);
    saveCtxSession(ctx, msgs);
  } catch (e) {
    io.log(e && e.name === 'AbortError' ? '[review dibatalkan]' : '[review gagal] ' + e.message);
  }
}

// /advisor (v0.37.0): checkpoint konsultasi read-only ke provider/
// model kedua (pola /review), briefing verbatim + verdict
// proceed/proceed-with-changes/stop. Opt-in eksplisit saja.
async function executeAdvisor(ctx, spec, io) {
  const { cfg, gate, cwd } = ctx;
  const { target, question } = spec;
  io.log(`[advisor · ${target.label}] konsultasi read-only — verdict tidak mengikat, keputusan tetap di kamu`);
  try {
    const msgs = ctx.getMessages();
    const lastUserMsg = [...msgs].reverse().find(m => m.role === 'user');
    const lastUser = lastUserMsg && typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '';
    const collected = await reviewLib.collectGitDiff(cwd);
    const evidence = collected.error
      ? '(bukan repo git — tidak ada diff yang dilampirkan)'
      : collected.empty
        ? 'git diff staged+unstaged: bersih' + (collected.untracked.length ? `; untracked: ${collected.untracked.join(', ')}` : '')
        : 'git diff staged+unstaged ada perubahan' + (collected.untracked.length ? `; untracked: ${collected.untracked.join(', ')}` : '') + (collected.secretExcluded && collected.secretExcluded.length ? `; file rahasia dikecualikan dari diff: ${collected.secretExcluded.join(', ')}` : '') + ' (advisor boleh membaca file read-only untuk memeriksa)';
    const result = await spawnSubagent({
      cfg, cwd, gate,
      signal: io.getSignal ? io.getSignal() : null,
      agentName: null,
      task: advisorLib.advisorBriefing({ question, lastUser, evidence }),
      cfgOverride: { provider: target.provider, model: target.model, baseURL: target.baseURL, apiKey: target.apiKey },
      allowlistOverride: reviewLib.REVIEW_TOOLS,
      gateModeOverride: 'plan',
      costLabelOverride: 'advisor',
      systemOverride: advisorLib.ADVISOR_SYSTEM,
      sessionStats: ctx.sessionStats, sessionId: ctx.sessionId, hookState: ctx.hookState,
      onBeforeCompact: (m) => archiveSession(m),
      jobs: ctx.jobs, mcp: getMcp(ctx),
    });
    const text = `[advisor · ${target.label}]\n${result.final}`;
    io.log(text);
    msgs.push({ role: 'assistant', content: text });
    ctx.setMessages(msgs);
    saveCtxSession(ctx, msgs);
  } catch (e) {
    io.log(e && e.name === 'AbortError' ? '[advisor dibatalkan]' : '[advisor gagal] ' + e.message);
  }
}

// Info header bersama banner/compact (v0.35.0): status provider
// dari bukti request/probe terakhir, bukan tebakan.
function headerInfo(ctx) {
  const { cfg, gate, cwd } = ctx;
  return {
    version: VERSION, provider: cfg.provider, model: cfg.model,
    mode: gate.mode, cwd, providerConfigured: cfg.providerConfigured,
    providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)),
    swarm: cfg.swarm, combo: comboLib.comboInfo(cfg),
  };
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
    let out = slashHelpText(undefined, rawArgs.trim());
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
    // Temuan 38: skema MCP yang servernya sedang jalan + instruksi
    // swarm per-request ikut dihitung (dulu keduanya hilang dari
    // total). activeToolDefs tidak men-start server apa pun.
    let mcpToolDefs = null;
    try {
      if (ctx.mcp && typeof ctx.mcp.activeToolDefs === 'function') {
        mcpToolDefs = ctx.mcp.activeToolDefs();
      }
    } catch { mcpToolDefs = null; }
    let swarmText = '';
    try {
      const msgs = ctx.getMessages() || [];
      const lastUser = [...msgs].reverse().find(m => m && m.role === 'user');
      const promptText = !lastUser ? ''
        : typeof lastUser.content === 'string' ? lastUser.content
        : Array.isArray(lastUser.content)
          ? lastUser.content.filter(x => x && x.type === 'text').map(x => x.text).join('\n') : '';
      swarmText = swarmLib.coordinatorInstruction(cfg.swarm, swarmLib.assessSwarmTask(promptText));
    } catch { swarmText = ''; }
    const analysis = contextLib.analyzeContext({
      messages: ctx.getMessages(),
      contextWindow: resolveContextWindow(cfg),
      systemParts: parts,
      // Temuan 58: skema tool bawaan yang dikirim tiap request ikut
      // dihitung (MCP yang belum start dilabeli perkiraan di output).
      toolDefs: toolDefsFor(cfg),
      mcpToolDefs,
      swarmText,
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
      names.forEach((n, i) => lines.push(`  ${String(i + 1).padStart(String(names.length).length)}. ${copy.activeMarkColumn(n === cfg.provider)}${n} — ${store.providers[n].model}`));
      return { handled: true, output: lines.join('\n') };
    }
    const out = switchProvider(ctx, args[0]);
    return { handled: true, output: out || ('Provider tidak ditemukan: ' + args[0]), compactHeader: !!out };
  }
  if (cmd === 'model' && args[0]) {
    const out = await setModelArg(ctx, args.join(' '));
    return { handled: true, output: out, compactHeader: !/tidak ditemukan|ambigu|gagal/i.test(out) };
  }
  if (cmd === 'model' || cmd === 'models') {
    // TTY mode simpel + dashboard mengintersep ini jadi menu panah/filter
    // (handleLine/replTui). Jalur ini pipa/non-TTY: daftar bernomor
    // ringkas + picker state, jadi ketik nomor memilih — bukan chat.
    const catalog = providerCatalog(ctx);
    if (!catalog.length) return { handled: true, output: '(' + copy.NO_PROVIDER_TEXT + ')' };
    const { text, entries } = modelPickerText(catalog, cfg.provider, cfg.model, 20, comboPickerList(ctx));
    ctx.picker = { type: 'model', items: entries, overrides: {} };
    return { handled: true, output: text };
  }
  // Combo models (v0.62.0): /combo tanpa argumen di terminal =
  // picker (repl/dashboard mengintersep); jalur ini pipa +
  // sub-perintah teks. Combo aktif menggantikan rantai
  // fallbackProviders selama aktif.
  if (cmd === 'combo') {
    const sub = (args[0] || 'daftar').toLowerCase();
    const syncCfgCombos = (combos) => {
      cfg.combos = comboLib.normalizeCombos(combos);
      cfg.providers = loadStore(false).providers;
    };
    if (sub === 'daftar' || sub === 'list') {
      syncCfgCombos(loadStore(false).combos);
      return { handled: true, output: comboLib.formatComboList(cfg) };
    }
    if (sub === 'pakai' || sub === 'use') {
      const name = args[1] || '';
      if (!name) return { handled: true, output: 'Pakai: /combo pakai <nama|off> — daftar: /combo daftar' };
      if (['off', 'mati', 'tidak'].includes(name.toLowerCase())) {
        if (!cfg.activeCombo && !cfg.comboEnvBlocked) {
          return { handled: true, output: '[combo] tidak ada combo aktif — tidak ada yang dimatikan. Model/provider aktif tetap ' + `${cfg.provider || '-'}/${cfg.model || '-'}.` };
        }
        const off = deactivateCombo(ctx);
        return { handled: true, compactHeader: true, output: `[combo] dimatikan${off.replace(/^; combo "[^"]*" dimatikan/, '')} — model/provider aktif tetap ${cfg.provider || '-'}/${cfg.model || '-'}; failover /fallback berlaku lagi.` };
      }
      const applied = applyComboSelection(ctx, name);
      return { handled: true, compactHeader: !/tidak ditemukan|tidak diaktifkan/.test(applied.output), output: applied.output };
    }
    if (sub === 'buat' || sub === 'create') {
      const name = args[1] || '';
      const strategy = comboLib.normalizeStrategy(args[2]);
      const nameErr = comboLib.comboNameError(name);
      if (nameErr || !strategy || !args[3]) {
        return { handled: true, output: `Pakai: /combo buat <nama> <fallback|rotasi|vote> <provider/model,provider/model>${nameErr ? ' — ' + nameErr : ''}${args[2] && !strategy ? ` — strategi "${args[2]}" tidak dikenal (fallback/rotasi/vote)` : ''}` };
      }
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" sudah ada — ubah anggotanya lewat /combo (picker) atau hapus dulu: /combo hapus ${name}` };
      }
      if (Object.keys(combos).length >= comboLib.COMBO_MAX) {
        return { handled: true, output: `[combo] maks ${copy.fmtInt(comboLib.COMBO_MAX)} combo tersimpan — hapus yang tidak dipakai dulu.` };
      }
      const parsed = comboLib.parseMembersArg({ providers: store.providers }, args.slice(3).join(''));
      if (parsed.error) return { handled: true, output: '[combo] ' + parsed.error };
      if (strategy === 'vote' && parsed.members.length < 2) {
        return { handled: true, output: '[combo] strategi vote butuh minimal 2 anggota — sebut minimal dua provider/model.' };
      }
      combos[name] = { strategy, members: parsed.members };
      const r = comboLib.persistCombos(combos, cfg.activeCombo || undefined);
      syncCfgCombos(combos);
      const lines = [
        `[combo] combo "${name}" [${strategy}] dibuat: ${parsed.members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${r.saved ? 'tersimpan di config' : `⚠ tidak tersimpan ke config (${r.error}), berlaku sesi ini saja`}`,
      ];
      if (strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, parsed.members.length));
      lines.push(`Aktifkan: /combo pakai ${name}`);
      return { handled: true, output: lines.join('\n') };
    }
    if (sub === 'hapus' || sub === 'delete' || sub === 'remove') {
      const name = args[1] || '';
      if (!name) return { handled: true, output: 'Pakai: /combo hapus <nama> — daftar: /combo daftar' };
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (!hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" tidak ditemukan — daftar: /combo daftar` };
      }
      const wasActive = cfg.activeCombo === name || cfg.comboEnvBlocked === name;
      delete combos[name];
      const r = comboLib.persistCombos(combos, wasActive ? null : (cfg.activeCombo || undefined));
      syncCfgCombos(combos);
      if (wasActive) { cfg.activeCombo = null; cfg.comboEnvBlocked = null; }
      return {
        handled: true, compactHeader: wasActive,
        output: `[combo] combo "${name}" dihapus${wasActive ? ' (sedang aktif — combo dimatikan, model/provider efektif tetap ' + `${cfg.provider || '-'}/${cfg.model || '-'})` : ''} — ${r.saved ? 'tersimpan di config' : `⚠ tidak tersimpan ke config (${r.error})`}`,
      };
    }
    if (sub === 'strategi' || sub === 'strategy') {
      const name = args[1] || '';
      const strategy = comboLib.normalizeStrategy(args[2]);
      if (!name || !strategy) {
        return { handled: true, output: 'Pakai: /combo strategi <nama> <fallback|rotasi|vote>' };
      }
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (!hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" tidak ditemukan — daftar: /combo daftar` };
      }
      if (strategy === 'vote' && combos[name].members.length < 2) {
        return { handled: true, output: `[combo] strategi vote butuh minimal 2 anggota — combo "${name}" baru punya ${copy.fmtInt(combos[name].members.length)}; tambah anggota lewat /combo (picker) dulu.` };
      }
      combos[name] = { ...combos[name], strategy };
      const r = comboLib.persistCombos(combos, cfg.activeCombo || undefined);
      syncCfgCombos(combos);
      if (cfg.activeCombo === name && cfg._comboState) {
        cfg._comboState.nextIndex = 0;
        cfg._comboState.lastServed = null;
      }
      const lines = [
        `[combo] strategi combo "${name}": ${strategy} — ${r.saved ? 'tersimpan di config' : `⚠ tidak tersimpan ke config (${r.error}), berlaku sesi ini saja`}`,
      ];
      if (strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, combos[name].members.length));
      return { handled: true, compactHeader: cfg.activeCombo === name, output: lines.join('\n') };
    }
    return { handled: true, output: 'Pakai: /combo [daftar|buat <nama> <fallback|rotasi|vote> <provider/model,...>|hapus <nama>|pakai <nama|off>|strategi <nama> <fallback|rotasi|vote>]' };
  }
  if (cmd === 'skills' || (cmd === 'skill' && !args[0])) {
    // REPL linear TTY mengintersep ini jadi menu panah (lihat handleLine);
    // jalur ini untuk dashboard + pipa: daftar bernomor, ketik nomor/nama
    // untuk memuat, q batal.
    const result = skillsLib.discoverSkills({ cwd });
    if (!result.skills.length) {
      return { handled: true, output: skillsLib.formatSkillList(result, { color: true }) };
    }
    ctx.picker = { type: 'skill', items: result.skills.map(s => s.name) };
    const lines = ['Pilih skill untuk dimuat — ketik nomor, nama langsung, atau q/Esc untuk batal:'];
    result.skills.forEach((s, i) => lines.push(`  ${i + 1}. ${C.cyan(s.name)} ${C.dim('[' + s.source + ']')} — ${s.description ? s.description.slice(0, 80) : '(tanpa deskripsi)'}`));
    for (const line of skillsLib.formatUntrustedSkills(result)) lines.push('  ' + line);
    if (result.problems.length) {
      lines.push(C.boldYellow('Bermasalah (dilewati):'));
      for (const p of result.problems) lines.push(`  ${C.yellow('⚠')} ${C.cyan(p.name)} ${C.dim('[' + p.source + ']')}: ${p.reason}`);
    }
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'skill') {
    return { handled: true, output: loadManualSkill(ctx, args[0]) };
  }
  if (cmd === 'theme') {
    if (args[0]) {
      let name = args.join(' ');
      if (/^\d+$/.test(name)) name = ui.THEMES[parseInt(name, 10) - 1];
      name = ui.normalizeThemeName(name);
      if (!name) return { handled: true, output: 'Tema tidak dikenal: ' + args.join(' ') + ' (pilihan: ' + ui.THEMES.join(', ') + '; alias: bawaan, pink, purple, orange)' };
      return { handled: true, output: applyTheme(name, ctx), compactHeader: true };
    }
    ctx.picker = { type: 'theme', items: [...ui.THEMES] };
    const lines = ['Pilih tema — ketik nomor, nama langsung, atau q/Esc untuk batal:'];
    ui.THEMES.forEach((t, i) => lines.push(`  ${String(i + 1).padStart(String(ui.THEMES.length).length)}. ${copy.activeMarkColumn(t === ui.getTheme())}${ui.THEME_LABELS[t] || t}`));
    lines.push('Alias nama: bawaan = default, pink = merah-muda. Pilihan tersimpan di config.');
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'banner') {
    // Banner besar hanya awal sesi; /banner menampilkannya lagi
    // atas permintaan (logo dicetak pemanggil REPL bila TTY).
    return { handled: true, output: ui.banner(headerInfo(ctx)), banner: true };
  }
  if (cmd === 'header') {
    return { handled: true, output: ui.compactHeader(headerInfo(ctx)), compactHeaderOnly: true };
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
  if (cmd === 'live') {
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      cfg.liveTrace = arg === 'on';
      return { handled: true, output: `[live ${arg}] Live Trace ${arg === 'on' ? 'aktif — aktivitas terlihat saat terjadi (membaca/mengedit/menjalankan + output mengalir)' : 'mati — tampilan ringkas sebelumnya'} — ${persistSetting('liveTrace', cfg.liveTrace)}` + envNote('KEYA_LIVE') };
    }
    if (arg) return { handled: true, output: 'Pakai: /live [on|off]' };
    return { handled: true, output: `[live] ${cfg.liveTrace !== false ? 'aktif — aktivitas terlihat saat terjadi di TTY' : 'mati — tampilan ringkas'}${envFrom('KEYA_LIVE')} — ubah dengan /live on|off` };
  }
  if (cmd === 'expand' || cmd === 'full') {
    // Diff penuh giliran terakhir (v0.23.0): data di ctx.lastDiffs,
    // diisi renderer tiap giliran yang mengubah file; sesi baru kosong.
    // Lebar mengikuti kotak REPL; dashboard = teks polos di panel chat.
    const box = !ctx.dashboard && ui.boxEnabled(process.stdout) && !!process.stdin.isTTY;
    const width = box ? ui.boxWidth(process.stdout) - 4 : (ui.cliWidth() || 80);
    const plain = !!(ctx.dashboard || 'NO_COLOR' in process.env || process.env.TERM === 'dumb' || !process.stdout.isTTY);
    // /expand langkah: detail utuh tree giliran terakhir (tree tampil
    // diringkas per run sejenis, v0.42.0). Tanpa argumen: diff bila
    // ada, selain itu detail langkah bila ada.
    const wantTree = /^(langkah|tree)$/i.test(args[0] || '');
    if (wantTree || (!args.length && !(ctx.lastDiffs || []).length && (ctx.lastTree || []).length)) {
      return {
        handled: true,
        output: (ctx.lastTree || []).length
          ? '[expand langkah] detail langkah giliran terakhir:\n' + ctx.lastTree.join('\n')
          : '[expand langkah] belum ada langkah tool di giliran terakhir sesi ini.',
      };
    }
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
        if (ans !== 'y') return { handled: true, output: '[checkpoint] tidak dihapus' };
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
    if (gate.mode === 'plan') return { handled: true, output: '[rollback] ditolak: mode plan (project tidak diubah).' };
    const plan = checkpointLib.planRollback(cwd, args[0]);
    if (plan.error) return { handled: true, output: '[rollback] ' + plan.error };
    // Temuan 10: mode ask konfirmasi sekali dengan daftar file yang
    // akan ditimpa/dihapus/dibuat ulang. Yolo/pipa tetap jalan, tapi
    // daftar + snapshot pengaman tetap tampil di output.
    if (plan.changes.length && gate.mode === 'ask' && gate.interactive && gate.ask) {
      const ans = await gate.ask(rollbackAskText(plan), ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[rollback] dibatalkan — tidak ada file diubah' };
    }
    const r = checkpointLib.rollbackCheckpoint(cwd, plan.manifest.id);
    return { handled: true, output: rollbackResultText(r) };
  }
  if (cmd === 'cost') {
    return { handled: true, output: costLib.formatCost(ctx.sessionStats, cfg) };
  }
  // Budget token sesi (v0.33.0): /budget tampil, /budget <angka> atur
  // (tersimpan config tokenBudget), /budget off matikan. Mati secara
  // bawaan bila belum pernah diatur.
  if (cmd === 'budget') {
    const arg = (args[0] || '').toLowerCase();
    const used = (ctx.sessionStats && ctx.sessionStats.total) || 0;
    if (!arg) {
      if (!cfg.tokenBudget) {
        return { handled: true, output: `[budget] mati — belum diatur, tidak ada batas tokens sesi (terpakai ${copy.fmtInt(used)} tokens). Atur: /budget <angka>, mis. /budget 200000. Peringatan di 80%, kompresi agresif saat menipis, habis = ditanya/berhenti.` };
      }
      return { handled: true, output: `[budget] ${resilience.formatBudgetLine(used, cfg.tokenBudget)} · ubah: /budget <angka> · matikan: /budget off` };
    }
    if (arg === 'off' || arg === 'mati' || arg === '0') {
      cfg.tokenBudget = null;
      if (ctx.sessionStats) ctx.sessionStats._budgetWarned = false;
      return { handled: true, output: `[budget] dimatikan — ${persistSetting('tokenBudget', undefined)}` +
        (process.env.KEYA_TOKEN_BUDGET ? ' (catatan: env KEYA_TOKEN_BUDGET sesi ini tetap menang saat start berikut)' : '') };
    }
    // Angka polos, pemisah ribuan titik, atau sufiks k (200k = 200000).
    const m = arg.match(/^(\d[\d.]*)(k)?$/);
    const value = m ? parseInt(m[1].replace(/\./g, ''), 10) * (m[2] ? 1000 : 1) : NaN;
    if (!Number.isFinite(value) || value < 1) {
      return { handled: true, output: 'Pakai: /budget [angka|off] — mis. /budget 200000 atau /budget 200k; tanpa argumen menampilkan sisa.' };
    }
    cfg.tokenBudget = value;
    if (ctx.sessionStats) ctx.sessionStats._budgetWarned = false;
    return { handled: true, output: `[budget] ${copy.fmtInt(value)} tokens per sesi — ${persistSetting('tokenBudget', value)} · ${resilience.formatBudgetLine(used, value)}` +
      (process.env.KEYA_TOKEN_BUDGET ? ' (catatan: env KEYA_TOKEN_BUDGET sesi ini tetap menang saat start berikut)' : '') };
  }
  // Urutan provider cadangan failover (v0.33.0): /fallback tampil,
  // /fallback nama1,nama2 atur (tersimpan config fallbackProviders),
  // /fallback off kosongkan. Failover tidak mengubah provider aktif.
  if (cmd === 'fallback') {
    const arg = args.join('').toLowerCase();
    if (!arg) {
      const names = resilience.fallbackNames(cfg);
      const problems = resilience.fallbackProblems(cfg);
      const lines = [`[fallback] provider aktif: ${cfg.provider || '-'} · cadangan berurutan: ${names.length ? names.join(' → ') : '(tidak ada)'}`];
      for (const prob of problems) lines.push('  ⚠ ' + prob);
      lines.push('Atur: /fallback <nama1,nama2> · kosongkan: /fallback off. Pindah hanya sesudah retry transien habis (429/5xx/jaringan), untuk sisa giliran itu saja — provider aktif config tidak berubah.');
      return { handled: true, output: lines.join('\n') };
    }
    if (arg === 'off' || arg === 'mati' || arg === 'kosong') {
      cfg.fallbackProviders = [];
      return { handled: true, output: `[fallback] cadangan dikosongkan — ${persistSetting('fallbackProviders', [])}` +
        (process.env.KEYA_FALLBACK_PROVIDERS !== undefined ? ' (catatan: env KEYA_FALLBACK_PROVIDERS sesi ini tetap menang saat start berikut)' : '') };
    }
    const wanted = arg.split(',').map(x => x.trim()).filter(Boolean);
    const store = loadStore(false);
    const known = configuredProviderNames(store);
    const bad = wanted.filter(n => !known.includes(n) || n === cfg.provider);
    if (!wanted.length || bad.length) {
      return { handled: true, output: `[fallback] nama tidak bisa dipakai: ${bad.join(', ') || '(kosong)'} — provider terkonfigurasi: ${known.join(', ') || '(belum ada)'}; provider aktif (${cfg.provider || '-'}) tidak bisa jadi cadangannya sendiri.` };
    }
    cfg.fallbackProviders = [...new Set(wanted)];
    cfg.providers = store.providers;
    return { handled: true, output: `[fallback] cadangan berurutan: ${cfg.fallbackProviders.join(' → ')} — ${persistSetting('fallbackProviders', cfg.fallbackProviders)}` +
      (process.env.KEYA_FALLBACK_PROVIDERS !== undefined ? ' (catatan: env KEYA_FALLBACK_PROVIDERS sesi ini tetap menang saat start berikut)' : '') };
  }
  // Mode swarm otomatis (v0.36.0): /swarm tampil, /swarm on|off
  // saklar, /swarm <2-10> aktif dengan maks lane paralel segitu.
  // Tersimpan config swarm:{enabled,maxAgents}; env KEYA_SWARM /
  // KEYA_SWARM_MAX_AGENTS menang saat start berikut.
  if (cmd === 'swarm') {
    const arg = (args[0] || '').toLowerCase();
    const current = swarmLib.normalizeSwarm(cfg.swarm);
    if (!arg) {
      const envNoteSwarm = (process.env.KEYA_SWARM === '0' || process.env.KEYA_SWARM === '1' ||
        process.env.KEYA_SWARM_MAX_AGENTS)
        ? ' (dari env KEYA_SWARM/KEYA_SWARM_MAX_AGENTS sesi ini)' : '';
      return { handled: true, output: swarmLib.formatSwarmStatus(current, { color: true }) + envNoteSwarm };
    }
    const next = swarmLib.parseSwarmArg(arg, current);
    if (!next) {
      return { handled: true, output: 'Pakai: /swarm [on|off|<2-10>] — tanpa argumen menampilkan status; angka = aktif dengan maks lane paralel segitu.' };
    }
    cfg.swarm = next;
    const note = persistSetting('swarm', next);
    const envWarn = (process.env.KEYA_SWARM === '0' || process.env.KEYA_SWARM === '1' ||
      process.env.KEYA_SWARM_MAX_AGENTS)
      ? ' (catatan: env KEYA_SWARM/KEYA_SWARM_MAX_AGENTS sesi ini tetap menang saat start berikut)' : '';
    return {
      handled: true, compactHeader: true,
      output: (next.enabled
        ? `[swarm] aktif · maks ${next.maxAgents} lane paralel — tugas besar dibagi koordinator ke subagent, tugas kecil dikerjakan langsung (${note})`
        : `[swarm] mati — tugas dikerjakan sendiri; spawn_agent manual tetap bisa (${note})`) + envWarn,
    };
  }
  // Antre prompt offline (v0.33.0): daftar/batal/kirim. File antre
  // persisten ~/.keya/queue.json; REPL yang mengurus kirim otomatis.
  if (cmd === 'queue') {
    const sub = (args[0] || '').toLowerCase();
    const file = (ctx.queueControl && ctx.queueControl.file) || resilience.defaultQueueFile();
    if (sub === 'batal' || sub === 'cancel' || sub === 'hapus') {
      const sel = args[1] || '';
      if (!sel) return { handled: true, output: 'Pakai: /queue batal <nomor|id|semua>' };
      const removed = resilience.removeQueued(file, sel);
      if ((sel === 'semua' || sel === 'all') && ctx.queueControl && ctx.queueControl.cancelResume) {
        ctx.queueControl.cancelResume();
      }
      if (ctx.queueControl && ctx.queueControl.onChanged) ctx.queueControl.onChanged();
      return { handled: true, output: removed.length
        ? `[queue] ${copy.fmtInt(removed.length)} prompt antre dibatalkan — tidak akan dikirim.`
        : `[queue] tidak ada prompt antre cocok "${sel}" — lihat /queue.` };
    }
    if (sub === 'kirim' || sub === 'send') {
      const { items, error } = resilience.loadQueue(file);
      if (error) return { handled: true, output: '[queue] ' + error };
      if (!items.length && !(ctx.queueControl && ctx.queueControl.resumePending)) {
        return { handled: true, output: '[queue] tidak ada prompt antre — antre kosong.' };
      }
      const mine = items.filter(i => !i.cwd || i.cwd === cwd);
      if (!mine.length && !(ctx.queueControl && ctx.queueControl.resumePending)) {
        return { handled: true, output: '[queue] prompt antre yang ada berasal dari folder lain — tidak dikirim dari folder ini. Buka keya di folder asal prompt itu, atau batalkan lewat /queue batal.' };
      }
      if (ctx.queueControl && ctx.queueControl.sendNow) ctx.queueControl.sendNow();
      return { handled: true, output: '[queue] mencoba kirim sekarang — probe koneksi jalan, prompt terkirim begitu jaringan balik.' };
    }
    if (sub) return { handled: true, output: 'Pakai: /queue [batal <nomor|id|semua>|kirim]' };
    const { items, error } = resilience.loadQueue(file);
    const lines = [];
    if (error) lines.push('[queue] ⚠ ' + error);
    lines.push(resilience.formatQueue(items, cwd));
    if (ctx.queueControl && ctx.queueControl.resumePending) {
      lines.push('[queue] ada giliran terputus menunggu koneksi — lanjut otomatis saat online, atau sekarang lewat /lanjut.');
    }
    if (cfg.offlineQueue === false) lines.push('[queue] antre offline mati (offlineQueue:false / KEYA_OFFLINE_QUEUE=0) — prompt baru tidak diantre.');
    return { handled: true, output: lines.join('\n') };
  }
  // Lanjut giliran terputus (v0.33.0): hasil tool tercatat tidak
  // diulang; tool berstatus tidak diketahui ditanyakan dulu, lalu
  // ditandai jujur — tidak ditebak.
  if (cmd === 'lanjut') {
    const msgs = ctx.getMessages();
    const pending = resilience.analyzePendingTurn(msgs);
    if (pending.state === 'complete') {
      return { handled: true, output: '[lanjut] tidak ada giliran terputus — jawaban terakhir sudah utuh. Kirim prompt baru seperti biasa.' };
    }
    if (pending.state === 'unknown-tools') {
      const names = pending.pending.map(x => x.name).join(', ');
      if (!(ctx.isTTY && gate.interactive && gate.ask)) {
        return { handled: true, output: `[lanjut] status tool ${names} tidak diketahui (giliran terputus sebelum hasilnya tercatat) — tidak ditebak dan tidak diulang otomatis. Jalankan /lanjut di terminal interaktif untuk memutuskan, atau periksa keadaan nyata lalu kirim prompt baru.` };
      }
      const ans = await gate.ask(
        `lanjut: status tool ${names} tidak diketahui — mungkin sudah jalan, mungkin belum. Tandai jujur di riwayat (tidak dieksekusi ulang) dan lanjutkan giliran supaya model memeriksa keadaan nyata dulu?\n` + copy.onceOnlyText(),
        ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[lanjut] dibatalkan — riwayat tidak diubah, tool tidak dijalankan ulang.' };
      resilience.markUnknownTools(msgs, pending.pending);
      ctx.setMessages(msgs);
      saveCtxSession(ctx, msgs);
    }
    return { handled: true, output: '[lanjut] melanjutkan giliran terputus — tool yang hasilnya tercatat tidak diulang.', resumeTurn: true };
  }
  if (cmd === 'bg') {
    const command = args.join(' ');
    if (!command) return { handled: true, output: 'Pakai: /bg <perintah>' };
    if (gate.mode === 'plan') return { handled: true, output: '[bg] ditolak: mode plan (project tidak diubah).' };
    if (!ctx.jobs) return { handled: true, output: '[bg] tugas background tidak tersedia di mode ini.' };
    if (gate.mode === 'ask' && !autoBash(gate)) {
      if (!gate.interactive || !gate.ask) return { handled: true, output: '[bg] butuh izin — di mode non-interaktif jalankan dengan --yolo.' };
      const ans = await gate.ask('bash (background, batas waktu 60 menit, jalan di belakang sampai selesai/batas waktu/keya keluar): ' + command + '\n' + copy.autoScopeText('bash'), ctx.slashSignal || null, { autoCategory: 'bash' });
      if (ans === 'a') enableAutoBash(gate);
      else if (ans !== 'y') return { handled: true, output: '[bg] dibatalkan' };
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
      if (ans !== 'y') return { handled: true, output: '[clear] dibatalkan — sesi tidak berubah' };
    }
    ctx.snapshots = []; ctx.branchMeta = null; ctx.checkpointMarks = []; ctx.goal = null; ctx.goalLabel = null; sessionsLib.resetSessionScopedState(ctx); ctx.ruleInjected = new Set(); ctx.sessionId = randomUUID(); ctx.hookState = {}; ctx.todoRevealed = false; if (ctx.todosState) { ctx.todosState.revealed = false; ctx.todosState.sessionTexts = new Set(); } ctx.setMessages([{ role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) }]); ctx.sessionStart = Date.now(); ctx.sessionStats = costLib.newCostStats(); ctx.sessionFile = null; return { handled: true, output: '[sesi dibersihkan — konteks lama hilang; file sesi tersimpan tidak dihapus, buka lagi dengan /resume]', compactHeader: true }; }
  if (cmd === 'plan') { gate.mode = 'plan'; return { handled: true, output: '[mode plan — project tidak diubah, tulis/edit/bash/todo ditolak; web + baca file rahasia minta izin]', compactHeader: true }; }
  if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; return { handled: true, output: '[mode build — ' + copy.modeLabel(gate.mode) + ']', compactHeader: true }; }
  if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; return { handled: true, output: '[mode ' + copy.modeLabel(gate.mode) + ']', compactHeader: true }; }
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
  // Memory-lite (v0.39.0, adaptasi ECC): /learn instinct eksplisit,
  // /summary opt-in, /compact-advisor saran manual. Tidak ada yang
  // auto-inject/auto-approve; semua lewat scrubber sebelum persist.
  if (cmd === 'learn') {
    const sub = (args[0] || '').toLowerCase();
    if (!rawArgs || sub === 'list' || sub === 'daftar') {
      return { handled: true, output: memoryLite.formatInstincts(memoryLite.listInstincts({ cwd, home: ctx.home })) };
    }
    if (sub === 'hapus' || sub === 'remove') {
      const ok = memoryLite.removeInstinct({ cwd, home: ctx.home, index: args[1] });
      return { handled: true, output: ok ? `[learn] instinct ${args[1]} dihapus.` : 'Pakai: /learn hapus <nomor> (lihat /learn)' };
    }
    const parts = rawArgs.split(/\s*=>\s*/);
    const item = memoryLite.addInstinct({ cwd, home: ctx.home,
      trigger: parts.length > 1 ? parts[0] : '', action: parts.length > 1 ? parts.slice(1).join(' => ') : rawArgs });
    return { handled: true, output: `[learn] tersimpan (confidence ${copy.fmtConfidence(item.confidence)}, scope project, tidak auto-inject): ${item.trigger} => ${item.action}` };
  }
  if (cmd === 'summary') {
    const sub = (args[0] || '').toLowerCase();
    const cur = memoryLite.normalizeMemoryLite(cfg.memoryLite);
    if (sub === 'on' || sub === 'off') {
      cfg.memoryLite = { ...cur, summary: sub === 'on' };
      const note = persistSetting('memoryLite', cfg.memoryLite);
      if (sub === 'on') memoryLite.writeSessionSummary({ cwd, home: ctx.home, messages: ctx.getMessages() });
      return { handled: true, output: sub === 'on'
        ? `[summary] aktif — ringkasan sesi project ini (maks ${memoryLite.SUMMARY_CAP} char, secret di-scrub) dimuat sesi berikut (${note})`
        : `[summary] mati — ringkasan tidak dimuat/ditulis lagi; file lama tetap ada, hapus: /summary hapus (${note})` };
    }
    if (sub === 'hapus') {
      return { handled: true, output: memoryLite.deleteSessionSummary({ cwd, home: ctx.home }) ? '[summary] file ringkasan project ini dihapus.' : '[summary] tidak ada file ringkasan project ini.' };
    }
    const text = memoryLite.loadSessionSummary({ cwd, home: ctx.home, enabled: true });
    return { handled: true, output: `[summary] ${cur.summary ? 'aktif' : 'mati (opt-in: /summary on)'}${text ? '\n' + text : ' — belum ada ringkasan tersimpan'}` };
  }
  if (cmd === 'compact-advisor') {
    const sub = (args[0] || '').toLowerCase();
    const cur = memoryLite.normalizeMemoryLite(cfg.memoryLite);
    if (sub === 'on' || sub === 'off') {
      cfg.memoryLite = { ...cur, compactAdvisor: sub === 'on' };
      const note = persistSetting('memoryLite', cfg.memoryLite);
      return { handled: true, output: `[compact-advisor] ${sub === 'on' ? 'aktif — saran /compact manual di ambang tool-call/tokens, tidak pernah memadatkan sendiri' : 'mati'} (${note})` };
    }
    return { handled: true, output: `[compact-advisor] ${cur.compactAdvisor ? 'aktif' : 'mati'} — /compact-advisor on|off` };
  }
  if (cmd === 'compact') {
    const msgs = ctx.getMessages();
    const split = splitForCompact(msgs);
    if (!split) return { handled: true, output: '[compact] sesi masih pendek (≤ 2 giliran) — belum perlu diringkas.' };
    const before = historyStats(msgs);
    if (ctx.log) ctx.log(`[compact] meringkas ${split.head.length} pesan…`);
    let summary = '';
    try {
      summary = await summarizeHistory(cfg, split.head, {
        signal: ctx.slashSignal || null,
        // Biaya /compact manual tercatat di /cost (v0.49.0 temuan 7).
        onUsage: (usedCfg, usage, estimate) => {
          if (ctx.sessionStats) costLib.recordCost(ctx.sessionStats, usedCfg, usage, estimate, 'compact');
        },
      });
    }
    catch (e) {
      if (ctx.slashSignal && ctx.slashSignal.aborted) return { handled: true, output: '[compact] dibatalkan (Ctrl+C) — riwayat tidak berubah.' };
      return { handled: true, output: '[compact] gagal: ' + e.message + ' — riwayat tidak berubah.' };
    }
    if (!summary.trim()) return { handled: true, output: '[compact] provider membalas ringkasan kosong — riwayat tidak berubah.' };
    const backup = archiveSession(msgs); // backup penuh SEBELUM riwayat diganti
    const compacted = buildCompacted(msgs, summary);
    ctx.snapshots = []; ctx.checkpointMarks = []; // snapshot diturunkan segar dari riwayat ringkas
    ctx.setMessages(compacted);
    saveCtxSession(ctx, compacted);
    const after = historyStats(compacted);
    return { handled: true, output: `[compact] ${copy.fmtInt(before.count)} pesan (~${ui.fmtId(before.tokens)} tokens) → ${copy.fmtInt(after.count)} pesan (~${ui.fmtId(after.tokens)} tokens)\n[compact] cadangan riwayat penuh: ${backup}` };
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
    // /sessions cari <kata> | /sessions <kata>: saring sesi tersimpan
    // dari isinya. /sessions ekspor [md|json] [path]: ekspor sesi
    // AKTIF ke file project (markdown terbaca / JSON utuh tanpa
    // system prompt + base64 gambar).
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'ekspor' || sub === 'export') {
      const format = (args[1] || 'md').toLowerCase();
      if (!['md', 'markdown', 'json'].includes(format)) {
        return { handled: true, output: 'Pakai: /sessions ekspor [md|json] [path] — md = transkrip markdown, json = pesan terstruktur.' };
      }
      const isJson = format === 'json';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      let target = args[2] || `keya-sesi-${stamp}.${isJson ? 'json' : 'md'}`;
      const { writeGuardedFile, guardPath } = require('./tools');
      try {
        // File bawaan tidak menimpa ekspor sebelumnya. Path eksplisit
        // yang sudah ada TIDAK ditimpa diam-diam (temuan 44): tanya
        // dulu di terminal interaktif, atau --force eksplisit.
        if (!args[2] || args[2] === '--force') {
          target = `keya-sesi-${stamp}.${isJson ? 'json' : 'md'}`;
          for (let i = 2; fs.existsSync(guardPath(cwd, target)); i++) {
            target = `keya-sesi-${stamp}-${i}.${isJson ? 'json' : 'md'}`;
          }
        } else if (fs.existsSync(guardPath(cwd, target)) && !args.includes('--force')) {
          if (ctx.isTTY && gate.interactive && gate.ask) {
            const ans = await gate.ask(
              `ekspor sesi: file ${target} sudah ada — timpa isinya dengan ekspor sesi ini? Isi lama hilang.\n` + copy.onceOnlyText(),
              ctx.slashSignal || null, { autoCategory: null });
            if (ans !== 'y') {
              return { handled: true, output: `[ekspor sesi] dibatalkan — ${target} tidak ditimpa` };
            }
          } else {
            return { handled: true, output: `[ekspor sesi] ${target} sudah ada — tidak ditimpa tanpa konfirmasi. Pakai path lain, atau tambahkan --force: /sessions ekspor ${format} ${target} --force` };
          }
        }
        const date = new Date().toISOString();
        const content = isJson
          ? sessionsLib.sessionToJson(ctx.getMessages(), { date })
          : sessionsLib.sessionToMarkdown(ctx.getMessages(), { date });
        writeGuardedFile(cwd, target, content);
        return { handled: true, output: `[ekspor sesi] ${target} (${isJson ? 'JSON' : 'markdown'}, ${copy.fmtInt(content.length)} karakter) — system prompt dan base64 gambar tidak ikut.` };
      } catch (e) {
        return { handled: true, output: '[ekspor sesi] gagal: ' + e.message };
      }
    }
    // /sessions hapus <nomor|id> | /sessions hapus semua (v0.58.0):
    // konfirmasi satu langkah (y/n baris berikut, jalan juga di pipa).
    // Nomor = nomor di daftar /sessions; id = nama file sesi (boleh
    // tanpa .json, boleh awalan unik). Sesi aktif tidak bisa dihapus.
    if (sub === 'hapus' || sub === 'delete' || sub === 'rm') {
      const target = (args[1] || '').trim();
      if (!target || args.length > 2) {
        return { handled: true, output: 'Pakai: /sessions hapus <nomor|id> — hapus satu sesi tersimpan; /sessions hapus semua — hapus semua kecuali sesi aktif. Nomor lihat di /sessions.' };
      }
      const isActive = (x) => !!(ctx.sessionFile && x.path && path.resolve(ctx.sessionFile) === path.resolve(x.path));
      if (/^(semua|all)$/i.test(target)) {
        const all = listSessions({ limit: 100000, dir: ctx.sessionsDir });
        const deletable = all.filter(x => !isActive(x));
        if (!all.length) return { handled: true, output: '[belum ada sesi tersimpan — tidak ada yang dihapus]' };
        if (!deletable.length) return { handled: true, output: '[hapus sesi] hanya sesi yang sedang aktif yang tersimpan — tidak bisa dihapus dari dalam dirinya; mulai sesi baru (/clear) dulu, lalu /sessions hapus semua' };
        ctx.picker = { type: 'confirm-delete-all-sessions', items: [] };
        return { handled: true, output: `Hapus ${copy.fmtInt(deletable.length)} sesi tersimpan${all.length > deletable.length ? ' (sesi yang sedang aktif tidak ikut dihapus)' : ''}? File-nya hilang permanen dan tidak bisa dikembalikan. (y/N)` };
      }
      let item = null;
      if (/^\d+$/.test(target)) {
        item = listSessions({ limit: 60, dir: ctx.sessionsDir })[parseInt(target, 10) - 1] || null;
        if (!item) return { handled: true, output: `[hapus sesi] nomor ${target} di luar daftar — lihat nomornya di /sessions` };
      } else {
        const all = listSessions({ limit: 100000, dir: ctx.sessionsDir });
        const exact = all.filter(x => x.file === target || x.file === target + '.json');
        const matches = exact.length ? exact : all.filter(x => x.file.startsWith(target));
        if (!matches.length) return { handled: true, output: `[hapus sesi] sesi "${target}" tidak ditemukan — lihat daftarnya di /sessions` };
        if (matches.length > 1) return { handled: true, output: `[hapus sesi] "${target}" cocok dengan ${copy.fmtInt(matches.length)} sesi — pakai nomor dari /sessions atau id yang lebih lengkap` };
        item = matches[0];
      }
      if (isActive(item)) {
        return { handled: true, output: '[hapus sesi] sesi itu sedang aktif — tidak bisa dihapus dari dalam dirinya; mulai sesi baru (/clear) dulu, lalu hapus dari /sessions' };
      }
      ctx.picker = { type: 'confirm-delete-session', item, items: [] };
      return { handled: true, output: `Hapus sesi ${sessionLabel(item)}? File-nya hilang permanen dan tidak bisa dikembalikan. (y/N)` };
    }
    const query = sub === 'cari' || sub === 'search' ? args.slice(1).join(' ') : rawArgs.trim();
    if ((sub === 'cari' || sub === 'search') && !query) {
      return { handled: true, output: 'Pakai: /sessions cari <kata> — cari sesi tersimpan dari isinya; /sessions ekspor [md|json] [path] untuk ekspor sesi aktif.' };
    }
    const list = listSessions({ query, limit: 60, dir: ctx.sessionsDir });
    for (const x of list) {
      if (ctx.sessionFile && x.path && path.resolve(ctx.sessionFile) === path.resolve(x.path)) x.active = true;
    }
    if (!list.length) {
      return { handled: true, output: query
        ? `[tidak ada sesi tersimpan yang memuat "${query}" — coba kata lain, atau /sessions untuk daftar terbaru]`
        : '[belum ada sesi tersimpan — sesi tersimpan otomatis sesudah giliran pertama; mulai chat dulu, lalu /resume]' };
    }
    ctx.picker = { type: 'session', items: list, page: 0, pageSize: SESSION_PAGE_SIZE, query };
    return { handled: true, output: sessionPickerText(list, 0, query) };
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
      return { handled: true, output: '[rewind] ditolak: --files rollback file tidak boleh di mode plan (project tidak diubah) — tidak ada yang diubah (percakapan juga tidak dimundurkan).' };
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
      return { handled: true, output: '[goal] ditolak: mode plan (project tidak diubah), perintah --check tidak boleh jalan. Lepas --check atau ganti mode dengan /build.' };
    }
    return { handled: true, output: '', runGoal: parsed };
  }
  if (cmd === 'review') {
    const collected = await reviewLib.collectGitDiff(cwd);
    if (collected.error) return { handled: true, output: collected.error };
    if (collected.empty) {
      return { handled: true, output: '[review] tidak ada diff (staged+unstaged bersih) — tidak ada yang direview.' +
        (collected.untracked.length ? ` File untracked tidak masuk diff: ${collected.untracked.join(', ')}` : '') +
        (collected.secretExcluded && collected.secretExcluded.length
          ? ` Perubahan hanya di file rahasia yang dikecualikan dari diff (isinya tidak dikirim ke provider): ${collected.secretExcluded.join(', ')}` : '') };
    }
    const parsed = reviewLib.parseReviewArgs(rawArgs);
    const target = reviewLib.resolveReviewTarget(cfg, parsed.target);
    const cut = reviewLib.truncateDiff(collected.diff);
    return {
      handled: true, output: '',
      runReview: { target, diffText: cut.text, untracked: collected.untracked, truncatedNote: cut.note, thermos: parsed.thermos, secretExcluded: collected.secretExcluded || [] },
    };
  }
  if (cmd === 'advisor') {
    const question = rawArgs.trim();
    if (!question) {
      return { handled: true, output: 'Pakai: /advisor <pertanyaan keputusan> — konsultasi read-only ke provider/model kedua sebelum keputusan besar atau saat stuck. Contoh: /advisor migrasi DB sekarang atau sesudah rilis?' };
    }
    const target = reviewLib.resolveReviewTarget(cfg, '');
    return { handled: true, output: '', runAdvisor: { target, question } };
  }
  if (cmd === 'todo') {
    // Todo persisten per project (v0.34.0) di ~/.keya/todos — repo
    // tidak dikotori. Daftar yang sama dipakai tool todo model.
    const state = getTodos(ctx);
    // Membuka /todo = pengguna meminta daftarnya: sejak sekarang
    // todo ikut konteks model di sesi ini (v0.57.0).
    ctx.todoRevealed = true; state.revealed = true;
    const sub = (args[0] || '').toLowerCase();
    const usage = 'Pakai: /todo · /todo tambah <teks> · /todo mulai <nomor> · /todo selesai <nomor> · /todo buka <nomor> · /todo hapus <nomor> · /todo bersih (hapus yang selesai) · /todo hapus semua';
    try {
      if (!sub) {
        state.refresh();
        const head = state.corrupt
          ? '[todo] ⚠ file todo rusak (' + state.file + ') — daftar dimulai kosong, file lama dicadangkan saat penulisan berikut\n' : '';
        const sisa = state.items.filter(t => t.status !== 'done').length;
        const bersihHint = state.items.length
          ? `\n${sisa ? sisa + ' tugas belum selesai. ' : ''}Bersihkan: /todo bersih (hapus yang selesai) · /todo hapus semua (hapus semuanya).`
          : '';
        return { handled: true, output: head + todoLib.formatTodos(state.items, { numbered: true, color: true }) +
          bersihHint + '\n' + usage + '\nTersimpan persisten di ~/.keya/todos (per project, di luar repo). Sesi baru tidak menampilkan/menyuntikkan daftar ini sampai /todo dibuka atau sesi lama dilanjutkan.' };
      }
      if (sub === 'tambah' || sub === 'add') {
        const text = rawArgs.replace(/^\S+\s*/, '').trim();
        if (!text) return { handled: true, output: usage };
        state.items = todoLib.addTodo(text, { cwd, home: state.home });
        return { handled: true, output: todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      if (sub === 'bersih' || sub === 'clear') {
        const r = todoLib.clearTodos({ doneOnly: true }, { cwd, home: state.home });
        state.items = r.items;
        return { handled: true, output: `[todo] ${r.removedCount} tugas selesai dihapus.\n` + todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      if (sub === 'hapus' || sub === 'rm' || sub === 'delete') {
        if ((args[1] || '').toLowerCase() === 'semua') {
          const r = todoLib.clearTodos({}, { cwd, home: state.home });
          state.items = r.items;
          return { handled: true, output: `[todo] semua ${r.removedCount} tugas dihapus.` };
        }
        const n = parseInt(args[1], 10);
        if (!Number.isInteger(n)) return { handled: true, output: usage };
        const r = todoLib.removeTodo(n, { cwd, home: state.home });
        state.items = r.items;
        return { handled: true, output: `[todo] dihapus: ${r.removed.text}\n` + todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      const statusMap = {
        selesai: 'done', done: 'done', mulai: 'in_progress', start: 'in_progress',
        buka: 'pending', pending: 'pending',
      };
      if (statusMap[sub]) {
        const n = parseInt(args[1], 10);
        if (!Number.isInteger(n)) return { handled: true, output: usage };
        state.items = todoLib.setTodoStatus(n, statusMap[sub], { cwd, home: state.home });
        return { handled: true, output: todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      return { handled: true, output: usage };
    } catch (e) {
      return { handled: true, output: '[todo] ' + e.message };
    }
  }
  if (cmd === 'mcp') {
    const mgr = getMcp(ctx);
    const sub = (args[0] || '').toLowerCase();
    // OAuth (v0.34.0): /mcp login <nama> [url-redirect|kode] ·
    // /mcp logout <nama>. Login = request keluar + membuka browser,
    // jadi ditolak di mode plan; logout (cabut token lokal/server)
    // tetap boleh — itu mencabut akses, bukan menambahnya.
    if (sub === 'login' || sub === 'logout') {
      const name = args[1];
      if (!name) {
        return { handled: true, output: `Pakai: /mcp ${sub} <nama-server>${sub === 'login' ? ' [url-redirect-lengkap|kode]' : ''} — daftar server: /mcp` };
      }
      if (sub === 'login' && gate.mode === 'plan') {
        return { handled: true, output: '[mcp login] ditolak: mode plan (project tidak diubah) — login OAuth mengirim request dan membuka browser. Ganti mode dengan /build dulu.' };
      }
      try {
        if (sub === 'logout') {
          const r = await mgr.logout(name, { signal: ctx.slashSignal || null });
          return { handled: true, output: r.text };
        }
        const input = rawArgs.replace(/^\S+\s+\S+\s*/, '').trim() || null;
        const r = await mgr.login(name, {
          input,
          interactive: !!ctx.isTTY,
          log: ctx.log || ((m) => console.log(ui.wrapBlock(m))),
          signal: ctx.slashSignal || null,
        });
        return { handled: true, output: r.text };
      } catch (e) {
        return { handled: true, output: '[mcp ' + sub + '] ' + e.message };
      }
    }
    if (sub) {
      return { handled: true, output: 'Pakai: /mcp · /mcp login <nama> [url-redirect|kode] · /mcp logout <nama>' };
    }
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
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] ditolak: mode plan (project tidak diubah).' };
        if (!args[1] || args.length > 2) return { handled: true, output: 'Pakai: /worktree new <nama> — worktree (folder kerja git terpisah) dibuat di .keya/worktrees/<nama>, branch keya/<nama>, dari HEAD (perubahan belum commit tidak ikut).' };
        const wt = worktreeLib.createWorktree({ cwd, name: args[1] });
        return { handled: true, output: `[worktree new ${wt.name}] ${wt.path} · branch ${wt.branch} — sesi utama tetap di ${cwd}. Catatan: tambahkan .keya/worktrees/ ke .gitignore supaya folder utama tidak terlihat kotor.` };
      }
      if (sub === 'rm') {
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] ditolak: mode plan (project tidak diubah).' };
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

module.exports = { processSlash, processTrust, executeGoal, executeReview, executeAdvisor, snapshotPathsSafe, rollbackResultText, rollbackAskText };
