'use strict';
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_OUT = 8000;

// Batas project yang sadar symlink: path tekstual di dalam root belum cukup —
// symlink di dalam project bisa menunjuk keluar. Target yang sudah ada
// di-realpath-kan; untuk file baru, realpath direktori induk terdekat yang
// ada + sisa path. Hasil akhir wajib tetap di dalam realpath root.
// Symlink yang targetnya tetap di DALAM project tetap diizinkan.
function guardPath(cwd, p) {
  if (!p) throw new Error('path kosong');
  const abs = path.resolve(cwd, p);
  const rootAbs = path.resolve(cwd);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
    throw new Error(`Path di luar project ditolak: ${p}`);
  }
  let root = rootAbs;
  try { root = fs.realpathSync(rootAbs); } catch {}
  let resolved = abs;
  let cur = abs;
  const rest = [];
  for (;;) {
    try { resolved = rest.length ? path.join(fs.realpathSync(cur), ...rest) : fs.realpathSync(cur); break; }
    catch {
      const parent = path.dirname(cur);
      if (parent === cur) { resolved = abs; break; }
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Path lolos keluar project lewat symlink ditolak: ${p}`);
  }
  return abs;
}

function truncate(s, n = MAX_OUT) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n) + `\n... [dipotong, total ${s.length} char]` : s;
}

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    if (e.isSymbolicLink()) continue; // symlink tidak pernah diikuti walk (anti lolos batas project)
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + esc + '$');
}

// Definisi tools untuk function calling (OpenAI format)
const TOOL_DEFS = [
  { name: 'read_file', description: 'Baca isi file di dalam project', params: { path: 'string (relatif ke root project)', offset: 'number opsional, baris mulai (1-based)', limit: 'number opsional, jumlah baris' }, required: ['path'] },
  { name: 'write_file', description: 'Tulis file baru / timpa file (butuh izin)', params: { path: 'string', content: 'string isi lengkap' }, required: ['path', 'content'] },
  { name: 'edit_file', description: 'Ganti satu potongan teks persis (exact match, harus unik) di file (butuh izin)', params: { path: 'string', old_string: 'string teks lama persis', new_string: 'string teks baru' }, required: ['path', 'old_string', 'new_string'] },
  { name: 'list_dir', description: 'List isi direktori', params: { path: 'string opsional, default root' }, required: [] },
  { name: 'glob', description: 'Cari file berdasarkan pola glob, mis. **/*.js atau src/*.json (disederhanakan: * dan ? dicocokkan ke path relatif)', params: { pattern: 'string' }, required: ['pattern'] },
  { name: 'grep_search', description: 'Cari teks/regex di semua file project (skip node_modules/.git dan file biner)', params: { pattern: 'string regex', path: 'string opsional subdirektori' }, required: ['pattern'] },
  { name: 'bash', description: 'Jalankan perintah shell di root project (butuh izin). Output dipotong.', params: { command: 'string', timeout: 'number opsional detik, default 60, maks 300' }, required: ['command'] },
  { name: 'git_status', description: 'git status --short di project', params: {}, required: [] },
  { name: 'git_diff', description: 'git diff di project', params: { staged: 'boolean opsional' }, required: [] },
].map(t => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(t.params).map(([k, v]) => [k, { type: k === 'timeout' || k === 'offset' || k === 'limit' ? 'number' : k === 'staged' ? 'boolean' : 'string', description: v }])),
      required: t.required,
    },
  },
}));

const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'bash']);

function runBash(cwd, command, timeoutSec = 60) {
  return new Promise(resolve => {
    exec(command, { cwd, timeout: Math.min(timeoutSec, 300) * 1000, maxBuffer: 1024 * 1024, shell: '/bin/sh' }, (err, stdout, stderr) => {
      let out = (stdout || '') + (stderr ? `\n[stderr]\n${stderr}` : '');
      if (err) out += `\n[exit] ${err.killed ? 'timeout/killed' : (err.code ?? err.message)}`;
      resolve(truncate(out.trim() || '(tidak ada output)'));
    });
  });
}

async function execTool(name, args, ctx) {
  const cwd = ctx.cwd;
  switch (name) {
    case 'read_file': {
      const abs = guardPath(cwd, args.path);
      const lines = fs.readFileSync(abs, 'utf8').split('\n');
      const start = Math.max(1, args.offset || 1);
      const end = args.limit ? start - 1 + args.limit : lines.length;
      return truncate(lines.slice(start - 1, end).map((l, i) => `${start + i}\t${l}`).join('\n'));
    }
    case 'write_file': {
      const abs = guardPath(cwd, args.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, args.content ?? '');
      return `OK: ${args.path} ditulis (${(args.content ?? '').length} char)`;
    }
    case 'edit_file': {
      const abs = guardPath(cwd, args.path);
      const src = fs.readFileSync(abs, 'utf8');
      const count = src.split(args.old_string).length - 1;
      if (count === 0) throw new Error('old_string tidak ditemukan');
      if (count > 1) throw new Error(`old_string muncul ${count}x, harus unik`);
      fs.writeFileSync(abs, src.replace(args.old_string, args.new_string));
      return `OK: ${args.path} diedit`;
    }
    case 'list_dir': {
      const abs = guardPath(cwd, args.path || '.');
      return fs.readdirSync(abs, { withFileTypes: true })
        .map(e => (e.isDirectory() ? e.name + '/' : e.name)).sort().join('\n') || '(kosong)';
    }
    case 'glob': {
      const re = globToRegExp(args.pattern.replace(/^\*\*\//, ''));
      const files = walk(cwd).map(f => path.relative(cwd, f));
      const hits = files.filter(f => re.test(f) || globToRegExp(args.pattern).test(f));
      return truncate(hits.slice(0, 200).join('\n') || '(tidak ada yang cocok)');
    }
    case 'grep_search': {
      let re;
      try { re = new RegExp(args.pattern); } catch (e) { throw new Error('regex tidak valid: ' + e.message); }
      const base = args.path ? guardPath(cwd, args.path) : cwd;
      const hits = [];
      for (const f of walk(base)) {
        let txt;
        try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
        if (txt.includes('\0')) continue;
        txt.split('\n').forEach((line, i) => {
          if (re.test(line) && hits.length < 200) hits.push(`${path.relative(cwd, f)}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
        if (hits.length >= 200) break;
      }
      return truncate(hits.join('\n') || '(tidak ditemukan)');
    }
    case 'bash': return runBash(cwd, args.command, args.timeout || 60);
    case 'git_status': return runBash(cwd, 'git status --short --branch');
    case 'git_diff': return runBash(cwd, args.staged ? 'git diff --staged' : 'git diff');
    default: throw new Error('tool tidak dikenal: ' + name);
  }
}

// Ringkasan untuk permission prompt. write/edit menyertakan DIFF baris
// (teks polos ber-prefix '- '/'+'/'  '; pewarnaan oleh pemanggil).
// cwd dipakai untuk membaca isi file lama.
const { diffText, newFileText } = require('./diff');
function summarize(name, args, cwd) {
  if (name === 'bash') return `bash: ${args.command}`;
  if (name === 'write_file') {
    const content = args.content || '';
    let old = null;
    if (cwd) { try { old = fs.readFileSync(guardPath(cwd, args.path), 'utf8'); } catch {} }
    if (old === null) return `write_file: ${args.path} (file baru, ${content.length} char)\n${newFileText(content)}`;
    return `write_file: ${args.path} (${content.length} char)\n${diffText(old, content)}`;
  }
  if (name === 'edit_file') {
    if (cwd) {
      try {
        const src = fs.readFileSync(guardPath(cwd, args.path), 'utf8');
        const count = src.split(args.old_string).length - 1;
        if (count === 1) return `edit_file: ${args.path}\n${diffText(src, src.replace(args.old_string, args.new_string))}`;
      } catch {}
    }
    return `edit_file: ${args.path}\n- ${truncate(args.old_string, 300)}\n+ ${truncate(args.new_string, 300)}`;
  }
  return `${name}: ${JSON.stringify(args).slice(0, 300)}`;
}

module.exports = { TOOL_DEFS, WRITE_TOOLS, execTool, summarize, guardPath, truncate, runBash };
