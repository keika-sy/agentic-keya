'use strict';
// Menu interactive `keya provider` tanpa subcommand (v0.14.0): satu pintu
// untuk semua urusan provider — daftar, tambah (wizard v0.13.0), pakai,
// ganti model, delete, ganti nama, ganti API key, tes koneksi, segarkan
// daftar model, cari model, backup/restore config, validasi config.
// Panah ↑↓ via PromptSession (lib/prompt.js), berkotak label "provider",
// deskripsi redup per lines. Sesudah tiap aksi kembali ke menu; Esc di
// menu utama / item Exit = quit; Esc di sub-steps = kembali ke menu;
// Ctrl+C = CancelError{ctrlC:true} diteruskan ke pemanggil (exit 130).
//
// Semua dependensi bisa disuntik untuk test: session, store, save,
// fetchModels, log, show, keyaDir, configPath, reloadStore, now.
const fs = require('fs');
const path = require('path');
const ui = require('./ui');
const { C } = ui;
const { PromptSession, CancelError } = require('./prompt');
const { providerAddInteractive, promptFrame } = require('./provider-wizard');
const config = require('./config');
const copy = require('./copy');

const REFRESH = '↻ Refresh model list from provider';

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function providerMenu(deps = {}) {
  const rawLog = deps.log || console.log;
  const log = (text) => rawLog(ui.wrapBlock(text)); // temuan 9: catatan menu/wizard terbungkus lebar terminal
  const fetchModels = deps.fetchModels;
  const save = deps.save || config.saveStore;
  const keyaDir = deps.keyaDir || config.KEYA_DIR;
  const configPath = deps.configPath || config.CONFIG_PATH;
  const backupsDir = path.join(keyaDir, 'backups');
  const now = deps.now || (() => new Date());
  const session = deps.session || new PromptSession({ frame: promptFrame('provider') });
  let store = deps.store || config.loadStore(false);
  const show = deps.show || ((text) => log(ui.boxEnabled() ? ui.renderBox('provider', text, ui.boxWidth()) : text));

  const names = () => config.configuredProviderNames(store);
  const pause = () => session.waitEnter('Enter to return to menu');

  function needProviders() {
    if (names().length) return true;
    log('(' + copy.NO_PROVIDER_TEXT + ' In this menu pick "Add provider".)');
    return false;
  }

  async function pick(title) {
    const ns = names();
    return session.selectList({
      title,
      items: ns.map(n => ({
        label: n,
        value: n,
        active: n === store.activeProvider,
        hint: store.providers[n].model || '',
      })),
      initial: Math.max(0, ns.indexOf(store.activeProvider)),
    });
  }

  function listText() {
    const ns = names();
    if (!ns.length) return '(' + copy.NO_PROVIDER_TEXT + ')';
    return ns.map(n => {
      const p = store.providers[n];
      const mark = copy.activeMarkColumn(n === store.activeProvider);
      const models = Array.isArray(p.models) && p.models.length ? ` · ${copy.fmtInt(p.models.length)} models saved` : '';
      return `${mark}${n} — ${p.model || '(no model)'}\n${C.dim(`  API URL ${p.baseURL || '(empty)'} · API key ${p.apiKey ? 'set' : 'empty'}${models}`)}`;
    }).join('\n');
  }

  function writeBackup(suffix = '') {
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(backupsDir, 0o700); } catch {}
    const dest = path.join(backupsDir, `config-${stamp(now())}${suffix}.json`);
    if (fs.existsSync(configPath)) fs.copyFileSync(configPath, dest);
    else fs.writeFileSync(dest, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
    try { fs.chmodSync(dest, 0o600); } catch {}
    return dest;
  }

  function validateText() {
    const lines = [];
    let raw = null;
    if (fs.existsSync(configPath)) {
      try {
        raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        lines.push('✓ config.json JSON valid');
      } catch (e) {
        lines.push('✗ config.json ' + copy.humanError(e) + '.');
      }
    } else {
      lines.push('⚠ config.json missing — no provider configured yet; add via "Add provider"');
    }
    const src = raw && raw.providers && typeof raw.providers === 'object' ? raw : store;
    const ns = config.configuredProviderNames(src);
    if (!ns.length) lines.push('✗ no provider configured yet — add a provider first');
    if (src.activeProvider && src.providers && src.providers[src.activeProvider]) {
      lines.push(`✓ active provider "${src.activeProvider}" in list`);
    } else {
      lines.push(`✗ active provider "${src.activeProvider || '(empty)'}" not in provider list`);
    }
    for (const n of ns) {
      const p = src.providers[n] || {};
      let urlOk = false;
      try { const u = new URL(p.baseURL); urlOk = u.protocol === 'http:' || u.protocol === 'https:'; } catch {}
      lines.push(urlOk ? `✓ ${n}: API URL valid` : `✗ ${n}: invalid API URL (${p.baseURL || 'empty'})`);
      lines.push(p.model ? `✓ ${n}: model set (${p.model})` : `✗ ${n}: no model`);
      if (!p.apiKey) lines.push(`⚠ ${n}: API key empty (local provider without key still works)`);
    }
    return lines.join('\n');
  }

  const actions = {
    async list() {
      show(listText());
      await pause();
    },
    async add() {
      const hasil = await providerAddInteractive(store, {}, { fetchModels, session, log });
      if (!hasil || hasil.cancelled) { log('Cancelled — provider not saved.'); return; }
      const { name, baseURL, apiKey, model, fetchedModels } = hasil;
      const nameErr = config.providerNameError(name);
      if (nameErr) { log('✗ ' + nameErr); return; }
      const first = !config.hasConfiguredProvider(store);
      const wasActive = store.activeProvider === name;
      store.providers[name] = {
        baseURL: String(baseURL).replace(/\/+$/, ''), apiKey: apiKey || '', model,
        ...(fetchedModels && fetchedModels.length ? { models: fetchedModels } : {}),
      };
      if (first) {
        // Provider contoh bawaan dibuang; yang pertama langsung active.
        for (const n of Object.keys(store.providers)) {
          if (n !== name && config.isPlaceholderProvider(n, store.providers[n])) delete store.providers[n];
        }
        store.activeProvider = name;
      }
      save(store);
      log(first
        ? `Provider "${name}" saved and now active (first provider). Model: ${model}.`
        : wasActive
          ? `Provider "${name}" saved, still active. Model: ${model}.`
          : `Provider "${name}" saved, not active yet. Activate via "Use provider" to use it.`);
    },
    async use() {
      if (!needProviders()) return;
      const name = await pick('Provider on');
      store.activeProvider = name;
      save(store);
      log('Provider on: ' + name);
    },
    async model() {
      if (!needProviders()) return;
      const name = await pick('Switch model provider');
      const p = store.providers[name];
      for (;;) {
        const stored = Array.isArray(p.models) ? p.models : [];
        const picked = await session.filterSelect({
          title: `Model ${name} (now: ${p.model || '-'})`,
          items: [{ label: REFRESH, value: '__refresh__' }, ...stored],
        });
        if (picked === '__refresh__') {
          log(C.dim('Fetching model list from provider…'));
          try {
            const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
            p.models = models;
            save(store);
            log(`Model list ${name} updated: ${copy.fmtInt(models.length)} models.`);
          } catch (e) {
            log('Failed to fetch models: ' + e.message);
          }
          continue;
        }
        p.model = picked;
        save(store);
        log(`Model ${name}: ${picked}`);
        return;
      }
    },
    async remove() {
      if (!needProviders()) return;
      const name = await pick('Delete provider');
      const active = name === store.activeProvider;
      const p = store.providers[name] || {};
      const yakin = await session.selectList({
        title: `Delete provider "${name}"? Model ${p.model || '-'} · API URL ${p.baseURL || '-'}${active ? ' · currently on' : ''}. Its address, API key, and model list are deleted too, no undo.`,
        items: [
          { label: 'No, cancel', value: false, hint: 'provider unchanged' },
          { label: 'Yes, delete provider', value: true, hint: active ? 'another provider becomes active if any' : 'no undo' },
        ],
      });
      if (!yakin) { log('Cancelled.'); return; }
      delete store.providers[name];
      if (store.activeProvider === name) store.activeProvider = names()[0] || null;
      save(store);
      log(`Provider "${name}" deleted. No undo.`);
    },
    async rename() {
      if (!needProviders()) return;
      const oldName = await pick('Rename provider');
      const newName = (await session.textInput({
        label: `New name for "${oldName}"`,
        initial: oldName,
        validate: v => {
          const t = v.trim();
          const err = config.providerNameError(t);
          if (err) return err;
          if (t !== oldName && Object.prototype.hasOwnProperty.call(store.providers, t)) return 'name already used by another provider';
          return null;
        },
      })).trim();
      if (newName === oldName) { log('Name unchanged.'); return; }
      const rebuilt = {};
      for (const [k, v] of Object.entries(store.providers)) rebuilt[k === oldName ? newName : k] = v;
      store.providers = rebuilt;
      if (store.activeProvider === oldName) store.activeProvider = newName;
      save(store);
      log(`Provider renamed: ${oldName} → ${newName}`);
    },
    async key() {
      if (!needProviders()) return;
      const name = await pick('Switch API key provider');
      const apiKey = await session.textInput({ label: `New API key for ${name} (may be empty)`, mask: true, hint: 'Shown as •, never printed' });
      store.providers[name].apiKey = apiKey;
      save(store);
      log(`API key ${name} updated (${apiKey ? 'set (***)' : 'empty'}).`);
    },
    async test() {
      if (!needProviders()) return;
      const name = await pick('Test provider connection');
      const p = store.providers[name];
      log(C.dim(`Contacting ${p.baseURL}…`));
      const t0 = Date.now();
      try {
        const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
        const ms = Date.now() - t0;
        const contoh = models.slice(0, 5).map(m => '  · ' + m).join('\n');
        show(`✓ ${name} connected · ${copy.fmtInt(ms)} ms · ${copy.fmtInt(models.length)} models${contoh ? '\n' + contoh : ''}`);
      } catch (e) {
        show(`✗ ${name} failed: ${e.message}`);
      }
      await pause();
    },
    async refresh() {
      if (!needProviders()) return;
      const name = await pick('Refresh provider model list');
      const p = store.providers[name];
      log(C.dim('Fetching model list from provider…'));
      try {
        const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
        p.models = models;
        save(store);
        log(`Model list ${name} updated: ${copy.fmtInt(models.length)} models saved.`);
      } catch (e) {
        log('Failed to fetch models: ' + e.message);
      }
    },
    async search() {
      const kw = (await session.textInput({
        label: 'Model keyword',
        validate: v => (v.trim() ? null : 'keyword must not be empty'),
      })).trim().toLowerCase();
      const hits = [];
      let adaList = false;
      for (const n of names()) {
        const models = store.providers[n].models;
        if (!Array.isArray(models) || !models.length) continue;
        adaList = true;
        for (const m of models) if (String(m).toLowerCase().includes(kw)) hits.push(`${n}:${m}`);
      }
      if (!adaList) show('(no saved model list yet — use "Refresh model list" first)');
      else if (!hits.length) show(`(no model matches "${kw}")`);
      else {
        const tampil = hits.slice(0, 50);
        show(tampil.join('\n') + (hits.length > tampil.length ? `\n… and ${hits.length - tampil.length} more` : ''));
      }
      await pause();
    },
    async backup() {
      const dest = writeBackup();
      log('Config backup saved: ' + dest);
    },
    async restore() {
      let files = [];
      try {
        files = fs.readdirSync(backupsDir)
          .filter(f => /^config-.*\.json$/.test(f))
          .sort().reverse();
      } catch {}
      if (!files.length) { log('(no backup yet — use "Backup config" first)'); return; }
      const file = await session.selectList({
        title: 'Restore backup config',
        items: files.map(f => {
          let hint = '';
          try {
            const st = fs.statSync(path.join(backupsDir, f));
            hint = `${st.mtime.toLocaleString('en-GB')} · ${copy.fmtBytes(st.size)}`;
          } catch {}
          return { label: f, value: f, hint };
        }),
      });
      const src = path.join(backupsDir, file);
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
      } catch (e) {
        log('✗ Invalid backup (' + copy.humanError(e) + ') — config unchanged.');
        return;
      }
      // Validasi dalam, bukan dangkal: providers array / provider
      // bukan objek / field bertipe salah denied SEBELUM konfirmasi —
      // dulu backup seperti itu lolos lalu config hasil restore rusak
      // di pemakaian berikutnya.
      const restoreProblem = (() => {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'backup must be a config object';
        if (!parsed.providers || typeof parsed.providers !== 'object' || Array.isArray(parsed.providers)) return 'no provider list';
        for (const [pname, p] of Object.entries(parsed.providers)) {
          if (config.isReservedProviderName(pname)) return `provider name "${pname}" is reserved`;
          if (!p || typeof p !== 'object' || Array.isArray(p)) return `provider "${pname}" must be an object`;
          for (const field of ['baseURL', 'apiKey', 'model']) {
            if (p[field] !== undefined && typeof p[field] !== 'string') return `provider "${pname}": ${field} must be a string`;
          }
          if (p.models !== undefined && (!Array.isArray(p.models) || p.models.some(m => typeof m !== 'string'))) {
            return `provider "${pname}": models must be a string array`;
          }
        }
        if (parsed.activeProvider !== undefined && parsed.activeProvider !== null &&
            typeof parsed.activeProvider !== 'string') return 'activeProvider must be a string';
        return null;
      })();
      if (restoreProblem) {
        log(`✗ Invalid backup (${restoreProblem}) — config unchanged.`);
        return;
      }
      const yakin = await session.selectList({
        title: `Restore ${file}? Current config is backed up first.`,
        items: [{ label: 'No, cancel', value: false }, { label: 'Yes, restore', value: true }],
      });
      if (!yakin) { log('Cancelled.'); return; }
      const auto = writeBackup('-before-restore');
      fs.mkdirSync(keyaDir, { recursive: true, mode: 0o700 });
      // Tulis atomik tmp+rename (crash di tengah tidak meninggalkan
      // config setengah), izin 0600 sejak file sementara dibuat.
      const tmpRestore = configPath + `.tmp-restore-${process.pid}-${Date.now()}`;
      try {
        fs.writeFileSync(tmpRestore, fs.readFileSync(src), { mode: 0o600 });
        fs.renameSync(tmpRestore, configPath);
      } catch (e) {
        try { fs.unlinkSync(tmpRestore); } catch {}
        log('✗ Restore write failed: ' + copy.humanError(e) + ' — config unchanged.');
        return;
      }
      try { fs.chmodSync(configPath, 0o600); } catch {}
      // Semua field backup dipertahankan di memori (bukan hanya
      // theme/notify): field lain tidak hilang dari session menu ini.
      store = deps.reloadStore ? deps.reloadStore() : {
        ...parsed,
        activeProvider: parsed.activeProvider && parsed.providers[parsed.activeProvider]
          ? parsed.activeProvider : Object.keys(parsed.providers)[0] || null,
        providers: parsed.providers,
        theme: parsed.theme || 'default',
        notify: typeof parsed.notify === 'boolean' ? parsed.notify : undefined,
      };
      if (store.theme) ui.setTheme(store.theme);
      log(`Config restored from ${file}. Previous config backup: ${auto}`);
    },
    async validate() {
      show(validateText());
      await pause();
    },
  };

  const MENU = [
    ['list', 'List providers & models', 'all providers, models, API URLs'],
    ['add', 'Add provider', 'arrow/filter wizard'],
    ['use', 'Use provider', 'make provider active'],
    ['model', 'Switch model', 'pick from list / refresh'],
    ['remove', 'Delete provider', 'with confirmation'],
    ['rename', 'Rename provider', 'active one follows'],
    ['key', 'Switch API key', 'hidden input'],
    ['test', 'Test connection', 'latency + model count'],
    ['refresh', 'Refresh model list', 'fetch & save from provider'],
    ['search', 'Search models', 'across saved providers'],
    ['backup', 'Backup config', 'to ~/.keya/backups/'],
    ['restore', 'Restore backup', 'current config backed up first'],
    ['validate', 'Validate config', 'check active provider, API URL, model, key'],
    ['exit', 'Exit', 'Esc works too'],
  ];

  try {
    for (;;) {
      const active = names().includes(store.activeProvider) ? store.activeProvider : null;
      const modelAktif = active && store.providers[active] ? store.providers[active].model : '-';
      let pilihan;
      try {
        pilihan = await session.selectList({
          title: active ? `Provider menu — on: ${active} · ${modelAktif} · ${copy.fmtInt(names().length)} providers` : 'Provider menu — no provider yet, pick "Add provider"',
          items: MENU.map(([value, label, hint]) => ({ label, value, hint })),
          pageSize: MENU.length,
          hint: copy.PICKER_HINT,
        });
      } catch (e) {
        if (e instanceof CancelError && !e.ctrlC) return; // Esc di menu utama = quit
        throw e;
      }
      if (pilihan === 'exit') return;
      try {
        await actions[pilihan]();
      } catch (e) {
        if (e instanceof CancelError && !e.ctrlC) { log('Cancelled — back to menu.'); continue; }
        throw e;
      }
    }
  } finally {
    if (!deps.session) session.close();
  }
}

module.exports = { providerMenu, stamp };
