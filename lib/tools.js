'use strict';
const { str: strOrEmpty } = require('./compat');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const skillsLib = require('./skills');
const webLib = require('./web');
const askLib = require('./ask');
const { sanitizeTerminalText } = require('./frontmatter');
const { childEnv } = require('./env');
const copy = require('./copy');
const { globToRegExp, parseGitignore, gitignoreMatch } = require('./glob');
const { normalizeTodos, formatTodos, sanitizeTodoText } = require('./todo');

const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_OUT = 8000;

// Batas project yang sadar symlink: path tekstual di dalam root belum cukup —
// symlink di dalam project bisa menunjuk keluar. Target yang sudah ada
// di-realpath-kan; untuk file baru, realpath direktori induk terdekat yang
// ada + sisa path. Hasil akhir wajib tetap di dalam realpath root.
// Symlink yang targetnya tetap di DALAM project tetap diizinkan.
// Di dalam root? Root filesystem '/' tidak punya awalan root+'/' yang
// sah ('//' tidak pernah cocok) — project di '/' dulu menolak semua
// path anaknya sendiri. Satu helper untuk semua cek batas.
function isInsideRoot(root, resolved) {
  if (resolved === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return resolved.startsWith(prefix);
}
function guardPath(cwd, p) {
  if (!p) throw new Error('path kosong');
  const abs = path.resolve(cwd, p);
  const rootAbs = path.resolve(cwd);
  if (!isInsideRoot(rootAbs, abs)) {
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
  if (!isInsideRoot(root, resolved)) {
    throw new Error(`Path lolos keluar project lewat symlink ditolak: ${p}`);
  }
  return abs;
}

function rootRealOf(cwd) {
  const rootAbs = path.resolve(cwd);
  try { return fs.realpathSync(rootAbs); } catch { return rootAbs; }
}
function assertInsideRoot(root, resolved, p) {
  if (!isInsideRoot(root, resolved)) {
    throw new Error(`Path lolos keluar project lewat symlink ditolak: ${p}`);
  }
}
// TOCTOU symlink (temuan 55): guardPath saja memeriksa path SEBELUM file
// dibuka — symlink bisa ditukar di antara cek dan buka. Helper di bawah
// membuka file dulu (fd), lalu memvalidasi target fd yang BENAR-BENAR
// terbuka sebelum isinya dibaca / sebelum file dipotong-ditulis:
//  - Linux/Termux: readlink /proc/self/fd/<fd> = path asli file terbuka.
//  - Tanpa /proc: guardPath diulang sesudah buka + dev/ino fd wajib sama
//    dengan dev/ino path saat ini (tukar symlink ke file lain = ino beda
//    = ditolak; tukar-balik persis ke file yang sama bukan lolos batas).
// Tulis file baru: folder induk dibuka sebagai fd dan anak dibuka lewat
// /proc/self/fd/<dirfd>/<nama>, jadi tukar symlink folder induk sesudah
// validasi tidak mengalihkan pembuatan file. Sisa jujur: Node tidak punya
// openat(); tanpa /proc, pembuatan file baru masih punya jendela race
// kecil pada folder induk, dan tool bash/MCP/hook yang sudah diizinkan
// memang berada di luar guard ini.
function fdRealPath(fd) {
  try {
    const p = fs.readlinkSync(`/proc/self/fd/${fd}`);
    return p.replace(/ \(deleted\)$/, '');
  } catch { return null; }
}
function validateOpenFd(cwd, p, abs, fd) {
  const root = rootRealOf(cwd);
  const real = fdRealPath(fd);
  if (real) { assertInsideRoot(root, real, p); return; }
  guardPath(cwd, p); // validasi ulang sedekat mungkin sesudah buka
  const fst = fs.fstatSync(fd);
  const st = fs.statSync(abs);
  if (fst.dev !== st.dev || fst.ino !== st.ino) {
    throw new Error(`Path berubah saat dibuka (symlink ditukar) ditolak: ${p}`);
  }
}
// Buka file yang sudah ada dengan validasi fd. Return { fd, abs, stat }.
function openGuarded(cwd, p, flags = 'r') {
  const abs = guardPath(cwd, p);
  const fd = fs.openSync(abs, flags);
  try {
    validateOpenFd(cwd, p, abs, fd);
    return { fd, abs, stat: fs.fstatSync(fd) };
  } catch (e) { try { fs.closeSync(fd); } catch {} throw e; }
}
function readGuardedFile(cwd, p, encoding) {
  const { fd } = openGuarded(cwd, p, 'r');
  try { return fs.readFileSync(fd, encoding); }
  finally { try { fs.closeSync(fd); } catch {} }
}
// Tulis (buat/timpa) tanpa memotong isi sebelum fd tervalidasi di dalam
// project: buka O_RDWR|O_CREAT tanpa O_TRUNC, validasi, baru ftruncate.
function writeGuardedFile(cwd, p, content) {
  const abs = guardPath(cwd, p);
  const parent = path.dirname(abs);
  fs.mkdirSync(parent, { recursive: true });
  guardPath(cwd, p); // folder induk baru dibuat: validasi ulang
  let fd = null;
  let dirFd = null;
  try {
    // Buka lewat fd folder induk bila /proc tersedia (anti tukar symlink
    // folder induk); selain itu buka path biasa + validasi fd sesudahnya.
    try { dirFd = fs.openSync(parent, 'r'); } catch { dirFd = null; }
    const viaDir = dirFd != null && fdRealPath(dirFd);
    if (viaDir) {
      assertInsideRoot(rootRealOf(cwd), fdRealPath(dirFd), p);
      fd = fs.openSync(`/proc/self/fd/${dirFd}/${path.basename(abs)}`,
        fs.constants.O_RDWR | fs.constants.O_CREAT, 0o666);
    } else {
      fd = fs.openSync(abs, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o666);
    }
    validateOpenFd(cwd, p, abs, fd);
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, content);
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch {}
    if (dirFd != null) try { fs.closeSync(dirFd); } catch {}
  }
  return abs;
}
function readdirGuarded(cwd, p) {
  const { fd, abs } = openGuarded(cwd, p || '.', 'r');
  try {
    const real = fdRealPath(fd);
    return fs.readdirSync(real || abs, { withFileTypes: true });
  } finally { try { fs.closeSync(fd); } catch {} }
}

// File rahasia project (temuan 56): isinya tidak boleh mengalir ke
// provider tanpa izin eksplisit kategori "rahasia". Klasifikasi dari
// nama path saja (isi tidak dibaca untuk memutuskan). Contoh/template
// (.env.example dkk) BUKAN rahasia — memang untuk dibagikan.
const SECRET_ENV_OK = /\.(example|sample|template|dist)$/i;
function isSecretName(p) {
  const rel = String(p || '').replace(/\\/g, '/');
  const parts = rel.split('/').filter(Boolean);
  const base = (parts[parts.length - 1] || '').toLowerCase();
  if (!base) return false;
  if (parts.some(x => ['secrets', 'credentials'].includes(x.toLowerCase()))) return true;
  if (rel.toLowerCase().endsWith('.keya/mcp.json')) return true; // env server MCP bisa berisi kredensial
  // v0.52.0 temuan 27: config yang lazim membawa token/kredensial.
  // .git/config (remote bertoken), .docker/config.json (auth
  // registry), .kube/config (token/kunci cluster) — dicocokkan
  // sebagai pasangan folder+file, config.json/config polos di
  // tempat lain tetap bebas.
  const lowerParts = parts.map(x => x.toLowerCase());
  const parent = lowerParts[lowerParts.length - 2] || '';
  if (parent === '.git' && base === 'config') return true;
  if (parent === '.docker' && base === 'config.json') return true;
  if (parent === '.kube' && base === 'config') return true;
  if (base === '.git-credentials' || base === 'auth.json') return true;
  if (/\.(ppk|ovpn)$/.test(base)) return true; // kunci PuTTY / profil VPN berkredensial
  if (base === '.env' || base.startsWith('.env.')) return !SECRET_ENV_OK.test(base);
  if (base === '.envrc') return true;
  if (/\.env$/.test(base) && !SECRET_ENV_OK.test(base)) return true; // prod.env, staging.env, dst
  if (['.npmrc', '.pypirc', '.netrc'].includes(base)) return true;
  if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\..*)?$/.test(base) && !base.endsWith('.pub')) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(base)) return true;
  if (/^(credentials?|secrets?)(\..*)?$/.test(base) && !SECRET_ENV_OK.test(base)) return true;
  if (/^service[-_]account.*\.json$/.test(base)) return true;
  if (/\.secret$/.test(base)) return true;
  return false;
}
// Klasifikasi rahasia dari nama path DAN realpath targetnya (v0.30.1):
// symlink bernama netral (catatan.txt -> .env) tidak lagi lolos gate.
// cwd opsional; tanpa cwd hanya nama yang dicek (pemanggil lama).
// Target belum ada (write file baru): realpath folder induk terdekat
// yang ada + nama file, jadi symlink folder ke folder secrets/ ikut kena.
function resolvedForClassify(cwd, p) {
  if (!cwd || !p) return null;
  const abs = path.resolve(cwd, String(p));
  try { return fs.realpathSync(abs); } catch {}
  let cur = path.dirname(abs);
  const rest = [path.basename(abs)];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}
function isSecretPath(p, cwd) {
  if (isSecretName(p)) return true;
  const real = resolvedForClassify(cwd, p);
  return real ? isSecretName(real) : false;
}

// Path eksekusi (v0.30.1): menulis ke sini = menanam kode/config yang
// akan dijalankan sesi berikut (hook, server MCP, definisi agent/
// command/rule/skill, git hook/config). Auto kategori tulis tidak
// pernah mencakupnya — selalu prompt khusus (lib/agent.js).
function isExecPath(p, cwd) {
  const check = (rel) => {
    const parts = String(rel || '').replace(/\\/g, '/').split('/').filter(x => x && x !== '.');
    const joined = parts.join('/').toLowerCase();
    if (joined === '.keya/hooks.json' || joined === '.keya/mcp.json') return true;
    if (/^\.keya\/(agents|commands|rules|skills)\//.test(joined)) return true;
    if (/^\.git\/hooks\//.test(joined) || joined === '.git/config') return true;
    return false;
  };
  if (check(p)) return true;
  const real = resolvedForClassify(cwd, p);
  if (!real || !cwd) return false;
  let root = path.resolve(cwd);
  try { root = fs.realpathSync(root); } catch {}
  if (!isInsideRoot(root, real) || real === root) return false;
  return check(path.relative(root, real));
}

function truncate(s, n = MAX_OUT) {
  s = strOrEmpty(s);
  return s.length > n ? s.slice(0, n) + `\n... [dipotong, total ${s.length} char]` : s;
}

// Potong TENGAH hasil tool sangat panjang (v0.15.0, hemat token): kepala +
// ekor dipertahankan (awal konteks + akhir hasil/[exit] tetap terlihat),
// tengah diganti penanda jujur. Ambang: > maxLines baris ATAU > maxChars.
function truncateMiddle(s, { maxLines = 200, maxChars = 16384 } = {}) {
  s = strOrEmpty(s);
  const lines = s.split('\n');
  if (lines.length <= maxLines && s.length <= maxChars) return s;
  let headN = Math.floor(maxLines / 2);
  let tailN = maxLines - headN;
  // Baris sangat panjang: sesuaikan jumlah baris supaya total char muat.
  while (headN > 5 && lines.slice(0, headN).join('\n').length + lines.slice(-tailN).join('\n').length > maxChars) {
    headN = Math.floor(headN * 0.8); tailN = Math.floor(tailN * 0.8);
  }
  const head = lines.slice(0, headN);
  const tail = lines.slice(-tailN);
  const hidden = lines.length - head.length - tail.length;
  if (hidden <= 0) return truncate(s, maxChars);
  return [...head, `… ${hidden} baris dipotong …`, ...tail].join('\n');
}

// Penggantian literal AMAN: String.replace(polaString, teksBaru) menafsirkan
// pola $ di teksBaru ($&, $', $`, $1, ...) sebagai substitusi khusus — isi
// baru dari model yang mengandung $ (mis. kode JS '$&') akan merusak file
// diam-diam (audit K1). split/join selalu literal.
function replaceLiteral(src, oldStr, newStr) {
  return String(src).split(String(oldStr)).join(String(newStr));
}

// Walk project berbatas + sadar .gitignore (temuan 36/55, v0.32.0):
// - async + yield berkala: UI/spinner tidak beku di repo besar.
// - batas file/entri/kedalaman eksplisit; terpotong dicatat jujur.
// - .gitignore dasar (root + bersarang) dihormati; node_modules/.git
//   dan .keya/worktrees selalu dilewati; symlink tidak diikuti.
// - opts.explicitBase: folder yang disebut eksplisit user/model
//   (grep path=dist) tetap dicari walau ter-gitignore.
const WALK_MAX_FILES = 20000;
const WALK_MAX_ENTRIES = 100000;
const WALK_MAX_DEPTH = 40;

// Cache daftar file walk (v0.54.0, temuan 40): grep/glob dulu
// memindai ulang seluruh repo tiap panggilan (20 ribu file = detik-
// detik hanya untuk daftarnya). Hasil walk di-cache dan divalidasi
// murah: stat (mtime+ctime+size+ino, stat+lstat) tiap folder yang
// dikunjungi + tiap .gitignore yang dimuat. File dibuat/dihapus/
// diganti nama mengubah stat folder induknya; .gitignore diubah
// mengubah stat-nya — keduanya membatalkan cache dan walk ulang,
// jadi hasil identik dengan tanpa cache. Isi file yang berubah
// tidak mengubah daftar (grep membaca isi segar/cache tervalidasi
// stat per file di bawah). Cache berbatas 8 root/base.
const walkCache = new Map();
function dirStatTuple(dir) {
  try {
    const st = fs.statSync(dir);
    const lst = fs.lstatSync(dir);
    const t = (x) => `${x.mtimeMs}|${x.ctimeMs}|${x.size}|${x.ino}`;
    return t(st) + '|' + t(lst);
  } catch { return null; }
}
function clearWalkCache() { walkCache.clear(); }
function loadGitignore(dir, cwdRoot, collector) {
  if (collector) {
    const gi = path.join(dir, '.gitignore');
    if (!collector.gitignores.has(gi)) collector.gitignores.set(gi, dirStatTuple(gi));
  }
  const rel = path.relative(cwdRoot, dir);
  const fileRel = rel ? path.join(rel, '.gitignore') : '.gitignore';
  try {
    const opened = openGuarded(cwdRoot, fileRel, 'r');
    try {
      if (opened.stat.size > 256 * 1024) return [];
      return parseGitignore(fs.readFileSync(opened.fd, 'utf8'), rel.split(path.sep).join('/'));
    } finally { try { fs.closeSync(opened.fd); } catch {} }
  } catch { return []; }
}
async function walkAsync(baseDir, cwdRoot, opts = {}) {
  const cacheId = cwdRoot + '\0' + baseDir + '\0' + (opts.explicitBase ? '1' : '0');
  const cachedWalk = walkCache.get(cacheId);
  if (cachedWalk) {
    let valid = true;
    for (const [dir, tuple] of cachedWalk.dirs) {
      if (dirStatTuple(dir) !== tuple) { valid = false; break; }
    }
    if (valid) {
      for (const [gi, tuple] of cachedWalk.gitignores) {
        if (dirStatTuple(gi) !== tuple) { valid = false; break; }
      }
    }
    if (valid) return { files: [...cachedWalk.files], truncated: cachedWalk.truncated };
    walkCache.delete(cacheId);
  }
  const collector = { dirs: new Map(), gitignores: new Map() };
  collector.dirs.set(cwdRoot, dirStatTuple(cwdRoot));
  const files = [];
  let truncated = false;
  let entriesSeen = 0;
  const explicitBase = opts.explicitBase
    ? path.relative(cwdRoot, baseDir).split(path.sep).join('/') : null;
  const stack = [{ dir: baseDir, depth: 0, rules: loadGitignore(cwdRoot, cwdRoot, collector) }];
  // Aturan .gitignore folder antara root dan base ikut dimuat.
  if (explicitBase) {
    let cur = cwdRoot;
    for (const seg of explicitBase.split('/').filter(Boolean)) {
      cur = path.join(cur, seg);
      if (cur !== baseDir) stack[0].rules.push(...loadGitignore(cur, cwdRoot, collector));
    }
    stack[0].rules.push(...loadGitignore(baseDir, cwdRoot, collector));
  }
  while (stack.length) {
    const { dir, depth, rules } = stack.pop();
    if (!collector.dirs.has(dir)) collector.dirs.set(dir, dirStatTuple(dir));
    let entries;
    // Folder dibuka + fd divalidasi di dalam root sebelum didaftar —
    // folder yang ditukar jadi symlink keluar di tengah walk tidak
    // diikuti (temuan 55 lama).
    try { entries = readdirGuarded(cwdRoot, path.relative(cwdRoot, dir) || '.'); }
    catch { continue; }
    const localRules = dir === cwdRoot || dir === baseDir ? rules
      : rules.concat(loadGitignore(dir, cwdRoot, collector));
    for (const e of entries) {
      if (++entriesSeen > WALK_MAX_ENTRIES) { truncated = true; break; }
      if (entriesSeen % 500 === 0) await new Promise(r => setImmediate(r));
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.name === 'worktrees' && path.basename(dir) === '.keya') continue;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(cwdRoot, full).split(path.sep).join('/');
      const underExplicit = explicitBase && (rel === explicitBase || rel.startsWith(explicitBase + '/'));
      if (!underExplicit && localRules.length && gitignoreMatch(localRules, rel, e.isDirectory())) continue;
      if (e.isDirectory()) {
        if (depth >= WALK_MAX_DEPTH) { truncated = true; continue; }
        stack.push({ dir: full, depth: depth + 1, rules: localRules });
      } else if (e.isFile()) {
        if (files.length >= WALK_MAX_FILES) { truncated = true; break; }
        files.push(full);
      }
    }
    if (truncated && files.length >= WALK_MAX_FILES) break;
  }
  files.sort();
  if (walkCache.size >= 8) walkCache.delete(walkCache.keys().next().value);
  walkCache.set(cacheId, {
    files: [...files], truncated,
    dirs: collector.dirs, gitignores: collector.gitignores,
  });
  return { files, truncated };
}

// globToRegExp: satu semantik bersama rules/.gitignore (lib/glob.js).

// Definisi tools untuk function calling (OpenAI format)
const TOOL_DEFS = [
  { name: 'read_file', description: 'Baca file project (rahasia .env/kunci butuh izin rahasia; .env.example bebas). Bawaan 500 baris — baca rentang besar sekali jalan; hasil berisi rentang+total+offset lanjutan. Rentang sama tidak diulang per sesi kecuali force:true/file berubah.', params: { path: 'string (relatif ke root project)', offset: 'number opsional, baris mulai (1-based)', limit: 'number opsional, jumlah baris (bawaan 500)', force: 'boolean opsional, paksa baca ulang rentang yang sudah dibaca' }, required: ['path'] },
  { name: 'write_file', description: 'Tulis file baru / timpa file (butuh izin)', params: { path: 'string', content: 'string isi lengkap' }, required: ['path', 'content'] },
  { name: 'edit_file', description: 'Ganti satu potongan teks persis (exact match, harus unik) di file (butuh izin)', params: { path: 'string', old_string: 'string teks lama persis', new_string: 'string teks baru' }, required: ['path', 'old_string', 'new_string'] },
  { name: 'multi_edit', description: 'Ubah beberapa file atomik, satu izin diff gabungan (butuh izin); satu gagal = tak ada yang berubah. Edit: {path, old_string, new_string} atau {path, content}.', params: { edits: 'array 1-20 edit' }, required: ['edits'] },
  // Skema tool jarang diringkas (temuan 49): deskripsi pendek,
  // parameter+kemampuan sama persis — hemat tokens tiap request.
  // Trade-off: panduan model lebih sedikit; aturan keras tetap di
  // deskripsi inti + gate izin yang menegakkan.
  { name: 'todo', description: 'Daftar tugas persisten project (izin todo; ditolak di plan): kirim daftar lengkap tiap berubah; tepat satu in_progress; kosong = bersihkan.', params: { items: 'array maks 50 {text, status}' }, required: ['items'] },
  { name: 'list_dir', description: 'Daftar isi folder', params: { path: 'string opsional, bawaan root' }, required: [] },
  { name: 'glob', description: 'Cari file pola glob (**/*.js, src/*.json; * satu segmen, pola tanpa / cocok basename). Hormati .gitignore; maks 200 hasil.', params: { pattern: 'string' }, required: ['pattern'] },
  { name: 'grep_search', description: 'Cari regex di file project (skip node_modules/.git/biner/.gitignore). Pattern maks 200 char; pola katastrofik ((a+)+, (a|aa)+, .*.*) ditolak; baris maks 2000 char; file >5,0 MB dilewati; batas 10 detik, maks 200 hasil.', params: { pattern: 'string regex', path: 'string opsional subdirektori' }, required: ['pattern'] },
  { name: 'bash', description: 'Shell di root project (butuh izin), output dipotong. background:true = tugas background (maks 60 menit), dicek user via /jobs; kamu hanya diberi id.', params: { command: 'string', timeout: 'number opsional detik, bawaan 60, maks 300', background: 'boolean opsional, true = jalankan sebagai tugas background' }, required: ['command'] },
  { name: 'git_status', description: 'git status --short di project', params: {}, required: [] },
  { name: 'git_diff', description: 'git diff di project', params: { staged: 'boolean opsional' }, required: [] },
  { name: 'list_skills', description: 'Daftar skill terpasang (nama/deskripsi/sumber).', params: {}, required: [] },
  { name: 'load_skill', description: 'Muat isi skill terpasang per nama lalu ikuti instruksinya; panggil SEBELUM bekerja bila tugas cocok. Tidak dimuat ulang per sesi kecuali force:true.', params: { name: 'string nama skill', force: 'boolean opsional, paksa muat ulang' }, required: ['name'] },
  { name: 'install_skill', description: 'Pasang skill dari folder/URL git persis dari user (izin; jangan mengarang sumber), lalu load_skill.', params: { source: 'string folder/URL git', skill: 'string opsional nama skill di repo multi-skill', force: 'boolean opsional timpa' }, required: ['source'] },
  { name: 'web_search', description: 'Cari internet (izin di ask/plan) untuk info terkini/dokumentasi/sumber. Kutip URL hasil; gagal = laporkan apa adanya.', params: { query: 'string kata kunci pencarian', count: 'number opsional, jumlah hasil (bawaan 8, maks 10)' }, required: ['query'] },
  { name: 'web_fetch', description: 'Ambil halaman http/https publik sebagai teks (izin di ask/plan; alamat privat ditolak). Kutip URL sumber.', params: { url: 'string URL http/https lengkap' }, required: ['url'] },
  { name: 'spawn_agent', description: 'Delegasikan tugas mandiri ke subagent konteks bersih; balik hanya laporan akhir. agent=nama .keya/agents/<nama>.md (kosong=umum read-only). Beberapa spawn_agent dalam SATU respons jalan PARALEL (swarm). Gate diwarisi; anak tidak bisa spawn lagi.', params: { agent: 'string opsional, nama agent', lane: 'string opsional, nama lane swarm', task: 'string tugas lengkap mandiri', model: 'string opsional, override model', isolation: 'string opsional, "worktree" = jalan di git worktree baru terpisah, tidak dihapus otomatis' }, required: ['task'] },
  { name: 'ask_user', description: 'Tanya user menu pilihan (radio/centang multi:true) HANYA untuk keputusan milik user. Satu pertanyaan, opsi konkret 2-8, "Lainnya…" bebas kecuali allow_other:false. Batal/tanpa terminal dicatat jujur.', params: { question: 'string pertanyaan singkat yang jelas', options: 'array 2-8 opsi: string, atau objek {label, description}', multi: 'boolean opsional, true = user boleh mencentang lebih dari satu', allow_other: 'boolean opsional, bawaan true = sediakan opsi Lainnya isi bebas' }, required: ['question', 'options'] },
].map(t => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(t.params).map(([k, v]) => [k, paramSchema(k, v)])),
      required: t.required,
    },
  },
}));

// Skema parameter per nama field: mayoritas string; angka/boolean/array
// dikenali dari namanya supaya definisi tool di atas tetap ringkas.
function paramSchema(k, description) {
  if (['timeout', 'offset', 'limit', 'count'].includes(k)) return { type: 'number', description };
  if (['staged', 'force', 'multi', 'allow_other', 'background'].includes(k)) return { type: 'boolean', description };
  if (k === 'edits') {
    return {
      type: 'array', description, minItems: 1, maxItems: 20,
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path'],
      },
    };
  }
  if (k === 'items') {
    return {
      type: 'array', description, maxItems: 50,
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          status: { type: 'string' },
        },
        required: ['text'],
      },
    };
  }
  if (k === 'options') {
    return {
      type: 'array', description, minItems: 2, maxItems: 8,
      items: {
        anyOf: [
          { type: 'string' },
          {
            type: 'object',
            properties: {
              label: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['label'],
          },
        ],
      },
    };
  }
  return { type: 'string', description };
}

// Tool web (v0.19.0): read-only terhadap project, tapi mengakses internet —
// gate izin khusus di agent.js: ask dan plan = prompt per panggilan
// (plan non-interaktif ditolak), yolo = langsung. Dimatikan total via
// config webSearch:false / KEYA_WEB_SEARCH=0 (tool hilang dari daftar
// yang dikirim ke model).
const WEB_TOOLS = new Set(['web_search', 'web_fetch']);
// Tool default aman subagent tanpa definisi/allowlist (v0.27.0): read-only
// terhadap project + web + tanya user. Tanpa write/edit/bash/install.
const DEFAULT_AGENT_TOOLS = ['read_file', 'list_dir', 'glob', 'grep_search', 'git_status', 'git_diff', 'list_skills', 'load_skill', 'web_search', 'web_fetch', 'ask_user'];
// opts.allowlist: hanya tool ini yang ditawarkan (allowlist definisi
// agent). opts.depth >= 1 (di dalam subagent): spawn_agent SELALU dicabut,
// termasuk bila allowlist menyebutnya — kedalaman maks 1.
function toolDefsFor(cfg, opts = {}) {
  // Selalu salinan (temuan 7): pemanggil menempel tool MCP ke hasil
  // ini tiap giliran — mengembalikan array global apa adanya membuat
  // TOOL_DEFS menumpuk duplikat MCP selamanya.
  let defs = TOOL_DEFS.slice();
  if (cfg && cfg.webSearch === false) defs = defs.filter(t => !WEB_TOOLS.has(t.function.name));
  if (Array.isArray(opts.allowlist)) {
    const allow = new Set(opts.allowlist);
    defs = defs.filter(t => allow.has(t.function.name));
  }
  if (opts.depth >= 1) defs = defs.filter(t => t.function.name !== 'spawn_agent');
  return defs;
}

// install_skill menulis ke ~/.keya/skills -> tunduk gate izin seperti tool
// tulis lain (ask = prompt, plan = ditolak, yolo = langsung).
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'bash', 'install_skill']);


// Jalankan proses anak satu grup + kumpulkan output. Berbasis spawn
// (bukan exec) karena exec mengabaikan detached dan opsi signal
// child_process baru ada di Node 14.17: Ctrl+C/timeout harus membunuh
// seluruh pohon proses juga di Node 13, bukan cuma shell-nya.
function spawnCollect(file, args, opts, signal) {
  return new Promise(resolve => {
    const maxBuffer = opts.maxBuffer || 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let killed = false;
    let spawnError = null;
    let settled = false;
    const child = spawn(file, args, {
      cwd: opts.cwd,
      // Env tersaring (temuan 29): rahasia proses keya tidak diteruskan.
      env: opts.env || childEnv(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // SIGTERM saja tidak cukup (temuan 11): proses yang mengabaikan
    // SIGTERM (trap '' TERM) dulu menggantung melewati timeout/Ctrl+C
    // sampai sleep-nya sendiri selesai. Eskalasi SIGKILL ke grup
    // proses sesudah grace (default 1,5 detik).
    let killTimer = null;
    const signalTree = (sig) => {
      try { process.kill(-child.pid, sig); }
      catch { try { child.kill(sig); } catch {} }
    };
    const killTree = () => {
      if (killed) return;
      killed = true;
      signalTree('SIGTERM');
      const grace = opts.killGraceMs != null ? opts.killGraceMs : 1500;
      killTimer = setTimeout(() => signalTree('SIGKILL'), Math.max(0, grace));
      if (killTimer.unref) killTimer.unref();
    };
    const onAbort = signal ? killTree : null;
    const timer = opts.timeout ? setTimeout(killTree, opts.timeout) : null;
    const finish = (code, sig) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      let err = spawnError;
      if (!err && (killed || sig || code !== 0)) {
        err = new Error(sig ? 'proses mati sinyal ' + sig : 'proses keluar kode ' + code);
        err.killed = killed || !!sig;
        err.code = code;
        err.signal = sig;
      }
      resolve({ err, stdout, stderr });
    };
    child.stdout.on('data', d => {
      if (typeof opts.onData === 'function') { try { opts.onData(String(d), 'stdout'); } catch {} }
      stdout += d;
      if (stdout.length > maxBuffer) { stdout = stdout.slice(0, maxBuffer); killTree(); }
    });
    child.stderr.on('data', d => {
      if (typeof opts.onData === 'function') { try { opts.onData(String(d), 'stderr'); } catch {} }
      stderr += d;
      if (stderr.length > maxBuffer) { stderr = stderr.slice(0, maxBuffer); killTree(); }
    });
    child.on('error', e => { spawnError = e; finish(null, null); });
    child.on('close', finish);
    if (signal) {
      if (signal.aborted) killTree();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
function formatChildResult(r) {
  let out = (r.stdout || '') + (r.stderr ? `\n[stderr]\n${r.stderr}` : '');
  if (r.err) out += `\n[exit] ${r.err.killed ? 'timeout/killed' : (r.err.code === null || r.err.code === undefined ? r.err.message : r.err.code)}`;
  return truncateMiddle(out.trim() || '(tidak ada output)');
}

// signal (AbortSignal, opsional): Ctrl+C membunuh grup proses anak — Ctrl+C user membunuh
// proses anak yang sedang jalan, bukan cuma membatalkan fetch (audit T2).
// Timeout maks 300 detik tetap berlaku.
function runBash(cwd, command, timeoutSec = 60, signal = null, onData = null) {
  const t = Number(timeoutSec);
  const timeout = (Number.isFinite(t) && t > 0 ? Math.min(t, 300) : 60) * 1000;
  return spawnCollect('/bin/sh', ['-c', command], { cwd, timeout, maxBuffer: 1024 * 1024, onData }, signal)
    .then(formatChildResult);
}

// git_status/git_diff adalah tool read-only TANPA gate izin, jadi config
// repo yang sedang dibuka (bisa repo asing hasil clone) tidak boleh
// sampai mengeksekusi perintah lewat git. Vektor eksekusi dari config
// repo berikut dimatikan lewat flag -c (prioritas tertinggi,
// mengalahkan .git/config + include-nya) dan flag diff:
//  - core.fsmonitor=     hook fsmonitor repo tidak dijalankan status
//  - core.hooksPath      hook repo tidak dicari
//  - diff.external= + --no-ext-diff   driver diff eksternal mati
//  - --no-textconv       driver textconv per-file (.gitattributes) mati;
//                        -c diff.*.textconv tidak bisa wildcard
//  - protocol.allow=never  tidak ada transport jaringan
//  - --no-pager + GIT_PAGER=cat       pager repo tidak dijalankan
// Config sistem/global user sendiri tetap dibaca (bukan config repo);
// GIT_CONFIG_NOSYSTEM sengaja tidak dipakai supaya pengaturan sah user
// (mis. safe.directory) tidak rusak. Variabel GIT_DIR dkk dari
// environment dibuang supaya repo yang dibaca selalu repo di cwd.
// GIT_OPTIONAL_LOCKS=0: status tidak menulis/menyegarkan index.
const GIT_SAFE_ARGS = [
  '--no-pager',
  '-c', 'core.fsmonitor=',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.pager=cat',
  '-c', 'diff.external=',
  '-c', 'protocol.allow=never',
];
// Env git aman yang sama untuk semua pemanggil git (tools/review/
// worktree): pager mati, prompt terminal mati, index tidak ditulis,
// variabel repo dari environment dibuang.
function gitSafeEnv() {
  const env = childEnv(process.env, { GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) {
    delete env[k];
  }
  return env;
}
function runGit(cwd, args, signal = null) {
  return spawnCollect('git', [...GIT_SAFE_ARGS, ...args],
    { cwd, timeout: 60000, maxBuffer: 1024 * 1024, env: gitSafeEnv() }, signal).then(formatChildResult);
}

// Diff git tanpa file rahasia (v0.48.0, audit tahap 1 temuan 1):
// git_diff//review dulu kategori izin null, jadi diff .env/kunci
// terkirim ke provider (review: provider kedua) tanpa prompt
// kategori rahasia, termasuk mode plan. Desain yang dipilih:
// eksklusi path rahasia dari diff + catatan jujur (bukan prompt) —
// konsisten dengan grep_search yang melewati file rahasia tanpa
// izin rahasia, dan aman di plan/non-interaktif. Isi rahasia tetap
// bisa dibaca eksplisit lewat read_file berizin kategori rahasia.
// Daftar file berubah diambil --name-status -z (rename/copy membawa
// path lama+baru: rename rahasia->nama netral ikut dikecualikan,
// isinya tidak bocor lewat nama baru). Tanpa file rahasia, diff
// polos seperti dulu. Dengan file rahasia, diff dibatasi pathspec
// literal file non-rahasia saja (chunk supaya argv tidak meledak).
function secretDiffNote(secretExcluded) {
  if (!secretExcluded || !secretExcluded.length) return null;
  const shown = secretExcluded.slice(0, 10).join(', ');
  const more = secretExcluded.length > 10 ? `, +${secretExcluded.length - 10} lagi` : '';
  return `[diff file rahasia dikecualikan: ${shown}${more} — isinya tidak dikirim ke provider; ` +
    'baca eksplisit lewat read_file dengan izin kategori rahasia bila memang perlu]';
}
function parseNameStatusZ(out) {
  const parts = String(out || '').split('\0');
  const entries = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    if (!status) continue;
    if (/^[RC]/.test(status)) {
      const from = parts[i++]; const to = parts[i++];
      if (to) entries.push({ status, paths: [from, to].filter(Boolean), path: to });
    } else {
      const filePath = parts[i++];
      if (filePath) entries.push({ status, paths: [filePath], path: filePath });
    }
  }
  return entries;
}
// opts: { staged, signal, maxBuffer, extraArgs (flag diff tambahan,
// mis. --stat dari measurement), paths (batasi ke path/folder ini) }
// Return { err, code, stdout, stderr, secretExcluded }.
async function gitDiffFiltered(cwd, opts = {}) {
  const maxBuffer = opts.maxBuffer || 1024 * 1024;
  const run = (args, runCwd) => spawnCollect('git', [...GIT_SAFE_ARGS, ...args],
    { cwd: runCwd || cwd, timeout: 60000, maxBuffer, env: gitSafeEnv() }, opts.signal || null);
  const base = ['diff', ...(opts.staged ? ['--cached'] : []),
    '--no-color', '--no-ext-diff', '--no-textconv'];
  const extra = Array.isArray(opts.extraArgs) ? opts.extraArgs : [];
  // Path --name-status relatif root repo; jalankan dari root supaya
  // pathspec + klasifikasi rahasia benar walau cwd subfolder.
  const top = await run(['rev-parse', '--show-toplevel']);
  const root = !top.err && top.stdout.trim() ? top.stdout.trim() : null;
  if (!root) {
    // Bukan repo git / git tidak ada: perilaku lama (error jujur).
    const r = await run([...base, ...extra]);
    return { ...r, code: r.err ? (typeof r.err.code === 'number' ? r.err.code : 1) : 0, secretExcluded: [] };
  }
  const nameStatus = await run([...base, '--name-status', '-z'], root);
  if (nameStatus.err && !nameStatus.stdout) {
    return { ...nameStatus, code: typeof nameStatus.err.code === 'number' ? nameStatus.err.code : 1, secretExcluded: [] };
  }
  const wanted = Array.isArray(opts.paths) && opts.paths.length
    ? opts.paths.map(x => String(x).replace(/\/+$/, '')) : null;
  const inWanted = (filePath) => !wanted ||
    wanted.some(w => filePath === w || filePath.startsWith(w + '/'));
  const secretExcluded = [];
  const include = [];
  for (const entry of parseNameStatusZ(nameStatus.stdout)) {
    if (!entry.paths.some(inWanted)) continue;
    if (entry.paths.some(p => isSecretPath(p, root))) {
      for (const p of entry.paths) if (isSecretPath(p, root)) secretExcluded.push(p);
    } else include.push(entry.path);
  }
  const uniqSecret = [...new Set(secretExcluded)];
  if (!uniqSecret.length && !wanted) {
    const r = await run([...base, ...extra], root);
    return { ...r, code: r.err ? (typeof r.err.code === 'number' ? r.err.code : 1) : 0, secretExcluded: [] };
  }
  if (!include.length) {
    return { err: null, code: 0, stdout: '', stderr: '', secretExcluded: uniqSecret };
  }
  let stdout = ''; let stderr = ''; let err = null;
  for (let i = 0; i < include.length; i += 200) {
    const chunk = include.slice(i, i + 200).map(p => ':(literal)' + p);
    const r = await run([...base, ...extra, '--', ...chunk], root);
    stdout += r.stdout || '';
    if (r.stderr) stderr += r.stderr;
    if (r.err && !err) err = r.err;
    if (stdout.length > maxBuffer) { stdout = stdout.slice(0, maxBuffer); break; }
  }
  return { err, code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr, secretExcluded: uniqSecret };
}

// Validasi argumen wajib per tool SEBELUM eksekusi (audit R1): argumen hasil
// parse yang parsial (mis. write_file tanpa content) dulu diam-diam jadi
// file kosong + "OK". Sekarang error jelas ke model.
function needStr(name, args, field, { allowEmpty = false } = {}) {
  const v = args ? args[field] : undefined;
  if (typeof v !== 'string' || (!allowEmpty && v === '')) {
    throw new Error(`argumen tidak valid untuk ${name}: "${field}" wajib string${allowEmpty ? '' : ' tidak kosong'} (diterima: ${v === undefined ? 'undefined' : typeof v}) — tool tidak dijalankan`);
  }
  return v;
}

// Tolak pola regex yang berisiko backtracking katastrofik (audit S2,
// diperkuat temuan 36): satu baris 2000 char saja cukup membekukan
// proses >20 detik untuk pola seperti .*.*.*x atau (a|aa)+$ — batas
// waktu antar-file tidak bisa menginterupsi satu regex yang macet,
// jadi pola berbahaya ditolak di depan dengan alasan jujur:
//  - kuantifier bersarang: (a+)+, (.*)*, ([a-z]+)*
//  - grup dikuantifier dengan alternatif tumpang-tindih/kosong:
//    (a|aa)+, (a|a)*, (ab|a)+  ((halo|dunia)+ tetap sah)
//  - dua+ wildcard tak terbatas: .*.* , .+.+, [\s\S]*[\s\S]*
//  - backreference \\1 (memaksa backtracking), kuantifier raksasa
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;
function assertSafeRegex(pattern) {
  if (pattern.length > 200) throw new Error(`pattern grep terlalu panjang (${pattern.length} char, maks 200)`);
  const reject = (why) => {
    throw new Error(`pola regex ditolak: ${why} berisiko backtracking katastrofik yang membekukan proses — sederhanakan polanya`);
  };
  if (NESTED_QUANTIFIER.test(pattern)) reject('kuantifier bersarang (mis. (a+)+)');
  if (/(^|[^\\])\\[1-9]/.test(pattern)) reject('backreference (\\1)');
  // Wildcard tak terbatas di luar character class / escape.
  let wildcards = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '[') {
      if (pattern.startsWith('[\\s\\S]', i) && (pattern[i + 6] === '*' || pattern[i + 6] === '+')) wildcards++;
      while (i < pattern.length && pattern[i] !== ']') i++;
      continue;
    }
    if (ch === '.' && (pattern[i + 1] === '*' || pattern[i + 1] === '+')) wildcards++;
  }
  if (wildcards >= 2) reject('dua wildcard tak terbatas (mis. .*.*)');
  // Kuantifier raksasa {1001,} / {0,10001}.
  const bigQ = pattern.match(/\{(\d+)(?:,(\d*))?\}/g) || [];
  for (const q of bigQ) {
    const m = q.match(/\{(\d+)(?:,(\d*))?\}/);
    if (Number(m[1]) > 1000 || (m[2] && Number(m[2]) > 10000)) reject(`kuantifier raksasa ${q}`);
  }
  // Grup dikuantifier dengan alternatif tumpang-tindih.
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '\\') { i++; continue; }
    if (pattern[i] !== '(') continue;
    let depth = 1, j = i + 1, inClass = false;
    for (; j < pattern.length && depth > 0; j++) {
      const c = pattern[j];
      if (c === '\\') { j++; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (!inClass && c === '(') depth++;
      else if (!inClass && c === ')') depth--;
    }
    if (depth !== 0) break;
    const after = pattern[j] || '';
    if (after !== '+' && after !== '*' && after !== '{') continue;
    let inner = pattern.slice(i + 1, j - 1);
    if (inner.startsWith('?:') || inner.startsWith('?=') || inner.startsWith('?!')) inner = inner.slice(2);
    // Pisah alternatif tingkat atas.
    const alts = [];
    let cur = '', d2 = 0, cls = false;
    for (let k = 0; k < inner.length; k++) {
      const c = inner[k];
      if (c === '\\') { cur += c + (inner[k + 1] || ''); k++; continue; }
      if (c === '[') cls = true;
      else if (c === ']') cls = false;
      else if (!cls && c === '(') d2++;
      else if (!cls && c === ')') d2--;
      if (c === '|' && d2 === 0 && !cls) { alts.push(cur); cur = ''; }
      else cur += c;
    }
    alts.push(cur);
    if (alts.length < 2) continue;
    const sig = (alt) => {
      if (!alt) return '';
      if (alt[0] === '\\') return alt.slice(0, 2);
      if (alt[0] === '[' || alt[0] === '.') return alt[0];
      if (alt[0] === '(') return '(';
      return alt[0];
    };
    const seen = new Set();
    for (const alt of alts) {
      const sg = sig(alt);
      if (!sg || sg === '.' || sg === '[' || sg === '(' || sg === '\\w' || sg === '\\s' || sg === '\\d' && seen.has('\\w')) {
        reject('grup dikuantifier dengan alternatif tumpang-tindih (mis. (a|aa)+)');
      }
      if (seen.has(sg)) reject('grup dikuantifier dengan alternatif tumpang-tindih (mis. (a|aa)+)');
      // Alternatif yang merupakan awalan alternatif lain juga tumpang.
      for (const prev of alts) {
        if (prev !== alt && prev && alt.startsWith(prev)) {
          reject('grup dikuantifier dengan alternatif tumpang-tindih (mis. (a|aa)+)');
        }
      }
      seen.add(sg);
    }
  }
}

// Baca baris [start..end] (1-based inklusif) dari file besar TANPA memuat
// seluruh file: stream per chunk, berhenti begitu baris ke-end terkumpul.
// Hanya baris dalam rentang yang disimpan (offset besar tidak menumpuk
// memori). Satu baris > 8 MB -> error.
function readLinesRange(fdOrAbs, start, end) {
  return new Promise((resolve, reject) => {
    const picked = [];
    let buf = '';
    let lineno = 0;
    let settled = false;
    // fd yang sudah tervalidasi (temuan 55) dibaca apa adanya; path lama
    // tetap diterima untuk pemanggil/test lama.
    const rs = typeof fdOrAbs === 'number'
      ? fs.createReadStream(null, { fd: fdOrAbs, autoClose: false, encoding: 'utf8', highWaterMark: 64 * 1024 })
      : fs.createReadStream(fdOrAbs, { encoding: 'utf8', highWaterMark: 64 * 1024 });
    const finish = () => { if (settled) return; settled = true; try { rs.destroy(); } catch {} resolve(picked); };
    const fail = (e) => { if (settled) return; settled = true; try { rs.destroy(); } catch {} reject(e); };
    rs.on('data', chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        lineno++;
        if (lineno >= start) picked.push(line);
        if (lineno >= end) { finish(); return; }
      }
      if (buf.length > 8 * 1024 * 1024) fail(new Error(`satu baris file melebihi ${copy.fmtMB(8)} — tidak bisa dibaca per rentang`));
    });
    rs.on('end', () => {
      if (buf.length > 0 || lineno === 0) { lineno++; if (lineno >= start && lineno <= end) picked.push(buf); }
      finish();
    });
    rs.on('error', fail);
  });
}

const READ_FULL_MAX = 10 * 1024 * 1024; // baca penuh read_file maks 10 MB
const READ_DEFAULT_LINES = 500;          // default baris per panggilan read_file (v0.15.0)
const GREP_FILE_MAX = 5 * 1024 * 1024;  // grep melewati file > 5 MB
// Cache isi file grep (temuan 40): grep berulang dulu membuka +
// membaca ulang semua file (openGuarded+realpath per file). Isi
// file <=1 MB di-cache tervalidasi stat (mtime+ctime+size+ino dari
// lstat; symlink tidak pernah dari cache) — isi berubah = stat
// berubah = baca ulang, hasil identik. Total cache dibatasi
// 32 juta karakter; melewati batas = cache dibersihkan.
const GREP_CACHE_FILE_MAX = 1024 * 1024;
const GREP_CACHE_TOTAL_MAX = 32 * 1024 * 1024;
const grepContentCache = new Map(); // abs -> { key, text }
let grepCacheChars = 0;
function clearGrepCache() { grepContentCache.clear(); grepCacheChars = 0; }
const GREP_LINE_MAX = 2000;              // baris diuji grep dipotong 2000 char
const GREP_TIME_MAX = 10000;             // batas waktu total grep (ms)

// Badan read_file atas fd yang sudah dibuka+divalidasi (temuan 55).
async function readFileOpened(opened, args, ctx) {
  const start = Math.max(1, Math.floor(Number(args.offset) || 1));
  const explicitLimit = args.limit ? Math.max(1, Math.floor(Number(args.limit))) : null;
  // v0.15.0 hemat tokens: default 500 baris per panggilan (dulu tanpa
  // limit = seluruh file terpotong 8 KB, model jadi membaca sepotong-
  // sepotong berkali-kali). Header hasil menyebut rentang + total +
  // offset lanjutan supaya model tidak menebak.
  const limit = explicitLimit || READ_DEFAULT_LINES;
  const abs = opened.abs;
  const st = opened.stat;
  const size = st.size;
  // Deteksi baca ulang rentang yang sama persis dalam satu sesi
  // (ctx.readCache dibagi antar giliran oleh REPL): isi TIDAK diulang
  // (hemat tokens), kecuali force:true atau file berubah (mtime/size).
  const cache = ctx.readCache instanceof Map ? ctx.readCache : null;
  const cacheKey = `${abs}|${start}|${limit}`;
  if (cache && !args.force) {
    const hit = cache.get(cacheKey);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === size) {
      return `[sudah dibaca di langkah sebelumnya: ${args.path} baris ${start}–${start + limit - 1} (rentang sama, file tidak berubah) — isi tidak diulang untuk hemat tokens. Pakai offset/limit lain, atau force:true bila memang butuh isi lagi.]`;
    }
  }
  const remember = () => { if (cache) cache.set(cacheKey, { mtimeMs: st.mtimeMs, size }); };
  // File besar tidak pernah dimuat utuh ke memori (audit S3): tanpa
  // limit eksplisit kecil -> tolak; dengan limit <= 1000 baris -> baca
  // rentang via stream dan berhenti awal.
  if (size > READ_FULL_MAX) {
    if (!explicitLimit || explicitLimit > 1000) {
      throw new Error(`file terlalu besar (${copy.fmtBytes(size)}, maks baca penuh ${copy.fmtMB(10)}) — pakai offset/limit (maks ${copy.fmtInt(1000)} baris) untuk membaca sebagian`);
    }
    const picked = await readLinesRange(opened.fd, start, start + limit - 1);
    remember();
    const last = start + picked.length - 1;
    const head = picked.length
      ? `[read_file: ${args.path} baris ${start}–${last} (file besar, total baris tidak dihitung)${picked.length === limit ? ` — lanjutkan offset=${last + 1}` : ' — akhir file'}]`
      : `[read_file: ${args.path} offset ${start} di luar isi file]`;
    return truncateMiddle([head, ...picked.map((l, i) => `${start + i}\t${l}`)].join('\n'), { maxLines: 600, maxChars: 24576 });
  }
  // Newline di akhir = terminator baris terakhir, bukan baris kosong
  // ekstra ('' = 0 baris) — sama seperti splitLines renderer dan jalur
  // file besar; dulu total selalu +1 dan baris hantu tampil kosong.
  const rawText = fs.readFileSync(opened.fd, 'utf8');
  const lines = rawText === '' ? [] : rawText.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const total = lines.length;
  const slice = lines.slice(start - 1, start - 1 + limit);
  remember();
  const last = start + slice.length - 1;
  const head = slice.length
    ? `[read_file: ${args.path} baris ${start}–${last} dari total ${total}${last < total ? ` — lanjutkan offset=${last + 1}` : ' — akhir file'}]`
    : `[read_file: ${args.path} offset ${start} di luar isi file (total ${total} baris)]`;
  return truncateMiddle([head, ...slice.map((l, i) => `${start + i}\t${l}`)].join('\n'), { maxLines: 600, maxChars: 24576 });
}

// Diagnostik sesudah edit (v0.32.1): cek sintaks file JS/JSON yang baru
// diubah, ringkas satu baris di hasil tool — model langsung tahu editnya
// merusak sintaks tanpa menunggu bash/test. JS dicek compile-saja
// (vm.Script, tidak dijalankan); modul ESM (import/export tingkat atas)
// tidak bisa dinilai Script — dilaporkan dilewati, bukan alarm palsu.
// JSON di-parse. File lain / terlalu besar: tanpa catatan.
const vm = require('vm');
function diagnoseContent(p, content) {
  const ext = path.extname(String(p || '')).toLowerCase();
  const text = String(content == null ? '' : content);
  if (text.length > 2 * 1024 * 1024) return null;
  if (ext === '.json') {
    try { JSON.parse(text); return `[diagnostik: ${p} JSON valid]`; }
    catch (e) { return `[diagnostik: ${p} JSON TIDAK valid — ${copy.humanError(e)}]`; }
  }
  if (['.js', '.cjs', '.mjs'].includes(ext)) {
    try { new vm.Script(text, { filename: String(p) }); return `[diagnostik: ${p} sintaks JS OK]`; }
    catch (e) {
      if (/^\s*(import|export)\s/m.test(text)) {
        return `[diagnostik: ${p} modul ESM — cek sintaks dilewati, verifikasi dengan test/node --check]`;
      }
      const first = String(e.message || e).split('\n').filter(Boolean).slice(0, 2).join(' ');
      return `[diagnostik: ${p} sintaks JS RUSAK — ${first.slice(0, 200)}]`;
    }
  }
  return null;
}
function withDiagnostik(p, content, result) {
  const d = diagnoseContent(p, content);
  return d ? result + '\n' + d : result;
}

// Daftar tugas (tool todo): normalisasi + format di lib/todo.js
// (v0.34.0 persisten per project di ~/.keya/todos). State sesi di
// ctx.todosState; persist() menulis atomik ke disk bila sesi utama
// memasangnya (subagent tanpa persist = daftar sesaat, tidak
// menimpa daftar utama).

// Rencana multi_edit: validasi SEMUA edit terhadap isi yang akan
// dihasilkan (edit berurutan ke file sama menumpuk di salinan rencana)
// sebelum satu byte pun ditulis. Return [{path, oldContent, newContent}]
// per file unik; melempar error berisi edit mana yang gagal.
function planMultiEdit(cwd, edits, ctx) {
  if (!Array.isArray(edits) || !edits.length) throw new Error('argumen multi_edit: "edits" harus array 1-20 edit');
  if (edits.length > 20) throw new Error(`argumen multi_edit: maks 20 edit (diterima ${edits.length})`);
  const byPath = new Map();
  edits.forEach((e, i) => {
    const tag = `edits[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.path !== 'string' || !e.path) {
      throw new Error(`argumen multi_edit: ${tag} harus objek {path, old_string, new_string} atau {path, content}`);
    }
    guardPath(cwd, e.path);
    if (isSecretPath(e.path, cwd) && !((ctx && ctx.allowSecretPaths) || []).includes(e.path)) {
      throw new Error(`Ditolak: ${e.path} adalah file rahasia — mengubahnya butuh izin kategori rahasia.`);
    }
    let entry = byPath.get(e.path);
    if (!entry) {
      let oldContent = null;
      try { oldContent = readGuardedFile(cwd, e.path, 'utf8'); }
      catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
      entry = { path: e.path, oldContent, newContent: oldContent };
      byPath.set(e.path, entry);
    }
    if (typeof e.content === 'string') {
      entry.newContent = e.content;
    } else if (typeof e.old_string === 'string' && typeof e.new_string === 'string') {
      if (entry.newContent == null) throw new Error(`multi_edit ${tag}: ${e.path} belum ada — pakai content untuk file baru`);
      const count = entry.newContent.split(e.old_string).length - 1;
      if (count === 0) throw new Error(`multi_edit ${tag}: old_string tidak ditemukan di ${e.path}`);
      if (count > 1) throw new Error(`multi_edit ${tag}: old_string muncul ${count}x di ${e.path}, harus unik`);
      entry.newContent = replaceLiteral(entry.newContent, e.old_string, e.new_string);
    } else {
      throw new Error(`argumen multi_edit: ${tag} butuh content, atau old_string+new_string`);
    }
  });
  return [...byPath.values()];
}

async function execTool(name, args, ctx) {
  const cwd = ctx.cwd;
  // Argumen non-objek (null/angka/string/array dari model, temuan 9)
  // = error tool yang bisa dipulihkan model, bukan crash giliran.
  if (args === undefined) args = {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`argumen tool ${name} harus objek JSON (diterima: ${args === null ? 'null' : Array.isArray(args) ? 'array' : typeof args}) — tool tidak dijalankan. Kirim ulang argumen sebagai objek.`);
  }
  switch (name) {
    case 'read_file': {
      needStr(name, args, 'path');
      guardPath(cwd, args.path); // symlink keluar project: error guard duluan
      // Temuan 56: file rahasia hanya bila gate kategori rahasia sudah
      // mengizinkan panggilan ini (ctx.allowSecretPaths dari agent.js).
      if (isSecretPath(args.path, cwd) && !(ctx.allowSecretPaths || []).includes(args.path)) {
        throw new Error(`Ditolak: ${args.path} adalah file rahasia — membaca isinya (yang akan dikirim ke provider) butuh izin kategori rahasia.`);
      }
      const opened = openGuarded(cwd, args.path, 'r');
      try { return await readFileOpened(opened, args, ctx); }
      finally { try { fs.closeSync(opened.fd); } catch {} }
    }
    case 'write_file': {
      needStr(name, args, 'path');
      guardPath(cwd, args.path);
      needStr(name, args, 'content', { allowEmpty: true }); // content WAJIB string; '' sah, undefined tidak
      // Menulis file rahasia (termasuk lewat symlink nama netral) butuh
      // izin kategori rahasia yang sama seperti membacanya (v0.30.1).
      if (isSecretPath(args.path, cwd) && !(ctx.allowSecretPaths || []).includes(args.path)) {
        throw new Error(`Ditolak: ${args.path} adalah file rahasia — menulisnya butuh izin kategori rahasia.`);
      }
      writeGuardedFile(cwd, args.path, args.content);
      return withDiagnostik(args.path, args.content,
        `OK: ${args.path} ditulis (${copy.fmtInt(args.content.length)} karakter)`);
    }
    case 'edit_file': {
      needStr(name, args, 'path');
      guardPath(cwd, args.path);
      if (isSecretPath(args.path, cwd) && !(ctx.allowSecretPaths || []).includes(args.path)) {
        throw new Error(`Ditolak: ${args.path} adalah file rahasia — mengeditnya butuh izin kategori rahasia.`);
      }
      needStr(name, args, 'old_string');
      needStr(name, args, 'new_string', { allowEmpty: true });
      const src = readGuardedFile(cwd, args.path, 'utf8');
      const count = src.split(args.old_string).length - 1;
      if (count === 0) throw new Error('old_string tidak ditemukan');
      if (count > 1) throw new Error(`old_string muncul ${count}x, harus unik`);
      const edited = replaceLiteral(src, args.old_string, args.new_string); // literal, pola $ aman (K1)
      writeGuardedFile(cwd, args.path, edited);
      return withDiagnostik(args.path, edited, `OK: ${args.path} diedit`);
    }
    case 'multi_edit': {
      // Atomik: rencana divalidasi utuh dulu; tulis berurutan, gagal di
      // tengah = file yang sudah tertulis dikembalikan ke isi lama
      // (file baru dihapus) sebisa mungkin, lalu error jujur.
      const plan = planMultiEdit(cwd, args.edits, ctx);
      const written = [];
      try {
        for (const entry of plan) {
          writeGuardedFile(cwd, entry.path, entry.newContent);
          written.push(entry);
        }
      } catch (e) {
        const rollbackNotes = [];
        for (const entry of written.reverse()) {
          try {
            if (entry.oldContent == null) fs.unlinkSync(guardPath(cwd, entry.path));
            else writeGuardedFile(cwd, entry.path, entry.oldContent);
          } catch (re) { rollbackNotes.push(`${entry.path} gagal dikembalikan (${re.message})`); }
        }
        throw new Error(`multi_edit gagal di tengah jalan (${e.message}) — ${written.length} file dikembalikan ke isi semula` +
          (rollbackNotes.length ? `; PERINGATAN: ${rollbackNotes.join('; ')}` : '') + '. Tidak ada edit yang dipertahankan.');
      }
      const lines = [`OK: multi_edit ${plan.length} file diubah atomik: ${plan.map(e => e.path).join(', ')}`];
      for (const entry of plan) {
        const d = diagnoseContent(entry.path, entry.newContent);
        if (d) lines.push(d);
      }
      return lines.join('\n');
    }
    case 'todo': {
      const todos = normalizeTodos(args.items);
      if (ctx && ctx.todosState && typeof ctx.todosState.persist === 'function') {
        // Persisten antar sesi (v0.34.0). Gagal tulis = error jujur
        // ke model, bukan diam-diam hanya di memori.
        const saved = ctx.todosState.persist(todos);
        // Sesi baru belum membuka /todo: hasil tool hanya daftar
        // sesi ini, sisa lama di disk tidak ikut tampil ke model.
        const shown = ctx.todosState.revealed ? saved : todos;
        return formatTodos(shown) + '\n[tersimpan persisten untuk project ini — /todo]';
      }
      if (ctx && ctx.todosState) ctx.todosState.items = todos;
      else if (ctx) ctx.todos = todos;
      return formatTodos(todos);
    }
    case 'list_dir': {
      if (args.path !== undefined && typeof args.path !== 'string') throw new Error('argumen tidak valid untuk list_dir: "path" harus string');
      return readdirGuarded(cwd, args.path || '.')
        .map(e => (e.isDirectory() ? e.name + '/' : e.name)).sort().join('\n') || '(kosong)';
    }
    case 'glob': {
      needStr(name, args, 'pattern');
      // Satu semantik glob (lib/glob.js, sama dengan rules): pola
      // tanpa / cocok basename di kedalaman mana pun, * satu segmen,
      // ** lintas folder. .gitignore dasar dihormati.
      const re = globToRegExp(args.pattern);
      const { files, truncated } = await walkAsync(cwd, cwd);
      const hits = files.map(f => path.relative(cwd, f).split(path.sep).join('/'))
        .filter(f => re.test(f));
      const notes = [];
      if (hits.length > 200) notes.push(`[dipotong: ${hits.length} file cocok, ditampilkan 200 pertama]`);
      if (truncated) notes.push(`[walk terpotong: batas ${WALK_MAX_FILES} file / ${WALK_MAX_ENTRIES} entri / kedalaman ${WALK_MAX_DEPTH} — hasil mungkin tidak lengkap]`);
      return truncate((hits.slice(0, 200).join('\n') || '(tidak ada yang cocok)') +
        (notes.length ? '\n' + notes.join('\n') : ''));
    }
    case 'grep_search': {
      needStr(name, args, 'pattern');
      assertSafeRegex(args.pattern); // S2: panjang + kuantifier bersarang
      let re;
      try { re = new RegExp(args.pattern); } catch (e) { throw new Error(copy.humanError(e)); }
      const base = args.path ? guardPath(cwd, args.path) : cwd;
      // Temuan 56: grep ke file rahasia eksplisit butuh izin rahasia;
      // grep umum melewati file rahasia (dicatat, tidak dibaca).
      const secretAllowed = (ctx.allowSecretPaths || []).includes(args.path);
      if (args.path && isSecretPath(args.path, cwd) && !secretAllowed) {
        throw new Error(`Ditolak: ${args.path} adalah file rahasia — grep isinya butuh izin kategori rahasia.`);
      }
      const hits = [];
      const notes = [];
      let skippedBig = 0;
      let skippedSecret = 0;
      const t0 = Date.now();
      // path boleh file tunggal (termasuk file rahasia yang sudah
      // diizinkan) atau folder.
      let grepFiles;
      let grepFromWalk = false;
      let walkTruncated = false;
      // Prefilter regex atas teks utuh (temuan 40): pola yang tidak
      // cocok di mana pun tidak perlu split+uji per baris. Flag m
      // membuat ^/$ berarti awal/akhir baris seperti uji per baris;
      // cocok-semu (mis. pola mengandung \n) hanya berarti lanjut
      // ke uji per baris yang menentukan hasil akhir.
      let reAny = null;
      try { reAny = new RegExp(args.pattern, 'm'); } catch { reAny = null; }
      const doWalk = async () => {
        const r = await walkAsync(base, cwd, { explicitBase: !!args.path });
        walkTruncated = r.truncated;
        return r.files;
      };
      try {
        const probe = openGuarded(cwd, args.path || '.', 'r');
        const isFile = probe.stat.isFile();
        try { fs.closeSync(probe.fd); } catch {}
        grepFiles = isFile ? [base] : await doWalk();
        grepFromWalk = !isFile;
      } catch { grepFiles = await doWalk(); grepFromWalk = true; }
      let fileIdx = 0;
      for (const f of grepFiles) {
        // Yield berkala: spinner/UI tetap hidup selama grep besar.
        if (++fileIdx % 20 === 0) await new Promise(r => setImmediate(r));
        // Cek waktu berkala antar-file: total grep dibatasi GREP_TIME_MAX.
        if (Date.now() - t0 > GREP_TIME_MAX) { notes.push(`[dihentikan: batas waktu grep ${GREP_TIME_MAX / 1000} detik tercapai]`); break; }
        const relF = path.relative(cwd, f);
        let txt = null;
        // Jalur cache hanya untuk file hasil walk yang BUKAN symlink
        // saat ini (lstat): klasifikasi rahasia cukup dari nama,
        // isi dari cache tervalidasi stat. Symlink/file tunggal
        // eksplisit tetap jalur lama openGuarded+isSecretPath penuh.
        let lst = null;
        if (grepFromWalk) { try { lst = fs.lstatSync(f); } catch { continue; } }
        if (lst && lst.isFile() && !lst.isSymbolicLink()) {
          if (isSecretName(relF) && !secretAllowed) { skippedSecret++; continue; }
          if (lst.size > GREP_FILE_MAX) { skippedBig++; continue; }
          const key = `${lst.mtimeMs}|${lst.ctimeMs}|${lst.size}|${lst.ino}`;
          const hit = grepContentCache.get(f);
          if (hit && hit.key === key) txt = hit.text;
          else {
            let opened;
            try { opened = openGuarded(cwd, relF, 'r'); } catch { continue; }
            try { txt = fs.readFileSync(opened.fd, 'utf8'); }
            catch { continue; }
            finally { try { fs.closeSync(opened.fd); } catch {} }
            if (lst.size <= GREP_CACHE_FILE_MAX) {
              if (grepCacheChars + txt.length > GREP_CACHE_TOTAL_MAX) clearGrepCache();
              const prev = grepContentCache.get(f);
              if (prev) grepCacheChars -= prev.text.length;
              grepContentCache.set(f, { key, text: txt });
              grepCacheChars += txt.length;
            }
          }
        } else {
          if (isSecretPath(relF, cwd) && !secretAllowed) { skippedSecret++; continue; }
          let opened;
          try { opened = openGuarded(cwd, relF, 'r'); } catch { continue; }
          try {
            if (opened.stat.size > GREP_FILE_MAX) { skippedBig++; continue; } // S3: jangan muat file raksasa
            txt = fs.readFileSync(opened.fd, 'utf8');
          } catch { continue; }
          finally { try { fs.closeSync(opened.fd); } catch {} }
        }
        if (txt.includes('\0')) continue;
        if (reAny && !reAny.test(txt)) continue;
        const lines = txt.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (i % 512 === 511 && Date.now() - t0 > GREP_TIME_MAX) {
            notes.push(`[dihentikan: batas waktu grep ${GREP_TIME_MAX / 1000} detik tercapai]`);
            break;
          }
          const line = lines[i];
          // Baris raksasa tidak diuji utuh (potong GREP_LINE_MAX) — membatasi
          // biaya regex per baris.
          const probe = line.length > GREP_LINE_MAX ? line.slice(0, GREP_LINE_MAX) : line;
          if (re.test(probe)) {
            if (hits.length < 200) hits.push(`${path.relative(cwd, f)}:${i + 1}: ${line.trim().slice(0, 200)}`);
            else if (!notes.some(x => x.startsWith('[dipotong'))) {
              notes.push('[dipotong: lebih dari 200 hasil cocok, ditampilkan 200 pertama]');
            }
          }
        }
        if (hits.length >= 200 && notes.some(x => x.startsWith('[dipotong'))) break;
      }
      if (walkTruncated) notes.push(`[walk terpotong: batas ${WALK_MAX_FILES} file / ${WALK_MAX_ENTRIES} entri / kedalaman ${WALK_MAX_DEPTH} — hasil mungkin tidak lengkap]`);
      if (skippedBig) notes.push(`[${skippedBig} file >5,0 MB dilewati]`);
      if (skippedSecret) notes.push(`[${skippedSecret} file rahasia dilewati — grep tidak membaca .env/kunci tanpa izin kategori rahasia]`);
      return truncateMiddle((hits.join('\n') || '(tidak ditemukan)') + (notes.length ? '\n' + notes.join('\n') : ''));
    }
    case 'bash': {
      needStr(name, args, 'command');
      // Tugas background (v0.25.0): jalan di belakang, sesi tetap bebas.
      if (args.background) {
        if (!ctx.jobs) throw new Error('tugas background tidak tersedia di mode ini');
        const job = ctx.jobs.start(args.command, cwd, { timeoutSec: args.timeout });
        const { fmtJobLimit } = require('./jobs');
        return `Tugas background #${job.id} dimulai (batas waktu ${fmtJobLimit(job.timeoutMs)}): ${args.command}\nUser bisa memantau dengan /jobs dan /jobs ${job.id}, menghentikan dengan /jobs stop ${job.id}.`;
      }
      return runBash(cwd, args.command, args.timeout || 60, ctx.signal || null, typeof ctx.onBashOutput === 'function' ? ctx.onBashOutput : null);
    }
    case 'git_status': return runGit(cwd, ['status', '--short', '--branch'], ctx.signal || null);
    case 'git_diff': {
      const r = await gitDiffFiltered(cwd, { staged: !!args.staged, signal: ctx.signal || null });
      const note = secretDiffNote(r.secretExcluded);
      const body = (r.stdout || '').trim() || r.err ? formatChildResult(r) : '';
      return [body === '(tidak ada output)' ? '' : body, note].filter(Boolean).join('\n') || '(tidak ada output)';
    }
    case 'list_skills': {
      const result = typeof ctx.getSkills === 'function' ? ctx.getSkills() : (ctx.skills || skillsLib.discoverSkills({ cwd, globalDir: ctx.globalSkillsDir }));
      return skillsLib.formatSkillList(result);
    }
    case 'load_skill': {
      needStr(name, args, 'name');
      const result = typeof ctx.getSkills === 'function' ? ctx.getSkills() : (ctx.skills || skillsLib.discoverSkills({ cwd, globalDir: ctx.globalSkillsDir }));
      const skill = skillsLib.findSkill(result, args.name);
      if (!skill) {
        const names = result.skills.map(s => s.name);
        const saran = skillsLib.suggestSkills(result, args.name);
        throw new Error(`skill "${args.name}" tidak ditemukan.${saran.length ? ' Mungkin maksudmu: ' + saran.join(', ') + '.' : ''} Skill yang tersedia: ${names.length ? names.join(', ') : '(belum ada — pasang dengan install_skill atau keya skill add)'}`);
      }
      // Cache sesi seperti read_file: muat ulang skill yang sama tidak
      // mengulang isi (hemat token), kecuali force / file berubah.
      const cache = ctx.skillCache instanceof Map ? ctx.skillCache : null;
      // Hash divalidasi ulang di loadSkillBody SEBELUM catatan cache:
      // isi berubah sesudah discovery (mtime/size sama sekalipun) tidak
      // boleh diam-diam dianggap skill yang sama (rendah-keamanan).
      const { body, mtimeMs, size } = skillsLib.loadSkillBody(skill);
      if (cache && !args.force) {
        const hit = cache.get(skill.name);
        if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
          return `[skill "${skill.name}" sudah dimuat di sesi ini — isi tidak diulang untuk hemat tokens. Ikuti instruksi yang sudah dimuat sebelumnya, atau force:true bila memang butuh isi lagi.]`;
        }
      }
      if (cache) cache.set(skill.name, { mtimeMs, size });
      return `[skill: ${skill.name} (${skill.source})${skill.description ? ' — ' + skill.description : ''}]\n${body}`;
    }
    case 'install_skill': {
      needStr(name, args, 'source');
      if (args.skill !== undefined && typeof args.skill !== 'string') throw new Error('argumen tidak valid untuk install_skill: "skill" harus string');
      const installed = await skillsLib.installSkill(args.source, {
        cwd,
        globalDir: ctx.globalSkillsDir || skillsLib.globalSkillsDir(),
        force: !!args.force,
        pickName: args.skill || null,
      });
      // Indeks sesi diperbarui: skill baru langsung bisa di-load_skill
      // pada giliran ini/berikutnya tanpa restart.
      if (typeof ctx.refreshSkills === 'function') ctx.refreshSkills();
      if (typeof ctx.onSkillsChanged === 'function') { try { ctx.onSkillsChanged(installed); } catch {} }
      return `OK: skill "${installed.name}" terpasang di ${installed.dest}${installed.description ? ' — ' + installed.description : ''}. Skill ini sekarang tersedia: panggil load_skill dengan nama "${installed.name}" untuk memuat dan memakainya.`;
    }
    case 'web_search': {
      needStr(name, args, 'query');
      if (args.count !== undefined && typeof args.count !== 'number') throw new Error('argumen tidak valid untuk web_search: "count" harus number');
      const found = await webLib.webSearch(args.query, {
        count: args.count, signal: ctx.signal || null,
        fetchImpl: ctx.fetchImpl, endpoints: ctx.webEndpoints,
      });
      return webLib.formatSearchResult(found);
    }
    case 'web_fetch': {
      needStr(name, args, 'url');
      const page = await webLib.webFetch(args.url, { signal: ctx.signal || null, fetchImpl: ctx.fetchImpl });
      return page.formatted;
    }
    case 'ask_user': {
      // Validasi dulu (error jujur berisi aturan, model bisa perbaiki),
      // lalu serahkan ke UI pemanggil lewat ctx.askUser. Tanpa callback
      // interaktif (pipa/run tanpa TTY) TIDAK menggantung: hasil jujur
      // tidak-ada-terminal. Callback mengembalikan outcome
      // {selected, other} | {cancelled:true} | null (tidak interaktif).
      const spec = askLib.validateAskUser(args);
      if (typeof ctx.askUser !== 'function') return askLib.formatAskResult(spec, null);
      let outcome;
      try { outcome = await ctx.askUser(spec, { signal: ctx.signal || null }); }
      catch (e) {
        if (e && e.name === 'CancelError') outcome = { cancelled: true };
        else throw e;
      }
      return askLib.formatAskResult(spec, outcome || null);
    }
    default: {
      // Tool MCP (v0.29.0): diteruskan ke manager sesi (ctx.mcp);
      // gate izin sudah lewat sebelum sampai sini (agent.js).
      if (name.startsWith('mcp__') && ctx.mcp && typeof ctx.mcp.callTool === 'function') {
        return ctx.mcp.callTool(name, args, ctx.signal || null); // Ctrl+C tembus MCP (temuan 32)
      }
      throw new Error('tool tidak dikenal: ' + name);
    }
  }
}

// Ringkasan untuk permission prompt. write/edit menyertakan DIFF baris
// (teks polos ber-prefix '- '/'+'/'  '; pewarnaan oleh pemanggil).
// cwd dipakai untuk membaca isi file lama.
const { diffPreview } = require('./diff');
// Batas tampil preview diff di prompt izin (audit R11): dulu 40 baris
// (default diffText) — untuk edit besar user menyetujui isi yang sebagian
// tidak pernah ia lihat. Sekarang 200 baris + baris peringatan jujur bila
// masih terpotong: persetujuan mencakup isi lengkap yang tidak ditampilkan.
const GATE_PREVIEW_MAX = 200;
function gateDiff(oldStr, newStr) {
  const p = diffPreview(oldStr, newStr, { max: GATE_PREVIEW_MAX });
  let out = p.text;
  if (p.truncated) out += `\n⚠ ${p.hidden} baris diff lain tidak ditampilkan — setujui untuk isi lengkap?`;
  return out;
}
function execNote(p, cwd) {
  return isExecPath(p, cwd) ? ' (PATH EKSEKUSI — isi ini akan dijalankan/dimuat sesi berikut)' : '';
}
function secretNote(p, cwd) {
  return isSecretPath(p, cwd) ? ' (file RAHASIA)' : '';
}
function summarize(name, args, cwd) {
  // Ringkasan prompt izin adalah teks pihak ketiga (argumen model):
  // escape terminal dibuang supaya OSC52/CSI tidak bisa memalsukan
  // prompt atau menulis clipboard saat user membaca izin (v0.30.1).
  return sanitizeTerminalText(summarizeRaw(name, args, cwd));
}
function summarizeRaw(name, args, cwd) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  if (name === 'spawn_agent') return `spawn_agent: ${args.lane ? 'lane ' + args.lane + ' — ' : ''}${args.agent ? 'agent ' + args.agent + ' — ' : ''}${args.isolation ? 'isolation=' + args.isolation + ' — ' : ''}${String(args.task || '').slice(0, 200)}`;
  if (name.startsWith('mcp__')) return `${name} (tool MCP server eksternal): ${JSON.stringify(args).slice(0, 300)}`;
  if (name === 'bash') {
    // Temuan 17: ringkasan izin wajib jujur soal background + batas
    // waktunya (dulu tampil sama seperti bash foreground 60 detik,
    // padahal job jalan di belakang tanpa batas).
    const { normalizeJobTimeoutMs, fmtJobLimit } = require('./jobs');
    if (args.background) {
      return `bash (background, batas waktu ${fmtJobLimit(normalizeJobTimeoutMs(args.timeout))}, jalan di belakang sampai selesai/timeout/keya keluar): ${args.command}`;
    }
    const t = Number(args.timeout);
    const limit = Number.isFinite(t) && t > 0 ? Math.min(t, 300) : 60;
    return `bash (batas waktu ${copy.fmtInt(limit)} detik): ${args.command}`;
  }
  if (name === 'ask_user') return `ask_user: ${args.question || ''}`;
  if (name === 'todo') {
    // Ringkasan izin menyebut isi tugasnya (tersanitasi satu baris,
    // temuan 24) — izin tidak lagi buta soal teks yang disimpan.
    const items = Array.isArray(args.items) ? args.items : [];
    const shown = items.slice(0, 3)
      .map(it => sanitizeTodoText(it && it.text).slice(0, 60)).filter(Boolean);
    return `todo: simpan ${items.length} tugas persisten project ini` +
      (shown.length ? ` (${shown.join(' · ')}${items.length > shown.length ? ' · …' : ''})` : '');
  }
  if (name === 'multi_edit') {
    // Satu izin, diff gabungan: tiap file disebut dengan diff-nya
    // (rencana divalidasi supaya preview = yang benar-benar ditulis;
    // rencana gagal tampil apa adanya, eksekusi akan menolaknya juga).
    const edits = Array.isArray(args.edits) ? args.edits : [];
    let plan = null;
    if (cwd) { try { plan = planMultiEdit(cwd, edits, {}); } catch {} }
    if (!plan) {
      return `multi_edit: ${edits.length} edit ke ${[...new Set(edits.map(e => e && e.path).filter(Boolean))].join(', ') || '(path tidak valid)'} — rencana belum valid, akan ditolak saat jalan bila tidak diperbaiki`;
    }
    const parts = [`multi_edit: ${plan.length} file diubah atomik (satu izin untuk semuanya)`];
    for (const entry of plan) {
      parts.push(`— ${entry.path}${execNote(entry.path, cwd)}${secretNote(entry.path, cwd)}${entry.oldContent == null ? ' (file baru)' : ''}`);
      parts.push(entry.oldContent == null
        ? entry.newContent.split('\n').slice(0, 15).map(l => '+ ' + l).join('\n')
        : gateDiff(entry.oldContent, entry.newContent));
    }
    return parts.join('\n');
  }
  if (name === 'read_file' && isSecretPath(args.path, cwd)) return `read_file: ${args.path} (file RAHASIA — isinya akan dikirim ke provider bila diizinkan)`;
  if (name === 'grep_search' && args.path && isSecretPath(args.path, cwd)) return `grep_search: ${args.path} (file RAHASIA — hasil cocoknya akan dikirim ke provider bila diizinkan)`;
  if (name === 'web_search') return `web_search: cari di internet "${args.query}"`;
  if (name === 'web_fetch') return `web_fetch: ambil halaman ${args.url}`;
  if (name === 'install_skill') {
    // Prompt izin menampilkan sumber + nama skill tujuan. Folder lokal
    // namanya bisa diintip dari SKILL.md; URL git baru ketahuan sesudah
    // clone, jadi yang ditampilkan sumber + folder tujuan globalnya.
    const peeked = args.skill || skillsLib.peekInstallName(args.source, cwd);
    const tujuan = peeked ? `~/.keya/skills/${peeked}` : '~/.keya/skills/<nama dari SKILL.md>';
    return `install_skill: pasang skill dari ${args.source} → ${tujuan}${args.force ? ' (timpa bila sudah ada)' : ''}`;
  }
  if (name === 'write_file') {
    const content = args.content || '';
    let old = null;
    if (cwd) { try { old = readGuardedFile(cwd, args.path, 'utf8'); } catch {} }
    if (old === null) {
      const lines = content === '' ? [] : content.split('\n');
      const shown = lines.slice(0, GATE_PREVIEW_MAX).map(l => '+ ' + l);
      if (lines.length > GATE_PREVIEW_MAX) shown.push(`⚠ ${lines.length - GATE_PREVIEW_MAX} baris lain tidak ditampilkan — setujui untuk isi lengkap?`);
      return `write_file: ${args.path}${execNote(args.path, cwd)}${secretNote(args.path, cwd)} (file baru, ${copy.fmtInt(content.length)} karakter)\n${shown.join('\n')}`;
    }
    return `write_file: ${args.path}${execNote(args.path, cwd)}${secretNote(args.path, cwd)} (${copy.fmtInt(content.length)} karakter)\n${gateDiff(old, content)}`;
  }
  if (name === 'edit_file') {
    if (cwd) {
      try {
        const src = readGuardedFile(cwd, args.path, 'utf8');
        const count = src.split(args.old_string).length - 1;
        if (count === 1) return `edit_file: ${args.path}${execNote(args.path, cwd)}${secretNote(args.path, cwd)}\n${gateDiff(src, replaceLiteral(src, args.old_string, args.new_string))}`;
      } catch {}
    }
    return `edit_file: ${args.path}${execNote(args.path, cwd)}${secretNote(args.path, cwd)}\n- ${truncate(args.old_string, 300)}\n+ ${truncate(args.new_string, 300)}`;
  }
  return `${name}: ${JSON.stringify(args).slice(0, 300)}`;
}

module.exports = { walkAsync, clearWalkCache, clearGrepCache, WALK_MAX_FILES, spawnCollect, TOOL_DEFS, WRITE_TOOLS, WEB_TOOLS, DEFAULT_AGENT_TOOLS, toolDefsFor, execTool, summarize, guardPath, isInsideRoot, openGuarded, readGuardedFile, writeGuardedFile, readdirGuarded, isSecretPath, isExecPath, GIT_SAFE_ARGS, gitSafeEnv, gitDiffFiltered, secretDiffNote, truncate, truncateMiddle, runBash, runGit, replaceLiteral, assertSafeRegex, readLinesRange, READ_DEFAULT_LINES, diagnoseContent, normalizeTodos, formatTodos, planMultiEdit };
