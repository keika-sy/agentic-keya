'use strict';
// /goal (v0.28.0): loop giliran sampai kondisi tercapai. Selesai hanya
// bila model menyatakan selesai lewat baris persis "GOAL_DONE" DAN
// perintah --check (bila ada) exit 0. Batas: maks iterasi (default 10,
// 1-50) dan budget token loop (default 200.000 token sesi, env
// KEYA_GOAL_TOKEN_BUDGET). Ctrl+C berhenti bersih. Perintah check
// dijalankan pemanggil lewat gate izin bash yang sama — lib ini hanya
// parsing, penanda, dan mesin loop-nya.
const { spawn } = require('child_process');
const { childEnv } = require('./env');

const GOAL_DONE_MARKER = 'GOAL_DONE';
const DEFAULT_MAX = 10;
const MAX_LIMIT = 50;
const DEFAULT_TOKEN_BUDGET = 200000;

function tokenBudget(env = process.env) {
  const n = Math.floor(Number(env.KEYA_GOAL_TOKEN_BUDGET));
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_TOKEN_BUDGET;
}

// Tokenisasi argumen dengan kutip tunggal/ganda untuk --check "...".
function tokenize(s) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (const ch of String(s)) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      has = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) { out.push(cur); cur = ''; has = false; }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) return null; // kutip tidak tertutup
  if (has || cur) out.push(cur);
  return out;
}

// Parse argumen /goal. Return { kind: 'status'|'clear' } |
// { kind: 'start', condition, check, max } | { error }.
function parseGoalArgs(raw) {
  const text = String(raw || '').trim();
  if (!text) return { kind: 'status' };
  if (text === 'clear') return { kind: 'clear' };
  const tokens = tokenize(text);
  if (!tokens) return { error: '[goal] kutip tidak tertutup — pakai /goal <kondisi> [--check "<perintah>"] [--max N]' };
  const condParts = [];
  let check = null;
  let max = DEFAULT_MAX;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--check') {
      if (tokens[i + 1] == null || tokens[i + 1] === '') {
        return { error: '[goal] --check butuh perintah: /goal <kondisi> --check "<perintah>"' };
      }
      check = tokens[++i];
    } else if (t === '--max') {
      const v = tokens[++i];
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
        return { error: `[goal] --max tidak valid: ${v == null ? '(kosong)' : v} — pakai bilangan bulat 1-${MAX_LIMIT} (bawaan ${DEFAULT_MAX}).` };
      }
      max = n;
    } else if (t.startsWith('--')) {
      return { error: `[goal] flag tidak dikenal: ${t} — pakai /goal <kondisi> [--check "<perintah>"] [--max N]` };
    } else {
      condParts.push(t);
    }
  }
  const condition = condParts.join(' ').trim();
  if (!condition) return { error: 'Pakai: /goal <kondisi> [--check "<perintah>"] [--max N] · /goal (status) · /goal clear' };
  return { kind: 'start', condition, check, max };
}

function hasGoalDone(text) {
  return String(text || '').split('\n').some(line => line.trim() === GOAL_DONE_MARKER);
}

function goalPrompt({ condition, check, iteration, max, lastCheck }) {
  const lines = [
    `[goal iterasi ${iteration}/${max}] Kondisi selesai: ${condition}`,
  ];
  if (iteration > 1) {
    lines.push('Kondisi belum tercapai pada iterasi sebelumnya. Lanjutkan pekerjaan dari keadaan sekarang; jangan mengulang yang sudah beres.');
  }
  if (lastCheck && lastCheck.code !== 0) {
    lines.push(`Perintah check "${check}" terakhir kode keluar ${lastCheck.code}. Outputnya:\n${String(lastCheck.output || '').slice(-2000)}`);
  }
  lines.push(
    `Kerjakan sampai kondisi benar-benar tercapai dan terverifikasi. Bila sudah tercapai, akhiri jawabanmu dengan baris persis:\n${GOAL_DONE_MARKER}\n` +
    `Jangan menulis baris itu bila belum tercapai${check ? ` — sesudahnya perintah check "${check}" dijalankan dan harus kode keluar 0 (berhasil)` : ''}.`
  );
  return lines.join('\n');
}

// Mesin loop. runIteration(prompt, iteration) -> teks jawaban akhir
// giliran itu; runCheck() -> { code, output }; getTokens() -> total
// token sesi sekarang (budget dihitung dari selisih awal loop).
// Hasil jujur: tercapai | mentok | check-gagal | budget | dibatalkan.
async function runGoalLoop({ condition, check = null, max = DEFAULT_MAX, runIteration, runCheck, getTokens, budget, tokenBudget: budgetAlias, signal, onIteration } = {}) {
  const limit = Number.isInteger(max) && max >= 1 ? Math.min(MAX_LIMIT, max) : DEFAULT_MAX;
  const tokenLimit = budget != null ? budget : budgetAlias != null ? budgetAlias : tokenBudget();
  const startTokens = getTokens ? getTokens() : 0;
  let lastCheck = null;
  let lastDone = false;
  for (let iteration = 1; iteration <= limit; iteration++) {
    if (signal && signal.aborted) return { outcome: 'dibatalkan', iterations: iteration - 1, lastCheck };
    if (onIteration) onIteration(iteration, limit);
    let text;
    try {
      text = await runIteration(goalPrompt({ condition, check, iteration, max: limit, lastCheck }), iteration);
    } catch (e) {
      if (e && e.name === 'AbortError') return { outcome: 'dibatalkan', iterations: iteration, lastCheck };
      throw e;
    }
    if (signal && signal.aborted) return { outcome: 'dibatalkan', iterations: iteration, lastCheck };
    lastDone = hasGoalDone(text);
    if (check && runCheck) {
      try {
        lastCheck = await runCheck();
      } catch (e) {
        if (e && e.name === 'AbortError') return { outcome: 'dibatalkan', iterations: iteration, lastCheck };
        lastCheck = { code: null, output: 'check gagal dijalankan: ' + (e && e.message ? e.message : e) };
      }
      if (signal && signal.aborted) return { outcome: 'dibatalkan', iterations: iteration, lastCheck };
    }
    if (lastDone && (!check || (lastCheck && lastCheck.code === 0))) {
      return { outcome: 'tercapai', iterations: iteration, lastCheck };
    }
    if (getTokens && getTokens() - startTokens > tokenLimit) {
      return { outcome: 'budget', iterations: iteration, lastCheck, tokenBudget: tokenLimit, tokensUsed: getTokens() - startTokens };
    }
  }
  if (lastDone && check && lastCheck && lastCheck.code !== 0) {
    return { outcome: 'check-gagal', iterations: limit, lastCheck };
  }
  return { outcome: 'mentok', iterations: limit, lastCheck };
}

function formatGoalResult(result, { condition, check, max } = {}) {
  const head = `[goal] kondisi: ${condition}`;
  const iter = `${result.iterations}/${max} iterasi`;
  switch (result.outcome) {
    case 'tercapai':
      return `${head}\n[goal tercapai] ${iter}${check ? ` · check "${check}" kode keluar 0 (berhasil)` : ''} · penanda ${GOAL_DONE_MARKER} diterima.`;
    case 'check-gagal':
      return `${head}\n[goal check gagal] ${iter} — model menyatakan selesai (${GOAL_DONE_MARKER}) tetapi check "${check}" kode keluar ${result.lastCheck ? result.lastCheck.code : '?'} pada iterasi terakhir. Kondisi TIDAK dinyatakan tercapai.`;
    case 'budget':
      return `${head}\n[goal mentok budget tokens] ${iter} · terpakai ${result.tokensUsed} tokens melewati budget loop ${result.tokenBudget} tokens (atur KEYA_GOAL_TOKEN_BUDGET). Kondisi belum tercapai.`;
    case 'dibatalkan':
      return `${head}\n[goal dibatalkan] berhenti pada iterasi ${result.iterations}/${max} (Ctrl+C / clear). Kondisi belum dinyatakan tercapai.`;
    default:
      return `${head}\n[goal mentok] ${iter} tanpa penanda ${GOAL_DONE_MARKER}${check ? ` + check lulus` : ''}. Kondisi belum tercapai — naikkan --max atau persempit kondisinya.`;
  }
}

function formatGoalStatus(state) {
  if (!state) return '[goal] tidak ada goal aktif. Mulai: /goal <kondisi> [--check "<perintah>"] [--max N]';
  if (state.running) {
    return `[goal aktif] ${state.condition} · iterasi ${state.iteration || 0}/${state.max}${state.check ? ` · check "${state.check}"` : ''} · Ctrl+C berhenti bersih`;
  }
  if (state.result) return formatGoalResult(state.result, state);
  return `[goal] ${state.condition} · belum jalan`;
}

// Jalankan perintah check (sudah lewat gate izin pemanggil). Return
// { code, output } — code null bila dibatalkan/timeout.
// Berbasis spawn satu grup proses (temuan 32+40): opsi signal
// child_process.exec baru ada di Node 14.17 (di Node 13 Ctrl+C tidak
// membunuh check), dan exec tidak membunuh pohon proses. Abort/
// timeout = SIGTERM ke grup, eskalasi SIGKILL sesudah grace.
function runCheckCommand(cwd, command, { signal, timeoutMs = 120000, killGraceMs = 1000 } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn('/bin/sh', ['-c', command], {
        cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(),
      });
    } catch (e) {
      resolve({ code: null, output: String(e.message || e) });
      return;
    }
    let output = '';
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let killTimer = null;
    const signalTree = (sig) => {
      try { process.kill(-child.pid, sig); }
      catch { try { child.kill(sig); } catch {} }
    };
    const killTree = () => {
      signalTree('SIGTERM');
      killTimer = setTimeout(() => signalTree('SIGKILL'), Math.max(0, killGraceMs));
      if (killTimer.unref) killTimer.unref();
    };
    const onAbort = () => { aborted = true; killTree(); };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    const append = (d) => { output = (output + d.toString('utf8')).slice(-4000); };
    if (child.stdout) child.stdout.on('data', append);
    if (child.stderr) child.stderr.on('data', append);
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (aborted || (signal && signal.aborted)) {
        resolve({ code: null, output, aborted: true });
      } else if (timedOut) {
        resolve({ code: null, output: output || `check timeout ${Math.round(timeoutMs / 1000)} detik` });
      } else {
        resolve({ code, output });
      }
    };
    child.on('error', (e) => { append(Buffer.from(String(e.message || e))); done(null); });
    child.on('close', (code) => done(typeof code === 'number' ? code : null));
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

module.exports = {
  GOAL_DONE_MARKER, DEFAULT_MAX, MAX_LIMIT, DEFAULT_TOKEN_BUDGET,
  tokenBudget, parseGoalArgs, hasGoalDone, goalPrompt, runGoalLoop,
  formatGoalResult, formatGoalStatus, runCheckCommand,
};
