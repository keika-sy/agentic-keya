'use strict';
// Live Trace (v0.56.0): aktivitas agent terlihat SAAT terjadi —
// kata kerja manusiawi + target per aksi, deteksi pindah folder
// dari perintah bash, dan buffer tail output bash yang mengalir.
// Helper murni di sini; renderer (agent-render) yang menggambar.
const path = require('path');

const LIVE_TAIL_MAX_LINES = 12;

// Saklar: config liveTrace (bawaan on) + env KEYA_LIVE menang.
// Pipa/non-TTY tidak pernah live (log scripting bersih).
function liveEnabled(cfg, env, isTTY) {
  if (!isTTY) return false;
  const e = env || process.env;
  if (e.KEYA_LIVE === '0') return false;
  if (e.KEYA_LIVE === '1') return true;
  return !cfg || cfg.liveTrace !== false;
}

// Target ringkas dari argumen tool (path/pola/url/perintah).
function targetOf(name, args) {
  const a = args || {};
  switch (name) {
    case 'read_file': case 'write_file': case 'edit_file':
    case 'list_dir': return String(a.path || '.');
    case 'multi_edit': {
      const edits = Array.isArray(a.edits) ? a.edits : [];
      const first = edits[0] && edits[0].path ? String(edits[0].path) : '';
      return edits.length > 1 ? `${first} +${edits.length - 1} file` : first;
    }
    case 'glob': return String(a.pattern || '');
    case 'grep_search': return String(a.pattern || a.query || '');
    case 'bash': return String(a.command || '').replace(/\s+/g, ' ').trim();
    case 'web_search': return String(a.query || '');
    case 'web_fetch': return String(a.url || '');
    case 'spawn_agent': return String(a.name || a.agent || a.task || '').replace(/\s+/g, ' ').trim();
    case 'load_skill': case 'install_skill': return String(a.name || a.source || '');
    case 'ask_user': return String(a.question || '');
    default: return '';
  }
}

// Kata kerja live per tool: "membaca lib/agent.js", bukan nama tool.
const LIVE_VERBS = {
  read_file: 'membaca',
  write_file: 'menulis',
  edit_file: 'mengedit',
  multi_edit: 'mengedit',
  list_dir: 'melihat folder',
  glob: 'mencari file',
  grep_search: 'mencari teks',
  bash: 'menjalankan',
  git_status: 'cek status git',
  git_diff: 'melihat diff git',
  web_search: 'mencari di internet',
  web_fetch: 'membuka',
  spawn_agent: 'subagent',
  ask_user: 'bertanya',
  todo: 'memperbarui daftar tugas',
  list_skills: 'melihat skill',
  load_skill: 'memuat skill',
  install_skill: 'memasang skill',
};
function liveLabel(name, args, opts = {}) {
  const a = args || {};
  if (name === 'bash') {
    const cd = detectCd(a.command, opts.cwd);
    if (cd && cd.only) return `pindah folder ${cd.display}`;
  }
  if (name === 'spawn_agent' && opts.phase && /^lane/.test(opts.phase)) {
    const t = targetOf(name, a);
    return `${opts.phase} mulai${t ? ': ' + t : ''}`;
  }
  const verb = LIVE_VERBS[name] || String(name || '').replace(/_/g, ' ');
  const target = targetOf(name, a);
  return target ? `${verb} ${target}` : verb;
}

// Deteksi `cd <folder>` di perintah bash: segmen awal atau sesudah
// && / ; / ||. Return { target, display, only } atau null.
// only=true bila perintahnya cuma cd (label jadi "pindah folder X").
// Target relatif diselesaikan terhadap cwd untuk display; ~ dibiarkan.
function detectCd(command, cwd) {
  const cmd = String(command || '').trim();
  if (!cmd) return null;
  const segments = cmd.split(/\s*(?:&&|\|\||;)\s*/).filter(Boolean);
  for (const seg of segments) {
    const m = seg.match(/^cd(?:\s+("[^"]+"|'[^']+'|\S+))?\s*$/);
    if (!m) continue;
    let target = (m[1] || '~').replace(/^["']|["']$/g, '');
    let display = target;
    if (cwd && target !== '~' && !target.startsWith('~/') && !path.isAbsolute(target)) {
      display = path.resolve(cwd, target);
      const rel = path.relative(cwd, display);
      if (rel && !rel.startsWith('..')) display = rel;
    }
    return { target, display, only: segments.length === 1 };
  }
  return null;
}

// Buffer tail output bash: terima chunk, keluarkan baris lengkap
// yang boleh ditampilkan (maks LIVE_TAIL_MAX_LINES per tool; sisanya
// dihitung sebagai tersembunyi, diringkas di akhir). Baris parsial
// ditahan sampai newline / flush.
function createTail(maxLines = LIVE_TAIL_MAX_LINES) {
  let partial = '';
  let shown = 0;
  let hidden = 0;
  let total = 0;
  const pushLine = (line, out) => {
    total++;
    if (shown < maxLines) { shown++; out.push(line); }
    else hidden++;
  };
  return {
    push(chunk) {
      const out = [];
      const text = partial + String(chunk == null ? '' : chunk);
      const parts = text.split('\n');
      partial = parts.pop();
      for (const line of parts) pushLine(line.replace(/\r$/, ''), out);
      return out;
    },
    flush() {
      const out = [];
      if (partial) { pushLine(partial.replace(/\r$/, ''), out); partial = ''; }
      return out;
    },
    stats() { return { shown, hidden, total }; },
  };
}

module.exports = { LIVE_TAIL_MAX_LINES, liveEnabled, liveLabel, detectCd, createTail, targetOf };
