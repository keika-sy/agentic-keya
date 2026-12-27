'use strict';
// Pemindai folder *.md untuk custom commands + rules (v0.26.0): satu file
// satu entri, nama = nama file tanpa .md. Keamanan mengikuti pola skills:
// symlink yang menunjuk keluar foldernya ditolak, file terlalu besar
// dilewati, nama tidak valid dilaporkan — semua sebagai "problems",
// tidak pernah crash dan tidak pernah diam-diam dipakai.
//
// Cache per file (v0.54.0, temuan 39): discovery jalan tiap giliran
// (rules/agents/commands) — dulu tiap file dibaca + di-hash SHA-256
// + di-parse frontmatter ulang tiap giliran. Sekarang isi/hash/hasil
// parse di-cache dengan validasi stat murah (mtime+ctime+size+ino
// file DAN lstat-nya, jadi symlink yang ditukar targetnya ikut
// terdeteksi). File berubah = stat berubah = baca ulang; perubahan
// tetap terdeteksi di giliran berikutnya tanpa restart. Cache
// berbatas total karakter supaya tidak menahan memori HP.
const fs = require('fs');
const copy = require('./copy');
const path = require('path');
const { hashContent } = require('./trust');
const { parseFrontmatter } = require('./frontmatter');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const MAX_MD_FILE = 256 * 1024;
const MD_CACHE_MAX_CHARS = 16 * 1024 * 1024;
const mdFileCache = new Map(); // file -> { key, content, hash, parsed }
let mdCacheChars = 0;
function clearMdCache() { mdFileCache.clear(); mdCacheChars = 0; }

function statTuple(st) { return `${st.mtimeMs}|${st.ctimeMs}|${st.size}|${st.ino}`; }

function scanMdRoot(root, source, { maxBytes = MAX_MD_FILE } = {}) {
  const files = [];
  const problems = [];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return { files, problems }; }
  let rootReal = root;
  try { rootReal = fs.realpathSync(root); } catch {}
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || !e.name.toLowerCase().endsWith('.md')) continue;
    const name = e.name.slice(0, -3);
    const file = path.join(root, e.name);
    if (!NAME_RE.test(name)) {
      problems.push({ name: e.name, source, reason: `nama "${name}" tidak valid (huruf/angka/-/_ saja) — dilewati` });
      continue;
    }
    let st, lst;
    try { st = fs.statSync(file); lst = fs.lstatSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    const cacheKey = statTuple(st) + '|' + statTuple(lst);
    const cached = mdFileCache.get(file);
    const hit = cached && cached.key === cacheKey && cached.rootReal === rootReal ? cached : null;
    if (!hit) {
      let real;
      try { real = fs.realpathSync(file); } catch { continue; }
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
        problems.push({ name, source, reason: 'symlink menunjuk keluar foldernya — ditolak' });
        continue;
      }
    }
    if (st.size > maxBytes) {
      problems.push({ name, source, reason: `file terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtBytes(maxBytes)}) — dilewati` });
      continue;
    }
    if (hit) {
      files.push({ name, path: file, source, content: hit.content, hash: hit.hash, parsed: hit.parsed });
      continue;
    }
    let content;
    try { content = fs.readFileSync(file); }
    catch (err) { problems.push({ name, source, reason: 'gagal dibaca: ' + copy.humanError(err) }); continue; }
    const text = content.toString('utf8');
    const entry = { key: cacheKey, rootReal, content: text, hash: hashContent(content), parsed: parseFrontmatter(text) };
    if (mdCacheChars + text.length > MD_CACHE_MAX_CHARS) clearMdCache();
    mdFileCache.set(file, entry);
    mdCacheChars += text.length;
    files.push({ name, path: file, source, content: text, hash: entry.hash, parsed: entry.parsed });
  }
  return { files, problems };
}

module.exports = { scanMdRoot, NAME_RE, MAX_MD_FILE, clearMdCache };
