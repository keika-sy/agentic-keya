'use strict';
// Eksekusi lane swarm (v0.36.0): spawn_agent berurutan dalam SATU
// respons model dieksekusi PARALEL (maks swarm.maxAgents bersamaan,
// sisanya antre). Prompt izin lane diserialisasi (satu prompt di
// layar pada satu waktu), gate/mode sama dengan induk, statistik
// token dibagi supaya budget gabungan berlaku. Lane gagal = hasil
// error lane itu saja; lane lain lanjut. Ctrl+C: signal yang sama
// membatalkan semua lane. spawnSubagent/hook disuntikkan pemanggil
// (lib/agent.js) supaya tidak ada require sirkular.
const costLib = require('./cost');
const { capLaneReport } = require('./swarm');
const handoffLib = require('./lane-handoff');
const { checkPermission } = require('./agent-permission');
const { spawnCollect, GIT_SAFE_ARGS, gitSafeEnv, gitDiffFiltered, secretDiffNote } = require('./tools');
const { childEnv } = require('./env');

// Perintah ukur lane: hanya read-only allowlist (lane-handoff) DAN
// lolos gate izin bash yang sama seperti tool bash biasa — mode
// plan menolak, ask bertanya (terserialisasi), yolo/auto jalan.
// Eksekusi spawn array tanpa shell + env tersaring (v0.48.0, audit
// tahap 1 temuan 2): dulu exec shell tanpa env scrub/hardening,
// jadi repo asing ber-core.fsmonitor bisa mengeksekusi skrip saat
// lane mengukur git status (auto bash = tanpa prompt). Sekarang
// git memakai GIT_SAFE_ARGS + gitSafeEnv yang sama dengan
// git_status/git_diff, perintah lain childEnv, dan git diff ukur
// ikut mengecualikan file rahasia seperti git_diff.
function measureRunner(cwd, signal) {
  return async (cmd) => {
    if (!handoffLib.isReadOnlyMeasureCommand(cmd)) {
      throw new Error('perintah ukur bukan read-only allowlist — tidak dijalankan');
    }
    const argv = String(cmd).trim().split(/\s+/);
    const finish = (r) => {
      if (r.err && !r.stdout) {
        const e = new Error((r.stderr || '').trim() || r.err.message);
        e.code = typeof r.err.code === 'number' ? r.err.code : 1;
        throw e;
      }
      return { code: r.err ? (typeof r.err.code === 'number' ? r.err.code : 1) : 0, stdout: r.stdout || '' };
    };
    if (argv[0] === 'git' && argv[1] === 'diff') {
      const rest = argv.slice(2);
      const staged = rest.includes('--cached') || rest.includes('--staged');
      const extraArgs = rest.filter(a => a.startsWith('--') && a !== '--cached' && a !== '--staged');
      const paths = rest.filter(a => !a.startsWith('-'));
      const r = await gitDiffFiltered(cwd, { staged, signal, extraArgs, paths });
      const note = secretDiffNote(r.secretExcluded);
      return finish({ ...r, stdout: [r.stdout, note].filter(Boolean).join('\n') });
    }
    const isGit = argv[0] === 'git';
    const r = await spawnCollect(argv[0],
      isGit ? [...GIT_SAFE_ARGS, ...argv.slice(1)] : argv.slice(1),
      { cwd, timeout: 30000, maxBuffer: 1024 * 1024, env: isGit ? gitSafeEnv() : childEnv() },
      signal);
    return finish(r);
  };
}

// Serialisasi prompt interaktif antar-lane (v0.51.0 temuan 18):
// izin, ask_user, dan prompt batas token pertama lane berbagi SATU
// antrean — dulu hanya gate.ask yang diserialisasi, ask_user/token
// pertama tiap lane bisa berebut stdin bersamaan.
function makePromptSerializer() {
  let chain = Promise.resolve();
  return (fn) => {
    const p = chain.then(fn, fn);
    chain = p.then(() => {}, () => {});
    return p;
  };
}

function createSpawnBatch({ swarmState, depth, allowedTools, calls, hooks, hookNoteList,
  hookNotes, hooksLib, gate, signal, spawnSubagent, getTurnCfg, cwd, home, stats,
  sessId, hState, fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir,
  onCheckpoint, onBeforeCompact, mcp, noteTurn, onLaneStart } = {}) {
  const spawnResults = new Map();
  const spawnDurations = new Map(); // k -> durasi nyata lane (temuan 17)
  const spawnAnnounced = new Set(); // k yang sudah tampil live saat mulai
  const spawnTried = new Set();
  const laneNameOf = (args, i) => {
    const raw = args && typeof args.lane === 'string' ? args.lane.trim() : '';
    return raw ? raw.slice(0, 40) : `lane-${i + 1}`;
  };
  const runSpawnBatch = async (from) => {
    if (!swarmState.enabled || depth !== 0) return;
    if (!allowedTools.has('spawn_agent')) return;
    const run = [];
    for (let k = from; k < calls.length; k++) {
      if (calls[k].name !== 'spawn_agent') break;
      let a;
      try { a = JSON.parse(calls[k].arguments || '{}'); } catch { break; }
      if (!a || typeof a !== 'object' || Array.isArray(a)) break;
      run.push({ k, call: calls[k], args: a, lane: laneNameOf(a, run.length) });
    }
    if (run.length < 2) return;
    for (const item of run) spawnTried.add(item.k);
    // Cap total lane per giliran (v0.49.0 temuan 8): kelebihan
    // ditolak jujur ke model, tidak dijalankan diam-diam/antre.
    const cap = swarmState.laneCap || swarmState.maxAgents;
    const allowed = [];
    for (const item of run) {
      if ((swarmState.lanesUsed || 0) >= cap) {
        spawnResults.set(item.k,
          `Ditolak: batas total lane per giliran tercapai (maks ${cap} lane, sudah ${swarmState.lanesUsed} terpakai giliran ini) — lane ${item.lane} tidak dijalankan. Kerjakan bagian ini sendiri atau tunggu giliran berikutnya.`);
        noteTurn(`swarm lane ${item.lane}: ditolak — batas total ${cap} lane per giliran tercapai`);
      } else {
        swarmState.lanesUsed = (swarmState.lanesUsed || 0) + 1;
        allowed.push(item);
      }
    }
    run.length = 0;
    run.push(...allowed);
    if (!run.length) return;
    // Hook PreToolUse per lane, berurutan sebelum batch jalan.
    const runnable = [];
    for (const item of run) {
      const pre = await hooksLib.runHooks(hooks, 'PreToolUse',
        { tool: 'spawn_agent', args: item.args, session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
      hookNoteList.push(...hookNotes('PreToolUse', pre.results));
      if (pre.blocked) {
        spawnResults.set(item.k, `Ditolak: diblokir hook PreToolUse [${pre.blocked.source}]: ${pre.blocked.reason}\n` +
          handoffLib.laneFailureNote(item.lane, new Error('diblokir hook PreToolUse: ' + pre.blocked.reason)));
        noteTurn(`swarm lane ${item.lane}: diblokir hook PreToolUse`);
      } else runnable.push(item);
    }
    if (!runnable.length) return;
    noteTurn(`swarm: ${runnable.length} lane jalan paralel (maks ${swarmState.maxAgents} bersamaan): ${runnable.map(i => i.lane).join(', ')}`);
    const serializePrompt = makePromptSerializer();
    const serializedAsk = gate && gate.ask
      ? (summary, sig, opts) => serializePrompt(() => gate.ask(summary, sig, opts))
      : null;
    const rawAskUser = askUser || (gate && gate.askUser) || null;
    const serializedAskUser = rawAskUser
      ? (spec, opts) => serializePrompt(() => rawAskUser(spec, opts))
      : null;
    let next = 0;
    const laneWorker = async () => {
      while (next < runnable.length) {
        const item = runnable[next++];
        if (signal && signal.aborted) {
          spawnResults.set(item.k, 'Dibatalkan oleh user (Ctrl+C) — lane tidak dijalankan.');
          continue;
        }
        noteTurn(`swarm lane ${item.lane}: mulai`);
        // Tampil live saat lane mulai (temuan 17), bukan sesudah
        // seluruh batch selesai di loop sekuensial.
        if (typeof onLaneStart === 'function') {
          try { onLaneStart(item); spawnAnnounced.add(item.k); } catch {}
        }
        const laneT0 = Date.now();
        try {
          const sub = await spawnSubagent({
            cfg: getTurnCfg(), cwd, signal, home,
            gate: serializedAsk ? { ...gate, ask: serializedAsk } : gate,
            agentName: typeof item.args.agent === 'string' && item.args.agent ? item.args.agent : null,
            laneName: item.lane, sharedStats: true,
            task: item.args.task,
            model: typeof item.args.model === 'string' && item.args.model ? item.args.model : null,
            isolation: typeof item.args.isolation === 'string' && item.args.isolation ? item.args.isolation : null,
            sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
            fetchImpl, webEndpoints, askUser: serializedAskUser, jobs, globalSkillsDir, depth, onCheckpoint, onBeforeCompact, mcp,
          });
          // Kontrak handoff (v0.37.0): kategori bukti lane diparse +
          // measurements diverifikasi ulang ber-gate sebelum hasil
          // lane sampai ke koordinator.
          const handoff = handoffLib.parseLaneHandoff(sub.text);
          const measureResults = handoff.measurements.length
            ? await handoffLib.verifyMeasurements(handoff.measurements, {
                run: measureRunner(cwd, signal),
                allow: async (cmd) => !!gate && (await checkPermission(
                  serializedAsk ? { ...gate, ask: serializedAsk } : gate,
                  'bash', { command: cmd }, cwd, signal)) === true,
              })
            : [];
          spawnDurations.set(item.k, Date.now() - laneT0);
          spawnResults.set(item.k, capLaneReport(sub.text + '\n' + handoffLib.formatHandoffSummary(handoff, measureResults)));
          noteTurn(`swarm lane ${item.lane}: selesai (${sub.steps} langkah · ${costLib.fmtId(sub.tokens)} tokens · Verification: ${handoff.verification.effective})`);
        } catch (e) {
          spawnDurations.set(item.k, Date.now() - laneT0);
          const cancelled = e && e.name === 'AbortError';
          spawnResults.set(item.k, cancelled
            ? 'Dibatalkan oleh user (Ctrl+C) — lane dihentikan.'
            : '✗ lane ' + item.lane + ' gagal: ' + e.message + '\n' + handoffLib.laneFailureNote(item.lane, e));
          noteTurn(`swarm lane ${item.lane}: ${cancelled ? 'dibatalkan' : 'gagal — lane lain tetap jalan'}`);
        }
      }
    };
    const workers = Math.min(swarmState.maxAgents, runnable.length);
    await Promise.all(Array.from({ length: workers }, () => laneWorker()));
    // Hook PostToolUse per lane yang benar-benar jalan.
    for (const item of runnable) {
      const res = spawnResults.get(item.k);
      const post = await hooksLib.runHooks(hooks, 'PostToolUse',
        { tool: 'spawn_agent', args: item.args, session_id: sessId, mode: gate && gate.mode, result: String(res), is_error: /^(✗|Error|Ditolak|Dibatalkan)/.test(String(res)) }, { cwd, signal });
      hookNoteList.push(...hookNotes('PostToolUse', post.results));
    }
  };
  return { runSpawnBatch, spawnResults, spawnTried, spawnDurations, spawnAnnounced };
}

module.exports = { createSpawnBatch, measureRunner, makePromptSerializer };
