'use strict';
// Provider/model/tema session (dipisah dari bin/keya.js, v0.32.0):
// persist setting, ganti tema/provider/model, katalog + picker
// model lintas provider, muat skill manual, resolve picker pipa.
const fs = require('fs');
const path = require('path');
const { loadStore, saveStore, persistActiveProvider, persistProviderSelection, configuredProviderNames, isPlaceholderProvider, applyEnvOverrides, normalizeProviderParams } = require('./config');
const { fetchModels } = require('./agent');
const ui = require('./ui');
const { C } = ui;
const skillsLib = require('./skills');
const copy = require('./copy');
const providerStatus = require('./provider-status');
const comboLib = require('./combo');
const { notifyEnabled } = require('./notify');
const { doResumeSession, deleteSession, deleteAllSessions, listSessions } = require('./cli-session');
const { cutWord } = require('./brief');
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

// --- Tema & provider: dipakai slash langsung maupun picker bernomor ---
// Simpan satu field preferensi ke config (temuan 41): klaim "tersimpan"
// hanya bila tulis benar-benar berhasil; failed = peringatan jujur +
// berlaku session ini saja (pola sama seperti applyModel/switchProvider).
function persistSetting(key, value) {
  try {
    const store = loadStore(false);
    store[key] = value;
    saveStore(store);
    return 'tersimpan di config';
  } catch (e) {
    return `⚠ tidak tersimpan ke config (${copy.humanError(e)}) — berlaku session ini saja`;
  }
}
// Env boolean hanya persis '0'/'1' yang berlaku (temuan 51); nilai lain
// diabaikan config, jadi catatan "dari env" pun hanya untuk 0/1.
const envBoolSet = (name) => process.env[name] === '0' || process.env[name] === '1';
const envNote = (name) => envBoolSet(name) ? ` (catatan: env ${name} session ini tetap menang saat start berikut)` : '';
const envFrom = (name) => envBoolSet(name) ? ` (dari env ${name})` : '';

// --- /tampilan (v0.63.0): satu picker untuk header/markdown/syntax/
// treediff/full/notify yang dulu slash sendiri-sendiri. Toggle
// menyimpan config yang sama persis seperti slash lamanya
// (markdown/syntaxHighlight/treeDiff/notify); header + full aksi.
const TAMPILAN_TOGGLES = {
  markdown: {
    cfgKey: 'markdown', configKey: 'markdown', env: 'KEYA_MARKDOWN',
    label: 'markdown — render markdown penuh di jawaban terminal',
    onText: 'render markdown penuh active', offText: 'mati (tampilan lama)',
  },
  syntax: {
    cfgKey: 'syntaxHighlight', configKey: 'syntaxHighlight', env: 'KEYA_SYNTAX',
    label: 'syntax — syntax highlighting blok kode + diff',
    onText: 'syntax highlighting blok kode + diff active', offText: 'mati (kode polos)',
  },
  treediff: {
    cfgKey: 'treeDiff', configKey: 'treeDiff', env: 'KEYA_TREE_DIFF',
    label: 'treediff — mini-diff isi lines berubah di tree eksekusi',
    onText: 'mini-diff isi lines berubah di tree eksekusi active',
    offText: 'mati (hitungan +n \u2212n saja)',
  },
  notify: {
    cfgKey: null, configKey: 'notify', env: 'KEYA_NOTIFY',
    label: 'notify — notifikasi Termux sesudah giliran done',
    onText: 'notifikasi active', offText: 'notifikasi mati',
  },
};
function tampilanToggleOn(ctx, key) {
  if (key === 'notify') return notifyEnabled(loadStore(false).notify);
  return ctx.cfg[TAMPILAN_TOGGLES[key].cfgKey] !== false;
}
function tampilanItems(ctx) {
  return [
    { key: 'header', label: 'header — tampilkan header ringkas satu lines', hint: 'Enter tampilkan', action: true },
    ...Object.keys(TAMPILAN_TOGGLES).map(key => ({
      key, label: TAMPILAN_TOGGLES[key].label,
      on: tampilanToggleOn(ctx, key),
      hint: (tampilanToggleOn(ctx, key) ? 'active' : 'mati') + ' · Enter ' + (tampilanToggleOn(ctx, key) ? 'matikan' : 'nyalakan'),
    })),
    { key: 'full', label: 'full — diff perubahan terakhir tampil penuh', hint: 'Enter tampilkan (sama seperti /expand)', action: true },
  ];
}
function tampilanStatusText(ctx) {
  const lines = ['[tampilan] status saat ini:'];
  for (const item of tampilanItems(ctx)) {
    lines.push(item.action
      ? `  ${item.label}`
      : `  ${item.label}: ${item.on ? 'active (on)' : 'mati (off)'}${envFrom(TAMPILAN_TOGGLES[item.key].env)}`);
  }
  lines.push('Ubah: /tampilan markdown off · /tampilan syntax on · /tampilan treediff on|off · /tampilan notify on|off');
  lines.push('Aksi: /tampilan header · /tampilan full [file]. Di terminal, /tampilan tanpa argumen opening picker toggle.');
  return lines.join('\n');
}
function applyUIToggle(ctx, key, value) {
  const def = TAMPILAN_TOGGLES[key];
  const on = value == null ? !tampilanToggleOn(ctx, key) : !!value;
  if (def.cfgKey) ctx.cfg[def.cfgKey] = on;
  const note = persistSetting(def.configKey, on);
  const env = key === 'notify'
    ? (envBoolSet(def.env) ? ` (catatan: env ${def.env} session ini tetap menang)` : '')
    : envNote(def.env);
  return `[tampilan] ${key} ${on ? 'on' : 'off'} — ${on ? def.onText : def.offText} — ${note}${env}`;
}

// Switch provider/model lintas provider: satu probe hemat supaya
// titik status header provider baru tidak menebak (throttle +
// dedupe di provider-status; mati via providerProbe:false/env).
function probeCurrentProvider(ctx) {
  try { providerStatus.probeProvider(ctx.cfg).catch(() => {}); } catch {}
}

function applyTheme(name, ctx) {
  ui.setTheme(name);
  if (ctx && ctx.cfg) ctx.cfg.theme = name;
  const note = persistSetting('theme', name);
  if (ctx && ctx.onTheme) ctx.onTheme();
  return `[tema: ${name}] ${note}` + (process.env.KEYA_THEME ? ' (catatan: env KEYA_THEME tetap menang saat start berikut)' : '');
}

// Terapkan pilihan model ke session + save permanen ke config (v0.24.8,
// lintas provider v0.29.11): memilih model provider lain memindah
// provider active sekalian, ditulis satu saveStore. Gagal writing =
// peringatan jujur, pilihan tetap berlaku session ini, tidak crash.
// Memilih model/provider biasa = quit dari combo (v0.62.0):
// combo active dimatikan + tersimpan, disebut jujur di output —
// tidak ada keadaan combo setengah active.
function deactivateCombo(ctx) {
  const { cfg } = ctx;
  if (!cfg.activeCombo && !cfg.comboEnvBlocked) return '';
  const name = cfg.activeCombo || cfg.comboEnvBlocked;
  cfg.activeCombo = null;
  cfg.comboEnvBlocked = null;
  const r = comboLib.persistActiveCombo(null);
  return `; combo "${name}" dimatikan${r.saved ? '' : ` (⚠ tidak tersimpan ke config: ${r.error})`}`;
}

// Aktifkan combo (v0.62.0): tersimpan activeCombo, provider/model
// efektif = anggota pertama yang bisa dipakai. Anggota bermasalah
// disebut jujur; combo tanpa anggota yang bisa dipakai denied
// (tidak diaktifkan diam-diam lalu failed tiap giliran).
function applyComboSelection(ctx, name) {
  const store = loadStore(false);
  const combos = comboLib.normalizeCombos(store.combos);
  const combo = hasOwn(combos, name) ? combos[name] : null;
  if (!combo) return { saved: false, note: `combo "${name}" tidak ada`, output: `Combo tidak ditemukan: ${name} — lihat /combo daftar` };
  const probeCfg = { ...ctx.cfg, providers: store.providers, combos };
  const usable = comboLib.usableMembers(probeCfg, combo);
  if (!usable.length) {
    const problems = comboLib.comboProblems(probeCfg, name);
    return {
      saved: false,
      note: `combo "${name}" tidak punya anggota yang bisa dipakai`,
      output: `Combo "${name}" tidak diaktifkan: tidak ada anggota yang bisa dipakai. ${problems.join('; ')}. Perbaiki lewat /combo.`,
    };
  }
  const r = comboLib.persistActiveCombo(name);
  const { cfg } = ctx;
  cfg.combos = combos;
  cfg.activeCombo = name;
  cfg.comboEnvBlocked = null;
  if (!cfg._comboState || typeof cfg._comboState !== 'object') {
    cfg._comboState = { nextIndex: 0, lastServed: null };
  }
  cfg._comboState.nextIndex = 0;
  cfg._comboState.lastServed = null;
  const first = comboLib.cfgForMember(probeCfg, usable[0]);
  cfg.provider = first.provider; cfg.baseURL = first.baseURL;
  cfg.apiKey = first.apiKey; cfg.model = first.model;
  cfg.params = first.params;
  cfg.providers = store.providers;
  ctx.modelCache = null;
  const skipped = comboLib.comboMembersWithStatus(probeCfg, combo).filter(m => !m.ok);
  const envNote = (process.env.KEYA_MODEL || process.env.KEYA_PROVIDER)
    ? '; catatan: env KEYA_MODEL/KEYA_PROVIDER session ini tetap menang saat start berikut (combo tidak dipakai selama env itu ada)' : '';
  const note = (r.saved ? 'tersimpan di config' : `⚠ tidak tersimpan ke config (${r.error}) — berlaku session ini saja`) + envNote;
  const lines = [
    `combo active: ${name} [${combo.strategy}] · anggota: ${combo.members.map(m => `${m.provider}/${m.model}`).join(' → ')} (${note})`,
  ];
  for (const m of skipped) lines.push(`  ⚠ anggota ${m.provider}/${m.model} dilewati: ${m.reason}`);
  if (combo.strategy === 'vote') lines.push('  ⚠ ' + comboLib.voteCostWarning(name, combo.members.length));
  if (combo.strategy === 'rotasi') lines.push('  rotasi mulai dari anggota pertama session ini, bergiliran tiap giliran.');
  lines.push('  Matikan: /combo pakai off atau select model biasa di /models.');
  probeCurrentProvider(ctx);
  return { saved: r.saved, note, output: lines.join('\n') };
}

function applyModelSelection(ctx, provider, name) {
  const store = loadStore(false);
  const p = hasOwn(store.providers, provider) ? store.providers[provider] : null;
  if (!p || isPlaceholderProvider(provider, p)) return { saved: false, note: `provider "${provider}" tidak ada di config`, output: `Provider tidak ditemukan: ${provider}` };
  const comboOff = deactivateCombo(ctx);
  const r = persistProviderSelection(provider, name);
  const { cfg } = ctx;
  cfg.provider = provider; cfg.activeProvider = provider;
  cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = name;
  cfg.params = normalizeProviderParams(p);
  cfg.providers = (r.store && r.store.providers) || store.providers;
  // Env override tetap menang session ini (temuan 61), disebut jujur.
  const envApplied = applyEnvOverrides(cfg);
  cfg.baseURL = String(cfg.baseURL || '').replace(/\/+$/, '');
  ctx.modelCache = null;
  const envNote = envApplied.length
    ? `; env ${envApplied.join('/')} tetap menang session ini (API URL/kunci/model efektif dari env, bukan store)`
    : '';
  const note = r.saved
    ? 'tersimpan di config'
      + (process.env.KEYA_PROVIDER ? '; env KEYA_PROVIDER tetap menang saat start berikut' : '')
      + (process.env.KEYA_MODEL ? '; env KEYA_MODEL tetap menang saat start berikut' : '') + envNote + comboOff
    : `⚠ tidak tersimpan ke config (${r.error}) — berlaku session ini saja` + envNote + comboOff;
  probeCurrentProvider(ctx); // sesudah env override: probe alamat efektif
  return { saved: r.saved, note, output: `model: ${name} · provider: ${provider} (${note})` };
}

function applyModel(ctx, name) {
  return applyModelSelection(ctx, ctx.cfg.provider, name);
}

function switchProvider(ctx, name) {
  const store = loadStore(false);
  const p = hasOwn(store.providers, name) ? store.providers[name] : null;
  if (!p || isPlaceholderProvider(name, p)) return null;
  const comboOff = deactivateCombo(ctx);
  const r = persistActiveProvider(name);
  const { cfg } = ctx;
  cfg.provider = name; cfg.activeProvider = name;
  cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = p.model;
  cfg.params = normalizeProviderParams(p);
  cfg.providers = (r.store && r.store.providers) || store.providers;
  // Temuan 61: env override diterapkan ulang sesudah ganti provider —
  // KEYA_BASE_URL/KEYA_API_KEY/KEYA_MODEL tetap menang session ini juga,
  // bukan lepas diam-diam ke nilai store provider baru.
  const envApplied = applyEnvOverrides(cfg);
  cfg.baseURL = String(cfg.baseURL || '').replace(/\/+$/, '');
  ctx.modelCache = null; // list model cache session hangus saat provider ganti
  const envNote = envApplied.length
    ? `; env ${envApplied.join('/')} tetap menang session ini (API URL/kunci/model efektif dari env, bukan store)`
    : '';
  const note = r.saved
    ? 'tersimpan di config' + (process.env.KEYA_PROVIDER ? '; env KEYA_PROVIDER tetap menang saat start berikut' : '') + envNote + comboOff
    : `⚠ tidak tersimpan ke config (${r.error}) — berlaku session ini saja` + envNote + comboOff;
  probeCurrentProvider(ctx); // sesudah env override: probe alamat efektif
  return `[provider active: ${name} · model ${cfg.model} · ${note}]`;
}

// Katalog model LINTAS PROVIDER (v0.29.11): semua provider terkonfigurasi,
// provider active duluan lalu urutan config. List tiap provider dari
// cache models[] config — opening picker tidak menembak jaringan sama
// sekali. Provider tanpa cache: model terkonfigurasinya saja yang
// tampil, plus opsi ambil daftar (refresh per provider di picker).
// overrides: hasil refresh session ini { namaProvider: [model...] }.
function providerCatalog(ctx, overrides = {}) {
  const store = loadStore(false);
  const names = configuredProviderNames(store);
  names.sort((a, b) => (a === ctx.cfg.provider ? -1 : b === ctx.cfg.provider ? 1 : 0));
  return names.map((name) => {
    const prov = store.providers[name] || {};
    const cached = Array.isArray(overrides[name]) ? overrides[name]
      : (Array.isArray(prov.models) ? prov.models : null);
    const models = [...new Set([...(cached || []), prov.model].filter(Boolean).map(String))];
    return { name, prov, models, cached: !!cached, cachedCount: cached ? cached.length : 0 };
  });
}

// Entri picker datar dari katalog: combo tersimpan duluan
// (v0.62.0, ditandai combo + strategi), lalu model tiap provider,
// ditutup opsi refresh provider itu. Nilai entri objek {combo},
// {provider, model}, atau {refreshProvider} — nama model sama di
// dua provider tetap beda entri.
const FETCH_SENTINEL = '↻ Ambil daftar model dari provider';
function comboPickerList(ctx) {
  const store = loadStore(false);
  const combos = comboLib.normalizeCombos(store.combos);
  return Object.keys(combos).map(name => ({
    name,
    strategy: combos[name].strategy,
    members: combos[name].members,
    active: ctx.cfg.activeCombo === name,
  }));
}
function catalogEntries(catalog, combos = []) {
  const entries = [];
  for (const c of combos) entries.push({ combo: c.name, strategy: c.strategy, members: c.members });
  for (const g of catalog) {
    for (const model of g.models) entries.push({ provider: g.name, model });
    entries.push({ refreshProvider: g.name, cachedCount: g.cachedCount, cached: g.cached });
  }
  return entries;
}

// Teks picker pipa: bernomor berkelompok provider, DIBATASI tampilannya
// (v0.24.7) — nomor di luar yang tampil tetap bisa diketik karena
// ctx.picker menyimpan daftar penuh.
function modelPickerText(catalog, activeProvider, activeModel, limit = 20, combos = []) {
  const entries = catalogEntries(catalog, combos);
  const totalModels = catalog.reduce((n, g) => n + g.models.length, 0);
  const lines = [`Select model (${copy.fmtInt(totalModels)} model · ${copy.fmtInt(catalog.length)} provider${combos.length ? ` · ${copy.fmtInt(combos.length)} combo` : ''}) — ketik nomor, nama langsung, atau q/Esc untuk cancel:`];
  let shown = 0;
  const numW = String(entries.length).length;
  if (combos.length) {
    lines.push(`  ${copy.activeMarkColumn(combos.some(c => c.active))}Combo`);
    for (const c of combos) {
      if (shown >= limit) break;
      shown++;
      const idx = entries.findIndex(e => e.combo === c.name);
      lines.push(`   ${String(idx + 1).padStart(numW)}. ${copy.activeMarkColumn(c.active)}combo ${c.name} [${c.strategy}] · ${c.members.map(m => `${m.provider}/${m.model}`).join(' → ')}`);
    }
  }
  for (const g of catalog) {
    if (shown >= limit) break;
    // Penanda active kolom tetap di kiri (temuan 36): nama provider/
    // model sejajar, penanda tidak menempel di ekor yang bergeser.
    lines.push(`  ${copy.activeMarkColumn(g.name === activeProvider)}${g.name}`);
    for (const e of entries.filter(x => x.provider === g.name || x.refreshProvider === g.name)) {
      if (shown >= limit) break;
      shown++;
      const n = String(entries.indexOf(e) + 1).padStart(numW);
      if (e.refreshProvider) {
        lines.push(`   ${n}. ${copy.activeMarkColumn(false)}${FETCH_SENTINEL}${e.cached ? ` (${copy.fmtInt(e.cachedCount)} model tersimpan)` : ' (belum ada daftar tersimpan)'}`);
      } else {
        const active = g.name === activeProvider && e.model === activeModel;
        lines.push(`   ${n}. ${copy.activeMarkColumn(active)}${e.model}`);
      }
    }
  }
  if (entries.length > shown) lines.push(`  … ${copy.fmtInt(entries.length - shown)} pilihan lain tidak ditampilkan — ketik nomornya, nama langsung, atau /model <nama>`);
  return { text: lines.join('\n'), entries };
}

function saveProviderModels(name, models, contextWindows = null) {
  if (!name || !Array.isArray(models)) return;
  try {
    const store = loadStore(false);
    if (hasOwn(store.providers, name)) {
      store.providers[name].models = models;
      // Window terdeteksi dari /models (v0.49.0) disimpan per model
      // supaya persen /context + auto-compact preventif hidup tanpa
      // user mengisi config manual. Nilai config manual yang sudah
      // ada tidak ditimpa.
      if (contextWindows && Object.keys(contextWindows).length) {
        const existing = (store.providers[name].contextWindows &&
          typeof store.providers[name].contextWindows === 'object')
          ? store.providers[name].contextWindows : {};
        store.providers[name].contextWindows = { ...contextWindows, ...existing };
      }
      saveStore(store);
    }
  } catch {}
}

// Ambil daftar segar SATU provider (refresh picker). Provider active
// memakai cfg efektif (env override ikut); provider lain dari store.
async function refreshProviderModels(ctx, name) {
  const store = loadStore(false);
  const prov = hasOwn(store.providers, name) ? store.providers[name] : null;
  if (!prov) throw new Error(`provider "${name}" tidak ada di config`);
  const target = name === ctx.cfg.provider
    ? { provider: name, baseURL: ctx.cfg.baseURL, apiKey: ctx.cfg.apiKey }
    : { provider: name, baseURL: prov.baseURL, apiKey: prov.apiKey || '' };
  const fetched = await fetchModels(target, { signal: ctx.slashSignal || null, withMeta: true });
  const rawModels = Array.isArray(fetched) ? fetched : fetched.models;
  const models = [...new Set((rawModels || []).map(String).filter(Boolean))];
  if (models.length) saveProviderModels(name, models, Array.isArray(fetched) ? null : fetched.contextWindows);
  return models;
}

function modelSuggestions(name, models) {
  const q = String(name || '').toLowerCase();
  const scored = [];
  for (const id of models) {
    const low = id.toLowerCase();
    let score = -1;
    if (low === q) score = 100;
    else if (low.startsWith(q)) score = 80;
    else if (low.split('/').pop().startsWith(q)) score = 70;
    else if (low.includes(q)) score = 50;
    else {
      const parts = q.split(/[^a-z0-9]+/).filter(Boolean);
      const hits = parts.filter(part => low.includes(part)).length;
      if (hits) score = hits * 10;
    }
    if (score >= 0) scored.push({ id, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 5).map(x => x.id);
}

// Selesaikan nama model dari katalog lintas provider. Return
// {provider, model, note?} | {error}. Aturan bentrok nama ber-slash:
// kecocokan nama utuh persis di katalog menang; bentuk
// <provider>/<model> hanya dipakai bila tidak ada kecocokan utuh lain
// yang membuatnya ambigu. Nama sama di >1 provider = ambigu, tidak
// ditebak — select lewat picker yang membedakan kelompoknya.
function resolveModelName(catalog, name) {
  const exact = [];
  for (const g of catalog) {
    if (g.models.includes(name)) exact.push({ provider: g.name, model: name });
  }
  const slash = name.indexOf('/');
  let viaProvider = null;
  if (slash > 0) {
    const pname = name.slice(0, slash);
    const rest = name.slice(slash + 1);
    const g = catalog.find(x => x.name === pname);
    if (g && rest) {
      if (g.models.includes(rest)) viaProvider = { provider: pname, model: rest };
      else if (!g.cached) viaProvider = { provider: pname, model: rest, note: `daftar model ${pname} belum tersimpan, nama tidak bisa dicek` };
    }
  }
  const same = (a, b) => a && b && a.provider === b.provider && a.model === b.model;
  if (exact.length === 1 && (!viaProvider || same(exact[0], viaProvider))) return exact[0];
  if (!exact.length && viaProvider) return viaProvider;
  if (exact.length > 1 || (exact.length === 1 && viaProvider && !same(exact[0], viaProvider))) {
    const opts = [...exact, ...(viaProvider && !exact.some(e => same(e, viaProvider)) ? [viaProvider] : [])];
    return {
      error: `Model ambigu: ${name} ada di ${opts.map(o => `${o.provider}/${o.model}`).join(', ')} — select lewat /models supaya providernya jelas. Model active tidak berubah.`,
    };
  }
  return { error: null };
}

// /model <nama>: cari di semua provider (cache config, tanpa jaringan).
// Ketemu di provider lain = pindah sekalian. Tidak ketemu = denied +
// saran lintas provider; bentuk <provider>/<model> untuk provider yang
// daftarnya belum tersimpan diterima dengan catatan jujur.
async function setModelArg(ctx, name) {
  const catalog = providerCatalog(ctx);
  if (!catalog.length) return '(' + copy.NO_PROVIDER_TEXT + ')';
  const r = resolveModelName(catalog, name);
  if (r.error) return r.error;
  if (!r.provider) {
    const all = catalog.flatMap(g => g.models.map(m => `${g.name}/${m}`));
    const saran = modelSuggestions(name, all);
    const belumCache = catalog.filter(g => !g.cached).map(g => g.name);
    return `Model tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}\n`
      + `Select lewat /models${belumCache.length ? ` (daftar ${belumCache.join(', ')} belum tersimpan — ambil dulu dari picker, atau pakai /model <provider>/<model>)` : ''}, atau cek nama persisnya. Model active tidak berubah: ${ctx.cfg.model} · provider: ${ctx.cfg.provider}`;
  }
  const applied = applyModelSelection(ctx, r.provider, r.model);
  return applied.output + (r.note ? ` (${r.note})` : '');
}

function normalizePickResult(result) {
  if (!result) return { cancelled: true };
  if (typeof result === 'string') return { value: result };
  return result;
}

// Picker model interactive bersama mode simpel + dashboard: satu daftar
// berkelompok per provider, filter menyaring nama model + provider.
// Refresh per provider opening lagi picker; refresh failed tampil
// sebagai notice dan picker tetap bisa dipakai provider lain.
async function chooseModelInteractive(ctx, pick, { onRefresh = null } = {}) {
  const overrides = {};
  let notice = '';
  for (;;) {
    const catalog = providerCatalog(ctx, overrides);
    if (!catalog.length) return { output: '(' + copy.NO_PROVIDER_TEXT + ')' };
    const combos = comboPickerList(ctx);
    const entries = catalogEntries(catalog, combos);
    const items = entries.map((e) => {
      if (e.combo) {
        return {
          label: `combo ${e.combo} [${e.strategy}]`, value: e, group: 'Combo',
          search: `combo ${e.strategy} ${e.members.map(m => `${m.provider} ${m.model}`).join(' ')}`,
          active: ctx.cfg.activeCombo === e.combo,
          hint: e.members.map(m => `${m.provider}/${m.model}`).join(' → ')
            + (e.strategy === 'vote' ? ' · ⚠ biaya tokens berlipat' : ''),
          summaryLabel: `combo ${e.combo} [${e.strategy}]`,
        };
      }
      if (e.refreshProvider) {
        return {
          label: FETCH_SENTINEL, value: e, group: e.refreshProvider,
          search: e.refreshProvider,
          hint: e.cached ? `${copy.fmtInt(e.cachedCount)} model tersimpan` : 'belum ada daftar tersimpan',
          summaryLabel: `${FETCH_SENTINEL} · ${e.refreshProvider}`,
        };
      }
      const active = !ctx.cfg.activeCombo &&
        e.provider === ctx.cfg.provider && e.model === ctx.cfg.model;
      return {
        label: e.model, value: e, group: e.provider, search: e.provider,
        active: active, hint: '',
        summaryLabel: `${e.provider} · ${e.model}`,
      };
    });
    const initial = Math.max(0, entries.findIndex(e => ctx.cfg.activeCombo
      ? e.combo === ctx.cfg.activeCombo
      : e.provider === ctx.cfg.provider && e.model === ctx.cfg.model));
    const result = normalizePickResult(await pick({
      title: 'Select model',
      items,
      initial,
      allowManual: false,
      notice,
    }));
    notice = '';
    if (result.cancelled) return { output: '[picker model dibatalkan]', summarized: result.summarized };
    const v = result.value;
    if (v && v.refreshProvider) {
      if (onRefresh) onRefresh(v.refreshProvider);
      try {
        const models = await refreshProviderModels(ctx, v.refreshProvider);
        if (!models.length) {
          notice = `⚠ ${v.refreshProvider} tidak mengembalikan model — pilihan lain tetap bisa dipakai`;
        } else {
          overrides[v.refreshProvider] = models;
          notice = `✓ ${copy.fmtInt(models.length)} model ${v.refreshProvider} diambil dan tersimpan`;
        }
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        notice = `⚠ Gagal ambil model ${v.refreshProvider}: ${e.message} — pilihan lain tetap bisa dipakai`;
      }
      continue;
    }
    if (v && v.combo) {
      const applied = applyComboSelection(ctx, v.combo);
      return {
        output: applied.output,
        notice: applied.saved ? `✓ combo ${v.combo} active · ${applied.note}` : applied.note,
        summarized: result.summarized,
      };
    }
    if (!v || !v.provider || !v.model) return { output: '[picker model dibatalkan]', summarized: result.summarized };
    const applied = applyModelSelection(ctx, v.provider, v.model);
    return {
      output: applied.output,
      notice: applied.saved ? `✓ provider ${v.provider} · model ${v.model} · ${applied.note}` : applied.note,
      summarized: result.summarized,
    };
  }
}

async function chooseProviderInteractive(ctx, pick) {
  const store = loadStore(false);
  const names = configuredProviderNames(store);
  if (!names.length) return { output: '(' + copy.NO_PROVIDER_TEXT + ')' };
  const items = names.map(n => ({
    label: n,
    value: n,
    active: n === ctx.cfg.provider,
    hint: store.providers[n].model || '',
  }));
  const result = normalizePickResult(await pick({
    title: 'Select provider',
    items,
    initial: Math.max(0, names.indexOf(ctx.cfg.provider)),
    allowManual: false,
  }));
  if (result.cancelled) return { output: '[picker provider dibatalkan]', summarized: result.summarized };
  const out = switchProvider(ctx, result.value);
  const notice = out
    ? (out.includes('tidak tersimpan') ? out.slice(out.indexOf('⚠'), -1) : '✓ tersimpan di config')
    : null;
  return { output: out || ('Provider tidak ditemukan: ' + result.value), notice, summarized: result.summarized };
}

// Load skill manual (/skills <nama> / menu /skills): isi skill masuk
// sebagai konteks giliran berikutnya dengan penanda asal yang jelas —
// riwayat lama tidak diubah diam-diam. Return teks hasil untuk user.
function loadManualSkill(ctx, name) {
  const result = skillsLib.discoverSkills({ cwd: ctx.cwd });
  const skill = skillsLib.findSkill(result, name);
  if (!skill) {
    const untrusted = (result.untrusted || []).find(s => s.name.toLowerCase() === String(name).toLowerCase());
    if (untrusted) {
      return `[skill ${untrusted.name}] skill project untrusted — tidak dimuat. Baca ${untrusted.path}, lalu izinkan dengan /trust skills/${untrusted.name}.`;
    }
    const saran = skillsLib.suggestSkills(result, name);
    const names = result.skills.map(s => s.name);
    return `Skill tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}${names.length ? '\nYang tersedia: ' + names.join(', ') : '\n(belum ada skill terpasang — keya skill add <folder|url-git>)'}`;
  }
  let body;
  try { body = skillsLib.loadSkillBody(skill).body; }
  catch (e) { return '[skill] failed memuat: ' + e.message; }
  const msgs = ctx.getMessages();
  msgs.push({
    role: 'user',
    content: `[Skill dimuat manual oleh user: ${skill.name} (${skill.source})${skill.description ? ' — ' + skill.description : ''}]\nIkuti instruksi skill berikut untuk tugas-tugas berikutnya:\n\n${body}`,
  });
  ctx.setMessages(msgs);
  if (ctx.skillCache instanceof Map) {
    try { const st = fs.statSync(skill.path); ctx.skillCache.set(skill.name, { mtimeMs: st.mtimeMs, size: st.size }); } catch {}
  }
  return `[skill ${skill.name} dimuat (${body.split('\n').length} lines) — berlaku mulai giliran berikut]`;
}

// Picker session interactive (v0.59.0): /sessions dan /resume di TTY
// langsung opening menu panah + filter ketik (pola /models), bukan
// daftar nomor yang harus diketik balik. Enter opening session,
// Ctrl+D/Delete mengdelete session terselect (konfirmasi picker dulu),
// Esc cancel. List dibaca ulang tiap putaran supaya sesudah delete
// picker refresh di tempat. pick = callback platform (PromptSession
// mode simpel / waitFilterPicker dashboard).
async function chooseSessionInteractive(ctx, pick) {
  let notice = '';
  const isActive = (x) => !!(ctx.sessionFile && x.path && path.resolve(ctx.sessionFile) === path.resolve(x.path));
  for (;;) {
    const list = listSessions({ limit: 60, dir: ctx.sessionsDir });
    for (const x of list) if (isActive(x)) x.active = true;
    if (!list.length) {
      return { output: notice || '[belum ada session tersimpan — session tersimpan otomatis sesudah giliran pertama; mulai chat dulu, lalu /sessions]', summarized: !!notice };
    }
    const result = normalizePickResult(await pick({
      title: 'Select session',
      items: list.map(x => ({
        label: cutWord(String(x.snippet || '(tanpa judul)'), 80),
        value: x,
        active: !!x.active,
        hint: `${x.date} · ${copy.fmtInt(x.count)} msgs`,
        search: `${x.date} ${x.snippet || ''}`,
        summaryLabel: sessionLabel(x),
      })),
      initial: 0,
      allowManual: false,
      deleteAction: true,
      notice,
    }));
    notice = '';
    if (result.cancelled) return { output: '[picker session dibatalkan]', summarized: true };
    const action = result.action || (result.value && result.value.action);
    const item = result.value && result.value.value && result.value.value.path ? result.value.value : result.value;
    if (!item || typeof item !== 'object' || !item.path) return { output: '[picker session dibatalkan]', summarized: true };
    if (action === 'delete') {
      if (isActive(item)) {
        notice = '⚠ session itu sedang active — tidak bisa didelete dari dalam dirinya; /clear dulu, lalu /sessions';
        continue;
      }
      const conf = normalizePickResult(await pick({
        title: `Delete session ${sessionLabel(item)}?`,
        items: [
          { label: 'Ya, delete permanen', value: 'y' },
          { label: 'Cancel', value: 'n', hint: 'file session tetap utuh' },
        ],
        initial: 1,
        allowManual: false,
      }));
      if (conf.cancelled || conf.value !== 'y') { notice = 'Delete session dibatalkan — tidak ada yang didelete.'; continue; }
      const r = deleteSession(item, ctx.sessionFile, ctx.sessionsDir);
      notice = r.error ? '⚠ [delete session] ' + r.error : `✓ session didelete: ${sessionLabel(item)}`;
      continue;
    }
    if (isActive(item)) return { output: '[session itu sedang active — tidak perlu dimuat ulang]', summarized: true };
    const cur = ctx.getMessages().filter(m => m.role !== 'system').length;
    if (cur > 0) {
      const conf = normalizePickResult(await pick({
        title: `Sesi sekarang punya ${copy.fmtInt(cur)} msgs. Switch session?`,
        items: [
          { label: 'Ya, ganti session', value: 'y' },
          { label: 'Cancel', value: 'n', hint: 'tetap di session sekarang' },
        ],
        initial: 1,
        allowManual: false,
      }));
      if (conf.cancelled || conf.value !== 'y') return { output: '[resume dibatalkan]', summarized: true };
    }
    return { output: doResumeSession(ctx, item), summarized: true };
  }
}

// Selesaikan input saat picker active (nomor / nama langsung / q).
// Audit fase 3a temuan 8: jawaban invalid dibatasi 3x — sesudah itu
// picker dilepas supaya chat biasa tidak ditelan picker basi selamanya.
// (Slash apa pun juga membersihkan picker: lihat processSlash.)
// Picker session berpaging (temuan 36): tampil per page (bawaan 8,
// muat layar HP), nomor global tetap, n/p pindah page. Snippet
// dipotong elipsis supaya satu session tidak jadi dinding teks.
const SESSION_PAGE_SIZE = 8;
function sessionPickerText(items, page = 0, query = '', pageSize = SESSION_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const p = Math.max(0, Math.min(page, pages - 1));
  const start = p * pageSize;
  const lines = [query
    ? `Sesi memuat "${query}" — ketik nomor untuk opening:`
    : 'Select session — ketik nomor untuk opening:'];
  const numW = String(items.length).length;
  items.slice(start, start + pageSize).forEach((sess, i) => {
    lines.push(`  ${String(start + i + 1).padStart(numW)}. ${sess.date} · ${copy.fmtInt(sess.count)} msgs · ${cutWord(String(sess.snippet || ''), 80)}${sess.active ? ' • active' : ''}`);
  });
  if (pages > 1) {
    lines.push(`Halaman ${copy.fmtInt(p + 1)}/${copy.fmtInt(pages)} · n page berikut · p page sebelum`);
  }
  // Hint delete selalu tampil (v0.58.0), muat lebar HP 40-50 kolom.
  lines.push('d<nomor> delete session · q cancel');
  return lines.join('\n');
}
// Label session untuk konfirmasi delete: judul (cuplikan) + tanggal.
function sessionLabel(item) {
  const judul = cutWord(String((item && item.snippet) || '(tanpa judul)'), 60);
  return `"${judul}" (${(item && item.date) || 'tanggal tidak diketahui'})`;
}
// Sesudah delete/cancel dari picker: daftar refresh di tempat, page
// dijepit supaya kursor tidak menunjuk page yang sudah kosong.
function sessionPickerAfter(ctx, p, note) {
  if (!p.items.length) {
    ctx.picker = null;
    return note + '\n[tidak ada session tersimpan lagi — mulai chat dulu, lalu /resume]';
  }
  const pageSize = p.pageSize || SESSION_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(p.items.length / pageSize));
  p.page = Math.max(0, Math.min(p.page || 0, pages - 1));
  ctx.picker = p;
  return note + '\n' + sessionPickerText(p.items, p.page, p.query || '', pageSize);
}

async function resolvePicker(ctx, raw) {
  const p = ctx.picker;
  if (!p) return null;
  const s = String(raw).trim();
  if (s.toLowerCase() === 'q') { ctx.picker = null; return '[picker dibatalkan]'; }
  const invalid = (msg) => {
    p.invalidAttempts = (p.invalidAttempts || 0) + 1;
    if (p.invalidAttempts >= 3) {
      ctx.picker = null;
      return msg + '\n[picker dilepas setelah 3 jawaban tidak valid — lines berikutnya jadi chat biasa]';
    }
    return msg + ` (jawaban tidak valid ${p.invalidAttempts}/3)`;
  };
  let item = null;
  if (/^\d+$/.test(s)) {
    item = p.items[parseInt(s, 10) - 1];
    if (!item) return invalid('Nomor di luar daftar — retry, atau q untuk cancel.');
  } else item = s;
  if (p.type === 'confirm-delete-session' || p.type === 'confirm-delete-all-sessions') {
    const back = p.back || null;
    if (!/^y(a)?$/i.test(s)) {
      const note = '[delete session dibatalkan — tidak ada yang didelete]';
      if (back) return sessionPickerAfter(ctx, back, note);
      ctx.picker = null;
      return note;
    }
    if (p.type === 'confirm-delete-all-sessions') {
      const r = deleteAllSessions(ctx.sessionFile, ctx.sessionsDir);
      const note = `[${copy.fmtInt(r.deleted)} session didelete${r.skippedActive ? ' — session yang sedang active tidak didelete' : ''}${r.failed ? `; ${copy.fmtInt(r.failed)} failed didelete` : ''}]`;
      ctx.picker = null;
      return note;
    }
    const r = deleteSession(p.item, ctx.sessionFile, ctx.sessionsDir);
    if (r.error) {
      const note = '[delete session] ' + r.error;
      if (back) return sessionPickerAfter(ctx, back, note);
      ctx.picker = null;
      return note;
    }
    const note = `[session didelete: ${sessionLabel(p.item)}]`;
    if (back) {
      back.items = back.items.filter(x => x.path !== p.item.path);
      return sessionPickerAfter(ctx, back, note);
    }
    ctx.picker = null;
    return note;
  }
  if (p.type === 'session') {
    // Delete session dari picker (v0.58.0): d<nomor> / d <nomor> /
    // delete <nomor>, konfirmasi satu steps menyebut judul+tanggal.
    const del = s.match(/^(?:d|delete|delete)\s*(\d+)$/i);
    if (del) {
      const target = p.items[parseInt(del[1], 10) - 1];
      if (!target) return invalid('Nomor di luar daftar — retry, atau q untuk cancel.');
      if (ctx.sessionFile && path.resolve(ctx.sessionFile) === path.resolve(target.path || '')) {
        return sessionPickerAfter(ctx, p,
          '[delete session] session itu sedang active — tidak bisa didelete dari dalam dirinya; mulai session baru (/clear) dulu, lalu delete dari /sessions');
      }
      ctx.picker = { type: 'confirm-delete-session', item: target, items: [], back: p };
      return `Delete session ${sessionLabel(target)}? File-nya hilang permanen dan tidak bisa dikembalikan. (y/N)`;
    }
    if (/^(n|lanjut|next)$/i.test(s) || /^(p|sebelumnya|prev)$/i.test(s)) {
      const pageSize = p.pageSize || SESSION_PAGE_SIZE;
      const pages = Math.max(1, Math.ceil(p.items.length / pageSize));
      const delta = /^(n|lanjut|next)$/i.test(s) ? 1 : -1;
      p.page = Math.max(0, Math.min((p.page || 0) + delta, pages - 1));
      return sessionPickerText(p.items, p.page, p.query || '', pageSize);
    }
    if (!/^\d+$/.test(s) || !item || typeof item !== 'object') return invalid('Ketik nomor session dari daftar, d<nomor> untuk delete, n/p untuk page lain, atau q untuk cancel.');
    const cur = ctx.getMessages().filter(m => m.role !== 'system').length;
    if (cur > 0) {
      ctx.picker = { type: 'confirm-resume', item };
      return `Sesi sekarang punya ${cur} msgs. Switch session? (y/N)`;
    }
    ctx.picker = null;
    return doResumeSession(ctx, item);
  }
  if (p.type === 'confirm-resume') {
    ctx.picker = null;
    if (/^y(a)?$/i.test(s)) return doResumeSession(ctx, p.item);
    return '[resume dibatalkan]';
  }
  if (p.type === 'model') {
    // Ketik nama langsung: nama combo persis (atau "combo <nama>")
    // mengaktifkan combo itu; selain itu selesaikan lintas
    // provider (ambigu denied).
    if (typeof item === 'string') {
      const comboName = item.replace(/^combo\s+/i, '');
      const comboEntry = p.items.find(x => x.combo === comboName);
      if (comboEntry) item = comboEntry;
    }
    if (typeof item === 'string') {
      const r = resolveModelName(providerCatalog(ctx, p.overrides || {}), item);
      if (r.error) return invalid(r.error + ' Ketik nomor dari daftar, atau q untuk cancel.');
      if (!r.provider) {
        const all = p.items.filter(x => x.model).map(x => `${x.provider}/${x.model}`);
        const saran = modelSuggestions(item, all);
        return invalid(`Model tidak ditemukan: ${item}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''} — ketik nomor/nama dari daftar, atau q untuk cancel.`);
      }
      item = { provider: r.provider, model: r.model };
    }
    if (item && item.refreshProvider) {
      try {
        const models = await refreshProviderModels(ctx, item.refreshProvider);
        const overrides = { ...(p.overrides || {}), [item.refreshProvider]: models };
        const catalog = providerCatalog(ctx, overrides);
        const { text, entries } = modelPickerText(catalog, ctx.cfg.provider, ctx.cfg.model, 20, comboPickerList(ctx));
        ctx.picker = { type: 'model', items: entries, overrides };
        if (!models.length) return `⚠ ${item.refreshProvider} tidak mengembalikan model — pilihan lain tetap bisa dipakai.\n` + text;
        return `${copy.fmtInt(models.length)} model ${item.refreshProvider} diambil dari provider dan tersimpan di config.\n` + text;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        return `Gagal ambil model ${item.refreshProvider}: ${e.message} — pilihan lain tetap bisa dipakai, ketik nomor/nama lain, atau q untuk cancel.`;
      }
    }
    if (item && item.combo) {
      ctx.picker = null; return applyComboSelection(ctx, item.combo).output;
    }
    if (!item || !item.provider || !item.model) return invalid('Ketik nomor/nama dari daftar, atau q untuk cancel.');
    ctx.picker = null; return applyModelSelection(ctx, item.provider, item.model).output;
  }
  if (p.type === 'provider') {
    const out = switchProvider(ctx, item);
    if (!out) return invalid('Provider tidak ditemukan: ' + item + ' — retry, atau q untuk cancel.');
    ctx.picker = null;
    return out;
  }
  if (p.type === 'theme') {
    const name = ui.normalizeThemeName(item);
    if (!name) return invalid('Tema tidak dikenal: ' + item + ' — retry, atau q untuk cancel.');
    ctx.picker = null;
    return applyTheme(name, ctx);
  }
  if (p.type === 'skill') {
    ctx.picker = null;
    return loadManualSkill(ctx, item);
  }
  ctx.picker = null;
  return null;
}

module.exports = { sessionPickerText, sessionLabel, SESSION_PAGE_SIZE, persistSetting, applyTheme, applyModelSelection, applyModel, switchProvider, providerCatalog, catalogEntries, comboPickerList, modelPickerText, refreshProviderModels, resolveModelName, setModelArg, chooseModelInteractive, chooseProviderInteractive, chooseSessionInteractive, loadManualSkill, resolvePicker, normalizePickResult, envBoolSet, envNote, envFrom, applyComboSelection, deactivateCombo, TAMPILAN_TOGGLES, tampilanItems, tampilanStatusText, applyUIToggle, tampilanToggleOn };
