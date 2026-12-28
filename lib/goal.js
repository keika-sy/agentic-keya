'use strict';
// /goal (v0.28.0): loop giliran sampai kondisi tercapai. Selesai hanya
// bila model menyatakan done lewat lines persis "GOAL_DONE" DAN
// perintah --check (bila ada) exit 0. Limits: maks iterasi (default 10,
// 1-50) dan budget token loop (default 200.000 token session, env
// KEYA_GOAL_TOKEN_BUDGET). Ctrl+C stopped bersih. Commands check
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
  if (!tokens) return { error: '[goal] kutip not closed — use /goal <condition> [--check "<command>"] [--max N]' };
  const condParts = [];
  let check = null;
  let max = DEFAULT_MAX;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--check') {
      if (tokens[i + 1] == null || tokens[i + 1] === '') {
        return { error: '[goal] --check needs a command: /goal <condition> --check "<command>"' };
      }
      check = tokens[++i];
    } else if (t === '--max') {
      const v = tokens[++i];
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
        return { error: `[goal] --max invalid: ${v == null ? '(empty)' : v} — use an integer 1-${MAX_LIMIT} (default ${DEFAULT_MAX}).` };
      }
      max = n;
    } else if (t.startsWith('--')) {
      return { error: `[goal] unknown flag: ${t} — use /goal <condition> [--check "<command>"] [--max N]` };
    } else {
      condParts.push(t);
    }
  }
  const condition = condParts.join(' ').trim();
  if (!condition) return { error: 'Usage: /goal <condition> [--check "<command>"] [--max N] · /goal (status) · /goal clear' };
  return { kind: 'start', condition, check, max };
}

function hasGoalDone(text) {
  return String(text || '').split('\n').some(line => line.trim() === GOAL_DONE_MARKER);
}

function goalPrompt({ condition, check, iteration, max, lastCheck }) {
  const lines = [
    `[goal iteration ${iteration}/${max}] Done condition: ${condition}`,
  ];
  if (iteration > 1) {
    lines.push('Condition not met in the previous iteration. Continue from current state; do not repeat finished work.');
  }
  if (lastCheck && lastCheck.code !== 0) {
    lines.push(`Commands check "${check}" last exit code ${lastCheck.code}. Output:\n${String(lastCheck.output || '').slice(-2000)}`);
  }
  lines.push(
    `Work until the condition is truly met and verified. When met, end your answer with the exact line:\n${GOAL_DONE_MARKER}\n` +
    `Do not write that line if not met yet${check ? ` — afterwards check command "${check}" runs and must exit code 0 (success)` : ''}.`
  );
  return lines.join('\n');
}

// Mesin loop. runIteration(prompt, iteration) -> teks jawaban akhir
// giliran itu; runCheck() -> { code, output }; getTokens() -> total
// token session sekarang (budget dihitung dari selisih awal loop).
// Hasil jujur: tercapai | mentok | check-failed | budget | dibatalkan.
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
        lastCheck = { code: null, output: 'check failed to run: ' + (e && e.message ? e.message : e) };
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
    return { outcome: 'check-failed', iterations: limit, lastCheck };
  }
  return { outcome: 'mentok', iterations: limit, lastCheck };
}

function formatGoalResult(result, { condition, check, max } = {}) {
  const head = `[goal] condition: ${condition}`;
  const iter = `${result.iterations}/${max} iterations`;
  switch (result.outcome) {
    case 'tercapai':
      return `${head}\n[goal reached] ${iter}${check ? ` · check "${check}" exit code 0 (success)` : ''} · marker ${GOAL_DONE_MARKER} accepted.`;
    case 'check-failed':
      return `${head}\n[goal check failed] ${iter} — model declared done (${GOAL_DONE_MARKER}) but check "${check}" exit code ${result.lastCheck ? result.lastCheck.code : '?'} on the last iteration. Condition NOT declared reached.`;
    case 'budget':
      return `${head}\n[goal token budget hit] ${iter} · used ${result.tokensUsed} tokens over loop budget ${result.tokenBudget} tokens (set KEYA_GOAL_TOKEN_BUDGET). Condition not reached yet.`;
    case 'dibatalkan':
      return `${head}\n[goal cancelled] stopped at iteration ${result.iterations}/${max} (Ctrl+C / clear). Condition not declared reached.`;
    default:
      return `${head}\n[goal maxed] ${iter} without marker ${GOAL_DONE_MARKER}${check ? ` + check passed` : ''}. Condition not reached — raise --max or narrow the condition.`;
  }
}

function formatGoalStatus(state) {
  if (!state) return '[goal] no active goal. Start: /goal <condition> [--check "<command>"] [--max N]';
  if (state.running) {
    return `[goal on] ${state.condition} · iterations ${state.iteration || 0}/${state.max}${state.check ? ` · check "${state.check}"` : ''} · Ctrl+C stops cleanly`;
  }
  if (state.result) return formatGoalResult(state.result, state);
  return `[goal] ${state.condition} · not running yet`;
}

// Run command check (sudah lewat gate izin pemanggil). Return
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
        resolve({ code: null, output: output || `check timeout ${Math.round(timeoutMs / 1000)} s` });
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
