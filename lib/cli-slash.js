'use strict';
// Slash command REPL (dipisah dari bin/keya.js, v0.32.0):
// processSlash + /trust + eksekusi /goal dan /review + rollback.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('./compat');
const { loadStore, configuredProviderNames, resolveContextWindow } = require('./config');
const { spawnSubagent, splitForCompact, buildCompacted, historyStats, summarizeHistory, expandDiffText, fetchModels } = require('./agent');
const { toolDefsFor } = require('./tools');
const { runDoctor } = require('./doctor');
const checkpointLib = require('./checkpoint');
const costLib = require('./cost');
const { formatJobs, formatJob } = require('./jobs');
const { popUndo, sessionChanges, revertPath } = require('./undo');
const { copyText } = require('./clipboard');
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
const { persistSetting, applyTheme, switchProvider, providerCatalog, modelPickerText, comboPickerList, applyComboSelection, deactivateCombo, setModelArg, loadManualSkill, tampilanStatusText, applyUIToggle, TAMPILAN_TOGGLES, sessionPickerText, sessionLabel, SESSION_PAGE_SIZE } = require('./cli-model');
const comboLib = require('./combo');
const hasOwnCombo = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

function snapshotPathsSafe(cwd, targets, opts) {
  try { return checkpointLib.snapshotPaths(cwd, targets, opts); }
  catch (e) { return { manifest: null, notes: [e.message] }; }
}

// Teks hasil rollback (audit fase 3a temuan 10): daftar file yang
// berubah dari keadaan sebelum rollback, hasil per file, ringkasan
// failed, dan snapshot pengaman + cara membatalkan rollback ini.
function rollbackResultText(r) {
  if (r.error) return '[rollback] ' + r.error;
  const lines = [`[rollback ${r.manifest.id}]`];
  const planLines = checkpointLib.formatRollbackPlan(r.plan);
  if (r.plan && r.plan.changes.length) {
    lines.push('Files changed vs before rollback:');
    lines.push(...planLines);
  } else if (planLines.length) {
    lines.push(...planLines);
  }
  lines.push(...r.actions);
  if (r.failed && r.failed.length) {
    lines.push(`⚠ ${copy.fmtInt(r.failed.length)} files failed rollback (${r.failed.map(f => f.path).join(', ')}) — others above already changed.`);
  }
  if (r.safety) {
    lines.push(`[safety snapshot ${r.safety.id} · ${r.safety.name}] pre-rollback state saved — undo via /rollback ${r.safety.id}`);
  } else if (!r.plan || !r.plan.changes.length) {
    lines.push('[rollback] no files changed — no safety snapshot made.');
  }
  return lines.join('\n');
}

// Hentikan semua job background dan TUNGGU sampai benar-benar mati
// sebelum keya exit (temuan 11: job abaikan SIGTERM tidak boleh jadi
// orphan). Return { before, stopped, pending } atau null bila tidak
// ada yang jalan. pending > 0 = masih hidup sesudah SIGTERM+SIGKILL.

function rollbackAskText(plan) {
  const m = plan.manifest;
  return `rollback: restore files to checkpoint ${m.id}${m.name ? ' (' + m.name + ')' : ''}? Will change:\n`
    + checkpointLib.formatRollbackPlan(plan).join('\n')
    + '\nCurrent state is snapshotted first, so this rollback can be undone via /rollback.'
    + '\n— ' + copy.onceOnlyText();
}

// /trust = pengaturan trust project, dua lapis (v0.30.1): item prompt
// (command/rule/skill/agent/instruksi) bawaan langsung active; item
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
    ? 'off'
    : (item.trusted ? 'active'
       : (kind === 'hooks' || kind === 'mcp') ? 'not allowed yet (exec)' : 'untrusted');
  const labels = {
    commands: 'Command', rules: 'Rule', agents: 'Agent', hooks: 'Hook',
    skills: 'Skill', instruksi: 'Instructions', mcp: 'MCP server',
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
    if (!matches.length) return { error: `[trust] not found: ${raw} — see /trust.` };
    if (matches.length > 1) {
      return { error: `[trust] "${raw}" is ambiguous (${matches.map(m => m.kind + '/' + m.item.name).join(', ')}) — use full: /trust ${matches[0].kind}/${matches[0].item.name}` };
    }
    return { target: matches[0] };
  };
  const enable = ({ kind, item }) => {
    trustLib.recordTrust(item.trustPath || item.path, item.hash);
    return `[trust] ${kind}/${item.name} trusted (content hash ${item.hash.slice(0, 8)}…)`;
  };
  const disable = ({ kind, item }) => {
    trustLib.recordUntrust(item.trustPath || item.path);
    return `[trust] ${kind}/${item.name} off — inactive until turned on again`;
  };
  const setMode = (on) => {
    const note = persistSetting('trustProject', on);
    if (ctx && ctx.cfg) ctx.cfg.trustProject = on;
    const env = process.env.KEYA_TRUST_PROJECT;
    const envNote = (env === '0' || env === '1')
      ? ` Note: env KEYA_TRUST_PROJECT=${env} wins this session.`
      : '';
    return on
      ? `[trust] default mode: project prompt items on; hook/MCP (exec) still need per-hash approval (${note}).${envNote}`
      : `[trust] strict mode: all project items need per-hash approval via /trust first (${note}).${envNote}`;
  };

  if (!argv.length) {
    const lines = [copy.trustStatusText(strict)];
    if (!all.length) {
      lines.push('No project command/rule/agent/hook/skill/instruction/MCP server here. Global ones in ~/.keya are yours.');
    } else {
      for (const kind of Object.keys(labels)) {
        const group = all.filter(p => p.kind === kind);
        if (!group.length) continue;
        lines.push('', C.boldCyan(`${labels[kind]} (${copy.fmtInt(group.length)}):`));
        for (const entry of group) {
          const st = statusOf(entry);
          const paintSt = st === 'active' ? C.green(st) : st === 'off' ? C.red(st) : C.yellow(st);
          lines.push(`  ${C.cyan(kind + '/' + entry.item.name)} — ${paintSt} — ${C.dim(clipMiddle(String(entry.item.path || ''), 48))}`);
          if (entry.item.description) lines.push('      ' + C.dim(cutWord(String(entry.item.description).replace(/\s+/g, ' '), 100)));
          // Temuan 42: apa yang akan dijalankan/dihubungi terlihat
          // SEBELUM user menyetujui /trust <item>/semua.
          if (entry.item.detail) lines.push('      ' + C.yellow(cutWord(String(entry.item.detail), 220)));
        }
      }
    }
    lines.push('',
      'Off: /trust matikan <kind>/<name> or /trust matikan semua.',
      'On: /trust nyalakan <kind>/<name> or /trust nyalakan semua.',
      strict
        ? 'Back to default (prompt on, exec per-hash): /trust bawaan.'
        : 'Strict mode (all items per-hash): /trust ketat.');
    return lines.join('\n');
  }

  const [head, ...rest] = argv;
  const sub = head.toLowerCase();
  try {
    if (sub === 'ketat') return setMode(false);
    if (sub === 'bawaan' || sub === 'longgar') return setMode(true);
    if (sub === 'matikan' || sub === 'nyalakan') {
      const fn = sub === 'matikan' ? disable : enable;
      if (!rest.length) return `Usage: /trust ${sub} <kind>/<name> or /trust ${sub} semua.`;
      if (rest[0] === 'semua') {
        if (!all.length) return '[trust] no project items — they live in .keya/ or AGENTS.md/KEYA.md; global ~/.keya is yours.';
        return all.map(fn).join('\n') + '\nApplies from next use.';
      }
      const r = resolveTarget(rest.join(' '));
      if (r.error) return r.error;
      return fn(r.target) + ' — applies from next use.';
    }
    if (sub === 'semua') {
      if (!all.length) return '[trust] no project items — they live in .keya/ or AGENTS.md/KEYA.md; global ~/.keya is yours.';
      return all.map(enable).join('\n') + '\nApplies from next use; changed content = approve again.';
    }
    const r = resolveTarget(argv.join(' '));
    if (r.error) return r.error;
    if (statusOf(r.target) === 'active' && !trustLib.isDenied(r.target.item.trustPath || r.target.item.path)) {
      // Di mode bawaan item sudah active; tetap catat hash supaya mode
      // ketat nanti tidak menanya ulang untuk isi yang sama.
      enable(r.target);
      return `[trust] ${r.target.kind}/${r.target.item.name} already on (hash saved for strict mode).`;
    }
    return enable(r.target) + ' — applies from next use; changed content = approve again.';
  } catch (e) {
    return '[trust] failed to save: ' + e.message;
  }
}


// --- /goal + /review eksekutor bersama REPL & dashboard (v0.28.0) ---
// io: { log(text), runGoalTurn(prompt) -> teks jawaban, getSignal(),
// setGoalLabel(label|null) }. Gate check /goal sama seperti bash:
// plan menolak, ask interactive ditanya sekali, ask non-interactive
// menolak jujur, yolo/auto jalan.
async function executeGoal(ctx, spec, io) {
  const { gate, cwd } = ctx;
  if (spec.check) {
    if (gate.mode === 'plan') {
      io.log('[goal] denied: plan mode, --check cannot run. Drop --check or switch with /build.');
      return;
    }
    if (gate.mode === 'ask' && !autoBash(gate)) {
      if (!gate.interactive || !gate.ask || !ctx.isTTY) {
        io.log(`[goal] check "${spec.check}" needs bash approval — non-interactive: use --yolo. Goal not run.`);
        return;
      }
      const ans = await gate.ask(`bash (goal check, runs each iteration): ${spec.check}\n${copy.autoScopeText('bash')}`, io.getSignal ? io.getSignal() : null, { autoCategory: 'bash' });
      if (ans === 'a') enableAutoBash(gate);
      else if (ans !== 'y') { io.log('[goal cancelled — check not approved]'); return; }
    }
  }
  const budget = goalLib.tokenBudget();
  ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: true, iteration: 0, result: null };
  io.log(`[goal start] ${spec.condition} · max ${copy.fmtInt(spec.max)} iterations · budget ${copy.fmtInt(budget)} tokens${spec.check ? ` · check "${spec.check}"` : ''} · done on marker ${goalLib.GOAL_DONE_MARKER}${spec.check ? ' + check exit 0' : ''} · Ctrl+C stops cleanly`);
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
            io.log(`[goal check] "${spec.check}" exit ${r.code == null ? '(cancelled/timeout)' : r.code + (r.code === 0 ? ' (ok)' : '')}`);
            if (r.aborted) { const e = new Error('cancelled'); e.name = 'AbortError'; throw e; }
            return r;
          }
        : null,
    });
    ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: false, iteration: result.iterations, result };
    io.log(goalLib.formatGoalResult(result, spec));
  } catch (e) {
    ctx.goal = { condition: spec.condition, check: spec.check, max: spec.max, running: false, iteration: ctx.goal ? ctx.goal.iteration : 0, result: null };
    io.log('[goal failed] ' + e.message);
  } finally {
    ctx.goalLabel = null;
    if (io.setGoalLabel) io.setGoalLabel(null);
  }
}

// /review: subagent konteks bersih, allowlist read-only + gate plan
// dipaksa di semua mode. Temuan masuk riwayat sebagai msgs assistant
// supaya giliran berikut bisa menindaklanjutinya; file tidak diubah.
async function executeReview(ctx, spec, io) {
  const { cfg, gate, cwd } = ctx;
  const { target, diffText, untracked, truncatedNote, thermos, secretExcluded = [] } = spec;
  io.log(`[review${thermos ? ' --thermos' : ''} · ${target.label}] diff staged+unstaged, read-only${thermos ? ' · two parallel rubrics + synthesis' : ''}${truncatedNote ? ' · ' + truncatedNote : ''}${untracked.length ? ` · untracked not reviewed: ${untracked.join(', ')}` : ''}${secretExcluded.length ? ` · secret files excluded: ${secretExcluded.join(', ')}` : ''}`);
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
    jobs: ctx.jobs, mcp: getMcp(ctx), // allowlist read-only menyaring tool MCP quit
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
    io.log(e && e.name === 'AbortError' ? '[review cancelled]' : '[review failed] ' + e.message);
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
  // meninggalkan picker theme active menelan chat berikutnya).
  // Cabang yang opening picker memasangnya lagi di bawah.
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
    // Bagian system prompt dicatat saat dibangun; session resume / belum ada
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
      const lines = ['Select provider — number, name, or q/Esc to cancel:'];
      names.forEach((n, i) => lines.push(`  ${String(i + 1).padStart(String(names.length).length)}. ${copy.activeMarkColumn(n === cfg.provider)}${n} — ${store.providers[n].model}`));
      return { handled: true, output: lines.join('\n') };
    }
    const out = switchProvider(ctx, args[0]);
    return { handled: true, output: out || ('Provider not found: ' + args[0]), compactHeader: !!out };
  }
  if (cmd === 'model' && args[0]) {
    const out = await setModelArg(ctx, args.join(' '));
    return { handled: true, output: out, compactHeader: !/tidak ditemukan|not found|ambigu|ambiguous|failed/i.test(out) };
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
  // sub-perintah teks. Combo active menggantikan rantai
  // fallbackProviders selama active.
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
      if (!name) return { handled: true, output: 'Usage: /combo use <name|off> — list: /combo list' };
      if (['off', 'mati', 'tidak'].includes(name.toLowerCase())) {
        if (!cfg.activeCombo && !cfg.comboEnvBlocked) {
          return { handled: true, output: '[combo] no combo on — nothing to turn off. Model/provider stays ' + `${cfg.provider || '-'}/${cfg.model || '-'}.` };
        }
        const off = deactivateCombo(ctx);
        return { handled: true, compactHeader: true, output: `[combo] off${off.replace(/^; combo "[^"]*" (?:dimatikan|off)/, '')} — model/provider stays ${cfg.provider || '-'}/${cfg.model || '-'}; /fallback applies again.` };
      }
      const applied = applyComboSelection(ctx, name);
      return { handled: true, compactHeader: !/tidak ditemukan|not found|tidak diaktifkan|not enabled/.test(applied.output), output: applied.output };
    }
    if (sub === 'buat' || sub === 'create') {
      const name = args[1] || '';
      const strategy = comboLib.normalizeStrategy(args[2]);
      const nameErr = comboLib.comboNameError(name);
      if (nameErr || !strategy || !args[3]) {
        return { handled: true, output: `Usage: /combo create <name> <fallback|rotasi|vote> <provider/model,...>${nameErr ? ' — ' + nameErr : ''}${args[2] && !strategy ? ` — unknown strategy "${args[2]}" (fallback/rotasi/vote)` : ''}` };
      }
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" exists — edit members via /combo or delete first: /combo delete ${name}` };
      }
      if (Object.keys(combos).length >= comboLib.COMBO_MAX) {
        return { handled: true, output: `[combo] max ${copy.fmtInt(comboLib.COMBO_MAX)} combos saved — delete an unused one first.` };
      }
      const parsed = comboLib.parseMembersArg({ providers: store.providers }, args.slice(3).join(''));
      if (parsed.error) return { handled: true, output: '[combo] ' + parsed.error };
      if (strategy === 'vote' && parsed.members.length < 2) {
        return { handled: true, output: '[combo] vote needs at least 2 members.' };
      }
      combos[name] = { strategy, members: parsed.members };
      const r = comboLib.persistCombos(combos, cfg.activeCombo || undefined);
      syncCfgCombos(combos);
      const lines = [
        `[combo] combo "${name}" [${strategy}] created: ${parsed.members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${r.saved ? 'saved to config' : `⚠ not saved (${r.error}), this session only`}`,
      ];
      if (strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, parsed.members.length));
      lines.push(`Turn on: /combo use ${name}`);
      return { handled: true, output: lines.join('\n') };
    }
    if (sub === 'hapus' || sub === 'delete' || sub === 'remove') {
      const name = args[1] || '';
      if (!name) return { handled: true, output: 'Usage: /combo delete <name> — list: /combo list' };
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (!hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" not found — list: /combo list` };
      }
      const wasActive = cfg.activeCombo === name || cfg.comboEnvBlocked === name;
      delete combos[name];
      const r = comboLib.persistCombos(combos, wasActive ? null : (cfg.activeCombo || undefined));
      syncCfgCombos(combos);
      if (wasActive) { cfg.activeCombo = null; cfg.comboEnvBlocked = null; }
      return {
        handled: true, compactHeader: wasActive,
        output: `[combo] combo "${name}" deleted${wasActive ? ' (was on — combo off, model/provider stays ' + `${cfg.provider || '-'}/${cfg.model || '-'})` : ''} — ${r.saved ? 'saved to config' : `⚠ not saved (${r.error})`}`,
      };
    }
    if (sub === 'strategi' || sub === 'strategy') {
      const name = args[1] || '';
      const strategy = comboLib.normalizeStrategy(args[2]);
      if (!name || !strategy) {
        return { handled: true, output: 'Usage: /combo strategy <name> <fallback|rotasi|vote>' };
      }
      const store = loadStore(false);
      const combos = comboLib.normalizeCombos(store.combos);
      if (!hasOwnCombo(combos, name)) {
        return { handled: true, output: `[combo] combo "${name}" not found — list: /combo list` };
      }
      if (strategy === 'vote' && combos[name].members.length < 2) {
        return { handled: true, output: `[combo] vote needs at least 2 members — "${name}" has ${copy.fmtInt(combos[name].members.length)}; add members via /combo first.` };
      }
      combos[name] = { ...combos[name], strategy };
      const r = comboLib.persistCombos(combos, cfg.activeCombo || undefined);
      syncCfgCombos(combos);
      if (cfg.activeCombo === name && cfg._comboState) {
        cfg._comboState.nextIndex = 0;
        cfg._comboState.lastServed = null;
      }
      const lines = [
        `[combo] combo "${name}" strategy: ${strategy} — ${r.saved ? 'saved to config' : `⚠ not saved (${r.error}), this session only`}`,
      ];
      if (strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, combos[name].members.length));
      return { handled: true, compactHeader: cfg.activeCombo === name, output: lines.join('\n') };
    }
    return { handled: true, output: 'Usage: /combo [list|create <name> <fallback|rotasi|vote> <provider/model,...>|delete <name>|use <name|off>|strategy <name> <fallback|rotasi|vote>]' };
  }
  if (cmd === 'skills' && args[0]) {
    return { handled: true, output: loadManualSkill(ctx, args[0]) };
  }
  if (cmd === 'skills') {
    // REPL linear TTY mengintersep ini jadi menu panah (lihat handleLine);
    // jalur ini untuk dashboard + pipa: daftar bernomor, ketik nomor/nama
    // untuk memuat, q cancel.
    const result = skillsLib.discoverSkills({ cwd });
    if (!result.skills.length) {
      return { handled: true, output: skillsLib.formatSkillList(result, { color: true }) };
    }
    ctx.picker = { type: 'skill', items: result.skills.map(s => s.name) };
    const lines = ['Select skill to load — number, name, or q/Esc to cancel:'];
    result.skills.forEach((s, i) => lines.push(`  ${i + 1}. ${C.cyan(s.name)} ${C.dim('[' + s.source + ']')} — ${s.description ? s.description.slice(0, 80) : '(no description)'}`));
    for (const line of skillsLib.formatUntrustedSkills(result)) lines.push('  ' + line);
    if (result.problems.length) {
      lines.push(C.boldYellow('Problems (skipped):'));
      for (const p of result.problems) lines.push(`  ${C.yellow('⚠')} ${C.cyan(p.name)} ${C.dim('[' + p.source + ']')}: ${p.reason}`);
    }
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'theme') {
    if (args[0]) {
      let name = args.join(' ');
      if (/^\d+$/.test(name)) name = ui.THEMES[parseInt(name, 10) - 1];
      name = ui.normalizeThemeName(name);
      if (!name) return { handled: true, output: 'Unknown theme: ' + args.join(' ') + ' (options: ' + ui.THEMES.join(', ') + '; alias: bawaan, pink, purple, orange)' };
      return { handled: true, output: applyTheme(name, ctx), compactHeader: true };
    }
    ctx.picker = { type: 'theme', items: [...ui.THEMES] };
    const lines = ['Select theme — number, name, or q/Esc to cancel:'];
    ui.THEMES.forEach((t, i) => lines.push(`  ${String(i + 1).padStart(String(ui.THEMES.length).length)}. ${copy.activeMarkColumn(t === ui.getTheme())}${ui.THEME_LABELS[t] || t}`));
    lines.push('Aliases: bawaan = default, pink = merah-muda. Saved to config.');
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'banner') {
    // Banner besar hanya awal session; /banner menampilkannya lagi
    // atas permintaan (logo dicetak pemanggil REPL bila TTY).
    return { handled: true, output: ui.banner(headerInfo(ctx)), banner: true };
  }
  // /tampilan (v0.63.0): gabungan /header /markdown /syntax
  // /treediff /full /notify. Terminal tanpa argumen = picker
  // (repl/dashboard mengintersep); pipa = daftar status + argumen.
  if (cmd === 'tampilan') {
    const sub = (args[0] || '').toLowerCase();
    if (!sub) return { handled: true, output: tampilanStatusText(ctx) };
    if (sub === 'header') {
      return { handled: true, output: ui.compactHeader(headerInfo(ctx)), compactHeaderOnly: true };
    }
    if (sub === 'full') {
      return processSlash('/expand' + (args[1] ? ' ' + args.slice(1).join(' ') : ''), ctx);
    }
    if (TAMPILAN_TOGGLES[sub]) {
      const arg = (args[1] || '').toLowerCase();
      if (!arg) {
        return { handled: true, output: tampilanStatusText(ctx) };
      }
      if (arg !== 'on' && arg !== 'off') {
        return { handled: true, output: `Usage: /tampilan ${sub} on|off` };
      }
      return { handled: true, output: applyUIToggle(ctx, sub, arg === 'on') };
    }
    return { handled: true, output: 'Usage: /tampilan [header|markdown|syntax|treediff|notify on|off|full [file]] — no arg shows status.' };
  }
  if (cmd === 'live') {
    const arg = (args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      cfg.liveTrace = arg === 'on';
      return { handled: true, output: `[live ${arg}] Live Trace ${arg === 'on' ? 'on — live activity (reading/editing/running + streaming output)' : 'off — compact view'} — ${persistSetting('liveTrace', cfg.liveTrace)}` + envNote('KEYA_LIVE') };
    }
    if (arg) return { handled: true, output: 'Usage: /live [on|off]' };
    return { handled: true, output: `[live] ${cfg.liveTrace !== false ? 'on — live activity in TTY' : 'off — compact view'}${envFrom('KEYA_LIVE')} — change: /live on|off` };
  }
  if (cmd === 'expand') {
    // Diff penuh giliran terakhir (v0.23.0): data di ctx.lastDiffs,
    // diisi renderer tiap giliran yang mengubah file; session baru kosong.
    // Lebar mengikuti kotak REPL; dashboard = teks polos di panel chat.
    const box = !ctx.dashboard && ui.boxEnabled(process.stdout) && !!process.stdin.isTTY;
    const width = box ? ui.boxWidth(process.stdout) - 4 : (ui.cliWidth() || 80);
    const plain = !!(ctx.dashboard || 'NO_COLOR' in process.env || process.env.TERM === 'dumb' || !process.stdout.isTTY);
    // /expand steps: detail utuh tree giliran terakhir (tree tampil
    // diringkas per run sejenis, v0.42.0). Tanpa argumen: diff bila
    // ada, selain itu detail steps bila ada.
    const wantTree = /^(steps|tree)$/i.test(args[0] || '');
    if (wantTree || (!args.length && !(ctx.lastDiffs || []).length && (ctx.lastTree || []).length)) {
      return {
        handled: true,
        output: (ctx.lastTree || []).length
          ? '[expand steps] last turn steps:\n' + ctx.lastTree.join('\n')
          : '[expand steps] no tool steps in last turn yet.',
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
    if (args[0] === 'daftar' || args[0] === 'list') {
      const list = checkpointLib.listCheckpoints();
      if (!list.length) return { handled: true, output: '[checkpoint] none yet. Create: /checkpoint.' };
      return { handled: true, output: 'Saved checkpoints (max 20):\n' + list.map((m, i) => '  ' + checkpointLib.fmtCheckpoint(m, i + 1)).join('\n') + '\nRestore: /rollback <number|id> · delete: /checkpoint delete <number|id>' };
    }
    if ((args[0] === 'hapus' || args[0] === 'delete')) {
      // Audit fase 3a temuan 9: argumen wajib — tanpa argumen dulu
      // mengdelete checkpoint terakhir diam-diam. Sekarang tampilkan
      // cara pakai + daftar singkat, tidak mengdelete apa pun.
      if (!args[1]) {
        const list = checkpointLib.listCheckpoints();
        const lines = ['Usage: /checkpoint delete <number|id> — argument required.'];
        if (list.length) {
          lines.push('Saved checkpoints (newest last):');
          list.slice(-5).forEach((m, i) => lines.push('  ' + checkpointLib.fmtCheckpoint(m, list.length - Math.min(5, list.length) + i + 1)));
          if (list.length > 5) lines.push(`  …and ${copy.fmtInt(list.length - 5)} older — full list: /checkpoint list`);
        } else lines.push('No saved checkpoints yet.');
        return { handled: true, output: lines.join('\n') };
      }
      const target = checkpointLib.findCheckpoint(args[1]);
      if (!target) return { handled: true, output: '[checkpoint] not found — see /checkpoint list' };
      const detail = `checkpoint ${target.id}${target.name ? ' "' + target.name + '"' : ''} · ${copy.fmtInt((target.files || []).length)} file${target.ts ? ' · ' + new Date(target.ts).toLocaleString('id-ID') : ''}`;
      if (ctx.isTTY && gate.mode === 'ask' && gate.interactive && gate.ask) {
        const ans = await gate.ask(`checkpoint delete: delete ${detail}? It can no longer be used for /rollback; this cannot be undone.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') return { handled: true, output: '[checkpoint] not deleted' };
      }
      const m = checkpointLib.deleteCheckpoint(args[1]);
      return { handled: true, output: m ? `[checkpoint ${m.id} deleted — cannot be used for rollback or undone]` : '[checkpoint] not found — see /checkpoint list' };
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
      if (!targets.length) return { handled: true, output: '[checkpoint] no changed files this session — name files: /checkpoint <file…> [name]' };
    }
    const { manifest, notes } = snapshotPathsSafe(cwd, targets, { name: nameParts.join(' ') });
    if (!manifest) return { handled: true, output: '[checkpoint] failed: ' + (notes.join('; ') || 'no files to snapshot') };
    markCheckpoint(ctx, ctx.getMessages(), manifest.id); // bersesuaian untuk /rewind
    if (ctx.sessionFile) saveCtxSession(ctx, ctx.getMessages());
    return { handled: true, output: `[checkpoint ${manifest.id}] ${copy.fmtInt(manifest.files.length)} files saved${manifest.name ? ' · ' + manifest.name : ''} — restore: /rollback ${manifest.id}` + (notes.length ? '\n⚠ ' + notes.join('\n⚠ ') : '') };
  }
  if (cmd === 'rollback') {
    // Tanpa argumen = checkpoint terakhir (memang desainnya; beda
    // dengan /checkpoint delete yang wajib argumen — temuan 9).
    if (gate.mode === 'plan') return { handled: true, output: '[rollback] denied: plan mode.' };
    const plan = checkpointLib.planRollback(cwd, args[0]);
    if (plan.error) return { handled: true, output: '[rollback] ' + plan.error };
    // Temuan 10: mode ask konfirmasi sekali dengan daftar file yang
    // akan ditimpa/didelete/dibuat ulang. Yolo/pipa tetap jalan, tapi
    // daftar + snapshot pengaman tetap tampil di output.
    if (plan.changes.length && gate.mode === 'ask' && gate.interactive && gate.ask) {
      const ans = await gate.ask(rollbackAskText(plan), ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[rollback] cancelled — no files changed' };
    }
    const r = checkpointLib.rollbackCheckpoint(cwd, plan.manifest.id);
    return { handled: true, output: rollbackResultText(r) };
  }
  if (cmd === 'cost') {
    return { handled: true, output: costLib.formatCost(ctx.sessionStats, cfg) };
  }
  // Budget token session (v0.33.0): /budget tampil, /budget <angka> atur
  // (tersimpan config tokenBudget), /budget off matikan. Mati secara
  // bawaan bila belum pernah diatur.
  if (cmd === 'budget') {
    const arg = (args[0] || '').toLowerCase();
    const used = (ctx.sessionStats && ctx.sessionStats.total) || 0;
    if (!arg) {
      if (!cfg.tokenBudget) {
        return { handled: true, output: `[budget] off — no session token limit (used ${copy.fmtInt(used)}). Set: /budget <number>, e.g. 200000. Warn at 80%, compact when low, ask/stop when out.` };
      }
      return { handled: true, output: `[budget] ${resilience.formatBudgetLine(used, cfg.tokenBudget)} · change: /budget <number> · off: /budget off` };
    }
    if (arg === 'off' || arg === 'mati' || arg === '0') {
      cfg.tokenBudget = null;
      if (ctx.sessionStats) ctx.sessionStats._budgetWarned = false;
      return { handled: true, output: `[budget] off — ${persistSetting('tokenBudget', undefined)}` +
        (process.env.KEYA_TOKEN_BUDGET ? ' (note: env KEYA_TOKEN_BUDGET wins next start)' : '') };
    }
    // Angka polos, pemisah ribuan titik, atau sufiks k (200k = 200000).
    const m = arg.match(/^(\d[\d.]*)(k)?$/);
    const value = m ? parseInt(m[1].replace(/\./g, ''), 10) * (m[2] ? 1000 : 1) : NaN;
    if (!Number.isFinite(value) || value < 1) {
      return { handled: true, output: 'Usage: /budget [number|off] — e.g. 200000 or 200k; no arg shows remaining.' };
    }
    cfg.tokenBudget = value;
    if (ctx.sessionStats) ctx.sessionStats._budgetWarned = false;
    return { handled: true, output: `[budget] ${copy.fmtInt(value)} tokens per session — ${persistSetting('tokenBudget', value)} · ${resilience.formatBudgetLine(used, value)}` +
      (process.env.KEYA_TOKEN_BUDGET ? ' (note: env KEYA_TOKEN_BUDGET wins next start)' : '') };
  }
  // Urutan fallback provider failover (v0.33.0): /fallback tampil,
  // /fallback nama1,nama2 atur (tersimpan config fallbackProviders),
  // /fallback off kosongkan. Failover tidak mengubah provider active.
  if (cmd === 'fallback') {
    const arg = args.join('').toLowerCase();
    if (!arg) {
      const names = resilience.fallbackNames(cfg);
      const problems = resilience.fallbackProblems(cfg);
      const lines = [`[fallback] active provider: ${cfg.provider || '-'} · fallbacks: ${names.length ? names.join(' → ') : '(none)'}`];
      for (const prob of problems) lines.push('  ⚠ ' + prob);
      lines.push('Set: /fallback <name1,name2> · clear: /fallback off. Switches only after transient retries (429/5xx/network), for that turn only.');
      return { handled: true, output: lines.join('\n') };
    }
    if (arg === 'off' || arg === 'mati' || arg === 'kosong') {
      cfg.fallbackProviders = [];
      return { handled: true, output: `[fallback] fallbacks cleared — ${persistSetting('fallbackProviders', [])}` +
        (process.env.KEYA_FALLBACK_PROVIDERS !== undefined ? ' (note: env KEYA_FALLBACK_PROVIDERS wins next start)' : '') };
    }
    const wanted = arg.split(',').map(x => x.trim()).filter(Boolean);
    const store = loadStore(false);
    const known = configuredProviderNames(store);
    const bad = wanted.filter(n => !known.includes(n) || n === cfg.provider);
    if (!wanted.length || bad.length) {
      return { handled: true, output: `[fallback] invalid names: ${bad.join(', ') || '(empty)'} — configured: ${known.join(', ') || '(none)'}; active provider (${cfg.provider || '-'}) cannot be its own fallback.` };
    }
    cfg.fallbackProviders = [...new Set(wanted)];
    cfg.providers = store.providers;
    return { handled: true, output: `[fallback] fallbacks: ${cfg.fallbackProviders.join(' → ')} — ${persistSetting('fallbackProviders', cfg.fallbackProviders)}` +
      (process.env.KEYA_FALLBACK_PROVIDERS !== undefined ? ' (note: env KEYA_FALLBACK_PROVIDERS wins next start)' : '') };
  }
  // Mode swarm otomatis (v0.36.0): /swarm tampil, /swarm on|off
  // saklar, /swarm <2-10> active dengan maks lane paralel segitu.
  // Tersave config swarm:{enabled,maxAgents}; env KEYA_SWARM /
  // KEYA_SWARM_MAX_AGENTS menang saat start berikut.
  if (cmd === 'swarm') {
    const arg = (args[0] || '').toLowerCase();
    const current = swarmLib.normalizeSwarm(cfg.swarm);
    if (!arg) {
      const envNoteSwarm = (process.env.KEYA_SWARM === '0' || process.env.KEYA_SWARM === '1' ||
        process.env.KEYA_SWARM_MAX_AGENTS)
        ? ' (from env KEYA_SWARM/KEYA_SWARM_MAX_AGENTS this session)' : '';
      return { handled: true, output: swarmLib.formatSwarmStatus(current, { color: true }) + envNoteSwarm };
    }
    const next = swarmLib.parseSwarmArg(arg, current);
    if (!next) {
      return { handled: true, output: 'Usage: /swarm [on|off|<2-10>] — no arg shows status; number = max parallel lanes.' };
    }
    cfg.swarm = next;
    const note = persistSetting('swarm', next);
    const envWarn = (process.env.KEYA_SWARM === '0' || process.env.KEYA_SWARM === '1' ||
      process.env.KEYA_SWARM_MAX_AGENTS)
      ? ' (note: env KEYA_SWARM/KEYA_SWARM_MAX_AGENTS wins next start)' : '';
    return {
      handled: true, compactHeader: true,
      output: (next.enabled
        ? `[swarm] on · max ${next.maxAgents} parallel lanes — big tasks split to subagents, small ones direct (${note})`
        : `[swarm] off — solo work; manual spawn_agent still works (${note})`) + envWarn,
    };
  }
  // Antre prompt offline (v0.33.0): daftar/cancel/kirim. File antre
  // persisten ~/.keya/queue.json; REPL yang mengurus kirim otomatis.
  if (cmd === 'queue') {
    const sub = (args[0] || '').toLowerCase();
    const file = (ctx.queueControl && ctx.queueControl.file) || resilience.defaultQueueFile();
    if (sub === 'batal' || sub === 'cancel' || sub === 'delete') {
      const sel = args[1] || '';
      if (!sel) return { handled: true, output: 'Usage: /queue cancel <number|id|all>' };
      const removed = resilience.removeQueued(file, sel);
      if ((sel === 'semua' || sel === 'all') && ctx.queueControl && ctx.queueControl.cancelResume) {
        ctx.queueControl.cancelResume();
      }
      if (ctx.queueControl && ctx.queueControl.onChanged) ctx.queueControl.onChanged();
      return { handled: true, output: removed.length
        ? `[queue] ${copy.fmtInt(removed.length)} queued prompts cancelled — will not send.`
        : `[queue] no queued prompt matches "${sel}" — see /queue.` };
    }
    if (sub === 'kirim' || sub === 'send') {
      const { items, error } = resilience.loadQueue(file);
      if (error) return { handled: true, output: '[queue] ' + error };
      if (!items.length && !(ctx.queueControl && ctx.queueControl.resumePending)) {
        return { handled: true, output: '[queue] queue empty.' };
      }
      const mine = items.filter(i => !i.cwd || i.cwd === cwd);
      if (!mine.length && !(ctx.queueControl && ctx.queueControl.resumePending)) {
        return { handled: true, output: '[queue] queued prompts are from another folder — not sent here. Open keya there, or cancel via /queue cancel.' };
      }
      if (ctx.queueControl && ctx.queueControl.sendNow) ctx.queueControl.sendNow();
      return { handled: true, output: '[queue] sending now — probing connection, sends when network returns.' };
    }
  // Lanjut giliran terputus (v0.33.0): hasil tool tercatat tidak
  // diulang; tool berstatus tidak diketahui ditanyakan dulu, lalu
  // ditandai jujur — tidak ditebak.
  if (sub === 'lanjut') {
    const msgs = ctx.getMessages();
    const pending = resilience.analyzePendingTurn(msgs);
    if (pending.state === 'complete') {
      return { handled: true, output: '[queue lanjut] no interrupted turn — last reply complete. Send a new prompt.' };
    }
    if (pending.state === 'unknown-tools') {
      const names = pending.pending.map(x => x.name).join(', ');
      if (!(ctx.isTTY && gate.interactive && gate.ask)) {
        return { handled: true, output: `[queue lanjut] tool status unknown: ${names} — not guessed or auto-rerun. Run /queue lanjut interactively, or check state and send a new prompt.` };
      }
      const ans = await gate.ask(
        `queue lanjut: tool status unknown: ${names} — may or may not have run. Mark it in history (no rerun) and resume so the model checks real state first?\n` + copy.onceOnlyText(),
        ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[queue lanjut] cancelled — history unchanged, tools not rerun.' };
      resilience.markUnknownTools(msgs, pending.pending);
      ctx.setMessages(msgs);
      saveCtxSession(ctx, msgs);
    }
    return { handled: true, output: '[queue lanjut] resuming interrupted turn — recorded tools not rerun.', resumeTurn: true };
  }
    if (sub) return { handled: true, output: 'Usage: /queue [lanjut|cancel <number|id|all>|send]' };
    const { items, error } = resilience.loadQueue(file);
    const lines = [];
    if (error) lines.push('[queue] ⚠ ' + error);
    lines.push(resilience.formatQueue(items, cwd));
    if (ctx.queueControl && ctx.queueControl.resumePending) {
      lines.push('[queue] interrupted turn waiting for connection — auto-resumes online, or now: /queue lanjut.');
    }
    if (cfg.offlineQueue === false) lines.push('[queue] offline queue off (offlineQueue:false / KEYA_OFFLINE_QUEUE=0) — new prompts not queued.');
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'bg') {
    const command = args.join(' ');
    if (!command) return { handled: true, output: 'Usage: /bg <command>' };
    if (gate.mode === 'plan') return { handled: true, output: '[bg] denied: plan mode.' };
    if (!ctx.jobs) return { handled: true, output: '[bg] background jobs unavailable in this mode.' };
    if (gate.mode === 'ask' && !autoBash(gate)) {
      if (!gate.interactive || !gate.ask) return { handled: true, output: '[bg] needs approval — non-interactive: use --yolo.' };
      const ans = await gate.ask('bash (background, 60 min limit, runs until done/timeout/keya quit): ' + command + '\n' + copy.autoScopeText('bash'), ctx.slashSignal || null, { autoCategory: 'bash' });
      if (ans === 'a') enableAutoBash(gate);
      else if (ans !== 'y') return { handled: true, output: '[bg] cancelled' };
    }
    const job = ctx.jobs.start(command, cwd);
    return { handled: true, output: `[bg #${job.id}] running in background (60 min limit): ${command} — watch /jobs, output /jobs ${job.id}` };
  }
  if (cmd === 'jobs' && !args[0]) return { handled: true, output: formatJobs(ctx.jobs) };
  if (cmd === 'jobs') {
    if (!ctx.jobs) return { handled: true, output: '[jobs] background jobs unavailable in this mode.' };
    if (args[0] === 'stop') {
      // Temuan 11: wait proses benar-benar mati (SIGTERM -> grace
      // -> SIGKILL grup) sebelum melaporkan dihentikan.
      const before = ctx.jobs.get(args[1]);
      if (!before) return { handled: true, output: '[jobs] not found — see /jobs' };
      if (before.status !== 'jalan' && before.status !== 'menghentikan' && before.status !== 'stops') {
        return { handled: true, output: `[jobs #${before.id}] already ${before.status}.` };
      }
      const job = await ctx.jobs.stop(args[1]);
      if (job.status === 'dihentikan' || job.status === 'stopped') return { handled: true, output: `[jobs #${job.id}] stopped (process confirmed dead).` };
      return { handled: true, output: `[jobs #${job.id}] still alive after SIGTERM+SIGKILL — status ${job.status}, check /jobs.` };
    }
    return { handled: true, output: formatJob(ctx.jobs.get(args[0])) };
  }
  if (cmd === 'undo') {
    const r = popUndo(cwd);
    if (!r) return { handled: true, output: '[undo] no file changes to undo (bash not undone) — session changes: /diff.' };
    if (r.conflict) {
      const msg = r.reason && (r.reason.includes('denied') || r.reason.includes('tidak valid') || r.reason.includes('invalid'))
        ? `conflict: ${r.path} ${r.reason}, entry kept`
        : r.reason === 'sudah didelete'
        ? `conflict: ${r.path} deleted since Keya wrote it — undo cancelled, entry kept`
        : r.reason && r.reason.startsWith('restore failed')
          ? `conflict: ${r.path} ${r.reason} — undo cancelled, entry kept`
          : `conflict: ${r.path} changed since Keya wrote it — undo cancelled, entry kept`;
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
    if (!last) return { handled: true, output: '[copy] no assistant reply yet — chat first, then /copy.' };
    return { handled: true, output: copyText(last) ? `last reply copied (${copy.fmtInt(last.length)} chars)` : 'clipboard unavailable on this device' };
  }
  if (cmd === 'clear') {
    const msgsNow = ctx.getMessages();
    const visible = msgsNow.filter(m => m.role !== 'system').length;
    if (ctx.isTTY && gate.interactive && gate.ask && visible > 0) {
      const ans = await gate.ask(`clear: clear this session context (${copy.fmtInt(visible)} msgs)? Unsaved context is lost. Saved session file stays; reopen with /resume.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
      if (ans !== 'y') return { handled: true, output: '[clear] cancelled — session unchanged' };
    }
    ctx.snapshots = []; ctx.branchMeta = null; ctx.checkpointMarks = []; ctx.goal = null; ctx.goalLabel = null; sessionsLib.resetSessionScopedState(ctx); ctx.ruleInjected = new Set(); ctx.sessionId = randomUUID(); ctx.hookState = {}; ctx.todoRevealed = false; if (ctx.todosState) { ctx.todosState.revealed = false; ctx.todosState.sessionTexts = new Set(); } ctx.setMessages([{ role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) }]); ctx.sessionStart = Date.now(); ctx.sessionStats = costLib.newCostStats(); ctx.sessionFile = null; return { handled: true, output: '[session cleared — old context gone; saved file kept, reopen with /resume]', compactHeader: true }; }
  if (cmd === 'plan') { gate.mode = 'plan'; return { handled: true, output: '[plan mode — no project changes; write/edit/bash/todo denied; web + secret files ask]', compactHeader: true }; }
  if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; return { handled: true, output: '[build mode — ' + copy.modeLabel(gate.mode) + ']', compactHeader: true }; }
  if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; return { handled: true, output: '[mode ' + copy.modeLabel(gate.mode) + ']', compactHeader: true }; }
  if (cmd === 'diff') {
    // v0.9.0: /diff = perubahan file session ini dari stack undo (bukan git).
    // v0.11.0 (audit S5): disaring ke entry sejak session ini dimulai
    // (ctx.sessionStart) — label "session ini" sekarang benar, bukan seluruh
    // stack persisten lintas session.
    const groups = sessionChanges(cwd, ctx.sessionStart || 0);
    ctx.lastDiff = groups;
    if (!groups.length) return { handled: true, output: '[diff] no tracked file changes this session (bash changes untracked) — edit via keya first.' };
    const lines = ['Session file changes:'];
    groups.forEach((g, i) => lines.push(`  ${i + 1}. ${g.path} — ${copy.fmtInt(g.edits)}× edited${g.first.backup === null ? ' (new file)' : ''}`));
    lines.push('Revert: /revert <number|path>. Bash changes untracked here.');
    return { handled: true, output: lines.join('\n') };
  }
  if (cmd === 'revert') {
    const arg = args.join(' ');
    if (!arg) return { handled: true, output: 'Usage: /revert <number|path> — list: /diff' };
    let target = arg;
    if (/^\d+$/.test(arg)) {
      const groups = ctx.lastDiff || sessionChanges(cwd, ctx.sessionStart || 0);
      const g = groups[parseInt(arg, 10) - 1];
      if (!g) return { handled: true, output: 'Number out of range — run /diff first.' };
      target = g.path;
    }
    const r = revertPath(cwd, target, ctx.sessionStart || 0); // S5: hanya entry session ini
    if (!r) return { handled: true, output: `[revert] ${target} not in session changes` };
    if (r.conflict) {
      if (r.reason && (r.reason.includes('denied') || r.reason.includes('tidak valid') || r.reason.includes('invalid'))) {
        return { handled: true, output: `conflict: ${r.path} ${r.reason} — revert cancelled, file untouched` };
      }
      const why = r.reason === 'sudah didelete' ? 'deleted' : (r.reason && r.reason.startsWith('restore failed')) ? r.reason : 'changed';
      return { handled: true, output: `conflict: ${r.path} ${why} since Keya wrote it — revert cancelled, file untouched` };
    }
    ctx.lastDiff = sessionChanges(cwd, ctx.sessionStart || 0);
    return { handled: true, output: `[revert] ${r.path} ${r.action}` };
  }
  if (cmd === 'compact') {
    // /compact-advisor gabung ke sini (v0.63.0): saran advisor
    // tampil di output /compact; saklarnya /compact advisor on|off.
    if ((args[0] || '').toLowerCase() === 'advisor') {
      const sub = (args[1] || '').toLowerCase();
      const cur = memoryLite.normalizeMemoryLite(cfg.memoryLite);
      if (sub === 'on' || sub === 'off') {
        cfg.memoryLite = { ...cur, compactAdvisor: sub === 'on' };
        const note = persistSetting('memoryLite', cfg.memoryLite);
        return { handled: true, output: `[compact advisor] ${sub === 'on' ? 'on — suggests manual /compact at thresholds, never auto-compacts' : 'off'} (${note})` };
      }
      return { handled: true, output: `[compact advisor] ${cur.compactAdvisor ? 'on' : 'off'} — change: /compact advisor on|off` };
    }
    const advisorNote = memoryLite.normalizeMemoryLite(cfg.memoryLite).compactAdvisor
      ? '[compact] advisor on: reminds you at thresholds, never auto-compacts (off: /compact advisor off)'
      : '[compact] advisor off (on: /compact advisor on)';
    const msgs = ctx.getMessages();
    const split = splitForCompact(msgs);
    if (!split) return { handled: true, output: '[compact] session short (≤ 2 turns) — no need yet.\n' + advisorNote };
    const before = historyStats(msgs);
    if (ctx.log) ctx.log(`[compact] summarizing ${split.head.length} msgs…`);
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
      if (ctx.slashSignal && ctx.slashSignal.aborted) return { handled: true, output: '[compact] cancelled (Ctrl+C) — history unchanged.' };
      return { handled: true, output: '[compact] failed: ' + e.message + ' — history unchanged.' };
    }
    if (!summary.trim()) return { handled: true, output: '[compact] empty summary from provider — history unchanged.' };
    const backup = archiveSession(msgs); // backup penuh SEBELUM riwayat diganti
    const compacted = buildCompacted(msgs, summary);
    ctx.snapshots = []; ctx.checkpointMarks = []; // snapshot diturunkan segar dari riwayat ringkas
    ctx.setMessages(compacted);
    saveCtxSession(ctx, compacted);
    const after = historyStats(compacted);
    return { handled: true, output: `[compact] ${copy.fmtInt(before.count)} msgs (~${ui.fmtId(before.tokens)} tokens) → ${copy.fmtInt(after.count)} msgs (~${ui.fmtId(after.tokens)} tokens)\n[compact] full history backup: ${backup}\n${advisorNote}` };
  }
  if (cmd === 'resume' || cmd === 'sessions') {
    // /sessions cari <kata> | /sessions <kata>: saring session tersimpan
    // dari isinya. /sessions ekspor [md|json] [path]: ekspor session
    // AKTIF ke file project (markdown terbaca / JSON utuh tanpa
    // system prompt + base64 gambar).
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'ekspor' || sub === 'export') {
      const format = (args[1] || 'md').toLowerCase();
      if (!['md', 'markdown', 'json'].includes(format)) {
        return { handled: true, output: 'Usage: /sessions export [md|json] [path] — md transcript, json structured.' };
      }
      const isJson = format === 'json';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      let target = args[2] || `keya-session-${stamp}.${isJson ? 'json' : 'md'}`;
      const { writeGuardedFile, guardPath } = require('./tools');
      try {
        // File bawaan tidak menimpa ekspor sebelumnya. Path eksplisit
        // yang sudah ada TIDAK ditimpa diam-diam (temuan 44): tanya
        // dulu di terminal interactive, atau --force eksplisit.
        if (!args[2] || args[2] === '--force') {
          target = `keya-session-${stamp}.${isJson ? 'json' : 'md'}`;
          for (let i = 2; fs.existsSync(guardPath(cwd, target)); i++) {
            target = `keya-session-${stamp}-${i}.${isJson ? 'json' : 'md'}`;
          }
        } else if (fs.existsSync(guardPath(cwd, target)) && !args.includes('--force')) {
          if (ctx.isTTY && gate.interactive && gate.ask) {
            const ans = await gate.ask(
              `export session: ${target} exists — overwrite? Old content lost.\n` + copy.onceOnlyText(),
              ctx.slashSignal || null, { autoCategory: null });
            if (ans !== 'y') {
              return { handled: true, output: `[export session] cancelled — ${target} kept` };
            }
          } else {
            return { handled: true, output: `[export session] ${target} exists — not overwritten. Use another path or --force: /sessions export ${format} ${target} --force` };
          }
        }
        const date = new Date().toISOString();
        const content = isJson
          ? sessionsLib.sessionToJson(ctx.getMessages(), { date })
          : sessionsLib.sessionToMarkdown(ctx.getMessages(), { date });
        writeGuardedFile(cwd, target, content);
        return { handled: true, output: `[export session] ${target} (${isJson ? 'JSON' : 'markdown'}, ${copy.fmtInt(content.length)} chars) — no system prompt or image base64.` };
      } catch (e) {
        return { handled: true, output: '[export session] failed: ' + e.message };
      }
    }
    // /sessions delete <nomor|id> | /sessions delete semua (v0.58.0):
    // konfirmasi satu steps (y/n lines berikut, jalan juga di pipa).
    // Nomor = nomor di daftar /sessions; id = nama file session (boleh
    // tanpa .json, boleh awalan unik). Sesi active tidak bisa didelete.
    if (sub === 'hapus' || sub === 'delete' || sub === 'rm') {
      const target = (args[1] || '').trim();
      if (!target || args.length > 2) {
        return { handled: true, output: 'Usage: /sessions delete <number|id> · /sessions delete all (except active). Numbers: /sessions.' };
      }
      const isActive = (x) => !!(ctx.sessionFile && x.path && path.resolve(ctx.sessionFile) === path.resolve(x.path));
      if (/^(semua|all)$/i.test(target)) {
        const all = listSessions({ limit: 100000, dir: ctx.sessionsDir });
        const deletable = all.filter(x => !isActive(x));
        if (!all.length) return { handled: true, output: '[no saved sessions — nothing to delete]' };
        if (!deletable.length) return { handled: true, output: '[delete session] only the active session is saved — start new (/clear) first, then /sessions delete all' };
        ctx.picker = { type: 'confirm-delete-all-sessions', items: [] };
        return { handled: true, output: `Delete ${copy.fmtInt(deletable.length)} saved sessions${all.length > deletable.length ? ' (active kept)' : ''}? Permanent, cannot undo. (y/N)` };
      }
      let item = null;
      if (/^\d+$/.test(target)) {
        item = listSessions({ limit: 60, dir: ctx.sessionsDir })[parseInt(target, 10) - 1] || null;
        if (!item) return { handled: true, output: `[delete session] number ${target} out of range — see /sessions` };
      } else {
        const all = listSessions({ limit: 100000, dir: ctx.sessionsDir });
        const exact = all.filter(x => x.file === target || x.file === target + '.json');
        const matches = exact.length ? exact : all.filter(x => x.file.startsWith(target));
        if (!matches.length) return { handled: true, output: `[delete session] session "${target}" not found — see /sessions` };
        if (matches.length > 1) return { handled: true, output: `[delete session] "${target}" matches ${copy.fmtInt(matches.length)} sessions — use number or fuller id` };
        item = matches[0];
      }
      if (isActive(item)) {
        return { handled: true, output: '[delete session] that session is active — start new (/clear) first, then delete via /sessions' };
      }
      ctx.picker = { type: 'confirm-delete-session', item, items: [] };
      return { handled: true, output: `Delete session ${sessionLabel(item)}? Permanent, cannot undo. (y/N)` };
    }
    const query = sub === 'cari' || sub === 'search' ? args.slice(1).join(' ') : rawArgs.trim();
    if ((sub === 'cari' || sub === 'search') && !query) {
      return { handled: true, output: 'Usage: /sessions search <word> · /sessions export [md|json] [path].' };
    }
    const list = listSessions({ query, limit: 60, dir: ctx.sessionsDir });
    for (const x of list) {
      if (ctx.sessionFile && x.path && path.resolve(ctx.sessionFile) === path.resolve(x.path)) x.active = true;
    }
    if (!list.length) {
      return { handled: true, output: query
        ? `[no saved session contains "${query}" — try another word, or /sessions]`
        : '[no saved sessions — auto-saved after first turn; chat first, then /resume]' };
    }
    ctx.picker = { type: 'session', items: list, page: 0, pageSize: SESSION_PAGE_SIZE, query };
    return { handled: true, output: sessionPickerText(list, 0, query) };
  }
  if (cmd === 'rewind') {
    const filesFlag = args.includes('--files');
    const positional = args.filter(a => a !== '--files');
    if (positional.length > 1 || positional.some(a => a.startsWith('--'))) {
      return { handled: true, output: 'Usage: /rewind [n] [--files] — n integer >= 1 (default 1); --files also rolls back files.' };
    }
    const n = positional.length ? Number(positional[0]) : 1;
    const msgs = ctx.getMessages();
    const plan = sessionsLib.planRewind(msgs, ctxSnapshots(ctx, msgs), n);
    if (plan.error) return { handled: true, output: plan.error };
    if (filesFlag && gate.mode === 'plan') {
      return { handled: true, output: '[rewind] denied: --files not allowed in plan mode — nothing changed.' };
    }
    const checkpoint = plan.checkpointId ? checkpointLib.findCheckpoint(plan.checkpointId) : null;
    const lines = [`[rewind] back ${copy.fmtInt(n)} turns (${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Used tokens not refunded.`];
    let doRollback = false;
    // Temuan 10: rencana perubahan file disiapkan dulu supaya
    // konfirmasi/tawaran menyebut file yang ditimpa/didelete, dan
    // rollback-nya sendiri membuat snapshot pengaman.
    const rbPlan = checkpoint ? checkpointLib.planRollback(cwd, checkpoint.id) : null;
    if (checkpoint && filesFlag) {
      doRollback = true;
      if (rbPlan && rbPlan.error) { doRollback = false; lines.push('[rollback] ' + rbPlan.error); }
      else if (rbPlan && rbPlan.changes.length && gate.mode === 'ask' && gate.interactive && gate.ask && ctx.isTTY) {
        const ans = await gate.ask(rollbackAskText(rbPlan), ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') { doRollback = false; lines.push('[file rollback cancelled — chat still rewound]'); }
      }
    } else if (checkpoint && gate.mode !== 'plan' && gate.interactive && gate.ask && ctx.isTTY) {
      // Terminal interactive: tawarkan, jangan rollback diam-diam.
      const daftar = rbPlan && !rbPlan.error && rbPlan.changes.length
        ? ' Will change:\n' + checkpointLib.formatRollbackPlan(rbPlan).join('\n')
        : ` (${copy.fmtInt(checkpoint.files.length)} file)`;
      const ans = await gate.ask(`also roll back files to matching checkpoint ${checkpoint.id}${checkpoint.name ? ' (' + checkpoint.name + ')' : ''}?${daftar}\nCurrent state snapshotted first, so it can be undone.\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
      if (ans === 'y') doRollback = true;
      else lines.push(`[files not rolled back] matching checkpoint ${checkpoint.id} — anytime: /rollback ${checkpoint.id}`);
    } else if (checkpoint) {
      lines.push(`[files not rolled back] matching checkpoint ${checkpoint.id}${checkpoint.name ? ' (' + checkpoint.name + ')' : ''} — /rewind ${n} --files before, or now /rollback ${checkpoint.id}`);
    } else {
      lines.push('[files not rolled back] no matching checkpoint (auto only for big edits; manual: /checkpoint before risky turns).');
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
  if (cmd === 'goal') {
    const parsed = goalLib.parseGoalArgs(rawArgs);
    if (parsed.error) return { handled: true, output: parsed.error };
    if (parsed.kind === 'status') return { handled: true, output: goalLib.formatGoalStatus(ctx.goal) };
    if (parsed.kind === 'clear') {
      if (ctx.goal && ctx.goal.running) return { handled: true, output: '[goal] running — stop with Ctrl+C.' };
      const had = !!ctx.goal;
      ctx.goal = null;
      ctx.goalLabel = null;
      return { handled: true, output: had ? '[goal clear] goal deleted.' : '[goal] no active goal — start: /goal <condition>.' };
    }
    if (parsed.check && gate.mode === 'plan') {
      return { handled: true, output: '[goal] denied: plan mode, --check cannot run. Drop --check or switch with /build.' };
    }
    return { handled: true, output: '', runGoal: parsed };
  }
  if (cmd === 'review') {
    const collected = await reviewLib.collectGitDiff(cwd);
    if (collected.error) return { handled: true, output: collected.error };
    if (collected.empty) {
      return { handled: true, output: '[review] no diff (staged+unstaged clean) — nothing to review.' +
        (collected.untracked.length ? ` Untracked not in diff: ${collected.untracked.join(', ')}` : '') +
        (collected.secretExcluded && collected.secretExcluded.length
          ? ` Only secret files changed, excluded from diff (not sent): ${collected.secretExcluded.join(', ')}` : '') };
    }
    const parsed = reviewLib.parseReviewArgs(rawArgs);
    const target = reviewLib.resolveReviewTarget(cfg, parsed.target);
    const cut = reviewLib.truncateDiff(collected.diff);
    return {
      handled: true, output: '',
      runReview: { target, diffText: cut.text, untracked: collected.untracked, truncatedNote: cut.note, thermos: parsed.thermos, secretExcluded: collected.secretExcluded || [] },
    };
  }
  if (cmd === 'todo') {
    // Todo persisten per project (v0.34.0) di ~/.keya/todos — repo
    // tidak dikotori. List yang sama dipakai tool todo model.
    const state = getTodos(ctx);
    // Membuka /todo = pengguna meminta daftarnya: sejak sekarang
    // todo ikut konteks model di session ini (v0.57.0).
    ctx.todoRevealed = true; state.revealed = true;
    const sub = (args[0] || '').toLowerCase();
    const usage = 'Usage: /todo · /todo add <text> · /todo start <number> · /todo done <number> · /todo pending <number> · /todo delete <number> · /todo clear (done only) · /todo delete semua';
    try {
      if (!sub) {
        state.refresh();
        const head = state.corrupt
          ? '[todo] ⚠ todo file corrupt (' + state.file + ') — starting empty, old file backed up on next write\n' : '';
        const sisa = state.items.filter(t => t.status !== 'done').length;
        const bersihHint = state.items.length
          ? `\n${sisa ? sisa + ' tasks not done. ' : ''}Clean: /todo clear (done only) · /todo delete semua (all).`
          : '';
        return { handled: true, output: head + todoLib.formatTodos(state.items, { numbered: true, color: true }) +
          bersihHint + '\n' + usage + '\nSaved in ~/.keya/todos (per project, outside repo). New sessions hide it until /todo or resume.' };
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
        return { handled: true, output: `[todo] ${r.removedCount} done tasks deleted.\n` + todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      if (sub === 'delete' || sub === 'rm' || sub === 'delete') {
        if ((args[1] || '').toLowerCase() === 'semua') {
          const r = todoLib.clearTodos({}, { cwd, home: state.home });
          state.items = r.items;
          return { handled: true, output: `[todo] all ${r.removedCount} tasks deleted.` };
        }
        const n = parseInt(args[1], 10);
        if (!Number.isInteger(n)) return { handled: true, output: usage };
        const r = todoLib.removeTodo(n, { cwd, home: state.home });
        state.items = r.items;
        return { handled: true, output: `[todo] deleted: ${r.removed.text}\n` + todoLib.formatTodos(state.items, { numbered: true, color: true }) };
      }
      const statusMap = {
        done: 'done', done: 'done', mulai: 'in_progress', start: 'in_progress',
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
    // /mcp logout <nama>. Login = request quit + opening browser,
    // jadi denied di mode plan; logout (cabut token lokal/server)
    // tetap boleh — itu mencabut akses, bukan menambahnya.
    if (sub === 'login' || sub === 'logout') {
      const name = args[1];
      if (!name) {
        return { handled: true, output: `Usage: /mcp ${sub} <server>${sub === 'login' ? ' [full-redirect-url|code]' : ''} — list: /mcp` };
      }
      if (sub === 'login' && gate.mode === 'plan') {
        return { handled: true, output: '[mcp login] denied: plan mode — OAuth login sends requests + opens browser. Switch with /build.' };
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
      return { handled: true, output: 'Usage: /mcp · /mcp login <name> [redirect-url|code] · /mcp logout <name>' };
    }
    // Mode PLAN read-only (v0.30.1): daftar saja, server tidak di-start.
    if (gate.mode !== 'plan') await mgr.ensure(); // server terpercaya/global di-start untuk daftar tool; belum izin tidak di-start
    else mgr.discoveryOnly();
    return { handled: true, output: mcpLib.formatMcp(mgr) + (gate.mode === 'plan' ? '\n(plan mode: MCP servers not started)' : '') };
  }
  if (cmd === 'worktree') {
    const sub = (args[0] || 'list').toLowerCase();
    try {
      if (sub === 'list') {
        return { handled: true, output: worktreeLib.formatWorktrees(worktreeLib.listWorktrees({ cwd })) };
      }
      if (sub === 'new') {
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] denied: plan mode.' };
        if (!args[1] || args.length > 2) return { handled: true, output: 'Usage: /worktree new <name> — in .keya/worktrees/<name>, branch keya/<name>, from HEAD (uncommitted changes excluded).' };
        const wt = worktreeLib.createWorktree({ cwd, name: args[1] });
        return { handled: true, output: `[worktree new ${wt.name}] ${wt.path} · branch ${wt.branch} — main session stays in ${cwd}. Note: gitignore .keya/worktrees/.` };
      }
      if (sub === 'rm') {
        if (gate.mode === 'plan') return { handled: true, output: '[worktree] denied: plan mode.' };
        const force = args.includes('--force');
        const branch = args.includes('--branch');
        const positional = args.slice(1).filter(a => a !== '--force' && a !== '--branch');
        if (positional.length !== 1 || positional[0].startsWith('--')) {
          return { handled: true, output: 'Usage: /worktree rm <name> [--force] [--branch] — dirty denied without --force.' };
        }
        if (ctx.isTTY && gate.mode === 'ask' && gate.ask) {
          const ans = await gate.ask(`worktree rm: delete worktree "${positional[0]}"${force ? ' FORCE (uncommitted changes lost, cannot undo)' : ''}${branch ? ' + branch keya/' + positional[0] + ' (branch deleted too)' : ' (branch keya/' + positional[0] + ' kept)'}?\n${copy.onceOnlyText()}`, ctx.slashSignal || null, { autoCategory: null });
          if (ans !== 'y') return { handled: true, output: '[worktree rm cancelled]' };
        }
        const r = worktreeLib.removeWorktree({ cwd, name: positional[0], force, branch });
        return { handled: true, output: r.text };
      }
      return { handled: true, output: 'Usage: /worktree [new <name>|list|rm <name> [--force] [--branch]]' };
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
      return { handled: true, output: `[command /${custom.name}] invalid mode "${custom.mode}" (ask/plan/yolo) — not run. Fix frontmatter in ${custom.path}.` };
    }
    if (!custom.body) {
      return { handled: true, output: `[command /${custom.name}] empty command — not run.` };
    }
    if (!custom.trusted) {
      // Project = prompt pihak ketiga. Di terminal interactive tanya
      // sekali; di pipa/non-interactive tolak jujur (jangan jalan
      // diam-diam, jangan mengonsumsi lines pipa berikutnya sebagai
      // jawaban izin).
      if (ctx.isTTY && gate.ask) {
        const preview = commandsLib.templatePreview(custom.body);
        const summary = [
          `trust: command project /${custom.name} untrusted`,
          `file: ${custom.path}`,
          custom.description ? `description: ${custom.description}` : null,
          custom.mode
            ? `command mode: ${custom.mode} (can only lower session mode ${gate.mode})`
            : `command mode: (follows session mode ${gate.mode})`,
          custom.model ? `command model: ${custom.model}` : null,
          preview.length ? 'template start:\n' + preview.map(l => '  ' + l).join('\n') : null,
          'This is a project prompt. Allow this command? Trust saved per content hash; changes re-ask.',
          copy.onceOnlyText(),
        ].filter(Boolean).join('\n');
        const ans = await gate.ask(summary, ctx.slashSignal || null, { autoCategory: null });
        if (ans !== 'y') {
          return { handled: true, output: `[command /${custom.name} cancelled — untrusted]` };
        }
        try { trustLib.recordTrust(custom.path, custom.hash); }
        catch (e) { return { handled: true, output: '[trust] failed to save trust: ' + e.message }; }
      } else {
        return { handled: true, output: `[command /${custom.name}] untrusted project command — not run. Read ${custom.path}, then allow: /trust ${custom.name}.` };
      }
    }
    // Delegasi agent: (v0.27.0): validasi target sebelum giliran —
    // agent tidak ditemukan / project untrusted denied jujur.
    if (custom.agent) {
      const resolved = await resolveCommandAgent(custom, cwd, gate, ctx.isTTY);
      if (resolved.error) return { handled: true, output: resolved.error };
    }
    // Mode command hanya menurunkan izin relatif mode session saat ini.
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

module.exports = { processSlash, processTrust, executeGoal, executeReview, snapshotPathsSafe, rollbackResultText, rollbackAskText };
