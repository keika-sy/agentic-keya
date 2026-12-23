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
const handoffLib = require('./lane-handoff');
const { checkPermission } = require('./agent-permission');
const { exec } = require('child_process');

// Perintah ukur lane: hanya read-only allowlist (lane-handoff) DAN
// lolos gate izin bash yang sama seperti tool bash biasa — mode
// plan menolak, ask bertanya (terserialisasi), yolo/auto jalan.
function measureRunner(cwd, signal) {
  return (cmd) => new Promise((resolve, reject) => {
    exec(cmd, { cwd, timeout: 30000, maxBuffer: 1024 * 1024, signal }, (err, stdout) => {
      if (err && !stdout) reject(err);
      else resolve({ code: err ? 1 : 0, stdout: stdout || '' });
    });
  });
}

function createSpawnBatch({ swarmState, depth, allowedTools, calls, hooks, hookNoteList,
  hookNotes, hooksLib, gate, signal, spawnSubagent, getTurnCfg, cwd, home, stats,
  sessId, hState, fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir,
  onCheckpoint, onBeforeCompact, mcp, noteTurn } = {}) {
  const spawnResults = new Map();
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
    let askChain = Promise.resolve();
    const serializedAsk = gate && gate.ask ? (summary, sig, opts) => {
      const p = askChain.then(() => gate.ask(summary, sig, opts));
      askChain = p.catch(() => {});
      return p;
    } : null;
    let next = 0;
    const laneWorker = async () => {
      while (next < runnable.length) {
        const item = runnable[next++];
        if (signal && signal.aborted) {
          spawnResults.set(item.k, 'Dibatalkan oleh user (Ctrl+C) — lane tidak dijalankan.');
          continue;
        }
        noteTurn(`swarm lane ${item.lane}: mulai`);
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
            fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, globalSkillsDir, depth, onCheckpoint, onBeforeCompact, mcp,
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
          spawnResults.set(item.k, sub.text + '\n' + handoffLib.formatHandoffSummary(handoff, measureResults));
          noteTurn(`swarm lane ${item.lane}: selesai (${sub.steps} langkah · ${costLib.fmtId(sub.tokens)} tokens · Verification: ${handoff.verification.effective})`);
        } catch (e) {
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
  return { runSpawnBatch, spawnResults, spawnTried };
}

module.exports = { createSpawnBatch };
