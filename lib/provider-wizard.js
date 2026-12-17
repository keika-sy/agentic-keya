'use strict';
// Alur wizard provider interaktif (v0.13.0) di atas PromptSession.
// Dipisah dari bin/keya.js supaya bisa dites end-to-end dengan stream
// palsu + fetchModels mock. Penyimpanan config tetap urusan pemanggil —
// fungsi di sini hanya mengumpulkan nilai (atau {cancelled:true}).
const ui = require('./ui');
const { C } = ui;
const { PromptSession } = require('./prompt');

const PRESETS = [
  ['9Router publik', 'https://9router.example.com/v1'],
  ['9Router lokal', 'http://127.0.0.1:20128/v1'],
  ['Nulla', 'https://nulla.us.ci/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
  ['Manual', ''],
];

function promptFrame(label) {
  return ui.boxEnabled() ? { label, width: ui.boxWidth() } : null;
}

// Kumpulkan {name, baseURL, apiKey, model, fetchedModels} secara interaktif.
// init: nilai yang sudah diketahui (dari flag) — langkahnya dilewati.
// Esc/Ctrl+C di langkah mana pun melempar CancelError (tidak ada yang
// disimpan pemanggil). session/fetchModels/log bisa disuntik untuk test.
async function providerAddInteractive(store, init, deps = {}) {
  const fetchModels = deps.fetchModels;
  const log = deps.log || console.log;
  const session = deps.session || new PromptSession({ frame: promptFrame('provider') });
  let { name, baseURL, apiKey, model } = init;
  let fetchedModels = null;
  try {
    if (!name) {
      name = (await session.textInput({
        label: 'Nama provider',
        validate: v => (v.trim() ? null : 'nama tidak boleh kosong'),
      })).trim();
    }
    if (store.providers[name]) {
      const timpa = await session.selectList({
        title: `Provider "${name}" sudah ada — timpa?`,
        items: [{ label: 'Tidak, batalkan', value: false }, { label: 'Ya, timpa', value: true }],
      });
      if (!timpa) return { cancelled: true };
    }
    if (!baseURL) {
      const preset = await session.selectList({
        title: 'Preset baseURL',
        items: PRESETS.map(([label, url]) => ({ label, value: url, hint: url || '(isi manual)' })),
      });
      baseURL = (await session.textInput({
        label: 'baseURL',
        initial: preset,
        validate: v => (v.trim() ? null : 'baseURL tidak boleh kosong'),
      })).trim();
    }
    if (apiKey === undefined) {
      apiKey = await session.textInput({ label: 'apiKey (boleh kosong)', mask: true });
    }
    // Langkah model bisa diulang dari ringkasan ("Ubah model").
    for (;;) {
      if (!model) {
        const cara = await session.selectList({
          title: 'Model',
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
            log('Gagal ambil model: ' + e.message + ' — isi manual.');
            fetchedModels = null;
          }
          if (fetchedModels && fetchedModels.length) {
            model = await session.filterSelect({ title: 'Pilih model', items: fetchedModels });
          } else {
            if (fetchedModels) log('(provider tidak mengembalikan model — isi manual)');
            fetchedModels = null;
          }
        }
        if (!model) {
          model = (await session.textInput({
            label: 'Model',
            validate: v => (v.trim() ? null : 'model tidak boleh kosong'),
          })).trim();
        }
      }
      const aksi = await session.selectList({
        title: 'Ringkasan',
        items: [
          { label: 'Simpan', value: 'save', hint: `${name} · ${String(baseURL).replace(/\/+$/, '')} · ${model} · key ${apiKey ? 'ter-set (***)' : 'kosong'}` },
          { label: 'Ubah model', value: 'model' },
          { label: 'Batal', value: 'cancel' },
        ],
      });
      if (aksi === 'save') break;
      if (aksi === 'cancel') return { cancelled: true };
      model = null; // 'model': ulang langkah model saja
    }
    return { name, baseURL, apiKey, model, fetchedModels };
  } finally {
    if (!deps.session) session.close();
  }
}

// Pilih provider tersimpan pakai panah (provider use/remove tanpa argumen).
async function pickProviderInteractive(store, title, deps = {}) {
  const session = deps.session || new PromptSession({ frame: promptFrame('provider') });
  try {
    const names = Object.keys(store.providers);
    return await session.selectList({
      title,
      items: names.map(n => ({
        label: n + (n === store.activeProvider ? ' *' : ''),
        value: n,
        hint: store.providers[n].model,
      })),
      initial: Math.max(0, names.indexOf(store.activeProvider)),
    });
  } finally {
    if (!deps.session) session.close();
  }
}

module.exports = { PRESETS, providerAddInteractive, pickProviderInteractive, promptFrame };
