'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEYA_DIR = path.join(os.homedir(), '.keya');
const CONFIG_PATH = path.join(KEYA_DIR, 'config.json');
const SESSIONS_DIR = path.join(KEYA_DIR, 'sessions');

const DEFAULTS = {
  baseURL: 'https://api.example.com/v1',
  apiKey: '',
  model: 'nama-model',
};

// File tidak ada (ENOENT) -> null (default wajar). File ADA tapi rusak /
// gagal dibaca -> BERHENTI dengan error jelas, JANGAN diam-diam pakai
// default (dan jangan sampai tertimpa simpan berikutnya).
function configFatal(why) {
  console.error(`✗ Config rusak di ~/.keya/config.json: ${why} — perbaiki atau hapus file itu. Config tidak diubah.`);
  process.exit(1);
}
function readRaw() {
  let txt;
  try { txt = fs.readFileSync(CONFIG_PATH, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return null;
    configFatal('gagal dibaca: ' + (e && e.message ? e.message : e));
  }
  try { return JSON.parse(txt); }
  catch (e) { configFatal('JSON tidak valid: ' + e.message); }
  return null;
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

function writeStore(store, backup = false) {
  fs.mkdirSync(KEYA_DIR, { recursive: true, mode: 0o700 });
  // Tulis atomik (v0.24.8): file sementara 0600 di direktori yang sama,
  // lalu rename menimpa config — gagal di tengah jalan tidak meninggalkan
  // config setengah tertulis. Symlink config diikuti ke target aslinya.
  let target = CONFIG_PATH;
  try { if (fs.existsSync(CONFIG_PATH)) target = fs.realpathSync(CONFIG_PATH); } catch {}
  if (backup && fs.existsSync(target)) fs.copyFileSync(target, target + '.bak');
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
// dari /notify; undefined = otomatis (ON hanya bila termux-notification ada).
// maxSteps (v0.15.0): batas langkah model per giliran, default 50 (dulu 25
// tetap), diatur via /steps; env KEYA_MAX_STEPS meng-override saat load.
// stripReasoning (v0.15.0): saring blok <think>/<thinking>/<reasoning> yang
// bocor ke content; default ON, matikan dengan false di config /
// KEYA_STRIP_REASONING=0.
// markdown (v0.16.0): render markdown penuh di jawaban assistant (mode
// simpel + dashboard); default ON, matikan via /markdown off, false di
// config, atau KEYA_MARKDOWN=0 (kembali highlight ringan lama).
// webSearch (v0.19.0): tool web_search/web_fetch; default ON, matikan
// dengan false di config atau KEYA_WEB_SEARCH=0 (tool hilang dari daftar).
// syntaxHighlight (v0.20.0): syntax highlighting blok kode + diff; default
// ON, matikan via /syntax off, false di config, atau KEYA_SYNTAX=0.
// treeDiff (v0.21.0): isi baris berubah tampil sebagai mini-diff di bawah
// anak "+n −n baris" tree eksekusi; default ON (TTY saja, pipa hitungan
// saja), matikan via /treediff off, false di config, atau KEYA_TREE_DIFF=0.
// treeDiffLines: maks baris berubah yang ditampilkan (default 10, 0 = mati,
// maks 100), sisanya diringkas penanda "… +N baris lain".
// checkpointAuto (v0.25.0): checkpoint otomatis sesudah giliran yang
// mengubah >3 file atau >500 baris; default ON, matikan dengan false di
// config atau KEYA_CHECKPOINT_AUTO=0.
// Config lama flat {baseURL, apiKey, model} dimigrasi otomatis (+ backup .bak).
const THEME_NAMES = ['default', 'matrix', 'mono', 'sunset'];
const DEFAULT_MAX_STEPS = 50;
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
  return normalizeContextWindow(p.contextWindow);
}
function loadStore() {
  tightenPerms(); // perbaiki izin file/dir lama yang longgar (R2)
  const raw = readRaw();
  if (raw && raw.providers && typeof raw.providers === 'object') {
    const names = Object.keys(raw.providers);
    return {
      activeProvider: raw.activeProvider && raw.providers[raw.activeProvider] ? raw.activeProvider : names[0] || null,
      providers: raw.providers,
      theme: THEME_NAMES.includes(raw.theme) ? raw.theme : 'default',
      notify: typeof raw.notify === 'boolean' ? raw.notify : undefined,
      maxSteps: normalizeMaxSteps(raw.maxSteps) || undefined,
      stripReasoning: typeof raw.stripReasoning === 'boolean' ? raw.stripReasoning : undefined,
      markdown: typeof raw.markdown === 'boolean' ? raw.markdown : undefined,
      webSearch: typeof raw.webSearch === 'boolean' ? raw.webSearch : undefined,
      syntaxHighlight: typeof raw.syntaxHighlight === 'boolean' ? raw.syntaxHighlight : undefined,
      treeDiff: typeof raw.treeDiff === 'boolean' ? raw.treeDiff : undefined,
      treeDiffLines: normalizeTreeDiffLines(raw.treeDiffLines) ?? undefined,
      checkpointAuto: typeof raw.checkpointAuto === 'boolean' ? raw.checkpointAuto : undefined,
    };
  }
  if (raw && (raw.baseURL || raw.apiKey || raw.model)) {
    const p = { ...DEFAULTS, ...raw };
    const name = 'default';
    const store = { activeProvider: name, providers: { [name]: { baseURL: p.baseURL, apiKey: p.apiKey || '', model: p.model } }, theme: 'default' };
    writeStore(store, true); // backup config lama ke config.json.bak dulu
    return store;
  }
  return { activeProvider: 'default', providers: { default: { ...DEFAULTS } }, theme: 'default' };
}

function saveStore(store) { writeStore(store, false); }

// Persistensi pilihan REPL (v0.24.8): memilih model/provider di sesi
// harus tersimpan permanen ke config, bukan cuma di memori — dulu
// pilihan /model hilang saat keluar dan banner sesi berikut kembali
// menampilkan model lama. Field lain provider (baseURL/apiKey/models)
// tidak disentuh. Gagal menulis TIDAK melempar: pemanggil menampilkan
// peringatan jujur dan pilihan tetap berlaku untuk sesi ini.
function persistProviderModel(provider, model) {
  try {
    const store = loadStore();
    const p = provider && store.providers[provider];
    if (!p) return { saved: false, error: `provider "${provider || '-'}" tidak ada di config` };
    p.model = model;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: e && e.message ? e.message : String(e) };
  }
}

function persistActiveProvider(name) {
  try {
    const store = loadStore();
    if (!name || !store.providers[name]) return { saved: false, error: `provider "${name || '-'}" tidak ada di config` };
    store.activeProvider = name;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: e && e.message ? e.message : String(e) };
  }
}

function maskKey(k) { return k ? '*** (ter-set)' : '(kosong)'; }

function loadConfig() {
  const store = loadStore();
  let name = store.activeProvider;
  if (process.env.KEYA_PROVIDER && store.providers[process.env.KEYA_PROVIDER]) name = process.env.KEYA_PROVIDER;
  const p = (name && store.providers[name]) || {};
  const cfg = {
    provider: name,
    activeProvider: name,
    providers: store.providers,
    baseURL: p.baseURL || DEFAULTS.baseURL,
    apiKey: p.apiKey || '',
    model: p.model || DEFAULTS.model,
    theme: store.theme || 'default',
    maxSteps: store.maxSteps || DEFAULT_MAX_STEPS,
    stripReasoning: store.stripReasoning !== false,
    markdown: store.markdown !== false,
    webSearch: store.webSearch !== false,
    syntaxHighlight: store.syntaxHighlight !== false,
    treeDiff: store.treeDiff !== false,
    treeDiffLines: store.treeDiffLines != null ? store.treeDiffLines : DEFAULT_TREE_DIFF_LINES,
    checkpointAuto: store.checkpointAuto !== false,
  };
  if (process.env.KEYA_BASE_URL) cfg.baseURL = process.env.KEYA_BASE_URL;
  if (process.env.KEYA_API_KEY) cfg.apiKey = process.env.KEYA_API_KEY;
  if (process.env.KEYA_MODEL) cfg.model = process.env.KEYA_MODEL;
  if (process.env.KEYA_THEME && THEME_NAMES.includes(process.env.KEYA_THEME)) cfg.theme = process.env.KEYA_THEME;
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
  if (process.env.KEYA_CHECKPOINT_AUTO === '0') cfg.checkpointAuto = false;
  else if (process.env.KEYA_CHECKPOINT_AUTO === '1') cfg.checkpointAuto = true;
  cfg.contextWindow = resolveContextWindow(cfg); // snapshot awal; /context resolve ulang (model bisa ganti)
  cfg.baseURL = String(cfg.baseURL).replace(/\/+$/, '');
  return cfg;
}

function publicConfig(cfg) {
  const providers = {};
  for (const [n, p] of Object.entries(cfg.providers || {})) {
    providers[n] = { baseURL: p.baseURL, model: p.model, apiKey: maskKey(p.apiKey) };
    if (normalizeContextWindow(p.contextWindow)) providers[n].contextWindow = normalizeContextWindow(p.contextWindow);
    if (p.contextWindows && typeof p.contextWindows === 'object') providers[n].contextWindows = p.contextWindows;
  }
  return { activeProvider: cfg.provider, providers, theme: cfg.theme || 'default' };
}

module.exports = { loadConfig, loadStore, saveStore, persistProviderModel, persistActiveProvider, publicConfig, maskKey, KEYA_DIR, CONFIG_PATH, SESSIONS_DIR, DEFAULTS, THEME_NAMES, DEFAULT_MAX_STEPS, normalizeMaxSteps, DEFAULT_TREE_DIFF_LINES, normalizeTreeDiffLines, normalizeContextWindow, resolveContextWindow };
