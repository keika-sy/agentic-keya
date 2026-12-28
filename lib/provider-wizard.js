'use strict';
// Alur wizard provider interactive (v0.13.0) di atas PromptSession.
// Dipisah dari bin/keya.js supaya bisa dites end-to-end dengan stream
// palsu + fetchModels mock. Penyimpanan config tetap urusan pemanggil —
// fungsi di sini hanya mengumpulkan nilai (atau {cancelled:true}).
// Label manusiawi (v0.31.1): "API URL" + "API key", dengan nama
// field config (baseURL/apiKey) disebut sekali sebagai padanan.
// Overview akhir bisa mengoreksi tiap field tanpa mengulang dari awal.
const ui = require('./ui');
const { C } = ui;
const { PromptSession } = require('./prompt');
const { providerNameError, configuredProviderNames } = require('./config');
const copy = require('./copy');

const BASE_URL_EXAMPLE = 'https://api.example.com/v1';

function validateBaseURL(value) {
  const text = String(value || '').trim();
  if (!text) return `Alamat API tidak boleh empty — isi alamat endpoint OpenAI-compatible (baseURL), mis. ${BASE_URL_EXAMPLE}`;
  let url;
  try { url = new URL(text); } catch {
    return `Alamat API harus URL http:// atau https:// yang valid (baseURL), mis. ${BASE_URL_EXAMPLE}`;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    return `Alamat API harus URL http:// atau https:// yang valid (baseURL), mis. ${BASE_URL_EXAMPLE}`;
  }
  return null;
}

function promptFrame(label) {
  return ui.boxEnabled() ? { label, width: ui.boxWidth() } : null;
}

// Kumpulkan {name, baseURL, apiKey, model, fetchedModels} secara interactive.
// init: nilai yang sudah diketahui (dari flag) — steps-nya dilewati,
// tetapi tetap bisa dikoreksi dari ringkasan. Esc/Ctrl+C di steps
// mana pun melempar CancelError (tidak ada yang disimpan pemanggil).
// session/fetchModels/log bisa disuntik untuk test.
async function providerAddInteractive(store, init, deps = {}) {
  const fetchModels = deps.fetchModels;
  const rawLog = deps.log || console.log;
  const log = (text) => rawLog(ui.wrapBlock(text)); // temuan 9: catatan menu/wizard terbungkus lebar terminal
  const session = deps.session || new PromptSession({ frame: promptFrame('provider') });
  let { name, baseURL, apiKey, model } = init;
  let fetchedModels = null;
  let overwriteConfirmedFor = null;
  const askName = async (initial) => (await session.textInput({
    label: 'Provider name',
    initial: initial || '',
    hint: 'Nama bebas untuk layanan ini, mis. provider-saya',
    validate: v => providerNameError(v.trim()),
  })).trim();
  const confirmOverwrite = async () => {
    if (!Object.prototype.hasOwnProperty.call(store.providers, name)) return true;
    if (overwriteConfirmedFor === name) return true;
    const timpa = await session.selectList({
      title: `Provider "${name}" sudah ada — timpa alamat, kunci, dan modelnya?`,
      items: [
        { label: 'No, cancel', value: false, hint: 'provider lama tidak berubah' },
        { label: 'Yes, overwrite', value: true, hint: 'nilai lama diganti, tidak bisa dibatalkan' },
      ],
    });
    if (timpa) overwriteConfirmedFor = name;
    return timpa;
  };
  const askBaseURL = async () => (await session.textInput({
    label: 'API URL (baseURL)',
    initial: baseURL || '',
    hint: `Alamat endpoint OpenAI-compatible dari provider, mis. ${BASE_URL_EXAMPLE}`,
    validate: validateBaseURL,
  })).trim();
  const askApiKey = async () => session.textInput({
    label: 'API key (apiKey, optional)',
    mask: true,
    hint: 'Kunci dari provider; tampil sebagai • dan tidak pernah dicetak',
  });
  const askModel = async () => {
    const cara = await session.selectList({
      title: 'Model',
      items: [
        { label: '↻ Fetch models', value: 'fetch' },
        { label: 'Type model name', value: 'manual' },
      ],
    });
    if (cara === 'fetch') {
      log(C.dim('Mengambil daftar model dari provider…'));
      try {
        fetchedModels = await fetchModels({ baseURL, apiKey: apiKey || '' });
      } catch (e) {
        log('Gagal ambil daftar model: ' + e.message + ' — isi nama model manual.');
        fetchedModels = null;
      }
      if (fetchedModels && fetchedModels.length) {
        return session.filterSelect({ title: 'Select model', items: fetchedModels });
      }
      if (fetchedModels) log('(provider tidak mengembalikan model — isi nama model manual)');
      fetchedModels = null;
    }
    return (await session.textInput({
      label: 'Model name',
      hint: 'Persis seperti nama model di provider',
      validate: v => (v.trim() ? null : 'Model name tidak boleh empty'),
    })).trim();
  };
  try {
    log(C.dim(copy.PROVIDER_MODEL_GLOSS));
    if (!name) name = await askName('');
    if (providerNameError(name)) return { cancelled: true };
    if (!(await confirmOverwrite())) return { cancelled: true };
    if (!baseURL || validateBaseURL(baseURL)) baseURL = await askBaseURL();
    if (apiKey === undefined) apiKey = await askApiKey();
    if (!model) model = await askModel();
    // Overview: koreksi per field, kembali ke ringkasan yang sama.
    for (;;) {
      const aksi = await session.selectList({
        title: 'Review before save',
        items: [
          { label: 'Save provider', value: 'save', hint: `${name} · ${String(baseURL).replace(/\/+$/, '')} · ${model} · key ${apiKey ? 'set (***)' : 'empty'}` },
          { label: 'Edit name', value: 'name', hint: name },
          { label: 'Edit API URL', value: 'baseURL', hint: String(baseURL).replace(/\/+$/, '') },
          { label: 'Edit API key', value: 'apiKey', hint: apiKey ? 'set (***)' : 'empty' },
          { label: 'Edit model', value: 'model', hint: model },
          { label: 'Cancel', value: 'cancel', hint: 'tidak ada yang tersimpan' },
        ],
      });
      if (aksi === 'save') break;
      if (aksi === 'cancel') return { cancelled: true };
      if (aksi === 'name') {
        name = await askName(name);
        if (!(await confirmOverwrite())) return { cancelled: true };
      } else if (aksi === 'baseURL') {
        baseURL = await askBaseURL();
        fetchedModels = null; // daftar lama milik alamat lama
      } else if (aksi === 'apiKey') {
        apiKey = await askApiKey();
      } else if (aksi === 'model') {
        model = await askModel();
      }
    }
    return { name, baseURL, apiKey, model, fetchedModels };
  } finally {
    if (!deps.session) session.close();
  }
}

// Select provider tersimpan pakai panah (provider use/remove tanpa
// argumen). Provider contoh bawaan tidak pernah tampil sebagai pilihan.
async function pickProviderInteractive(store, title, deps = {}) {
  const session = deps.session || new PromptSession({ frame: promptFrame('provider') });
  try {
    const names = configuredProviderNames(store);
    return await session.selectList({
      title,
      items: names.map(n => ({
        label: n,
        value: n,
        active: n === store.activeProvider,
        hint: store.providers[n].model,
      })),
      initial: Math.max(0, names.indexOf(store.activeProvider)),
    });
  } finally {
    if (!deps.session) session.close();
  }
}

module.exports = { BASE_URL_EXAMPLE, validateBaseURL, providerAddInteractive, pickProviderInteractive, promptFrame };
