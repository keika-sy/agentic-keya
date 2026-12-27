'use strict';
// Pemindai folder *.md untuk custom commands + rules (v0.26.0): satu file
// satu entri, nama = nama file tanpa .md. Keamanan mengikuti pola skills:
// symlink yang menunjuk keluar foldernya ditolak, file terlalu besar
// dilewati, nama tidak valid dilaporkan — semua sebagai "problems",
// tidak pernah crash dan tidak pernah diam-diam dipakai.
const fs = require('fs');
const copy = require('./copy');
const path = require('path');
const { hashContent } = require('./trust');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const MAX_MD_FILE = 256 * 1024;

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
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    let real;
    try { real = fs.realpathSync(file); } catch { continue; }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      problems.push({ name, source, reason: 'symlink menunjuk keluar foldernya — ditolak' });
      continue;
    }
    if (st.size > maxBytes) {
      problems.push({ name, source, reason: `file terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtBytes(maxBytes)}) — dilewati` });
      continue;
    }
    let content;
    try { content = fs.readFileSync(file); }
    catch (err) { problems.push({ name, source, reason: 'gagal dibaca: ' + copy.humanError(err) }); continue; }
    files.push({ name, path: file, source, content: content.toString('utf8'), hash: hashContent(content) });
  }
  return { files, problems };
}

module.exports = { scanMdRoot, NAME_RE, MAX_MD_FILE };
