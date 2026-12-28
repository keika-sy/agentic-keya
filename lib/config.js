'use strict';
const fs = require('fs');
const copy = require('./copy');
const os = require('os');
const path = require('path');
const { THEME_NAMES, normalizeThemeName } = require('./themes');
const { normalizeSwarm } = require('./swarm');
const { normalizeMemoryLite } = require('./memory-lite');

const KEYA_DIR = path.join(os.homedir(), '.keya');
const CONFIG_PATH = path.join(KEYA_DIR, 'config.json');
const SESSIONS_DIR = path.join(KEYA_DIR, 'sessions');

const DEFAULTS = {
  baseURL: 'https://api.example.com/v1',
  apiKey: '',
  model: 'nama-model',
};

// File tidak ada (ENOENT) -> undefined (default wajar). File ADA tapi
// rusak / failed dibaca / JSON valid tapi BUKAN objek (string/array/
// angka/null) -> error jelas, JANGAN diam-diam pakai default dan jangan
// sampai tertimpa save berikutnya (audit fase 3b). Jalur baca awal
// (loadConfig/loadStore) stopped proses; jalur save/persist melempar
// ConfigError supaya pemanggil bisa menolak tanpa membunuh session —
// file tetap utuh di kedua jalur.
class ConfigError extends Error {
  constructor(why, raw = false) {
    super(raw ? why : `Config rusak di ~/.keya/config.json: ${why} — perbaiki atau delete file itu. Config tidak diubah.`);
    this.name = 'ConfigError';
  }
}
function configFatal(why) {
  console.error(require('./ui').wrapBlock(`✗ Config rusak di ~/.keya/config.json: ${why} — perbaiki atau delete file itu. Config tidak diubah.`));
  process.exit(1);
}
function configFail(why, fatal) {
  if (fatal) configFatal(why);
  throw new ConfigError(why);
}
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// Nama provider terlarang (temuan 39): "__proto__" yang di-assign ke
// objek polos mengubah prototipe dan hilang diam-diam dari
// JSON.stringify; "constructor"/"prototype" sama-sama mengacaukan
// lookup. Denied jelas di semua jalur (config file, CLI, menu).
const RESERVED_PROVIDER_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
function isReservedProviderName(name) { return RESERVED_PROVIDER_NAMES.has(String(name || '')); }
function providerNameError(name) {
  const n = String(name || '').trim();
  if (!n) return 'nama provider kosong';
  if (isReservedProviderName(n)) return `nama provider "${n}" terlarang (nama khusus objek JavaScript) — pakai nama lain`;
  return null;
}
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
// Assign yang aman untuk kunci "__proto__" dari data file (field tak
// dikenal milik user tetap dipertahankan sebagai data, bukan prototipe).
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  return obj;
}
function describeValue(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
// Bentuk config yang sah: objek; providers (bila ada) objek berisi
// objek per provider. Selain itu error jujur, bukan ditimpa diam-diam.
function validateRaw(raw, fatal) {
  if (!isPlainObject(raw)) {
    configFail(`isi config harus objek JSON, bukan ${describeValue(raw)}`, fatal);
  }
  if ('providers' in raw) {
    if (!isPlainObject(raw.providers)) {
      configFail(`field "providers" harus objek, bukan ${describeValue(raw.providers)}`, fatal);
    }
    for (const [name, p] of Object.entries(raw.providers)) {
      if (isReservedProviderName(name)) {
        configFail(`nama provider "${name}" terlarang (nama khusus objek JavaScript) — ganti namanya di config`, fatal);
      }
      if (!isPlainObject(p)) {
        configFail(`provider "${name}" harus objek, bukan ${describeValue(p)}`, fatal);
      }
    }
  }
}
function readRaw(fatal = true) {
  let txt;
  try { txt = fs.readFileSync(CONFIG_PATH, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return undefined;
    configFail('failed dibaca: ' + copy.humanError(e), fatal);
  }
  let raw;
  try { raw = JSON.parse(txt); }
  catch (e) { configFail(copy.humanError(e) + ' — perbaiki config.json atau delete file itu untuk mulai dari awal', fatal); }
  validateRaw(raw, fatal);
  return raw;
}

// Izin ketat (audit R2): config.json berisi apiKey plaintext — file WAJIB
// 0600 dan direktori ~/.keya 0700 (dulu 0660/0770 mengikuti umask, bisa
// dibaca grup lain di mesin bersama). File lama yang longgar diperketat
// saat load.
function tightenPerms() {
  try {
    if (fs.existsSync(KEYA_DIR) && (fs.statSync(KEYA_DIR).mode & 0o077) !== 0) fs.chmodSync(KEYA_DIR, 0o700);
  } catch {}
  try {
    if (fs.existsSync(CONFIG_PATH) && (fs.statSync(CONFIG_PATH).mode & 0o077) !== 0) fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {}
}

// Lock antarproses (temuan 21): merge field saja tidak cukup — dua
// proses yang reading file yang sama lalu rename bergantian tetap
// lost-update. Seluruh baca-merge-rename saveStore (dan tulis
// migrasi loadStore) berjalan di bawah lock file eksklusif
// ~/.keya/config.json.lock. Lock yatim (pid pemilik mati) diambil alih; failed dapat lock dalam
// 5 detik = ConfigError jujur, file tidak ditimpa.
const LOCK_PATH = path.join(KEYA_DIR, 'config.json.lock');
let lockDepth = 0;
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const end = Date.now() + ms; while (Date.now() < end) {} }
}
function acquireConfigLock() {
  if (lockDepth > 0) { lockDepth++; return () => { lockDepth--; }; }
  fs.mkdirSync(KEYA_DIR, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx', 0o600);
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      lockDepth = 1;
      return () => {
        lockDepth = 0;
        try {
          // Hanya delete lock milik sendiri (bisa saja sudah diambil
          // alih sebagai basi oleh proses lain).
          if (fs.readFileSync(LOCK_PATH, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_PATH);
        } catch {}
      };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      // Lock basi? Pemilik mati + umur >10 detik -> ambil alih.
      try {
        const st = fs.statSync(LOCK_PATH);
        const pid = parseInt(fs.readFileSync(LOCK_PATH, 'utf8').trim(), 10);
        let alive = false;
        if (pid && pid !== process.pid) { try { process.kill(pid, 0); alive = true; } catch (err) { alive = !!(err && err.code === 'EPERM'); } }
        // Pid pemilik jelas mati = lock yatim (mis. proses exit fatal
        // saat memegang lock): ambil alih langsung. Pid belum tertulis
        // (baru dibuat) hanya diambil alih sesudah 10 detik.
        if (!alive && (pid || Date.now() - st.mtimeMs > 10000)) { fs.unlinkSync(LOCK_PATH); continue; }
      } catch {}
      if (Date.now() >= deadline) {
        throw new ConfigError('Config sedang ditulis proses lain (lock tidak bebas dalam 5 detik) — retry. Config tidak diubah.', true);
      }
      sleepSync(15);
    }
  }
}
function withConfigLock(fn) {
  const release = acquireConfigLock();
  try { return fn(); } finally { release(); }
}

function writeStore(store, backup = false) {
  return withConfigLock(() => writeStoreLocked(store, backup));
}
function writeStoreLocked(store, backup = false) {
  fs.mkdirSync(KEYA_DIR, { recursive: true, mode: 0o700 });
  // Tulis atomik (v0.24.8): file sementara 0600 di direktori yang sama,
  // lalu rename menimpa config — failed di tengah jalan tidak meninggalkan
  // config setengah tertulis. Symlink config diikuti ke target aslinya.
  let target = CONFIG_PATH;
  try { if (fs.existsSync(CONFIG_PATH)) target = fs.realpathSync(CONFIG_PATH); } catch {}
  if (backup && fs.existsSync(target)) {
    fs.copyFileSync(target, target + '.bak');
    try { fs.chmodSync(target + '.bak', 0o600); } catch {} // backup berisi apiKey yang sama (rendah-keamanan)
  }
  const tmp = path.join(path.dirname(target), `.config.json.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  tightenPerms(); // pastikan izin file/dir hasil rename tetap ketat
}

// Store v2: { activeProvider, providers: { nama: {baseURL, apiKey, model, models?} }, theme, notify?, maxSteps?, stripReasoning? }
// providers diteruskan apa adanya (field ekstra per provider seperti
// models[] hasil fetch /models ikut tersimpan). notify: boolean eksplisit
// dari /tampilan notify; undefined = otomatis (ON hanya bila termux-notification ada).
// maxSteps: batas steps model per giliran, TAK TERBATAS secara
// bawaan (v0.64.0); hanya membatasi bila pengguna mengisi sendiri
// di config ini atau env KEYA_MAX_STEPS (clamp 1-500).
// stripReasoning (v0.15.0): saring blok <think>/<thinking>/<reasoning> yang
// bocor ke content; default ON, matikan dengan false di config /
// KEYA_STRIP_REASONING=0.
// markdown (v0.16.0): render markdown penuh di jawaban assistant (mode
// simpel + dashboard); default ON, matikan via /tampilan markdown off, false di
// config, atau KEYA_MARKDOWN=0 (kembali highlight ringan lama).
// webSearch (v0.19.0): tool web_search/web_fetch; default ON, matikan
// dengan false di config atau KEYA_WEB_SEARCH=0 (tool hilang dari daftar).
// syntaxHighlight (v0.20.0): syntax highlighting blok kode + diff; default
// ON, matikan via /tampilan syntax off, false di config, atau KEYA_SYNTAX=0.
// treeDiff (v0.21.0): isi lines berubah tampil sebagai mini-diff di bawah
// anak "+n −n lines" tree eksekusi; default ON (TTY saja, pipa hitungan
// saja), matikan via /tampilan treediff off, false di config, atau KEYA_TREE_DIFF=0.
// treeDiffLines: maks lines berubah yang ditampilkan (default 10, 0 = mati,
// maks 100), sisanya diringkas penanda "… +N lines lain".
// checkpointAuto (v0.25.0): checkpoint otomatis sesudah giliran yang
// mengubah >3 file atau >500 lines; default ON, matikan dengan false di
// config atau KEYA_CHECKPOINT_AUTO=0.
// trustProject (v0.29.11, dipersempit v0.30.1): item PROMPT project
// (command/rule/skill/agent/instruksi) langsung active secara bawaan;
// hook + server MCP project (eksekusi) selalu wajib izin per hash.
// false di config atau KEYA_TRUST_PROJECT=0 = mode ketat (prompt juga
// wajib /trust per hash). Kelola lewat /trust.
// Config lama flat {baseURL, apiKey, model} dimigrasi otomatis (+ backup .bak).
function normalizeMaxSteps(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(500, n);
}
const DEFAULT_TREE_DIFF_LINES = 10;
function normalizeTreeDiffLines(v) {
  if (v == null || v === '') return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(100, n);
}
// contextWindow (v0.26.0): ukuran context window model untuk /context.
// Opsional per provider ("contextWindow": 128000) dan/atau per model
// ("contextWindows": { "nama-model": 128000 }); env KEYA_CONTEXT_WINDOW
// meng-override. Tidak diisi = tidak diketahui, persen tidak dikarang.
// Field ikut tersimpan apa adanya di providers (loadStore meneruskan
// objek provider utuh), config lama tanpa field ini tetap valid.
function normalizeContextWindow(v) {
  if (v == null || v === '') return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return null;
  return n;
}
function resolveContextWindow(cfg) {
  const env = normalizeContextWindow(process.env.KEYA_CONTEXT_WINDOW);
  if (env) return env;
  const p = (cfg && cfg.providers && cfg.providers[cfg.provider]) || {};
  if (p.contextWindows && typeof p.contextWindows === 'object') {
    const perModel = normalizeContextWindow(p.contextWindows[cfg.model]);
    if (perModel) return perModel;
  }
  const configured = normalizeContextWindow(p.contextWindow);
  if (configured) return configured;
  // Terdeteksi dari respons /models provider (v0.49.0): hanya bila
  // config tidak mengisi — config user selalu menang.
  return normalizeContextWindow(cfg && cfg.detectedContextWindow);
}
// Field top-level yang dikenal versi ini. Field lain (mis. dari versi
// lebih baru) adalah milik user: dipertahankan apa adanya saat save,
// tidak dibuang diam-diam (audit fase 3b).
const KNOWN_FIELDS = new Set([
  'activeProvider', 'providers', 'theme', 'notify', 'maxSteps',
  'stripReasoning', 'markdown', 'webSearch', 'syntaxHighlight',
  'treeDiff', 'treeDiffLines', 'liveTrace', 'checkpointAuto', 'trustProject',
  'autoCompact', 'retryMax', 'retryBaseMs', 'envAllow', 'updateCheck',
  'fallbackProviders', 'tokenBudget', 'offlineQueue', 'providerProbe',
  'swarm', 'memoryLite', 'combos', 'activeCombo',
]);
// Parameter generasi per provider (v0.32.1): temperature (0-2),
// maxTokens/max_tokens (1-1000000), topP/top_p (0-1) di objek provider
// diteruskan ke body chat/completions. Nilai di luar rentang/bukan
// angka TIDAK diteruskan (provider menolak parameter rusak lebih
// menyebalkan daripada mengabaikannya) dan dilaporkan /doctor.
function providerParamRaw(p) {
  p = p || {};
  return {
    temperature: p.temperature,
    maxTokens: p.maxTokens !== undefined ? p.maxTokens : p.max_tokens,
    topP: p.topP !== undefined ? p.topP : p.top_p,
  };
}
function normalizeProviderParams(p) {
  const raw = providerParamRaw(p);
  const out = {};
  const temp = Number(raw.temperature);
  if (raw.temperature !== undefined && Number.isFinite(temp) && temp >= 0 && temp <= 2) out.temperature = temp;
  const maxT = Math.floor(Number(raw.maxTokens));
  if (raw.maxTokens !== undefined && Number.isFinite(maxT) && maxT >= 1 && maxT <= 1000000) out.max_tokens = maxT;
  const topP = Number(raw.topP);
  if (raw.topP !== undefined && Number.isFinite(topP) && topP >= 0 && topP <= 1) out.top_p = topP;
  return out;
}
function providerParamsProblems(p) {
  const raw = providerParamRaw(p);
  const norm = normalizeProviderParams(p);
  const problems = [];
  if (raw.temperature !== undefined && norm.temperature === undefined) problems.push(`temperature ${JSON.stringify(raw.temperature)} di luar 0-2, tidak diteruskan`);
  if (raw.maxTokens !== undefined && norm.max_tokens === undefined) problems.push(`maxTokens ${JSON.stringify(raw.maxTokens)} harus bilangan 1-1000000, tidak diteruskan`);
  if (raw.topP !== undefined && norm.top_p === undefined) problems.push(`topP ${JSON.stringify(raw.topP)} di luar 0-1, tidak diteruskan`);
  return problems;
}
// Parameter efektif cfg: dari provider active di cfg.providers (segar
// tiap request, jadi ganti provider/subagent/review selalu benar),
// jatuh ke cfg.params snapshot bila providers tidak ada.
// Gzip body request (v0.54.0, temuan 37): HANYA bila user menyalakan
// eksplisit per provider ("gzipRequest": true di objek provider) atau
// env KEYA_GZIP_REQUEST=1 — dukungan Content-Encoding: gzip tidak
// universal, provider yang tidak mendukung menolak request. Bawaan
// mati; body kecil tidak dikompresi (overhead > hemat).
function gzipRequestFor(cfg) {
  if (process.env.KEYA_GZIP_REQUEST === '1') return true;
  if (process.env.KEYA_GZIP_REQUEST === '0') return false;
  const p = cfg && cfg.providers && cfg.provider ? cfg.providers[cfg.provider] : null;
  if (p && typeof p.gzipRequest === 'boolean') return p.gzipRequest;
  return !!(cfg && cfg.gzipRequest === true);
}
function providerParamsFor(cfg) {
  const p = cfg && cfg.providers && cfg.provider ? cfg.providers[cfg.provider] : null;
  if (p) return normalizeProviderParams(p);
  return normalizeProviderParams(cfg && cfg.params ? {
    temperature: cfg.params.temperature,
    maxTokens: cfg.params.max_tokens,
    topP: cfg.params.top_p,
  } : {});
}
function unknownFields(raw) {
  const out = {};
  for (const k of Object.keys(raw || {})) if (!KNOWN_FIELDS.has(k)) setOwn(out, k, raw[k]);
  return out;
}
// Snapshot store saat dimuat/disimpan terakhir, untuk saveStore: hanya
// field yang BERUBAH dari snapshot yang ditulis menimpa isi file
// terkini — perubahan proses lain pada field lain tidak ikut tertimpa
// salinan lama di memori (lost-update antarproses dikurangi).
const storeBases = new WeakMap();
function rememberBase(store) {
  try { storeBases.set(store, JSON.parse(JSON.stringify(store))); } catch {}
  return store;
}
// autoCompact (v0.31.0): ringkas riwayat otomatis saat konteks
// mendekati batas/denied penuh; bawaan nyala, false mematikan.
// retryMax/retryBaseMs (v0.31.0): retry provider transien; env
// KEYA_RETRY_MAX/KEYA_RETRY_BASE_MS menang atas config.
// envAllow: nama env tambahan yang boleh diteruskan ke proses anak
// walau berpola rahasia (array nama atau string pisah koma); digabung
// dengan KEYA_ENV_ALLOW saat loadConfig.
function normalizeRetryMax(v) {
  if (v == null || v === '') return undefined;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(5, n);
}
function normalizeRetryBaseMs(v) {
  if (v == null || v === '') return undefined;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(30000, n);
}
function normalizeEnvAllow(v) {
  const list = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []);
  const names = list.map(s => String(s).trim()).filter(Boolean);
  return names.length ? names : undefined;
}
// fallbackProviders (v0.33.0): urutan fallback provider untuk failover
// otomatis sesudah retry transien provider utama habis. Array nama
// (atau string pisah koma); duplikat dibuang, urutan dipertahankan.
// Nama yang tidak ada di providers / sama dengan provider active
// disaring saat dipakai (lib/resilience) dan dilaporkan /doctor —
// config tidak denied hanya karena cadangan basi.
// tokenBudget (v0.33.0): budget token session (mode hemat kuota).
// Tidak diatur / 0 / rusak = mati (perilaku lama persis).
// offlineQueue (v0.33.0): antre prompt saat jaringan putus di REPL
// (bawaan nyala; false mematikan antre + kirim otomatis).
function normalizeFallbackProviders(v) {
  const list = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []);
  const names = [];
  for (const s of list) {
    const n = String(s == null ? '' : s).trim();
    if (n && !names.includes(n)) names.push(n);
    if (names.length >= 10) break;
  }
  return names;
}
function normalizeTokenBudget(v) {
  if (v == null || v === '') return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(1000000000, n);
}
function knownFields(raw) {
  return {
    theme: normalizeThemeName(raw.theme) || 'default',
    notify: typeof raw.notify === 'boolean' ? raw.notify : undefined,
    maxSteps: normalizeMaxSteps(raw.maxSteps) || undefined,
    stripReasoning: typeof raw.stripReasoning === 'boolean' ? raw.stripReasoning : undefined,
    markdown: typeof raw.markdown === 'boolean' ? raw.markdown : undefined,
    webSearch: typeof raw.webSearch === 'boolean' ? raw.webSearch : undefined,
    syntaxHighlight: typeof raw.syntaxHighlight === 'boolean' ? raw.syntaxHighlight : undefined,
    treeDiff: typeof raw.treeDiff === 'boolean' ? raw.treeDiff : undefined,
    treeDiffLines: normalizeTreeDiffLines(raw.treeDiffLines) === null ? undefined : normalizeTreeDiffLines(raw.treeDiffLines),
    liveTrace: typeof raw.liveTrace === 'boolean' ? raw.liveTrace : undefined,
    checkpointAuto: typeof raw.checkpointAuto === 'boolean' ? raw.checkpointAuto : undefined,
    trustProject: typeof raw.trustProject === 'boolean' ? raw.trustProject : undefined,
    autoCompact: typeof raw.autoCompact === 'boolean' ? raw.autoCompact : undefined,
    retryMax: normalizeRetryMax(raw.retryMax),
    retryBaseMs: normalizeRetryBaseMs(raw.retryBaseMs),
    envAllow: normalizeEnvAllow(raw.envAllow),
    updateCheck: typeof raw.updateCheck === 'boolean' ? raw.updateCheck : undefined,
    fallbackProviders: raw.fallbackProviders === undefined ? undefined
      : normalizeFallbackProviders(raw.fallbackProviders),
    tokenBudget: raw.tokenBudget === undefined ? undefined
      : normalizeTokenBudget(raw.tokenBudget),
    offlineQueue: typeof raw.offlineQueue === 'boolean' ? raw.offlineQueue : undefined,
    providerProbe: typeof raw.providerProbe === 'boolean' ? raw.providerProbe : undefined,
    // swarm (v0.36.0): mode swarm otomatis {enabled,maxAgents};
    // boolean lama juga diterima, dinormalisasi utuh.
    swarm: raw.swarm === undefined ? undefined : normalizeSwarm(raw.swarm),
    memoryLite: raw.memoryLite === undefined ? undefined : normalizeMemoryLite(raw.memoryLite),
    // combos/activeCombo (v0.62.0): combo models bernama + yang
    // active. Normalisasi di lib/combo (lazy require — combo
    // membutuhkan modul ini, jangan siklus muat di atas).
    combos: raw.combos === undefined ? undefined
      : require('./combo').normalizeCombos(raw.combos),
    activeCombo: typeof raw.activeCombo === 'string' && raw.activeCombo.trim()
      ? raw.activeCombo.trim() : undefined,
  };
}

function loadStore(fatal = true) {
  tightenPerms(); // perbaiki izin file/dir lama yang longgar (R2)
  const raw = readRaw(fatal);
  if (raw && 'providers' in raw) {
    const names = Object.keys(raw.providers);
    return rememberBase({
      ...unknownFields(raw),
      activeProvider: raw.activeProvider && hasOwn(raw.providers, raw.activeProvider) ? raw.activeProvider : names[0] || null,
      providers: raw.providers,
      ...knownFields(raw),
    });
  }
  if (raw && (raw.baseURL || raw.apiKey || raw.model)) {
    const p = { ...DEFAULTS, ...raw };
    const name = 'default';
    const unknown = unknownFields(raw);
    delete unknown.baseURL; delete unknown.apiKey; delete unknown.model;
    const store = {
      ...unknown,
      activeProvider: name,
      providers: { [name]: { baseURL: p.baseURL, apiKey: p.apiKey || '', model: p.model } },
      ...knownFields(raw),
    };
    // Migrasi writing file: di bawah lock + baca ulang, supaya proses
    // lain yang sudah memigrasi/mengubah tidak tertimpa (temuan 21).
    // Baca awal di luar lock: jalur fatal (process.exit) tidak boleh
    // meninggalkan lock yatim.
    return withConfigLock(() => {
      const fresh = readRaw(false);
      if (fresh && 'providers' in fresh) return loadStore(false);
      writeStoreLocked(store, true); // backup config lama ke config.json.bak dulu
      return rememberBase(store);
    });
  }
  if (raw) {
    // Objek tanpa providers/flat lama (mis. {} atau hanya tema + field
    // masa depan): provider default, field yang ada tetap dihormati dan
    // dipertahankan saat save berikutnya.
    const known = knownFields(raw);
    for (const k of Object.keys(known)) if (known[k] === undefined) delete known[k];
    return rememberBase({
      ...unknownFields(raw),
      activeProvider: 'default',
      providers: { default: { ...DEFAULTS } },
      ...known,
    });
  }
  return rememberBase({ activeProvider: 'default', providers: { default: { ...DEFAULTS } }, theme: 'default' });
}

// Merge rekursif per-field (temuan 21): hanya leaf yang berubah dari
// base ke store yang diterapkan ke isi file terkini — dua proses
// mengubah field berbeda di provider yang sama tidak saling menimpa.
// Array diganti utuh (dianggap satu nilai). Return nilai hasil.
function mergeChanged(fresh, base, store) {
  if (JSON.stringify(store) === JSON.stringify(base)) return fresh;
  if (isPlainObject(store) && isPlainObject(base)) {
    const out = isPlainObject(fresh) ? { ...fresh } : {};
    const keys = new Set([...Object.keys(base), ...Object.keys(store)]);
    for (const k of keys) {
      if (JSON.stringify(store[k]) === JSON.stringify(base[k])) continue;
      if (store[k] === undefined) { delete out[k]; continue; }
      setOwn(out, k, mergeChanged(hasOwn(out, k) ? out[k] : undefined, base[k], store[k]));
    }
    return out;
  }
  return store;
}

// Simpan store dengan merge ke isi file TERKINI: field tak dikenal dan
// field yang tidak diubah pemanggil diambil dari file saat ini, bukan
// salinan lama. Config di disk yang bukan objek / providers rusak ->
// ConfigError dan file TIDAK ditimpa.
function saveStore(store) {
  if (!isPlainObject(store)) throw new ConfigError(`store yang disimpan harus objek, bukan ${describeValue(store)}`);
  if ('providers' in store) validateRaw({ providers: store.providers }, false);
  // Baca-merge-rename di bawah lock antarproses: tidak ada jendela
  // lost-update antara readRaw dan rename (temuan 21).
  return withConfigLock(() => {
    const fresh = readRaw(false); // undefined = file belum ada
    let merged;
    if (fresh === undefined) {
      merged = {};
      for (const k of Object.keys(store)) if (store[k] !== undefined) setOwn(merged, k, store[k]);
    } else {
      const base = storeBases.get(store);
      if (base) {
        merged = mergeChanged(fresh, base, store);
      } else {
        merged = { ...fresh };
        for (const k of Object.keys(store)) {
          if (store[k] === undefined) delete merged[k];
          else setOwn(merged, k, store[k]);
        }
      }
      // File lama flat yang belum termigrasi: kunci flat-nya sudah pindah
      // ke providers, jangan ditinggalkan menggantung di hasil merge.
      if (merged.providers && !('providers' in fresh)) {
        for (const k of ['baseURL', 'apiKey', 'model']) if (!(k in store)) delete merged[k];
      }
    }
    writeStoreLocked(merged, false);
    rememberBase(store);
    return merged;
  });
}

// Persistensi pilihan REPL (v0.24.8): memilih model/provider di session
// harus tersimpan permanen ke config, bukan cuma di memori — dulu
// pilihan /model hilang saat quit dan banner session berikut kembali
// menampilkan model lama. Field lain provider (baseURL/apiKey/models)
// tidak disentuh. Gagal writing TIDAK melempar: pemanggil menampilkan
// peringatan jujur dan pilihan tetap berlaku untuk session ini.
function persistProviderModel(provider, model) {
  try {
    const store = loadStore(false);
    const p = provider && hasOwn(store.providers, provider) ? store.providers[provider] : null;
    if (!p) return { saved: false, error: `provider "${provider || '-'}" tidak ada di config` };
    p.model = model;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: copy.humanError(e) };
  }
}

function persistActiveProvider(name) {
  try {
    const store = loadStore(false);
    if (!name || !hasOwn(store.providers, name)) return { saved: false, error: `provider "${name || '-'}" tidak ada di config` };
    store.activeProvider = name;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: copy.humanError(e) };
  }
}

// Selectan dari picker model lintas provider: provider active + modelnya
// ditulis dalam SATU saveStore, jadi tidak ada keadaan setengah pindah
// (provider baru tapi model lama) bila tulis kedua failed.
function persistProviderSelection(name, model) {
  try {
    const store = loadStore(false);
    const p = name && hasOwn(store.providers, name) ? store.providers[name] : null;
    if (!p) return { saved: false, error: `provider "${name || '-'}" tidak ada di config` };
    store.activeProvider = name;
    p.model = model;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: copy.humanError(e) };
  }
}

function maskKey(k) { return k ? '*** (terisi)' : '(kosong)'; }

// Env override provider (temuan 61): KEYA_BASE_URL / KEYA_API_KEY /
// KEYA_MODEL menang atas nilai store — bukan hanya saat loadConfig,
// tapi juga sesudah ganti provider di tengah session (/provider, definisi
// agent subagent). Dulu switchProvider menimpa cfg dari store dan env
// lepas diam-diam: request berikutnya pergi ke baseURL/key/model store
// padahal user mengira env-nya masih berlaku. Return daftar nama env
// yang diterapkan (untuk catatan jujur di output ganti provider).
// opts.model=false: model eksplisit pemanggil (definisi/argumen
// subagent, /model) tidak ditimpa KEYA_MODEL.
function applyEnvOverrides(cfg, { model = true } = {}) {
  const applied = [];
  if (process.env.KEYA_BASE_URL) { cfg.baseURL = String(process.env.KEYA_BASE_URL).replace(/\/+$/, ''); applied.push('KEYA_BASE_URL'); }
  if (process.env.KEYA_API_KEY) { cfg.apiKey = process.env.KEYA_API_KEY; applied.push('KEYA_API_KEY'); }
  if (model && process.env.KEYA_MODEL) { cfg.model = process.env.KEYA_MODEL; applied.push('KEYA_MODEL'); }
  return applied;
}

// Peringatan baseURL http non-lokal (rendah-keamanan): apiKey + isi
// percakapan pergi plaintext. Lokal (localhost/127.0.0.1/::1) bebas.
function baseURLWarning(baseURL) {
  const u = String(baseURL || '');
  const m = u.match(/^http:\/\/([^\/:?#]+)/i);
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return null;
  return `⚠ Alamat API http non-lokal (${u}): API key dan isi percakapan terkirim tanpa enkripsi — pakai https bila provider mendukungnya.`;
}

// Provider contoh bawaan (temuan 3): config belum ada menghasilkan
// provider "default" berisi alamat/model contoh supaya bentuk config
// tetap utuh, tetapi itu BUKAN provider terkonfigurasi — tidak ada
// preset. Semua tampilan wajib memperlakukannya sebagai "belum ada
// provider", bukan provider active. Begitu salah satu field diubah
// pengguna (alamat/kunci/model), ia provider sungguhan.
function isPlaceholderProvider(name, p) {
  return name === 'default' && !!p &&
    String(p.baseURL || '').replace(/\/+$/, '') === DEFAULTS.baseURL &&
    !p.apiKey &&
    String(p.model || '') === DEFAULTS.model;
}
function configuredProviderNames(store) {
  const providers = (store && store.providers) || {};
  return Object.keys(providers).filter(n => !isPlaceholderProvider(n, providers[n]));
}
function hasConfiguredProvider(store) { return configuredProviderNames(store).length > 0; }

function loadConfig() {
  const store = loadStore();
  let name = store.activeProvider;
  if (process.env.KEYA_PROVIDER && hasOwn(store.providers, process.env.KEYA_PROVIDER)) name = process.env.KEYA_PROVIDER;
  const p = (name && hasOwn(store.providers, name) && store.providers[name]) || {};
  const cfg = {
    provider: name,
    activeProvider: name,
    providers: store.providers,
    baseURL: p.baseURL || DEFAULTS.baseURL,
    apiKey: p.apiKey || '',
    model: p.model || DEFAULTS.model,
    theme: store.theme || 'default',
    maxSteps: store.maxSteps || null, // null = tak terbatas (v0.64.0)
    stripReasoning: store.stripReasoning !== false,
    markdown: store.markdown !== false,
    webSearch: store.webSearch !== false,
    syntaxHighlight: store.syntaxHighlight !== false,
    treeDiff: store.treeDiff !== false,
    treeDiffLines: store.treeDiffLines != null ? store.treeDiffLines : DEFAULT_TREE_DIFF_LINES,
    // Live Trace (v0.56.0): aktivitas terlihat saat terjadi; bawaan on di TTY.
    liveTrace: store.liveTrace !== false,
    checkpointAuto: store.checkpointAuto !== false,
    trustProject: store.trustProject !== false,
    autoCompact: store.autoCompact !== false,
    retryMax: store.retryMax,
    retryBaseMs: store.retryBaseMs,
    envAllow: store.envAllow,
    // Pemberitahuan versi baru (v0.32.1): bawaan nyala, cek npm maks
    // sekali sehari di latar REPL; matikan updateCheck:false di config
    // atau KEYA_UPDATE_CHECK=0.
    updateCheck: store.updateCheck !== false,
    // Ketahanan jaringan (v0.33.0): cadangan failover berurutan,
    // budget token session (null = mati), antre offline REPL.
    fallbackProviders: normalizeFallbackProviders(store.fallbackProviders),
    tokenBudget: normalizeTokenBudget(store.tokenBudget),
    offlineQueue: store.offlineQueue !== false,
    // Probe status provider (v0.35.0): satu GET /models hemat saat
    // startup/ganti provider untuk titik status header; false di
    // config atau KEYA_PROVIDER_PROBE=0 mematikan (titik jujur
    // "unknown" sampai request nyata pertama).
    providerProbe: store.providerProbe !== false,
    // Mode swarm otomatis (v0.36.0): mati secara bawaan; /swarm
    // menyalakan + menyimpan, env KEYA_SWARM menang saat start.
    swarm: normalizeSwarm(store.swarm),
    // Saran compact advisor (v0.39.0, kini /compact advisor):
    // saran-manual nyala bawaan, tidak memadatkan sendiri.
    memoryLite: normalizeMemoryLite(store.memoryLite),
    // Combo models (v0.62.0): daftar combo + yang active. Bila
    // active dan ada anggota yang bisa dipakai, provider/model
    // efektif awal = anggota pertama yang bisa dipakai (header,
    // probe, context window jujur); rantai request dihitung
    // transport dari combo-nya. Env KEYA_MODEL/KEYA_PROVIDER
    // menang atas combo session ini (temuan 61) — combo tersimpan
    // tidak didelete, hanya tidak dipakai, dan disebut di /combo.
    combos: require('./combo').normalizeCombos(store.combos),
    activeCombo: null,
    comboEnvBlocked: null,
    _comboState: { nextIndex: 0, lastServed: null },
    params: normalizeProviderParams(p),
    gzipRequest: p.gzipRequest === true,
  };
  if (store.activeCombo && hasOwn(cfg.combos, store.activeCombo)) {
    if (process.env.KEYA_MODEL || process.env.KEYA_PROVIDER) {
      cfg.comboEnvBlocked = store.activeCombo;
    } else {
      cfg.activeCombo = store.activeCombo;
      const comboLib = require('./combo');
      const usable = comboLib.usableMembers(cfg, cfg.combos[cfg.activeCombo]);
      if (usable.length) {
        const first = comboLib.cfgForMember(cfg, usable[0]);
        cfg.provider = first.provider;
        cfg.baseURL = first.baseURL;
        cfg.apiKey = first.apiKey;
        cfg.model = first.model;
        cfg.params = first.params;
        cfg.gzipRequest = first.gzipRequest === true;
        name = first.provider;
      }
    }
  }
  applyEnvOverrides(cfg);
  if (process.env.KEYA_THEME && normalizeThemeName(process.env.KEYA_THEME)) cfg.theme = normalizeThemeName(process.env.KEYA_THEME);
  const envSteps = normalizeMaxSteps(process.env.KEYA_MAX_STEPS);
  if (envSteps) cfg.maxSteps = envSteps;
  if (process.env.KEYA_STRIP_REASONING === '0') cfg.stripReasoning = false;
  else if (process.env.KEYA_STRIP_REASONING === '1') cfg.stripReasoning = true;
  if (process.env.KEYA_MARKDOWN === '0') cfg.markdown = false;
  else if (process.env.KEYA_MARKDOWN === '1') cfg.markdown = true;
  if (process.env.KEYA_WEB_SEARCH === '0') cfg.webSearch = false;
  else if (process.env.KEYA_WEB_SEARCH === '1') cfg.webSearch = true;
  if (process.env.KEYA_SYNTAX === '0') cfg.syntaxHighlight = false;
  else if (process.env.KEYA_SYNTAX === '1') cfg.syntaxHighlight = true;
  if (process.env.KEYA_TREE_DIFF === '0') cfg.treeDiff = false;
  else if (process.env.KEYA_TREE_DIFF === '1') cfg.treeDiff = true;
  if (process.env.KEYA_LIVE === '0') cfg.liveTrace = false;
  else if (process.env.KEYA_LIVE === '1') cfg.liveTrace = true;
  if (process.env.KEYA_CHECKPOINT_AUTO === '0') cfg.checkpointAuto = false;
  else if (process.env.KEYA_CHECKPOINT_AUTO === '1') cfg.checkpointAuto = true;
  if (process.env.KEYA_TRUST_PROJECT === '0') cfg.trustProject = false;
  else if (process.env.KEYA_TRUST_PROJECT === '1') cfg.trustProject = true;
  if (process.env.KEYA_UPDATE_CHECK === '0') cfg.updateCheck = false;
  else if (process.env.KEYA_UPDATE_CHECK === '1') cfg.updateCheck = true;
  // Env retry menang atas config (agent.js reading cfg lebih dulu).
  const envRetryMax = normalizeRetryMax(process.env.KEYA_RETRY_MAX);
  if (envRetryMax !== undefined) cfg.retryMax = envRetryMax;
  const envRetryBase = normalizeRetryBaseMs(process.env.KEYA_RETRY_BASE_MS);
  if (envRetryBase !== undefined) cfg.retryBaseMs = envRetryBase;
  // Env ketahanan jaringan menang atas config: daftar cadangan pisah
  // koma (kosong = tanpa cadangan), budget 0 = mati, antre 0/1.
  if (process.env.KEYA_FALLBACK_PROVIDERS !== undefined) {
    cfg.fallbackProviders = normalizeFallbackProviders(process.env.KEYA_FALLBACK_PROVIDERS);
  }
  if (process.env.KEYA_TOKEN_BUDGET !== undefined && process.env.KEYA_TOKEN_BUDGET !== '') {
    cfg.tokenBudget = normalizeTokenBudget(process.env.KEYA_TOKEN_BUDGET);
  }
  if (process.env.KEYA_OFFLINE_QUEUE === '0') cfg.offlineQueue = false;
  else if (process.env.KEYA_OFFLINE_QUEUE === '1') cfg.offlineQueue = true;
  if (process.env.KEYA_PROVIDER_PROBE === '0') cfg.providerProbe = false;
  else if (process.env.KEYA_PROVIDER_PROBE === '1') cfg.providerProbe = true;
  if (process.env.KEYA_SWARM === '0') cfg.swarm = { ...cfg.swarm, enabled: false };
  else if (process.env.KEYA_SWARM === '1') cfg.swarm = { ...cfg.swarm, enabled: true };
  if (process.env.KEYA_SWARM_MAX_AGENTS !== undefined && process.env.KEYA_SWARM_MAX_AGENTS !== '') {
    cfg.swarm = normalizeSwarm({ enabled: cfg.swarm.enabled, maxAgents: process.env.KEYA_SWARM_MAX_AGENTS });
  }
  // envAllow config digabung ke KEYA_ENV_ALLOW supaya penyaring env
  // proses anak (lib/env.js) melihatnya tanpa reading config sendiri.
  if (cfg.envAllow && cfg.envAllow.length) {
    const existing = String(process.env.KEYA_ENV_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean);
    process.env.KEYA_ENV_ALLOW = [...new Set([...existing, ...cfg.envAllow])].join(',');
  }
  cfg.contextWindow = resolveContextWindow(cfg); // snapshot awal; /context resolve ulang (model bisa ganti)
  cfg.baseURL = String(cfg.baseURL).replace(/\/+$/, '');
  // Sesudah env override: placeholder contoh yang disentuh env adalah
  // konfigurasi sungguhan; placeholder utuh = belum ada provider.
  cfg.providerConfigured = !!name &&
    !isPlaceholderProvider(name, { baseURL: cfg.baseURL, apiKey: cfg.apiKey, model: cfg.model });
  cfg.baseURLWarning = baseURLWarning(cfg.baseURL);
  return cfg;
}

function publicConfig(cfg) {
  const providers = {};
  for (const [n, p] of Object.entries(cfg.providers || {})) {
    if (isPlaceholderProvider(n, p)) continue; // contoh, bukan provider terkonfigurasi
    setOwn(providers, n, { baseURL: p.baseURL, model: p.model, apiKey: maskKey(p.apiKey), ...normalizeProviderParams(p) });
    if (p.gzipRequest === true) providers[n].gzipRequest = true;
    if (normalizeContextWindow(p.contextWindow)) providers[n].contextWindow = normalizeContextWindow(p.contextWindow);
    if (p.contextWindows && typeof p.contextWindows === 'object') providers[n].contextWindows = p.contextWindows;
  }
  return {
    activeProvider: cfg.providerConfigured === false ? null : cfg.provider,
    providers, theme: cfg.theme || 'default', trustProject: cfg.trustProject !== false,
    fallbackProviders: normalizeFallbackProviders(cfg.fallbackProviders),
    tokenBudget: normalizeTokenBudget(cfg.tokenBudget),
    offlineQueue: cfg.offlineQueue !== false,
    providerProbe: cfg.providerProbe !== false,
    swarm: normalizeSwarm(cfg.swarm),
    memoryLite: normalizeMemoryLite(cfg.memoryLite),
    combos: require('./combo').normalizeCombos(cfg.combos),
    activeCombo: cfg.activeCombo || null,
  };
}

module.exports = { KNOWN_FIELDS, normalizeRetryMax, normalizeRetryBaseMs, normalizeEnvAllow, normalizeFallbackProviders, normalizeTokenBudget, normalizeProviderParams, providerParamsProblems, providerParamsFor, gzipRequestFor, loadConfig, isPlaceholderProvider, configuredProviderNames, hasConfiguredProvider, loadStore, saveStore, isReservedProviderName, providerNameError, persistProviderModel, persistActiveProvider, persistProviderSelection, publicConfig, maskKey, ConfigError, KEYA_DIR, CONFIG_PATH, SESSIONS_DIR, DEFAULTS, THEME_NAMES, normalizeMaxSteps, DEFAULT_TREE_DIFF_LINES, normalizeTreeDiffLines, normalizeContextWindow, resolveContextWindow, applyEnvOverrides, baseURLWarning };
