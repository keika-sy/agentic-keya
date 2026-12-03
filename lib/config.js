'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEYA_DIR = path.join(os.homedir(), '.keya');
const CONFIG_PATH = path.join(KEYA_DIR, 'config.json');
const SESSIONS_DIR = path.join(KEYA_DIR, 'sessions');

const DEFAULTS = {
  baseURL: 'http://127.0.0.1:20128/v1',
  apiKey: '',
  model: 'cpa/kilo-auto/free',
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
  if (backup && fs.existsSync(CONFIG_PATH)) fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bak');
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
  tightenPerms(); // writeFileSync mode hanya berlaku saat file dibuat — chmod memastikan yang lama ikut ketat
}

// Store v2: { activeProvider, providers: { nama: {baseURL, apiKey, model, models?} }, theme, notify? }
// providers diteruskan apa adanya (field ekstra per provider seperti
// models[] hasil fetch /models ikut tersimpan). notify: boolean eksplisit
// dari /notify; undefined = otomatis (ON hanya bila termux-notification ada).
// Config lama flat {baseURL, apiKey, model} dimigrasi otomatis (+ backup .bak).
const THEME_NAMES = ['default', 'matrix', 'mono', 'sunset'];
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
    };
  }
  if (raw && (raw.baseURL || raw.apiKey || raw.model)) {
    const p = { ...DEFAULTS, ...raw };
    const name = /9router/i.test(p.baseURL || '') ? '9router' : 'default';
    const store = { activeProvider: name, providers: { [name]: { baseURL: p.baseURL, apiKey: p.apiKey || '', model: p.model } }, theme: 'default' };
    writeStore(store, true); // backup config lama ke config.json.bak dulu
    return store;
  }
  return { activeProvider: '9router', providers: { '9router': { ...DEFAULTS } }, theme: 'default' };
}

function saveStore(store) { writeStore(store, false); }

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
  };
  if (process.env.KEYA_BASE_URL) cfg.baseURL = process.env.KEYA_BASE_URL;
  if (process.env.KEYA_API_KEY) cfg.apiKey = process.env.KEYA_API_KEY;
  if (process.env.KEYA_MODEL) cfg.model = process.env.KEYA_MODEL;
  if (process.env.KEYA_THEME && THEME_NAMES.includes(process.env.KEYA_THEME)) cfg.theme = process.env.KEYA_THEME;
  cfg.baseURL = String(cfg.baseURL).replace(/\/+$/, '');
  return cfg;
}

function publicConfig(cfg) {
  const providers = {};
  for (const [n, p] of Object.entries(cfg.providers || {})) {
    providers[n] = { baseURL: p.baseURL, model: p.model, apiKey: maskKey(p.apiKey) };
  }
  return { activeProvider: cfg.provider, providers, theme: cfg.theme || 'default' };
}

module.exports = { loadConfig, loadStore, saveStore, publicConfig, maskKey, KEYA_DIR, CONFIG_PATH, SESSIONS_DIR, DEFAULTS, THEME_NAMES };
