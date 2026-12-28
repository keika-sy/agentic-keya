'use strict';
// Git worktree (v0.29.0): /worktree new|list|rm + isolasi subagent.
// Worktree Keya tinggal di .keya/worktrees/<nama> dengan branch
// keya/<nama>, dibuat dari HEAD (perubahan belum commit di folder
// utama TIDAK ikut). Sesi utama tidak pernah berpindah cwd.
// Security: nama divalidasi ketat (tanpa ../, spasi, slash), semua
// panggilan git lewat execFile argumen array (tanpa shell), rm
// menolak worktree kotor tanpa --force, branch hanya didelete dengan
// --branch eksplisit (git branch -d: branch belum merge dipertahankan
// + dilaporkan, tidak dipaksa).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { GIT_SAFE_ARGS, gitSafeEnv } = require('./tools');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function validateWorktreeName(name) {
  const n = String(name || '');
  if (!n || n.length > 64 || !NAME_RE.test(n) || n.includes('..') || n.endsWith('.lock')) {
    throw new Error(`invalid worktree name: "${n}" — use letters/digits/./-/_, starting with letter/digit, max 64 chars, no ".." (e.g. fitur-login)`);
  }
  return n;
}

function git(cwd, args) {
  try {
    return execFileSync('git', [...GIT_SAFE_ARGS, ...args], { cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: gitSafeEnv() }).trim(); // hardening sama dgn git_status (v0.30.1)
  } catch (e) {
    const detail = String(e.stderr || e.stdout || e.message || '').trim().split('\n').filter(Boolean).pop();
    const err = new Error(detail || `git ${args[0]} failed`);
    err.gitArgs = args;
    throw err;
  }
}

function repoRoot(cwd) {
  try {
    return git(cwd || process.cwd(), ['rev-parse', '--show-toplevel']);
  } catch {
    throw new Error('not a git repo — /worktree needs a git repo project folder (git init first if intended)');
  }
}

function worktreesDir(root) { return path.join(root, '.keya', 'worktrees'); }
function branchName(name) { return 'keya/' + name; }

// Realpath check (v0.52.0 temuan 28): .keya atau .keya/worktrees
// berupa symlink quit project dulu membuat worktree (dan rm
// --force) bekerja di folder luar tanpa terasa. Setiap komponen
// yang sudah ada wajib realpath persis di tempatnya; symlink ke
// mana pun (termasuk ke dalam project) denied jujur. Return
// { rootReal, baseReal } — baseReal null bila belum ada.
function assertWorktreesBaseSafe(root) {
  let rootReal = path.resolve(root);
  try { rootReal = fs.realpathSync(rootReal); } catch {}
  const keyaDir = path.join(rootReal, '.keya');
  const base = path.join(keyaDir, 'worktrees');
  for (const [dir, expected, label] of [[keyaDir, keyaDir, '.keya'], [base, base, '.keya/worktrees']]) {
    let lst;
    try { lst = fs.lstatSync(dir); } catch { continue; } // belum ada: dibuat nanti, dicek ulang
    let real = null;
    try { real = fs.realpathSync(dir); } catch {}
    if (lst.isSymbolicLink() || real !== expected) {
      throw new Error(`worktree denied: ${label} is a symlink/points to ${real || '(unreadable)'} outside its place (${expected}) — Keya worktrees live only in .keya/worktrees inside the project. Replace that symlink with a regular folder to use /worktree.`);
    }
    if (!lst.isDirectory()) {
      throw new Error(`worktree denied: ${label} is not a folder (${dir})`);
    }
  }
  return { rootReal, base };
}

function registeredWorktrees(root) {
  const out = git(root, ['worktree', 'list', '--porcelain']);
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: null };
      list.push(cur);
    } else if (cur && line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    }
  }
  return list;
}

function isDirty(wtPath) {
  try { return git(wtPath, ['status', '--porcelain']).length > 0; }
  catch { return true; } // tidak bisa dicek = anggap kotor (fail-closed untuk rm)
}

function createWorktree({ cwd, name } = {}) {
  const valid = validateWorktreeName(name);
  const root = repoRoot(cwd);
  assertWorktreesBaseSafe(root); // symlink .keya/worktrees quit project denied (temuan 28)
  const dest = path.join(worktreesDir(root), valid);
  const branch = branchName(valid);
  if (fs.existsSync(dest) || registeredWorktrees(root).some(w => path.resolve(w.path) === dest)) {
    throw new Error(`worktree "${valid}" already exists at ${dest} — use another name, or delete first with /worktree rm ${valid}`);
  }
  if (git(root, ['branch', '--list', branch])) {
    throw new Error(`branch ${branch} already exists (leftover from an earlier worktree?) — delete the branch yourself if no longer needed (git branch -d ${branch}), or use another name`);
  }
  fs.mkdirSync(worktreesDir(root), { recursive: true });
  assertWorktreesBaseSafe(root); // cek ulang sesudah mkdir (race symlink)
  try {
    git(root, ['worktree', 'add', '-b', branch, dest, 'HEAD']);
  } catch (e) {
    throw new Error(`failed to create worktree "${valid}": ${e.message}`);
  }
  return { name: valid, path: dest, branch, root };
}

function listWorktrees({ cwd } = {}) {
  const root = repoRoot(cwd);
  const { base } = assertWorktreesBaseSafe(root);
  return registeredWorktrees(root)
    .filter(w => {
      // Hanya worktree yang realpath-nya benar-benar di bawah
      // .keya/worktrees project ini (temuan 28) — entri terdaftar
      // yang menunjuk quit tidak ditampilkan sebagai milik Keya.
      let real;
      try { real = fs.realpathSync(w.path); } catch { real = path.resolve(w.path); }
      return real.startsWith(base + path.sep);
    })
    .map(w => ({
      name: path.basename(w.path),
      path: w.path,
      branch: w.branch,
      dirty: fs.existsSync(w.path) ? isDirty(w.path) : true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function removeWorktree({ cwd, name, force = false, branch = false } = {}) {
  const valid = validateWorktreeName(name);
  const root = repoRoot(cwd);
  const { base } = assertWorktreesBaseSafe(root);
  const dest = path.join(worktreesDir(root), valid);
  // Dest sendiri symlink = target di luar kendali; rm --force tidak
  // boleh mengdelete isi targetnya (temuan 28).
  try {
    const lst = fs.lstatSync(dest);
    let real = null;
    try { real = fs.realpathSync(dest); } catch {}
    if (lst.isSymbolicLink() || (real && real !== path.join(base, valid))) {
      throw new Error(`worktree "${valid}" delete denied: ${dest} is a symlink/points to ${real || '(unreadable)'} — delete the symlink yourself if it is a leftover, its content untouched`);
    }
  } catch (e) {
    if (/delete denied/.test(e.message)) throw e;
    // ENOENT: lanjut ke cek terdaftar di bawah.
  }
  const registered = registeredWorktrees(root).find(w => path.resolve(w.path) === dest);
  if (!registered && !fs.existsSync(dest)) {
    throw new Error(`worktree "${valid}" not found — list: /worktree list`);
  }
  if (!force && fs.existsSync(dest) && isDirty(dest)) {
    throw new Error(`worktree "${valid}" dirty (uncommitted changes) — commit/stash first in ${dest}, or force with /worktree rm ${valid} --force (changes lost)`);
  }
  const branchToDelete = registered && registered.branch ? registered.branch : branchName(valid);
  try {
    git(root, ['worktree', 'remove', ...(force ? ['--force'] : []), dest]);
  } catch (e) {
    throw new Error(`failed to delete worktree "${valid}": ${e.message}${force ? '' : ' — to force: /worktree rm ' + valid + ' --force'}`);
  }
  const lines = [`[worktree rm ${valid}] ${dest} deleted.`];
  if (branch) {
    try {
      git(root, ['branch', '-d', branchToDelete]);
      lines.push(`Branch ${branchToDelete} deleted.`);
    } catch (e) {
      lines.push(`Branch ${branchToDelete} kept: ${e.message} (not merged — delete yourself with git branch -D ${branchToDelete} if sure).`);
    }
  } else {
    lines.push(`Branch ${branchToDelete} kept — delete explicitly with /worktree rm <name> --branch while worktree exists, or git branch -d ${branchToDelete}.`);
  }
  return { name: valid, path: dest, branch: branchToDelete, text: lines.join('\n') };
}

function formatWorktrees(list) {
  if (!list.length) {
    return '[worktree] none yet worktree (folder work git separate) Keya. Create with /worktree new <name> (in .keya/worktrees/<name>, branch keya/<name>, from HEAD).';
  }
  const lines = ['Keya worktrees (separate git work folders, .keya/worktrees):'];
  for (const w of list) {
    lines.push(`  ${w.name} — ${w.path} · branch ${w.branch || '?'} · ${w.dirty ? 'dirty (uncommitted)' : 'clean'}`);
  }
  lines.push('Delete: /worktree rm <name> [--force] [--branch]. Sesi main not bercd.');
  return lines.join('\n');
}

// Nama otomatis isolasi subagent: sub-<agent>-<waktu36>-<acak4>.
function autoWorktreeName(agentName) {
  const base = String(agentName || 'umum').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'umum';
  const rand = Math.random().toString(36).slice(2, 6);
  return `sub-${base}-${Date.now().toString(36)}-${rand}`.slice(0, 64);
}

module.exports = {
  validateWorktreeName, createWorktree, listWorktrees, removeWorktree,
  formatWorktrees, autoWorktreeName, repoRoot, worktreesDir, branchName,
  assertWorktreesBaseSafe,
};
