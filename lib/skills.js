'use strict';
const { str: strOrEmpty, rmSync } = require('./compat');
const copy = require('./copy');
const { childEnv } = require('./env');
// Fitur Skills (v0.18.0): skill = folder berisi SKILL.md dengan frontmatter
// sederhana (name, description, opsional version). Discovery dari folder
// global ~/.keya/skills + project .keya/skills; indeks ringkas masuk system
// prompt, isi penuh dimuat on-demand lewat tool load_skill (hemat token).
// Pasang dari folder lokal / URL git lewat CLI `keya skill add` atau tool
// install_skill (user bisa menyuruh keya memasang skill sendiri di sesi).
//
// Keamanan: isi skill adalah instruksi, BUKAN izin tool (gate
// ask/plan/yolo tidak berubah). Skill global di ~/.keya milik user
// sendiri; skill project (.keya/skills) adalah instruksi pihak ketiga
// dan wajib dipercaya per hash isi SKILL.md (/trust skills/<nama>)
// sebelum aktif: belum dipercaya = tidak masuk indeks system prompt,
// tidak bisa load_skill, dan tidak menimpa skill global bernama sama
// (tetap tampil di /skills + daftar /trust). load_skill hanya membaca
// file yang terindeks discovery sebagai aktif.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sanitizeTerminalText } = require('./frontmatter');
const { KEYA_DIR } = require('./config');
const { isTrusted, hashContent, trustSnapshot } = require('./trust');
const { assertPublicHost } = require('./web');

const MAX_SKILLS = 200;                    // maks skill terindeks
const MAX_SKILL_FILE = 256 * 1024;         // SKILL.md maks 256 KB
const MAX_INSTALL_BYTES = 5 * 1024 * 1024; // total folder skill maks 5 MB
const MAX_INSTALL_FILES = 1000;
const DESC_INDEX_MAX = 160;                // potong deskripsi di indeks prompt
const DESC_INDEX_MAX_MANY = 80;            // ...lebih pendek bila skill > 50
const SKILL_INDEX_MAX_CHARS = 8 * 1024;    // anggaran total indeks (v0.49.0, temuan 5)
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_CLONE_BYTES = 50 * 1024 * 1024; // batas unduhan clone (temuan 16)
const CLONE_TIMEOUT_MS = 120000;

// Cache discovery per file (temuan 54): parse frontmatter + hash isi
// tidak diulang tiap giliran selama file tidak berubah. Kunci =
// mtime+ctime+size+ino dari stat (tulis ulang mengubah ctime walau
// mtime/size kebetulan sama). Berbatas: cache dibersihkan bila
// melewati 500 entri. loadSkillBody tetap memvalidasi hash penuh.
const skillFileCache = new Map();
function statKey(st) { return `${st.mtimeMs}|${st.ctimeMs}|${st.size}|${st.ino}`; }
function cacheGet(file, st) {
  const hit = skillFileCache.get(file);
  return hit && hit.key === statKey(st) ? hit : null;
}
function cacheSet(file, st, patch) {
  if (skillFileCache.size > 500) skillFileCache.clear();
  const prev = cacheGet(file, st) || { key: statKey(st) };
  skillFileCache.set(file, { ...prev, ...patch });
}
function clearSkillCache() { skillFileCache.clear(); }

function globalSkillsDir() { return path.join(KEYA_DIR, 'skills'); }
function projectSkillsDir(cwd) { return path.join(cwd || process.cwd(), '.keya', 'skills'); }

// Parser frontmatter zero-deps: blok --- di awal file, key: value sederhana.
// Key selain name/description/version diabaikan aman. Tanpa frontmatter /
// tanpa name -> nama folder; tanpa description -> baris isi pertama.
function parseSkillMd(text, folderName = '') {
  let src = strOrEmpty(text).replace(/^\uFEFF/, '');
  const meta = {};
  let body = src;
  const m = src.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (m) {
    body = src.slice(m[0].length);
    const fmLines = m[1].split(/\r?\n/);
    for (let i = 0; i < fmLines.length; i++) {
      const kv = fmLines[i].match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      let v = kv[2].trim();
      // Block scalar YAML (v0.19.0): "description: >" (folded) / "|" (literal),
      // opsional indikator chomping/indent (">-", "|+", ">2"). Baris-baris
      // menjorok berikutnya adalah isinya — tanpa ini deskripsi skill dari
      // koleksi umum tampil ">" saja. Folded: baris digabung spasi, baris
      // kosong jadi newline. Literal: newline dipertahankan.
      const block = v.match(/^([>|])[+-]?\d*\s*(?:#.*)?$/);
      if (block) {
        const collected = [];
        let indent = null;
        while (i + 1 < fmLines.length) {
          const next = fmLines[i + 1];
          if (/^\s*$/.test(next)) { collected.push(''); i++; continue; }
          const ind = next.match(/^(\s+)\S/);
          if (!ind) break; // baris key berikutnya / tidak menjorok: blok selesai
          if (indent === null) indent = ind[1].length;
          collected.push(next.slice(Math.min(indent, ind[1].length)));
          i++;
        }
        while (collected.length && collected[collected.length - 1] === '') collected.pop();
        v = block[1] === '>'
          ? collected.join('\n').replace(/([^\n])\n([^\n])/g, '$1 $2').trim()
          : collected.join('\n').trim();
      } else if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
        v = v.slice(1, -1);
        if (kv[2].trim().startsWith("'")) v = v.replace(/''/g, "'"); // escape YAML petik satu
        else v = v.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
      if (!['name', 'description', 'version'].includes(key)) continue;
      if (v) meta[key] = v;
    }
  }
  body = body.replace(/^\r?\n+/, '');
  let description = meta.description || '';
  if (!description) {
    const first = body.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
    description = first.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^[-*+]\s+/, '').slice(0, 200);
  }
  // Temuan 19: field frontmatter ditampilkan di terminal + indeks
  // prompt — escape ANSI/OSC/kontrol dibuang saat scan.
  return {
    name: sanitizeTerminalText(meta.name || folderName || '').trim(),
    description: sanitizeTerminalText(description).trim(),
    version: meta.version ? sanitizeTerminalText(meta.version).trim() || null : null,
    body,
  };
}

// Baca kepala file saja untuk indeks (frontmatter + baris pertama cukup):
// discovery 200 skill tidak memuat 200 x 256 KB ke memori.
function readSkillHead(file, maxBytes = 8192) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.slice(0, n).toString('utf8');
  } finally { fs.closeSync(fd); }
}

// Pindai satu folder skills. Symlink diikuti HANYA bila target SKILL.md
// masih di dalam folder skills itu sendiri (realpath) — symlink yang
// menunjuk keluar ditolak dan dicatat sebagai bermasalah.
function scanSkillsRoot(root, source, out, problems) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  let rootReal = root;
  try { rootReal = fs.realpathSync(root); } catch {}
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const dir = path.join(root, e.name);
    const file = path.join(dir, 'SKILL.md');
    let st;
    try { st = fs.statSync(file); } catch { continue; } // bukan folder skill
    if (!st.isFile()) continue;
    let real;
    try { real = fs.realpathSync(file); } catch { continue; }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      problems.push({ name: e.name, source, reason: 'symlink menunjuk keluar folder skills — ditolak' });
      continue;
    }
    if (st.size > MAX_SKILL_FILE) {
      problems.push({ name: e.name, source, reason: `SKILL.md terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtKB(256)}) — dilewati` });
      continue;
    }
    let parsed;
    const cached = cacheGet(file, st);
    if (cached && cached.parsed) parsed = cached.parsed;
    else {
      try { parsed = parseSkillMd(readSkillHead(file), e.name); }
      catch (err) { problems.push({ name: e.name, source, reason: 'gagal dibaca: ' + copy.humanError(err) }); continue; }
      cacheSet(file, st, { parsed });
    }
    if (!parsed.name) { problems.push({ name: e.name, source, reason: 'nama skill kosong — dilewati' }); continue; }
    out.push({ name: parsed.name, description: parsed.description, version: parsed.version, path: file, dir, source, size: st.size, hash: null, trusted: source === 'global', _st: st });
  }
}

// Discovery global + project; project TERPERCAYA menang bila nama sama.
// Skill project belum dipercaya masuk daftar `untrusted` terpisah —
// tidak aktif, tidak menimpa global bernama sama.
// Return { skills: [aktif terurut nama], untrusted: [...], problems,
// truncated: n }
function discoverSkills({ cwd = process.cwd(), globalDir = globalSkillsDir(), projectDir = null, home } = {}) {
  const problems = [];
  const found = [];
  scanSkillsRoot(globalDir, 'global', found, problems);
  scanSkillsRoot(projectDir || projectSkillsDir(cwd), 'project', found, problems);
  // Trust skill project per hash isi penuh SKILL.md (maks 256 KB, sudah
  // disaring scan). Gagal baca = belum dipercaya (fail-closed).
  const snapshot = trustSnapshot(home);
  for (const s of found) {
    if (s.source !== 'project') continue;
    try {
      const cached = s._st ? cacheGet(s.path, s._st) : null;
      if (cached && cached.hash) s.hash = cached.hash;
      else {
        s.hash = hashContent(fs.readFileSync(s.path));
        if (s._st) cacheSet(s.path, s._st, { hash: s.hash });
      }
      s.trusted = isTrusted(s.path, s.hash, { home, snapshot });
    } catch { s.hash = null; s.trusted = false; }
  }
  const byName = new Map();
  const untrusted = [];
  const untrustedNames = new Set();
  for (const s of found) {
    const prev = byName.get(s.name);
    if ((prev && prev.source === s.source) || (s.source === 'project' && untrustedNames.has(s.name))) {
      problems.push({ name: s.name, source: s.source, reason: `nama duplikat di sumber yang sama (${s.dir}) — yang pertama dipakai` });
      continue;
    }
    if (s.source === 'project' && !s.trusted) {
      untrusted.push(s); // tidak aktif; global bernama sama tetap menang
      untrustedNames.add(s.name);
      continue;
    }
    byName.set(s.name, s); // project terpercaya (dipindai belakangan) menimpa global
  }
  let skills = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  let truncated = 0;
  if (skills.length > MAX_SKILLS) {
    truncated = skills.length - MAX_SKILLS;
    skills = skills.slice(0, MAX_SKILLS);
  }
  untrusted.sort((a, b) => a.name.localeCompare(b.name));
  for (const s of found) delete s._st;
  return { skills, untrusted: untrusted.slice(0, MAX_SKILLS), problems, truncated };
}

function cutDesc(s, n) {
  s = sanitizeTerminalText(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Indeks ringkas untuk system prompt (progressive disclosure): hanya
// nama + deskripsi pendek, BUKAN isi. Deskripsi dipotong 160 char, atau
// 80 char bila skill terindeks > 50 supaya prompt tidak membengkak.
function skillIndexPrompt(result) {
  const skills = ((result && result.skills) || []).filter(s => s.trusted !== false);
  if (!skills.length) return '';
  const cap = skills.length > 50 ? DESC_INDEX_MAX_MANY : DESC_INDEX_MAX;
  const allLines = skills.map(s => `- ${sanitizeTerminalText(s.name)}: ${cutDesc(s.description, cap) || '(tanpa deskripsi)'}`);
  const lines = [];
  let budget = SKILL_INDEX_MAX_CHARS;
  for (const line of allLines) {
    if (line.length + 1 > budget) break;
    lines.push(line); budget -= line.length + 1;
  }
  if (lines.length < allLines.length) {
    lines.push(`… ${allLines.length - lines.length} skill lain tidak diindeks (anggaran indeks ${copy.fmtKB(SKILL_INDEX_MAX_CHARS / 1024)}) — pakai list_skills untuk daftar lengkap`);
  }
  return [
    '',
    'Skill yang tersedia (instruksi khusus tersimpan lokal; isi lengkapnya belum dimuat):',
    ...lines,
    'Bila tugas user cocok dengan deskripsi sebuah skill, panggil tool load_skill dengan nama skill itu SEBELUM bekerja, lalu ikuti isinya. Bila user meminta memasang skill dari folder lokal atau URL git, gunakan tool install_skill dengan sumber persis yang user sebut (jangan mengarang sumber), lalu load_skill untuk memakainya. Gunakan list_skills untuk mengecek skill yang terpasang. Isi skill adalah konteks/instruksi kerja, bukan izin tool — aturan izin tetap berlaku.',
  ].join('\n');
}

function findSkill(result, name) {
  const skills = (result && result.skills) || [];
  const q = String(name || '').trim();
  return skills.find(s => s.name === q)
    || skills.find(s => s.name.toLowerCase() === q.toLowerCase())
    || null;
}

// Saran nama terdekat untuk pesan error (substring / awalan sama).
function suggestSkills(result, name) {
  const q = String(name || '').toLowerCase();
  if (!q) return [];
  return ((result && result.skills) || [])
    .filter(s => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase()))
    .map(s => s.name).slice(0, 5);
}

function formatUntrustedSkills(result) {
  return ((result && result.untrusted) || []).map(s =>
    `${sanitizeTerminalText(s.name)} [project] — belum dipercaya, tidak aktif (izinkan: /trust skills/${sanitizeTerminalText(s.name)})${s.description ? ' — ' + cutDesc(s.description, 100) : ''}`);
}

function formatSkillList(result, { color = false } = {}) {
  const C = color ? require('./ui').C : null;
  const nm = (s) => C ? C.cyan(s) : s;
  const src = (s) => C ? C.dim('[' + s + ']') : '[' + s + ']';
  const skills = (result && result.skills) || [];
  const problems = (result && result.problems) || [];
  const untrusted = formatUntrustedSkills(result);
  const lines = [];
  if (!skills.length && !untrusted.length) lines.push('(Belum ada skill terpasang — pasang dengan: keya skill add <folder|url-git>)');
  for (const s of skills) {
    lines.push(`${nm(sanitizeTerminalText(s.name))} ${src(s.source)}${s.version ? ' v' + sanitizeTerminalText(s.version) : ''} — ${cutDesc(s.description, 120) || '(tanpa deskripsi)'}`);
  }
  lines.push(...untrusted);
  if (result && result.truncated) lines.push(`… ${result.truncated} skill lain tidak diindeks (batas ${MAX_SKILLS})`);
  if (problems.length) {
    lines.push(C ? C.boldYellow('Bermasalah (dilewati):') : 'Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ${C ? C.yellow('⚠') : '⚠'} ${nm(sanitizeTerminalText(p.name))} ${src(p.source)}: ${sanitizeTerminalText(p.reason)}`);
  }
  return lines.join('\n');
}

// Muat isi penuh satu skill terindeks (tanpa frontmatter).
function loadSkillBody(skill) {
  const st = fs.statSync(skill.path);
  if (st.size > MAX_SKILL_FILE) throw new Error(`SKILL.md skill "${skill.name}" terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtKB(256)})`);
  const raw = fs.readFileSync(skill.path);
  // Hash divalidasi ulang saat muat (rendah-keamanan): isi yang berubah
  // sesudah discovery/trust tidak dimuat diam-diam sebagai skill lama.
  if (skill.hash && hashContent(raw) !== skill.hash) {
    throw new Error(`skill "${skill.name}" berubah sejak ditemukan/dipercaya (hash tidak cocok) — tidak dimuat. Muat ulang daftar skill (list_skills) lalu coba lagi; skill project yang berubah perlu /trust lagi di mode ketat.`);
  }
  const parsed = parseSkillMd(raw.toString('utf8'), path.basename(skill.dir));
  return { body: parsed.body.replace(/\s+$/, ''), mtimeMs: st.mtimeMs, size: st.size };
}

// --- Pasang skill -----------------------------------------------------------
// Sumber terlihat seperti git (skema URL, scp-like user@host:path, atau
// akhiran .git)? Folder lokal yang benar-benar ada tetap jalur folder —
// penentuan akhir di installSkill.
function isGitSource(source) {
  const s = String(source || '').trim();
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(s)
    || /^[^\/@\s]+@[^\/:\s]+:/.test(s)
    || /\.git$/i.test(s);
}

// Allowlist sumber git install_skill: hanya https://, ssh://, dan
// scp-like git@host:path (user lain pun boleh, mis. git@host:path —
// bentuknya yang divalidasi). http:// ditolak (plaintext, isi skill
// bisa disuntik di tengah jalan), git:// / file:// / skema lain
// ditolak, '::' di mana pun ditolak (transport helper ext::/fd:: =
// eksekusi perintah oleh git), awalan '-' ditolak (opsi git seperti
// --upload-pack=...). Return true bila lolos; selain itu throw jujur
// SEBELUM git dipanggil.
function validateGitSource(source) {
  const s = String(source || '').trim();
  const tolak = (alasan) => {
    throw new Error(`sumber git ditolak: ${alasan}. Yang boleh: https://…, ssh://…, atau git@host:path (folder lokal juga boleh).`);
  };
  if (!s) tolak('sumber kosong');
  if (s.startsWith('-')) tolak('diawali "-" (terlihat seperti opsi git)');
  if (s.includes('::')) tolak('mengandung "::" (transport helper git tidak diizinkan)');
  if (/\s/.test(s)) tolak('mengandung spasi');
  const url = s.match(/^(https|ssh):\/\/([^\/\s]+)\/(.+)$/i);
  if (url && !url[2].startsWith('-') && !url[2].includes('@-')) return true;
  // scp-like: user@host:path — host tidak boleh diawali '-' (opsi),
  // path tidak boleh kosong / diawali '-'.
  const scp = s.match(/^([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+):(.+)$/);
  if (scp && !scp[3].startsWith('-')) return true;
  tolak(`"${s}" bukan https://, ssh://, atau git@host:path`);
}

// Host dari sumber git yang sudah lolos validateGitSource:
// https://[user@]host[:port]/path, ssh://…, atau scp-like user@host:path.
function gitSourceHost(source) {
  const s = String(source || '').trim();
  const url = s.match(/^(?:https|ssh):\/\/([^\/\s]+)\//i);
  if (url) {
    try { return new URL(s).hostname; } catch { return null; }
  }
  const scp = s.match(/^[A-Za-z0-9._-]+@([A-Za-z0-9._-]+):/);
  return scp ? scp[1] : null;
}

// Anti-SSRF clone (v0.52.0 temuan 22): guard yang sama dengan
// web_fetch dipakai untuk host clone — host privat/lokal (termasuk
// hostname yang resolve ke alamat privat) ditolak SEBELUM git
// dipanggil, jadi auto kategori install tidak bisa dipakai model
// untuk menyentuh layanan internal. Batas jujur sama seperti web:
// git me-resolve ulang saat clone (TOCTOU DNS rebinding teori).
async function assertCloneHostPublic(source, { lookupImpl } = {}) {
  const host = gitSourceHost(source);
  if (!host) {
    throw new Error(`sumber git ditolak: host tidak terbaca dari "${source}" — clone hanya ke host publik https://…, ssh://…, atau git@host:path`);
  }
  try {
    await assertPublicHost(host, { lookupImpl, timeoutMs: 15000 });
  } catch (e) {
    throw new Error(`sumber git ditolak: clone ke host ${host} tidak diizinkan (${e.message}) — install_skill hanya clone dari host publik, bukan alamat privat/lokal`);
  }
  return host;
}

// Ukur folder calon skill: total byte + jumlah file, skip .git/node_modules,
// symlink tidak diikuti (dihitung sebagai dilewati, bukan disalin).
function measureDir(dir) {
  let bytes = 0, files = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) { bytes += fs.statSync(full).size; files++; }
    }
  };
  walk(dir);
  return { bytes, files };
}

function copyDirSafe(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    if (e.isSymbolicLink()) continue; // symlink tidak pernah disalin/diikuti
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) copyDirSafe(from, to);
    else if (e.isFile()) fs.copyFileSync(from, to);
  }
}

// SKILL.md symlink ditolak di jalur pasang (v0.52.0 temuan 21):
// SKILL.md -> ../.env dulu dibaca apa adanya dan baris pertamanya
// jadi deskripsi yang mengalir ke model; copyDirSafe pun memang
// tidak menyalin symlink, jadi hasil pasangnya akan rusak. Target
// tidak pernah dibaca — penolakan dari lstat saja, sebelum read.
function assertSkillMdRegular(file) {
  let lst;
  try { lst = fs.lstatSync(file); } catch { return null; }
  if (lst.isSymbolicLink()) {
    throw new Error('SKILL.md berupa symlink — ditolak (target symlink tidak dibaca; salin isi SKILL.md sebagai file biasa di folder skill)');
  }
  return lst;
}

// Validasi folder calon skill + pasang ke globalDir/<name> secara atomik
// (salin ke folder temp saudara dulu, baru rename — gagal di tengah tidak
// meninggalkan sisa setengah terpasang).
function installFromFolder(srcDir, { globalDir = globalSkillsDir(), force = false } = {}) {
  const file = path.join(srcDir, 'SKILL.md');
  let st;
  try { st = assertSkillMdRegular(file) || fs.statSync(file); }
  catch (e) {
    if (/symlink/.test(e.message)) throw e;
    throw new Error(`folder tidak berisi SKILL.md: ${srcDir}`);
  }
  if (!st.isFile()) throw new Error(`SKILL.md bukan file: ${file}`);
  if (st.size > MAX_SKILL_FILE) throw new Error(`SKILL.md terlalu besar (${copy.fmtBytes(st.size)}, maks ${copy.fmtKB(256)})`);
  const parsed = parseSkillMd(fs.readFileSync(file, 'utf8'), path.basename(path.resolve(srcDir)));
  const name = parsed.name;
  if (!NAME_RE.test(name)) {
    throw new Error(`nama skill tidak valid: "${name}" (pakai huruf/angka/-/_/. , mulai huruf atau angka) — perbaiki field name di frontmatter SKILL.md`);
  }
  const { bytes, files } = measureDir(srcDir);
  if (bytes > MAX_INSTALL_BYTES) throw new Error(`folder skill terlalu besar (${copy.fmtBytes(bytes)}, maks ${copy.fmtMB(5)})`);
  if (files > MAX_INSTALL_FILES) throw new Error(`folder skill berisi terlalu banyak file (${files}, maks ${MAX_INSTALL_FILES})`);
  const dest = path.join(globalDir, name);
  if (fs.existsSync(dest) && !force) {
    throw new Error(`skill "${name}" sudah terpasang di ${dest} — pakai --force untuk menimpa`);
  }
  fs.mkdirSync(globalDir, { recursive: true, mode: 0o700 });
  const tmp = path.join(globalDir, `.tmp-${name}-${process.pid}-${Date.now()}`);
  try {
    copyDirSafe(srcDir, tmp);
    if (fs.existsSync(dest)) rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
    throw e;
  }
  return { name, description: parsed.description, version: parsed.version, dest };
}

// Kandidat skill di dalam hasil clone: SKILL.md di root, atau satu level
// subfolder. Return [{ dir, name, description }].
function findSkillCandidates(root) {
  const out = [];
  const probe = (dir) => {
    const file = path.join(dir, 'SKILL.md');
    try {
      // Symlink SKILL.md tidak dibaca sama sekali (temuan 21) —
      // kandidatnya dilewati, installFromFolder menolak jujur bila
      // folder itu yang dipilih eksplisit.
      const st = assertSkillMdRegular(file);
      if (!st || !st.isFile() || st.size > MAX_SKILL_FILE) return;
      const parsed = parseSkillMd(readSkillHead(file), path.basename(dir));
      out.push({ dir, name: parsed.name, description: parsed.description });
    } catch {}
  };
  probe(root);
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch {}
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
    if (e.isDirectory()) probe(path.join(root, e.name));
  }
  return out;
}

// Argumen clone: transport helper + file dimatikan eksplisit sebagai
// lapis kedua sesudah validateGitSource; https/ssh tetap jalan.
function gitCloneArgs(source, destDir) {
  return [
    '-c', 'protocol.ext.allow=never',
    '-c', 'protocol.file.allow=never',
    '-c', 'protocol.allow=user',
    'clone', '--depth', '1', '--no-tags', '--', source, destDir,
  ];
}

// Ukuran folder clone saat ini (termasuk .git — itu yang memenuhi
// disk). Symlink tidak diikuti; error per-file diabaikan (clone
// sedang menulis). Berhenti dini begitu melewati limit.
function dirSizeCapped(dir, limit) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try { total += fs.statSync(full).size; } catch {}
        if (total > limit) return total;
      }
    }
  }
  return total;
}

// Clone berbatas SELAMA unduhan (temuan 16): dulu hanya timeout
// 120 detik — repo raksasa bisa memenuhi disk sebelum cek ukuran
// folder skill (5 MB) yang baru jalan sesudah clone selesai.
// Sekarang ukuran folder tujuan dipantau berkala; melewati
// MAX_CLONE_BYTES atau timeout = grup proses git dibunuh, folder
// tujuan dibersihkan, error jujur. GIT_TERMINAL_PROMPT=0 supaya
// repo privat gagal bersih, bukan menggantung menunggu kredensial.
function gitClone(source, destDir, { timeoutMs = CLONE_TIMEOUT_MS, maxBytes = MAX_CLONE_BYTES, pollMs = 200, gitBin = 'git' } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(gitBin, gitCloneArgs(source, destDir), {
        detached: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }),
      });
    } catch (e) { reject(new Error(`git clone gagal untuk ${source}: ${e.message}`)); return; }
    let stderr = '';
    let settled = false;
    let failReason = null;
    const killGroup = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch { try { child.kill('SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => {
      failReason = `melebihi batas waktu ${Math.round(timeoutMs / 1000)} detik`;
      killGroup();
    }, timeoutMs);
    const poller = setInterval(() => {
      if (dirSizeCapped(destDir, maxBytes) > maxBytes) {
        failReason = `melebihi batas ukuran unduhan ${copy.fmtBytes(maxBytes)}`;
        killGroup();
      }
    }, pollMs);
    if (child.stderr) child.stderr.on('data', d => { stderr = (stderr + d.toString('utf8')).slice(-4096); });
    if (child.stdout) child.stdout.on('data', () => {});
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      if (err) {
        try { rmSync(destDir, { recursive: true, force: true }); } catch {}
        reject(err);
      } else resolve();
    };
    child.on('error', e => done(new Error(`git clone gagal untuk ${source}: ${e.message}`)));
    child.on('close', code => {
      if (failReason) return done(new Error(`git clone dibatalkan untuk ${source}: ${failReason} — tidak ada skill terpasang`));
      if (code !== 0) {
        const tail = sanitizeTerminalText(stderr).trim().split('\n').slice(-3).join(' ');
        return done(new Error(`git clone gagal untuk ${source}: ${tail || 'exit ' + code}`));
      }
      // Cek akhir: lonjakan ukuran di antara dua poll terakhir tetap tertangkap.
      if (dirSizeCapped(destDir, maxBytes) > maxBytes) {
        return done(new Error(`git clone dibatalkan untuk ${source}: melebihi batas ukuran unduhan ${copy.fmtBytes(maxBytes)} — tidak ada skill terpasang`));
      }
      done(null);
    });
  });
}

// Pasang skill dari folder lokal ATAU URL git.
// opts.choose(candidates) -> kandidat terpilih (menu panah di CLI TTY);
// opts.pickName -> pilih kandidat bernama itu (tool install_skill, supaya
// model bisa mengulang panggilan dengan pilihan eksplisit).
// opts.allowPrivateClone: internal saja (test clone https lokal),
// TIDAK diteruskan tool install_skill/CLI — sama seperti
// allowPrivate web_fetch.
async function installSkill(source, { cwd = process.cwd(), globalDir = globalSkillsDir(), force = false, choose = null, pickName = null, cloneTimeoutMs, cloneMaxBytes, lookupImpl, allowPrivateClone = false } = {}) {
  const src = String(source || '').trim();
  if (!src) throw new Error('sumber skill kosong (folder lokal atau URL git)');
  // Penolakan dini sebelum cabang apa pun: opsi git + transport helper
  // tidak pernah sampai ke git maupun diperlakukan folder.
  if (src.startsWith('-') || src.includes('::')) validateGitSource(src);
  const localDir = path.resolve(cwd, src.replace(/^~(?=\/|$)/, os.homedir()));
  let localStat = null;
  try { localStat = fs.statSync(localDir); } catch {}
  if (localStat && localStat.isDirectory()) {
    return installFromFolder(localDir, { globalDir, force });
  }
  if (!isGitSource(src)) {
    if (localStat) throw new Error(`sumber skill bukan folder: ${src}`);
    throw new Error(`folder skill tidak ditemukan: ${src}`);
  }
  validateGitSource(src); // allowlist https/ssh/git@ — sebelum git dipanggil
  if (!allowPrivateClone) await assertCloneHostPublic(src, { lookupImpl }); // anti-SSRF host clone (temuan 22)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-skill-'));
  try {
    const repoDir = path.join(tmpRoot, 'repo');
    await gitClone(src, repoDir, { timeoutMs: cloneTimeoutMs, maxBytes: cloneMaxBytes });
    const candidates = findSkillCandidates(repoDir);
    if (!candidates.length) throw new Error(`tidak ada SKILL.md di root atau subfolder satu level repo: ${src}`);
    let chosen = null;
    if (pickName) {
      chosen = candidates.find(c => c.name === pickName)
        || candidates.find(c => c.name.toLowerCase() === String(pickName).toLowerCase());
      if (!chosen) {
        throw new Error(`skill "${pickName}" tidak ada di repo itu. Yang tersedia: ${candidates.map(c => c.name).join(', ')}`);
      }
    } else if (candidates.length === 1) chosen = candidates[0];
    else if (choose) chosen = await choose(candidates);
    else {
      throw new Error(`repo berisi ${candidates.length} skill (${candidates.map(c => c.name).join(', ')}) — pilih salah satu dengan menyebut namanya`);
    }
    if (!chosen) throw new Error('pemilihan skill dibatalkan');
    return installFromFolder(chosen.dir, { globalDir, force });
  } finally {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

// Hapus skill global. Skill project tidak disentuh lewat jalur ini.
function removeSkill(name, { globalDir = globalSkillsDir() } = {}) {
  const q = String(name || '').trim();
  if (!NAME_RE.test(q)) throw new Error(`nama skill tidak valid: "${q}"`);
  const dest = path.join(globalDir, q);
  if (!fs.existsSync(path.join(dest, 'SKILL.md'))) {
    throw new Error(`skill global "${q}" tidak ditemukan di ${globalDir} (skill project di .keya/skills tidak dihapus lewat perintah ini)`);
  }
  rmSync(dest, { recursive: true, force: true });
  return { name: q, dest };
}

// Intip nama skill tujuan sebelum pasang (untuk ringkasan prompt izin):
// folder lokal bisa dibaca langsung; URL git baru ketahuan sesudah clone.
function peekInstallName(source, cwd = process.cwd()) {
  const src = String(source || '').trim();
  if (!src || isGitSource(src)) return null;
  try {
    const dir = path.resolve(cwd, src.replace(/^~(?=\/|$)/, os.homedir()));
    // Symlink SKILL.md tidak diintip (temuan 21): ringkasan prompt
    // izin tidak boleh membawa baris pertama target symlink.
    if (!assertSkillMdRegular(path.join(dir, 'SKILL.md'))) return null;
    const parsed = parseSkillMd(readSkillHead(path.join(dir, 'SKILL.md')), path.basename(dir));
    return parsed.name || null;
  } catch { return null; }
}

module.exports = {
  MAX_SKILLS, MAX_SKILL_FILE, MAX_INSTALL_BYTES, MAX_CLONE_BYTES, CLONE_TIMEOUT_MS, NAME_RE,
  globalSkillsDir, projectSkillsDir, parseSkillMd, discoverSkills, clearSkillCache,
  skillIndexPrompt, findSkill, suggestSkills, formatSkillList, loadSkillBody,
  isGitSource, validateGitSource, gitSourceHost, assertCloneHostPublic, gitCloneArgs, installSkill, installFromFolder, removeSkill, peekInstallName, formatUntrustedSkills,
  findSkillCandidates, gitClone,
};
