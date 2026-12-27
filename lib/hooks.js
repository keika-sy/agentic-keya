'use strict';
// Hooks (v0.27.0): perintah shell yang jalan pada event sesi, dari
// .keya/hooks.json (project) dan ~/.keya/hooks.json (global).
// Format: { "hooks": { "SessionStart": [{ "command": "...", "timeout": 10 }],
//   "PreToolUse": [{ "matcher": "write_*", "command": "..." }],
//   "PostToolUse": [...], "Stop": [...] } }
// Event: SessionStart (sekali, sebelum giliran pertama sesi), PreToolUse
// (sebelum tool jalan; bisa MEMBLOKIR: exit nonzero ATAU stdout JSON
// {"decision":"block","reason":"..."}), PostToolUse (sesudah tool jalan),
// Stop (akhir tiap giliran). matcher hanya untuk Pre/PostToolUse: pola
// nama tool — glob sederhana bila mengandung * atau ? (mis. "write_*"),
// selain itu regex (mis. "^(write|edit)_file$"); tanpa matcher = semua tool.
// Input JSON via stdin: { event, tool, args (ringkas, nilai besar dipotong,
// field rahasia disembunyikan), cwd, session_id, mode } dan untuk
// PostToolUse tambahan { result (ringkas), is_error }; Stop tambahan
// { status }. Timeout default 10 detik, maks 60. Hook timeout/error tidak
// menjatuhkan sesi dan tidak memblokir — hanya blokir PreToolUse eksplisit
// yang menghentikan tool. Hook project = kode pihak ketiga: wajib trust
// (hash isi hooks.json) sebelum jalan pertama; global milik user sendiri.
const fs = require('fs');
const copy = require('./copy');
const path = require('path');
const { spawn } = require('child_process');
const { hashContent, isExecutionTrusted, keyaDir, statKeyOf } = require('./trust');
const { childEnv } = require('./env');

const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'];
const MAX_HOOKS_FILE = 256 * 1024;
const DEFAULT_TIMEOUT = 10;
const MAX_TIMEOUT = 60;
const MAX_CAPTURE = 8192;

function globalHooksPath(home) { return path.join(keyaDir(home), 'hooks.json'); }
function projectHooksPath(cwd) { return path.join(cwd || process.cwd(), '.keya', 'hooks.json'); }

function clampTimeout(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT;
  return Math.min(MAX_TIMEOUT, Math.max(1, n));
}

// Baca satu hooks.json. Return { hooks, problems, file } — file null bila
// tidak ada; file ada tapi rusak/symlink keluar = problems + tanpa hook
// (fail-closed, tidak pernah crash, tidak pernah diam-diam jalan).
// Cache parse hooks.json (temuan 39): discovery tiap giliran tidak
// membaca+hash+parse ulang selama stat file sama. Trust dicek segar
// tiap panggilan (trust bisa berubah tanpa file berubah).
const hooksFileCache = new Map(); // file|source -> { key, result }
function readHooksFile(file, source, home) {
  const key = statKeyOf(file);
  const cacheId = file + '|' + source;
  const hit = key ? hooksFileCache.get(cacheId) : null;
  if (hit && hit.key === key) {
    const r = JSON.parse(JSON.stringify(hit.result));
    const trusted = source === 'global' ? true
      : (r.file ? isExecutionTrusted(file, r.file.hash, { home }) : false);
    for (const h of r.hooks) h.trusted = trusted;
    if (r.file) r.file.trusted = trusted;
    return r;
  }
  const result = readHooksFileFresh(file, source, home);
  if (key) hooksFileCache.set(cacheId, { key, result: JSON.parse(JSON.stringify(result)) });
  return result;
}
function readHooksFileFresh(file, source, home) {
  const hooks = [];
  const problems = [];
  let st;
  try { st = fs.statSync(file); } catch { return { hooks, problems, file: null }; }
  if (!st.isFile()) return { hooks, problems, file: null };
  const dir = path.dirname(file);
  let real, dirReal;
  try { real = fs.realpathSync(file); dirReal = fs.realpathSync(dir); } catch { real = file; dirReal = dir; }
  if (real !== dirReal && !real.startsWith(dirReal + path.sep)) {
    problems.push({ name: 'hooks.json', source, reason: 'symlink menunjuk keluar foldernya — ditolak' });
    return { hooks, problems, file: null };
  }
  if (st.size > MAX_HOOKS_FILE) {
    problems.push({ name: 'hooks.json', source, reason: `file terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtBytes(MAX_HOOKS_FILE)}) — dilewati` });
    return { hooks, problems, file: null };
  }
  let raw;
  try { raw = fs.readFileSync(file); }
  catch (e) {
    problems.push({ name: 'hooks.json', source, reason: 'gagal dibaca: ' + copy.humanError(e) });
    return { hooks, problems, file: null };
  }
  const hash = hashContent(raw);
  const trusted = source === 'global' ? true : isExecutionTrusted(file, hash, { home }); // eksekusi: selalu izin per hash (v0.30.1)
  const fileInfo = { name: 'hooks', source, path: file, hash, trusted, count: 0 };
  let parsed;
  try { parsed = JSON.parse(raw.toString('utf8')); }
  catch (e) {
    problems.push({ name: 'hooks.json', source, reason: copy.humanError(e) });
    return { hooks, problems, file: fileInfo };
  }
  const table = parsed && typeof parsed === 'object'
    ? (parsed.hooks && typeof parsed.hooks === 'object' ? parsed.hooks : parsed)
    : null;
  if (!table) {
    problems.push({ name: 'hooks.json', source, reason: 'format tidak dikenal (harapkan {"hooks": {"PreToolUse": [{"command": "..."}]}})' });
    return { hooks, problems, file: fileInfo };
  }
  for (const [event, list] of Object.entries(table)) {
    if (!HOOK_EVENTS.includes(event)) {
      problems.push({ name: 'hooks.json', source, reason: `event "${event}" tidak dikenal (pilihan: ${HOOK_EVENTS.join(', ')}) — dilewati` });
      continue;
    }
    if (!Array.isArray(list)) {
      problems.push({ name: 'hooks.json', source, reason: `event ${event} harus array — dilewati` });
      continue;
    }
    for (const entry of list) {
      const command = entry && typeof entry.command === 'string' ? entry.command.trim() : '';
      if (!command) {
        problems.push({ name: 'hooks.json', source, reason: `hook ${event} tanpa command — dilewati` });
        continue;
      }
      hooks.push({
        event,
        matcher: entry && typeof entry.matcher === 'string' && entry.matcher ? entry.matcher : null,
        command,
        timeout: clampTimeout(entry && entry.timeout),
        source,
        path: file,
        hash,
        trusted,
      });
    }
  }
  fileInfo.count = hooks.length;
  return { hooks, problems, file: fileInfo };
}

function discoverHooks({ cwd = process.cwd(), home } = {}) {
  const hooks = [];
  const problems = [];
  const files = [];
  for (const [file, source] of [[globalHooksPath(home), 'global'], [projectHooksPath(cwd), 'project']]) {
    const r = readHooksFile(file, source, home);
    hooks.push(...r.hooks);
    problems.push(...r.problems);
    if (r.file) files.push(r.file);
  }
  return { hooks, problems, files };
}

// matcher cocok dengan nama tool? Kosong/* = semua. Mengandung * atau ?
// tanpa karakter regex lain = glob ter-anchor; selain itu regex.
function matcherMatch(matcher, toolName) {
  if (!matcher || matcher === '*') return true;
  const name = String(toolName || '');
  const m = String(matcher);
  if (/[*?]/.test(m) && !/[\^$()[\]+{}\\|]/.test(m)) {
    const re = new RegExp('^' + m.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return re.test(name);
  }
  try { return new RegExp(m).test(name); }
  catch { return m === name; }
}

const SECRET_KEY = /api[-_]?key|access[-_]?token|auth|token|secret|password|passwd|credential/i;
// Args ringkas untuk stdin hook: string panjang dipotong, field bernama
// rahasia disembunyikan, struktur dibatasi — apiKey tidak pernah bocor.
function sanitizeArgs(value, depth = 0) {
  if (typeof value === 'string') {
    return value.length > 200 ? value.slice(0, 200) + `…[dipotong, total ${value.length} karakter]` : value;
  }
  if (Array.isArray(value)) {
    if (depth >= 3) return '[…]';
    return value.slice(0, 20).map(v => sanitizeArgs(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    if (depth >= 3) return '[…]';
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      // __proto__ sebagai kunci data, bukan pengubah prototipe.
      Object.defineProperty(out, k, {
        value: SECRET_KEY.test(k) ? '[disembunyikan]' : sanitizeArgs(v, depth + 1),
        enumerable: true, writable: true, configurable: true,
      });
    }
    return out;
  }
  return value === undefined ? null : value;
}

function runOneHook(hook, payload, cwd, signal = null) {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    // Env tersaring (temuan 29): pola rahasia tidak diteruskan ke hook.
    const env = childEnv();
    let child;
    try {
      child = spawn('/bin/sh', ['-c', hook.command], { cwd, env, detached: true });
    } catch (e) {
      resolve({ ...hook, status: 'error', exitCode: null, stdout: '', stderr: e.message });
      return;
    }
    // Satu grup proses + eskalasi SIGKILL (temuan 11/32): timeout dan
    // Ctrl+C membunuh pohon hook, bukan cuma shell-nya, dan hook yang
    // mengabaikan SIGTERM tidak menggantung giliran.
    let killTimer = null;
    const signalTree = (sig) => {
      try { process.kill(-child.pid, sig); }
      catch { try { child.kill(sig); } catch {} }
    };
    const killTree = () => {
      signalTree('SIGTERM');
      killTimer = setTimeout(() => signalTree('SIGKILL'), 500);
      if (killTimer.unref) killTimer.unref();
    };
    const onAbort = () => { aborted = true; killTree(); };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, hook.timeout * 1000);
    const done = (status, exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ ...hook, status, exitCode, stdout: stdout.slice(0, MAX_CAPTURE), stderr: stderr.slice(0, MAX_CAPTURE) });
    };
    child.stdout.on('data', d => { if (stdout.length < MAX_CAPTURE) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < MAX_CAPTURE) stderr += d; });
    child.on('error', e => { stderr += e.message; done(aborted ? 'aborted' : timedOut ? 'timeout' : 'error', null); });
    child.on('close', code => {
      if (aborted) return done('aborted', code);
      if (timedOut) return done('timeout', code);
      done(code === 0 ? 'ok' : 'error', code);
    });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(payload) + '\n');
    } catch {}
  });
}

// Jalankan hook terpercaya untuk satu event, berurutan (global dulu, lalu
// project — urutan discovery). Return { blocked, results }:
// blocked hanya untuk PreToolUse eksplisit (exit nonzero / JSON block);
// hook pertama yang memblokir menghentikan sisanya.
async function runHooks(result, event, payload = {}, { cwd = process.cwd(), signal = null } = {}) {
  // Mode PLAN benar-benar read-only (v0.30.1): hook adalah eksekusi
  // perintah, jadi tidak ada hook yang jalan di plan — global sekalipun.
  if (payload && payload.mode === 'plan') return { blocked: null, results: [] };
  const all = ((result && result.hooks) || []).filter(h =>
    h.event === event && h.trusted &&
    (event !== 'PreToolUse' && event !== 'PostToolUse' || matcherMatch(h.matcher, payload.tool)));
  const results = [];
  const fullPayload = {
    event,
    tool: payload.tool || null,
    args: sanitizeArgs(payload.args || {}),
    cwd,
    session_id: payload.session_id || null,
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.result !== undefined ? { result: sanitizeArgs(String(payload.result).slice(0, 500)) } : {}),
    ...(payload.is_error !== undefined ? { is_error: !!payload.is_error } : {}),
    ...(payload.status ? { status: payload.status } : {}),
  };
  for (const hook of all) {
    if (signal && signal.aborted) break; // Ctrl+C: hook berikutnya tidak jalan
    const r = await runOneHook(hook, fullPayload, cwd, signal);
    results.push(r);
    if (event === 'PreToolUse' && r.status !== 'timeout' && r.status !== 'aborted') {
      let decision = null;
      try {
        const j = JSON.parse(String(r.stdout || '').trim());
        if (j && j.decision === 'block') decision = j;
      } catch {}
      if (decision || r.status === 'error') {
        const reason = (decision && decision.reason) ||
          String(r.stderr || '').trim().split('\n')[0] ||
          String(r.stdout || '').trim().split('\n')[0] ||
          `hook PreToolUse ${hook.source} kode keluar ${r.exitCode}`;
        r.status = 'blocked';
        return { blocked: { reason: String(reason), command: hook.command, source: hook.source }, results };
      }
    }
  }
  return { blocked: null, results };
}

function formatHooks(result) {
  const hooks = (result && result.hooks) || [];
  const files = (result && result.files) || [];
  const problems = (result && result.problems) || [];
  if (!hooks.length && !files.length && !problems.length) {
    return '[hooks] belum ada hook. Buat .keya/hooks.json di project atau ~/.keya/hooks.json untuk global, mis. {"hooks":{"PreToolUse":[{"matcher":"bash","command":"./cek.sh"}]}} — event: SessionStart, PreToolUse (bisa blokir), PostToolUse, Stop.';
  }
  const lines = ['Hooks:'];
  for (const f of files) {
    const status = f.source === 'project' && !f.trusted
      ? ' — belum diizinkan, tidak jalan (izinkan dengan /trust hooks)'
      : '';
    lines.push(`  ${f.path} [${f.source}] · ${f.count} hook${status}`);
  }
  for (const event of HOOK_EVENTS) {
    for (const h of hooks.filter(x => x.event === event)) {
      lines.push(`  ${event}${h.matcher ? ' [' + h.matcher + ']' : ''} [${h.source}] ${h.command} (timeout ${h.timeout} dtk)${h.trusted ? '' : ' — belum dipercaya'}`);
    }
  }
  if (problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ⚠ ${p.name} [${p.source}]: ${p.reason}`);
  }
  return lines.join('\n');
}

module.exports = {
  discoverHooks, runHooks, formatHooks, matcherMatch, sanitizeArgs, clampTimeout,
  globalHooksPath, projectHooksPath, HOOK_EVENTS,
};
