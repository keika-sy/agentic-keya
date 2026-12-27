'use strict';
// Alur wizard provider interaktif (v0.13.0) di atas PromptSession.
// Dipisah dari bin/keya.js supaya bisa dites end-to-end dengan stream
// palsu + fetchModels mock. Penyimpanan config tetap urusan pemanggil —
// fungsi di sini hanya mengumpulkan nilai (atau {cancelled:true}).
// Label manusiawi (v0.31.1): "alamat API" + "kunci API", dengan nama
// field config (baseURL/apiKey) disebut sekali sebagai padanan.
// Ringkasan akhir bisa mengoreksi tiap field tanpa mengulang dari awal.
const ui = require('./ui');
const { C } = ui;
const { PromptSession } = require('./prompt');
const { providerNameError, configuredProviderNames } = require('./config');
const copy = require('./copy');

const BASE_URL_EXAMPLE = 'https://api.example.com/v1';

function validateBaseURL(value) {
  const text = String(value || '').trim();
  if (!text) return `Alamat API tidak boleh kosong — isi alamat endpoint OpenAI-compatible (baseURL), mis. ${BASE_URL_EXAMPLE}`;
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

// Kumpulkan {name, baseURL, apiKey, model, fetchedModels} secara interaktif.
// init: nilai yang sudah diketahui (dari flag) — langkahnya dilewati,
// tetapi tetap bisa dikoreksi dari ringkasan. Esc/Ctrl+C di langkah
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
    label: 'Nama provider',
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
        { label: 'Tidak, batalkan', value: false, hint: 'provider lama tidak berubah' },
        { label: 'Ya, timpa provider', value: true, hint: 'nilai lama diganti, tidak bisa dibatalkan' },
      ],
    });
    if (timpa) overwriteConfirmedFor = name;
    return timpa;
  };
  const askBaseURL = async () => (await session.textInput({
    label: 'Alamat API (baseURL)',
    initial: baseURL || '',
    hint: `Alamat endpoint OpenAI-compatible dari provider, mis. ${BASE_URL_EXAMPLE}`,
    validate: validateBaseURL,
  })).trim();
  const askApiKey = async () => session.textInput({
    label: 'Kunci API (apiKey, boleh kosong)',
    mask: true,
    hint: 'Kunci dari provider; tampil sebagai • dan tidak pernah dicetak',
  });
  const askModel = async () => {
    const cara = await session.selectList({
      title: 'Model (model yang dipakai di provider ini)',
      items: [
        { label: '↻ Ambil daftar model dari provider', value: 'fetch' },
        { label: 'Ketik nama model manual', value: 'manual' },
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
        return session.filterSelect({ title: 'Pilih model', items: fetchedModels });
      }
      if (fetchedModels) log('(provider tidak mengembalikan model — isi nama model manual)');
      fetchedModels = null;
    }
    return (await session.textInput({
      label: 'Nama model',
      hint: 'Persis seperti nama model di provider',
      validate: v => (v.trim() ? null : 'Nama model tidak boleh kosong'),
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
    // Ringkasan: koreksi per field, kembali ke ringkasan yang sama.
    for (;;) {
      const aksi = await session.selectList({
        title: 'Ringkasan provider — periksa sebelum simpan',
        items: [
          { label: 'Simpan provider', value: 'save', hint: `${name} · ${String(baseURL).replace(/\/+$/, '')} · ${model} · kunci ${apiKey ? 'terisi (***)' : 'kosong'}` },
          { label: 'Ubah nama provider', value: 'name', hint: name },
          { label: 'Ubah alamat API', value: 'baseURL', hint: String(baseURL).replace(/\/+$/, '') },
          { label: 'Ubah kunci API', value: 'apiKey', hint: apiKey ? 'terisi (***)' : 'kosong' },
          { label: 'Ubah model', value: 'model', hint: model },
          { label: 'Batal', value: 'cancel', hint: 'tidak ada yang tersimpan' },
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

// Pilih provider tersimpan pakai panah (provider use/remove tanpa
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
