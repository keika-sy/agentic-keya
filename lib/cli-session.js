'use strict';
// Sesi + riwayat input CLI (dipisah dari bin/keya.js, v0.32.0):
// parse flag, save/muat session, snapshot checkpoint session, riwayat
// persisten, completer Tab, resume, tanya interactive, stop jobs.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { loadStore, configuredProviderNames, KEYA_DIR, SESSIONS_DIR } = require('./config');
const { stripImageParts } = require('./agent');
const costLib = require('./cost');
const ui = require('./ui');
const { C } = ui;
const { PromptSession, CancelError, interactiveEnabled } = require('./prompt');
const skillsLib = require('./skills');
const commandsLib = require('./commands');
const sessionsLib = require('./sessions');
const { notify, notifyEnabled } = require('./notify');
const { NL } = require('./multiline');
const copy = require('./copy');
const { BUILTIN_SLASH, SLASH_HELP } = require('./cli-help');
const { projectTrustItems } = require('./cli-project');

function parseFlags(argv) {
  const flags = { yolo: process.env.KEYA_YOLO === '1', plan: false, model: null, simple: process.env.KEYA_SIMPLE === '1', dashboard: process.env.KEYA_DASHBOARD === '1', json: false };
  // Flag hanya sebelum perintah/prompt (temuan 12): parsing stopped
  // di token non-flag pertama ("run", "config", ...). Sesudah itu
  // semuanya utuh milik perintah/prompt — `keya run halo --yolo`
  // adalah prompt "halo --yolo", bukan mode yolo. Flag sah:
  // keya --yolo --model x run "..." / keya --plan (REPL).
  let i = 0;
  for (; i < argv.length; i++) {
    if (argv[i] === '--yolo') flags.yolo = true;
    else if (argv[i] === '--plan') flags.plan = true;
    else if (argv[i] === '--dashboard') flags.dashboard = true;
    else if (argv[i] === '--simple') flags.simple = true;
    else if (argv[i] === '--json') flags.json = true;
    else if (argv[i] === '--model') flags.model = argv[++i];
    else break;
  }
  return { flags, rest: argv.slice(i) };
}

// File pribadi session/history (temuan 25): folder 0700, file 0600, tulis
// atomik tmp+rename — session/history memuat isi percakapan + ketikan user,
// tidak boleh terbaca user lain di perangkat bersama, dan crash di
// tengah tulis tidak meninggalkan file setengah tertulis. Folder/file
// lama 755/644 diperketat eksplisit (mode mkdir/write hanya berlaku
// saat membuat).
function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  try { fs.chmodSync(KEYA_DIR, 0o700); } catch {}
}
function writePrivateFileAtomic(file, content) {
  ensurePrivateDir(path.dirname(file));
  const tmp = file + `.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  return file;
}

// Format session v3 (v0.49.0): { version, messages, snapshots offset,
// branch? }. Format lama (v2/array polos) tetap bisa di-resume
// (lib/sessions). JSON ditulis rapat (tanpa indentasi) + sidecar
// <file>.meta {count,snippet,branch} supaya daftar /sessions tidak
// mem-parse penuh tiap file (audit tahap 2 temuan 4: dulu 2s).
// Sidecar ditulis SESUDAH file session; crash di antaranya = meta
// basi sesaat (count/cuplikan), isi session tetap dari file utama.
function saveSession(messages, meta = {}) {
  ensurePrivateDir(SESSIONS_DIR);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let file = path.join(SESSIONS_DIR, stamp + (meta.suffix || '') + '.json');
  for (let i = 2; fs.existsSync(file); i++) file = path.join(SESSIONS_DIR, `${stamp}${meta.suffix || ''}-${i}.json`);
  writeSessionFile(file, messages, meta);
  return file;
}

function writeSessionFile(file, messages, meta = {}) {
  stripImageParts(messages); // base64 gambar tidak masuk file session (v0.25.0)
  const data = sessionsLib.serializeSession({
    messages, snapshots: meta.snapshots, branch: meta.branch || null,
  });
  const written = writePrivateFileAtomic(file, JSON.stringify(data));
  try {
    writePrivateFileAtomic(file + '.meta', JSON.stringify({
      count: data.messages.filter(m => m && m.role !== 'system').length,
      snippet: sessionsLib.sessionSnippet(data.messages, ''),
      branch: data.branch || null,
    }));
  } catch {}
  return written;
}

// Snapshot ctx + tanda checkpoint (manual/otomatis) yang belum
// terpersist: checkpointId ditempel ke snapshot turn-nya.
function ctxSnapshots(ctx, messages) {
  const snaps = sessionsLib.mergeSnapshots(messages, ctx.snapshots);
  for (const mark of ctx.checkpointMarks || []) {
    const snap = snaps.find(x => x.turn === mark.turn);
    if (snap) snap.checkpointId = mark.id;
  }
  return snaps;
}
function markCheckpoint(ctx, messages, id) {
  if (!ctx.checkpointMarks) ctx.checkpointMarks = [];
  ctx.checkpointMarks.push({ turn: sessionsLib.userTurns(messages), id });
}

// Simpan session active REPL: satu file per session (dibuat saat save pertama,
// sesudahnya ditimpa) supaya /resume rapi — bukan satu file per giliran.
function saveCtxSession(ctx, messages) {
  ctx.snapshots = ctxSnapshots(ctx, messages);
  const meta = { snapshots: ctx.snapshots, branch: ctx.branchMeta || null };
  if (!ctx.sessionFile) ctx.sessionFile = saveSession(messages, meta);
  else writeSessionFile(ctx.sessionFile, messages, meta);
  if (ctx.sessionStats) costLib.saveCostSidecar(ctx.sessionFile, ctx.sessionStats);
  return ctx.sessionFile;
}

// Arsip backup (dipakai /compact SEBELUM riwayat diganti). Ditaruh di
// subfolder archive/ supaya tidak ikut tampil di picker /resume.
function archiveSession(messages) {
  const dir = path.join(SESSIONS_DIR, 'archive');
  ensurePrivateDir(dir);
  const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-compact.json');
  // Temuan 57: arsip dibersihkan dari base64 gambar (salinan; riwayat
  // hidup tidak diubah) — backup penuh bukan alasan menyimpan base64.
  return writePrivateFileAtomic(file, JSON.stringify(sessionsLib.stripImageData(messages)));
}

// List session tersimpan untuk picker /resume: terbaru dulu, maks 15.
// Tiap item: { file, path, count, snippet, date }.
// query (v0.32.1): cari di isi semua session (pindai maks 200 file
// terbaru, hasil maks limit) — cuplikan menunjuk kecocokannya.
function listSessions({ query = '', limit = 15, dir = SESSIONS_DIR } = {}) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().reverse(); } catch { return []; }
  const q = String(query || '').trim();
  const out = [];
  for (const f of files.slice(0, q ? 200 : limit)) {
    if (out.length >= limit) break;
    const full = path.join(dir, f);
    if (!q) {
      // Jalur cepat: sidecar meta, tanpa parse file session penuh.
      try {
        const meta = JSON.parse(fs.readFileSync(full + '.meta', 'utf8'));
        if (meta && Number.isInteger(meta.count) && typeof meta.snippet === 'string') {
          out.push({
            file: f, path: full, count: meta.count,
            snippet: (meta.branch ? `[branch ${meta.branch.name}] ` : '') + meta.snippet,
            date: f.replace(/\.json$/, '').replace('T', ' ').slice(0, 19),
          });
          continue;
        }
      } catch {}
    }
    let parsed = null;
    try { parsed = sessionsLib.parseSessionData(JSON.parse(fs.readFileSync(full, 'utf8'))); } catch {}
    if (!parsed) {
      // Sesi rusak ditandai di picker, tidak meruntuhkan daftar (temuan 38).
      out.push({
        file: f, path: full, count: 0, broken: true,
        snippet: '(session rusak — tidak bisa dimuat)',
        date: f.replace(/\.json$/, '').replace('T', ' ').slice(0, 19),
      });
      continue;
    }
    const msgs = parsed.messages;
    if (q && !sessionsLib.sessionMatchesQuery(msgs, q)) continue;
    out.push({
      file: f,
      path: full,
      count: msgs.filter(m => m && m.role !== 'system').length,
      snippet: (parsed.branch ? `[branch ${parsed.branch.name}] ` : '') +
        sessionsLib.sessionSnippet(msgs, q),
      date: f.replace(/\.json$/, '').replace('T', ' ').slice(0, 19),
    });
  }
  return out;
}

// Delete satu file session tersimpan (v0.58.0): hanya file .json langsung
// di folder session (bukan subfolder archive/, bukan path sembarang),
// sekalian sidecar .meta + .cost. Sesi yang sedang active tidak bisa
// didelete dari dalam dirinya — file-nya masih ditulis tiap giliran.
function deleteSession(item, activeFile, dir = SESSIONS_DIR) {
  const file = item && typeof item === 'object' ? item.path : item;
  if (!file || typeof file !== 'string') return { error: 'session tidak ditemukan' };
  const resolved = path.resolve(file);
  if (path.dirname(resolved) !== path.resolve(dir) || !resolved.endsWith('.json')) {
    return { error: 'bukan file session tersimpan — tidak didelete' };
  }
  if (activeFile && path.resolve(activeFile) === resolved) {
    return { error: 'session ini sedang active — tidak bisa didelete dari dalam dirinya; mulai session baru (/clear) dulu, lalu delete dari /sessions' };
  }
  try { fs.unlinkSync(resolved); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { error: 'file session sudah tidak ada' };
    return { error: 'failed mengdelete session: ' + copy.humanError(e) };
  }
  for (const side of ['.meta', '.cost']) {
    try { fs.unlinkSync(resolved + side); } catch {}
  }
  return { ok: true, file: path.basename(resolved) };
}

// Delete semua session tersimpan kecuali yang sedang active (v0.58.0).
function deleteAllSessions(activeFile, dir = SESSIONS_DIR) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return { deleted: 0, skippedActive: false, failed: 0 }; }
  let deleted = 0, failed = 0, skippedActive = false;
  for (const f of files) {
    const full = path.join(dir, f);
    if (activeFile && path.resolve(activeFile) === path.resolve(full)) { skippedActive = true; continue; }
    const r = deleteSession(full, activeFile, dir);
    if (r.ok) deleted++; else failed++;
  }
  return { deleted, skippedActive, failed };
}

// --- Riwayat input REPL (v0.9.0) ---
// Persisten di ~/.keya/history: maks 500 lines, dimuat saat start, ditambah
// (dan langsung ditulis) tiap lines baru; lines kosong & duplikat berurutan
// tidak disimpan.
// Cap BYTE (v0.54.0, temuan 41): dulu hanya jumlah entri yang dibatasi —
// 500 tempelan 1 MB = file riwayat ±500 MB potensial, ditulis ulang utuh
// tiap lines. Sekarang per entri maks 16 KB (kelebihan dipotong dengan
// penanda jujur — ↑ memanggil versi terpotong itu, bukan isi penuh) dan
// total maks 256 KB (entri terlama dibuang duluan). File lama yang sudah
// raksasa hanya dibaca ekornya saat load, lalu menyusut di tulis berikut.
const HISTORY_PATH = path.join(KEYA_DIR, 'history');
const HISTORY_MAX = 500;
const HISTORY_ENTRY_MAX_BYTES = 16 * 1024;
const HISTORY_MAX_BYTES = 256 * 1024;
function capHistoryEntry(enc) {
  const bytes = Buffer.byteLength(enc, 'utf8');
  if (bytes <= HISTORY_ENTRY_MAX_BYTES) return enc;
  const marker = ` …[tempelan dipotong di riwayat input: aslinya ${copy.fmtBytes(bytes)}, disimpan ${copy.fmtBytes(HISTORY_ENTRY_MAX_BYTES)} pertama — isi lengkap tidak ada di riwayat]`;
  const keep = HISTORY_ENTRY_MAX_BYTES - Buffer.byteLength(marker, 'utf8');
  return Buffer.from(enc, 'utf8').slice(0, Math.max(0, keep)).toString('utf8') + marker;
}
function capHistoryEntries(hist) {
  const out = (hist || []).map(capHistoryEntry).slice(-HISTORY_MAX);
  let total = out.reduce((n, e) => n + Buffer.byteLength(e, 'utf8') + 1, 0);
  while (out.length > 1 && total > HISTORY_MAX_BYTES) {
    total -= Buffer.byteLength(out[0], 'utf8') + 1;
    out.shift();
  }
  return out;
}
function loadHistory() {
  try {
    const st = fs.statSync(HISTORY_PATH);
    let text;
    if (st.size > HISTORY_MAX_BYTES * 4) {
      // File lama raksasa: baca ekor saja, lines pertama parsial dibuang.
      const fd = fs.openSync(HISTORY_PATH, 'r');
      try {
        const buf = Buffer.alloc(HISTORY_MAX_BYTES * 2);
        const n = fs.readSync(fd, buf, 0, buf.length, st.size - buf.length);
        text = buf.slice(0, n).toString('utf8');
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);
      } finally { try { fs.closeSync(fd); } catch {} }
    } else {
      text = fs.readFileSync(HISTORY_PATH, 'utf8');
    }
    return capHistoryEntries(text.split('\n').map(x => x.trim()).filter(Boolean));
  } catch { return []; }
}
// Audit R3: ~/.keya/history menyimpan semua yang diketik — termasuk API key
// yang tidak sengaja ter-paste ke chat (bukan lewat wizard, yang inputnya
// tersembunyi dan tidak lewat sini). Baris yang TAMPAK seperti kredensial
// dilewati secara konservatif; perintah normal tidak terpengaruh.
function looksLikeSecret(s) {
  if (/^sk-[A-Za-z0-9_-]{16,}$/.test(s)) return true; // pola key OpenAI-style ter-paste polos
  if (/\bBearer\s+[A-Za-z0-9._-]{16,}/i.test(s)) return true;
  if (/\b(api[-_]?key|apikey|access[-_]?token|auth[-_]?token|password|passwd|secret)\b\s*[:=]/i.test(s)) return true;
  if (!/\s/.test(s) && /^[A-Za-z0-9_\-./+=]{40,}$/.test(s)) return true; // satu token panjang polos
  return false;
}
function appendHistory(hist, line) {
  const s = String(line).trim();
  if (!s) return hist;
  if (looksLikeSecret(s)) return hist;
  // Pesan multi-lines disimpan satu entri: newline diencode placeholder
  // yang sama dengan lines input (v0.24.0), jadi format file tetap
  // satu entri per lines dan ↑ memanggilnya utuh sebagai satu msgs.
  const enc = capHistoryEntry(s.split('\n').join(NL));
  if (hist[hist.length - 1] === enc) return hist;
  hist.push(enc);
  const capped = capHistoryEntries(hist);
  hist.length = 0;
  hist.push(...capped);
  try { writePrivateFileAtomic(HISTORY_PATH, hist.join('\n') + '\n'); } catch {}
  return hist;
}
function flushHistory(hist) {
  const capped = capHistoryEntries(hist || []);
  if (Array.isArray(hist)) { hist.length = 0; hist.push(...capped); }
  try { writePrivateFileAtomic(HISTORY_PATH, capped.length ? capped.join('\n') + '\n' : ''); } catch {}
}

// Completer Tab readline: lengkapi slash command; untuk /provider, /model,
// /theme, /tampilan lengkapi argumen dari nama yang tersedia.
function makeCompleter(ctx) {
  return (line) => {
    if (!line.startsWith('/')) return [[], line];
    const sp = line.indexOf(' ');
    if (sp < 0) {
      let custom = [];
      try {
        custom = commandsLib.discoverCommands({ cwd: ctx.cwd, builtinNames: BUILTIN_SLASH })
          .commands.filter(c => !c.conflict).map(c => '/' + c.name);
      } catch {}
      const cmds = [...new Set([...SLASH_HELP.map(([c]) => c.split(' ')[0]), ...custom])];
      return [cmds.filter(c => c.startsWith(line)), line];
    }
    const cmd = line.slice(0, sp);
    const partial = line.slice(sp + 1);
    let pool = [];
    try {
      if (cmd === '/provider') pool = configuredProviderNames(loadStore(false));
      else if (cmd === '/model') {
        // Lintas provider: nama model semua provider + bentuk
        // provider/model, dari cache config saja (tidak menembak jaringan).
        pool = [];
        for (const pname of configuredProviderNames(loadStore(false))) { const p = loadStore(false).providers[pname];
          const models = [...new Set([...(Array.isArray(p.models) ? p.models : []), p.model].filter(Boolean).map(String))];
          for (const m of models) pool.push(m, `${pname}/${m}`);
        }
        pool = [...new Set(pool)];
      } else if (cmd === '/theme') pool = [...ui.THEMES];
      else if (cmd === '/tampilan') pool = ['header', 'markdown', 'syntax', 'treediff', 'notify', 'full'];
      else if (cmd === '/live') pool = ['on', 'off'];
      else if (cmd === '/skills') pool = skillsLib.discoverSkills({ cwd: ctx.cwd }).skills.map(s => s.name);
      else if (cmd === '/sessions' || cmd === '/resume') pool = ['cari', 'ekspor', 'hapus', 'delete'];
      else if (cmd === '/goal') pool = ['clear'];
      else if (cmd === '/rewind') pool = ['--files'];
      else if (cmd === '/worktree') pool = ['new', 'list', 'rm'];
      else if (cmd === '/trust') pool = ['semua', 'matikan', 'nyalakan', 'ketat', 'bawaan', ...projectTrustItems(ctx.cwd).map(({ kind, item }) => `${kind}/${item.name}`)];
      else if (cmd === '/expand') pool = (ctx.lastDiffs || []).map(d => d.path);
      else if (cmd === '/checkpoint') pool = ['daftar', 'hapus', 'delete'];
      else if (cmd === '/queue') pool = ['lanjut', 'batal', 'cancel', 'kirim'];
      else if (cmd === '/jobs') pool = ['stop'];
      else if (cmd === '/compact') pool = ['advisor'];
    } catch {}
    if (!pool.length) return [[], line];
    return [pool.filter(x => x.startsWith(partial)).map(x => cmd + ' ' + x), line];
  };
}

// Status notifikasi efektif session ini (env > config > deteksi Termux).
function notifyOn() {
  try { return notifyEnabled(loadStore(false).notify); } catch { return false; }
}

// Muat satu item session jadi session active ctx. Sesi yang dimuat lanjut
// tersimpan ke file yang sama (ctx.sessionFile diarahkan ke file itu).
function doResumeSession(ctx, item) {
  if (item && item.broken) return '[resume] file session rusak, tidak bisa dimuat: ' + item.file + ' — session lain tetap bisa diselect.';
  let parsed;
  try { parsed = sessionsLib.parseSessionData(JSON.parse(fs.readFileSync(item.path, 'utf8'))); }
  catch (e) { return '[resume] failed reading session: ' + copy.humanError(e); }
  if (!parsed) return '[resume] file session kosong/rusak: ' + item.file;
  const msgs = parsed.messages;
  ctx.snapshots = parsed.snapshots;
  ctx.branchMeta = parsed.branch;
  ctx.checkpointMarks = [];
  ctx.goal = null;
  ctx.goalLabel = null;
  ctx.setMessages(msgs);
  ctx.sessionStats = costLib.loadCostSidecar(item.path); // rincian /cost ikut session (v0.25.0)
  // Rule path-scoped yang sudah disuntikkan di session lama (penanda
  // [rule: nama] di hasil tool) tidak disuntikkan ulang (v0.26.0).
  ctx.ruleInjected = new Set();
  for (const m of msgs) {
    if (m.role === 'tool' && typeof m.content === 'string') {
      for (const hit of m.content.matchAll(/\[rule: ([A-Za-z0-9_-]+) \(/g)) ctx.ruleInjected.add(hit[1]);
    }
  }
  ctx.todoRevealed = true; // session lama dilanjutkan: todo session itu ikut lagi (v0.57.0)
  if (ctx.todosState) ctx.todosState.revealed = true;
  ctx.systemParts = null; // dihitung segar oleh /context bila perlu
  sessionsLib.resetSessionScopedState(ctx); // auto/readCache/diff session lama tidak ikut (temuan 35)
  ctx.sessionFile = item.path;
  ctx.resumedMessages = msgs; // REPL linear me-render ulang riwayat dalam kotak (v0.12.0)
  return `[session dimuat: ${item.date} · ${msgs.filter(m => m.role !== 'system').length} msgs]`;
}

// Choice questions ask_user (v0.22.0) di mode simpel: kotak tanya
// kuning "? keya asking" (nested di kotak keya bila sedang terbuka),
// menu radio/centang raw-mode PromptSession. Sesudah dijawab/dibatalkan
// kotak dibersihkan — ringkasannya lahir sebagai lines tree
// "? pertanyaan → jawaban". Return outcome | {cancelled:true} | null
// (tidak ada terminal interactive).
async function askUserInteractive(spec, { nested = false } = {}) {
  if (!interactiveEnabled()) return null;
  let frame = null;
  if (ui.boxEnabled(process.stdout)) {
    const W = ui.boxWidth(process.stdout);
    const colors = { borderColor: ui.C.yellow, labelColor: ui.C.boldYellow };
    frame = nested
      ? { label: '? keya asking', width: Math.max(24, W - 4), prefix: ui.C.dim('│') + ' ', suffix: ' ' + ui.C.dim('│'), ...colors }
      : { label: '? keya asking', width: W, ...colors };
  }
  const session = new PromptSession({ frame });
  try { return await session.choiceList(spec); }
  catch (e) {
    if (e instanceof CancelError) return { cancelled: true };
    throw e;
  } finally {
    session.clear();
    session.close();
  }
}

async function stopJobsForExit(jobs) {
  if (!jobs) return null;
  const before = jobs.running().length;
  if (!before) return null;
  const stopped = await jobs.killAll();
  return { before, stopped, pending: before - stopped };
}
function jobsExitNote(r) {
  if (!r) return '';
  return r.pending > 0
    ? `[${copy.fmtInt(r.stopped)} tugas background dihentikan saat keya quit; ${copy.fmtInt(r.pending)} belum mati sesudah SIGTERM+SIGKILL]`
    : `[${copy.fmtInt(r.stopped)} tugas background dihentikan saat keya quit]`;
}

// Prompt konfirmasi rollback mode ask: daftar perubahan eksplisit,
// sekali tanya untuk semuanya.

module.exports = { parseFlags, saveSession, writeSessionFile, ctxSnapshots, markCheckpoint, saveCtxSession, archiveSession, listSessions, deleteSession, deleteAllSessions, loadHistory, appendHistory, flushHistory, makeCompleter, notifyOn, doResumeSession, askUserInteractive, stopJobsForExit, jobsExitNote, HISTORY_MAX, HISTORY_ENTRY_MAX_BYTES, HISTORY_MAX_BYTES, capHistoryEntry, capHistoryEntries };
