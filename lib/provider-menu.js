'use strict';
// Menu interaktif `keya provider` tanpa subcommand (v0.14.0): satu pintu
// untuk semua urusan provider — daftar, tambah (wizard v0.13.0), pakai,
// ganti model, hapus, ganti nama, ganti kunci API, tes koneksi, segarkan
// daftar model, cari model, backup/restore config, validasi config.
// Panah ↑↓ via PromptSession (lib/prompt.js), berkotak label "provider",
// deskripsi redup per baris. Sesudah tiap aksi kembali ke menu; Esc di
// menu utama / item Keluar = keluar; Esc di sub-langkah = kembali ke menu;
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

const REFRESH = '↻ Segarkan daftar model dari provider';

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
  const pause = () => session.waitEnter('Enter untuk kembali ke menu');

  function needProviders() {
    if (names().length) return true;
    log('(' + copy.NO_PROVIDER_TEXT + ' Di menu ini pilih "Tambah provider".)');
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
      const models = Array.isArray(p.models) && p.models.length ? ` · ${copy.fmtInt(p.models.length)} model tersimpan` : '';
      return `${mark}${n} — ${p.model || '(model kosong)'}\n${C.dim(`  alamat API ${p.baseURL || '(kosong)'} · kunci API ${p.apiKey ? 'terisi' : 'kosong'}${models}`)}`;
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
      lines.push('⚠ config.json belum ada — belum ada provider terkonfigurasi; tambahkan lewat "Tambah provider"');
    }
    const src = raw && raw.providers && typeof raw.providers === 'object' ? raw : store;
    const ns = config.configuredProviderNames(src);
    if (!ns.length) lines.push('✗ belum ada provider terkonfigurasi — tambahkan provider dulu');
    if (src.activeProvider && src.providers && src.providers[src.activeProvider]) {
      lines.push(`✓ provider aktif "${src.activeProvider}" ada di daftar`);
    } else {
      lines.push(`✗ provider aktif "${src.activeProvider || '(kosong)'}" tidak ada di daftar provider`);
    }
    for (const n of ns) {
      const p = src.providers[n] || {};
      let urlOk = false;
      try { const u = new URL(p.baseURL); urlOk = u.protocol === 'http:' || u.protocol === 'https:'; } catch {}
      lines.push(urlOk ? `✓ ${n}: alamat API valid` : `✗ ${n}: alamat API tidak valid (${p.baseURL || 'kosong'})`);
      lines.push(p.model ? `✓ ${n}: model terisi (${p.model})` : `✗ ${n}: model kosong`);
      if (!p.apiKey) lines.push(`⚠ ${n}: kunci API kosong (provider lokal tanpa kunci tetap bisa jalan)`);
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
      if (!hasil || hasil.cancelled) { log('Dibatalkan — provider tidak tersimpan.'); return; }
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
        // Provider contoh bawaan dibuang; yang pertama langsung aktif.
        for (const n of Object.keys(store.providers)) {
          if (n !== name && config.isPlaceholderProvider(n, store.providers[n])) delete store.providers[n];
        }
        store.activeProvider = name;
      }
      save(store);
      log(first
        ? `Provider "${name}" tersimpan dan langsung aktif (provider pertama). Model: ${model}.`
        : wasActive
          ? `Provider "${name}" tersimpan dan tetap aktif. Model: ${model}.`
          : `Provider "${name}" tersimpan, belum aktif. Aktifkan lewat "Pakai provider" bila mau memakainya.`);
    },
    async use() {
      if (!needProviders()) return;
      const name = await pick('Provider aktif');
      store.activeProvider = name;
      save(store);
      log('Provider aktif: ' + name);
    },
    async model() {
      if (!needProviders()) return;
      const name = await pick('Ganti model provider');
      const p = store.providers[name];
      for (;;) {
        const stored = Array.isArray(p.models) ? p.models : [];
        const picked = await session.filterSelect({
          title: `Model ${name} (sekarang: ${p.model || '-'})`,
          items: [{ label: REFRESH, value: '__refresh__' }, ...stored],
        });
        if (picked === '__refresh__') {
          log(C.dim('Mengambil daftar model dari provider…'));
          try {
            const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
            p.models = models;
            save(store);
            log(`Daftar model ${name} diperbarui: ${copy.fmtInt(models.length)} model.`);
          } catch (e) {
            log('Gagal ambil model: ' + e.message);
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
      const name = await pick('Hapus provider');
      const aktif = name === store.activeProvider;
      const p = store.providers[name] || {};
      const yakin = await session.selectList({
        title: `Hapus provider "${name}"? Model ${p.model || '-'} · alamat API ${p.baseURL || '-'}${aktif ? ' · sedang aktif' : ''}. Alamat, kunci API, dan daftar modelnya ikut terhapus dan tidak bisa dibatalkan.`,
        items: [
          { label: 'Tidak, batalkan', value: false, hint: 'provider tidak berubah' },
          { label: 'Ya, hapus provider', value: true, hint: aktif ? 'provider lain menjadi aktif bila ada' : 'tidak bisa dibatalkan' },
        ],
      });
      if (!yakin) { log('Dibatalkan.'); return; }
      delete store.providers[name];
      if (store.activeProvider === name) store.activeProvider = names()[0] || null;
      save(store);
      log(`Provider "${name}" dihapus. Penghapusan ini tidak bisa dibatalkan.`);
    },
    async rename() {
      if (!needProviders()) return;
      const oldName = await pick('Ganti nama provider');
      const newName = (await session.textInput({
        label: `Nama baru untuk "${oldName}"`,
        initial: oldName,
        validate: v => {
          const t = v.trim();
          const err = config.providerNameError(t);
          if (err) return err;
          if (t !== oldName && Object.prototype.hasOwnProperty.call(store.providers, t)) return 'nama sudah dipakai provider lain';
          return null;
        },
      })).trim();
      if (newName === oldName) { log('Nama tidak berubah.'); return; }
      const rebuilt = {};
      for (const [k, v] of Object.entries(store.providers)) rebuilt[k === oldName ? newName : k] = v;
      store.providers = rebuilt;
      if (store.activeProvider === oldName) store.activeProvider = newName;
      save(store);
      log(`Provider diganti nama: ${oldName} → ${newName}`);
    },
    async key() {
      if (!needProviders()) return;
      const name = await pick('Ganti kunci API provider');
      const apiKey = await session.textInput({ label: `Kunci API baru ${name} (boleh kosong)`, mask: true, hint: 'Tampil sebagai • dan tidak pernah dicetak' });
      store.providers[name].apiKey = apiKey;
      save(store);
      log(`Kunci API ${name} diperbarui (${apiKey ? 'terisi (***)' : 'kosong'}).`);
    },
    async test() {
      if (!needProviders()) return;
      const name = await pick('Tes koneksi provider');
      const p = store.providers[name];
      log(C.dim(`Menghubungi ${p.baseURL}…`));
      const t0 = Date.now();
      try {
        const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
        const ms = Date.now() - t0;
        const contoh = models.slice(0, 5).map(m => '  · ' + m).join('\n');
        show(`✓ ${name} terhubung · ${copy.fmtInt(ms)} ms · ${copy.fmtInt(models.length)} model${contoh ? '\n' + contoh : ''}`);
      } catch (e) {
        show(`✗ ${name} gagal: ${e.message}`);
      }
      await pause();
    },
    async refresh() {
      if (!needProviders()) return;
      const name = await pick('Segarkan daftar model provider');
      const p = store.providers[name];
      log(C.dim('Mengambil daftar model dari provider…'));
      try {
        const models = await fetchModels({ baseURL: p.baseURL, apiKey: p.apiKey || '' });
        p.models = models;
        save(store);
        log(`Daftar model ${name} diperbarui: ${copy.fmtInt(models.length)} model tersimpan.`);
      } catch (e) {
        log('Gagal ambil model: ' + e.message);
      }
    },
    async search() {
      const kw = (await session.textInput({
        label: 'Kata kunci model',
        validate: v => (v.trim() ? null : 'kata kunci tidak boleh kosong'),
      })).trim().toLowerCase();
      const hits = [];
      let adaDaftar = false;
      for (const n of names()) {
        const models = store.providers[n].models;
        if (!Array.isArray(models) || !models.length) continue;
        adaDaftar = true;
        for (const m of models) if (String(m).toLowerCase().includes(kw)) hits.push(`${n}:${m}`);
      }
      if (!adaDaftar) show('(belum ada daftar model tersimpan — pakai "Segarkan daftar model" dulu)');
      else if (!hits.length) show(`(tidak ada model cocok dengan "${kw}")`);
      else {
        const tampil = hits.slice(0, 50);
        show(tampil.join('\n') + (hits.length > tampil.length ? `\n… dan ${hits.length - tampil.length} lagi` : ''));
      }
      await pause();
    },
    async backup() {
      const dest = writeBackup();
      log('Backup config tersimpan: ' + dest);
    },
    async restore() {
      let files = [];
      try {
        files = fs.readdirSync(backupsDir)
          .filter(f => /^config-.*\.json$/.test(f))
          .sort().reverse();
      } catch {}
      if (!files.length) { log('(belum ada backup — pakai "Backup config" dulu)'); return; }
      const file = await session.selectList({
        title: 'Restore backup config',
        items: files.map(f => {
          let hint = '';
          try {
            const st = fs.statSync(path.join(backupsDir, f));
            hint = `${st.mtime.toLocaleString('id-ID')} · ${copy.fmtBytes(st.size)}`;
          } catch {}
          return { label: f, value: f, hint };
        }),
      });
      const src = path.join(backupsDir, file);
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
      } catch (e) {
        log('✗ Backup tidak valid (' + copy.humanError(e) + ') — config tidak diubah.');
        return;
      }
      // Validasi dalam, bukan dangkal: providers array / provider
      // bukan objek / field bertipe salah ditolak SEBELUM konfirmasi —
      // dulu backup seperti itu lolos lalu config hasil restore rusak
      // di pemakaian berikutnya.
      const restoreProblem = (() => {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'isi backup harus objek config';
        if (!parsed.providers || typeof parsed.providers !== 'object' || Array.isArray(parsed.providers)) return 'tidak ada daftar provider';
        for (const [pname, p] of Object.entries(parsed.providers)) {
          if (config.isReservedProviderName(pname)) return `nama provider "${pname}" terlarang`;
          if (!p || typeof p !== 'object' || Array.isArray(p)) return `provider "${pname}" harus objek`;
          for (const field of ['baseURL', 'apiKey', 'model']) {
            if (p[field] !== undefined && typeof p[field] !== 'string') return `provider "${pname}": ${field} harus string`;
          }
          if (p.models !== undefined && (!Array.isArray(p.models) || p.models.some(m => typeof m !== 'string'))) {
            return `provider "${pname}": models harus array string`;
          }
        }
        if (parsed.activeProvider !== undefined && parsed.activeProvider !== null &&
            typeof parsed.activeProvider !== 'string') return 'activeProvider harus string';
        return null;
      })();
      if (restoreProblem) {
        log(`✗ Backup tidak valid (${restoreProblem}) — config tidak diubah.`);
        return;
      }
      const yakin = await session.selectList({
        title: `Restore ${file}? Config sekarang di-backup otomatis dulu.`,
        items: [{ label: 'Tidak, batalkan', value: false }, { label: 'Ya, restore', value: true }],
      });
      if (!yakin) { log('Dibatalkan.'); return; }
      const auto = writeBackup('-sebelum-restore');
      fs.mkdirSync(keyaDir, { recursive: true, mode: 0o700 });
      // Tulis atomik tmp+rename (crash di tengah tidak meninggalkan
      // config setengah), izin 0600 sejak file sementara dibuat.
      const tmpRestore = configPath + `.tmp-restore-${process.pid}-${Date.now()}`;
      try {
        fs.writeFileSync(tmpRestore, fs.readFileSync(src), { mode: 0o600 });
        fs.renameSync(tmpRestore, configPath);
      } catch (e) {
        try { fs.unlinkSync(tmpRestore); } catch {}
        log('✗ Restore gagal ditulis: ' + copy.humanError(e) + ' — config tidak diubah.');
        return;
      }
      try { fs.chmodSync(configPath, 0o600); } catch {}
      // Semua field backup dipertahankan di memori (bukan hanya
      // theme/notify): field lain tidak hilang dari sesi menu ini.
      store = deps.reloadStore ? deps.reloadStore() : {
        ...parsed,
        activeProvider: parsed.activeProvider && parsed.providers[parsed.activeProvider]
          ? parsed.activeProvider : Object.keys(parsed.providers)[0] || null,
        providers: parsed.providers,
        theme: parsed.theme || 'default',
        notify: typeof parsed.notify === 'boolean' ? parsed.notify : undefined,
      };
      if (store.theme) ui.setTheme(store.theme);
      log(`Config direstore dari ${file}. Backup config sebelumnya: ${auto}`);
    },
    async validate() {
      show(validateText());
      await pause();
    },
  };

  const MENU = [
    ['list', 'Daftar provider & model', 'semua provider, model, alamat API'],
    ['add', 'Tambah provider', 'wizard panah/filter'],
    ['use', 'Pakai provider', 'jadikan provider aktif'],
    ['model', 'Ganti model', 'pilih dari daftar / segarkan'],
    ['remove', 'Hapus provider', 'dengan konfirmasi'],
    ['rename', 'Ganti nama provider', 'yang aktif ikut pindah'],
    ['key', 'Ganti kunci API', 'input tersembunyi'],
    ['test', 'Tes koneksi', 'latensi + jumlah model'],
    ['refresh', 'Segarkan daftar model', 'ambil & simpan dari provider'],
    ['search', 'Cari model', 'di semua provider tersimpan'],
    ['backup', 'Backup config', 'ke ~/.keya/backups/'],
    ['restore', 'Restore backup', 'config sekarang di-backup dulu'],
    ['validate', 'Validasi config', 'cek provider aktif, alamat API, model, kunci'],
    ['exit', 'Keluar', 'Esc juga bisa'],
  ];

  try {
    for (;;) {
      const aktif = names().includes(store.activeProvider) ? store.activeProvider : null;
      const modelAktif = aktif && store.providers[aktif] ? store.providers[aktif].model : '-';
      let pilihan;
      try {
        pilihan = await session.selectList({
          title: aktif ? `Menu provider — aktif: ${aktif} · ${modelAktif} · ${copy.fmtInt(names().length)} provider` : 'Menu provider — belum ada provider, pilih "Tambah provider"',
          items: MENU.map(([value, label, hint]) => ({ label, value, hint })),
          pageSize: MENU.length,
          hint: copy.PICKER_HINT,
        });
      } catch (e) {
        if (e instanceof CancelError && !e.ctrlC) return; // Esc di menu utama = keluar
        throw e;
      }
      if (pilihan === 'exit') return;
      try {
        await actions[pilihan]();
      } catch (e) {
        if (e instanceof CancelError && !e.ctrlC) { log('Dibatalkan — kembali ke menu.'); continue; }
        throw e;
      }
    }
  } finally {
    if (!deps.session) session.close();
  }
}

module.exports = { providerMenu, stamp };
