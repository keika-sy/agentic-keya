'use strict';
// Git worktree (v0.29.0): /worktree new|list|rm + isolasi subagent.
// Worktree Keya tinggal di .keya/worktrees/<nama> dengan branch
// keya/<nama>, dibuat dari HEAD (perubahan belum commit di folder
// utama TIDAK ikut). Sesi utama tidak pernah berpindah cwd.
// Keamanan: nama divalidasi ketat (tanpa ../, spasi, slash), semua
// panggilan git lewat execFile argumen array (tanpa shell), rm
// menolak worktree kotor tanpa --force, branch hanya dihapus dengan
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
    throw new Error(`nama worktree tidak valid: "${n}" — pakai huruf/angka/./-/_, diawali huruf/angka, maks 64 char, tanpa ".." (mis. fitur-login)`);
  }
  return n;
}

function git(cwd, args) {
  try {
    return execFileSync('git', [...GIT_SAFE_ARGS, ...args], { cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: gitSafeEnv() }).trim(); // hardening sama dgn git_status (v0.30.1)
  } catch (e) {
    const detail = String(e.stderr || e.stdout || e.message || '').trim().split('\n').filter(Boolean).pop();
    const err = new Error(detail || `git ${args[0]} gagal`);
    err.gitArgs = args;
    throw err;
  }
}

function repoRoot(cwd) {
  try {
    return git(cwd || process.cwd(), ['rev-parse', '--show-toplevel']);
  } catch {
    throw new Error('bukan repo git — /worktree butuh folder project yang repo git (git init dulu bila memang mau)');
  }
}

function worktreesDir(root) { return path.join(root, '.keya', 'worktrees'); }
function branchName(name) { return 'keya/' + name; }

// Realpath check (v0.52.0 temuan 28): .keya atau .keya/worktrees
// berupa symlink keluar project dulu membuat worktree (dan rm
// --force) bekerja di folder luar tanpa terasa. Setiap komponen
// yang sudah ada wajib realpath persis di tempatnya; symlink ke
// mana pun (termasuk ke dalam project) ditolak jujur. Return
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
      throw new Error(`worktree ditolak: ${label} adalah symlink/menunjuk ke ${real || '(tidak terbaca)'} di luar tempatnya (${expected}) — worktree Keya hanya di .keya/worktrees di dalam project. Ganti symlink itu dengan folder biasa bila memang mau memakai /worktree.`);
    }
    if (!lst.isDirectory()) {
      throw new Error(`worktree ditolak: ${label} bukan folder (${dir})`);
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
  assertWorktreesBaseSafe(root); // symlink .keya/worktrees keluar project ditolak (temuan 28)
  const dest = path.join(worktreesDir(root), valid);
  const branch = branchName(valid);
  if (fs.existsSync(dest) || registeredWorktrees(root).some(w => path.resolve(w.path) === dest)) {
    throw new Error(`worktree "${valid}" sudah ada di ${dest} — pakai nama lain, atau hapus dulu dengan /worktree rm ${valid}`);
  }
  if (git(root, ['branch', '--list', branch])) {
    throw new Error(`branch ${branch} sudah ada (sisa worktree sebelumnya?) — hapus branchnya sendiri bila sudah tidak perlu (git branch -d ${branch}), atau pakai nama lain`);
  }
  fs.mkdirSync(worktreesDir(root), { recursive: true });
  assertWorktreesBaseSafe(root); // cek ulang sesudah mkdir (race symlink)
  try {
    git(root, ['worktree', 'add', '-b', branch, dest, 'HEAD']);
  } catch (e) {
    throw new Error(`gagal membuat worktree "${valid}": ${e.message}`);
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
      // yang menunjuk keluar tidak ditampilkan sebagai milik Keya.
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
  // boleh menghapus isi targetnya (temuan 28).
  try {
    const lst = fs.lstatSync(dest);
    let real = null;
    try { real = fs.realpathSync(dest); } catch {}
    if (lst.isSymbolicLink() || (real && real !== path.join(base, valid))) {
      throw new Error(`worktree "${valid}" ditolak dihapus: ${dest} adalah symlink/menunjuk ke ${real || '(tidak terbaca)'} — hapus symlink-nya sendiri bila memang sisa, isinya tidak disentuh`);
    }
  } catch (e) {
    if (/ditolak dihapus/.test(e.message)) throw e;
    // ENOENT: lanjut ke cek terdaftar di bawah.
  }
  const registered = registeredWorktrees(root).find(w => path.resolve(w.path) === dest);
  if (!registered && !fs.existsSync(dest)) {
    throw new Error(`worktree "${valid}" tidak ditemukan — daftarnya di /worktree list`);
  }
  if (!force && fs.existsSync(dest) && isDirty(dest)) {
    throw new Error(`worktree "${valid}" kotor (ada perubahan belum commit) — commit/stash dulu di ${dest}, atau paksa dengan /worktree rm ${valid} --force (perubahan hilang)`);
  }
  const branchToDelete = registered && registered.branch ? registered.branch : branchName(valid);
  try {
    git(root, ['worktree', 'remove', ...(force ? ['--force'] : []), dest]);
  } catch (e) {
    throw new Error(`gagal menghapus worktree "${valid}": ${e.message}${force ? '' : ' — bila memang mau paksa: /worktree rm ' + valid + ' --force'}`);
  }
  const lines = [`[worktree rm ${valid}] ${dest} dihapus.`];
  if (branch) {
    try {
      git(root, ['branch', '-d', branchToDelete]);
      lines.push(`Branch ${branchToDelete} dihapus.`);
    } catch (e) {
      lines.push(`Branch ${branchToDelete} dipertahankan: ${e.message} (belum merge — hapus sendiri dengan git branch -D ${branchToDelete} bila yakin).`);
    }
  } else {
    lines.push(`Branch ${branchToDelete} dipertahankan — hapus eksplisit dengan /worktree rm <nama> --branch saat worktree masih ada, atau git branch -d ${branchToDelete}.`);
  }
  return { name: valid, path: dest, branch: branchToDelete, text: lines.join('\n') };
}

function formatWorktrees(list) {
  if (!list.length) {
    return '[worktree] belum ada worktree (folder kerja git terpisah) Keya. Buat dengan /worktree new <nama> (di .keya/worktrees/<nama>, branch keya/<nama>, dari HEAD).';
  }
  const lines = ['Worktree Keya (folder kerja git terpisah, .keya/worktrees):'];
  for (const w of list) {
    lines.push(`  ${w.name} — ${w.path} · branch ${w.branch || '?'} · ${w.dirty ? 'kotor (belum commit)' : 'bersih'}`);
  }
  lines.push('Hapus: /worktree rm <nama> [--force] [--branch]. Sesi utama tidak berpindah folder.');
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
