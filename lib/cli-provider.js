'use strict';
// Subcommand `keya provider` + `keya skill` (dipisah dari
// bin/keya.js, v0.32.0): daftar/tambah/pilih/hapus provider dan
// kelola skill dari terminal.
const readline = require('readline');
const { loadStore, saveStore, providerNameError, configuredProviderNames, hasConfiguredProvider, isPlaceholderProvider } = require('./config');
const { fetchModels } = require('./agent');
const ui = require('./ui');
const { C } = ui;
const { PromptSession, CancelError, interactiveEnabled } = require('./prompt');
const { BASE_URL_EXAMPLE, validateBaseURL, providerAddInteractive, pickProviderInteractive, promptFrame } = require('./provider-wizard');
const { providerMenu } = require('./provider-menu');
const skillsLib = require('./skills');
const highlightLib = require('./highlight');
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
// Semua output permukaan CLI ini lewat wrapBlock yang sama
// (v0.50.0 temuan 9): lebar terminal/COLUMNS dihormati, hanging
// indent, sanitasi — provider/skill list tidak lagi satu baris
// mentah 100+ kolom di HP.
const log = (text) => console.log(ui.wrapBlock(text));
const err = (text) => console.error(ui.wrapBlock(text));

function providersText(store) {
  const names = configuredProviderNames(store);
  if (!names.length) return '(' + copy.NO_PROVIDER_TEXT + ')';
  return names.map(n => {
    const p = store.providers[n];
    const aktif = n === store.activeProvider;
    const mark = aktif ? C.green(copy.ACTIVE_MARK) + ' ' : ' '.repeat(copy.ACTIVE_MARK.length + 1);
    const line1 = `${mark}${aktif ? C.boldCyan(n) : C.cyan(n)} — ${p.model}`;
    const line2 = C.dim(`  alamat API ${p.baseURL} · kunci API ${p.apiKey ? 'terisi' : 'kosong'}`);
    return line1 + '\n' + line2;
  }).join('\n');
}
// Detail konfirmasi hapus provider (temuan 16): objek + akibat +
// pengganti aktif, sama di CLI dan menu.
function providerRemoveDetail(store, name) {
  const p = store.providers[name] || {};
  const aktif = name === store.activeProvider;
  const pengganti = configuredProviderNames(store).find(n => n !== name);
  const combos = require('./combo').normalizeCombos(store.combos);
  const comboUsers = Object.keys(combos)
    .filter(n => combos[n].members.some(m => m.provider === name));
  return `Hapus provider "${name}"? Model ${p.model || '-'} · alamat API ${p.baseURL || '-'}${aktif ? ' · sedang aktif' : ''}. `
    + 'Alamat, kunci API, dan daftar modelnya ikut terhapus dan tidak bisa dibatalkan.'
    + (comboUsers.length ? ` Combo yang memakai provider ini (${comboUsers.join(', ')}) anggotanya akan dilewati sampai diperbaiki lewat /combo.` : '')
    + (aktif ? (pengganti ? ` Provider "${pengganti}" menjadi aktif.` : ' Sesudah ini belum ada provider aktif.') : '');
}
function printProviders(store) { log(providersText(store)); }

function flagVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

// Pembaca input wizard. TTY: raw mode per baris — mendukung input TERSEMBUNYI
// (hidden=true, untuk apiKey: echo '•' per karakter, karakter asli tidak
// pernah ditulis ke terminal). Non-TTY/pipe: antrean event 'line' readline.
function createAsker() {
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);
  if (!tty) {
    const rl = readline.createInterface({ input: process.stdin });
    const queue = [];
    const waiters = [];
    let closed = false;
    rl.on('line', l => { if (waiters.length) waiters.shift()(l); else queue.push(l); });
    rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
    const ask = (label) => new Promise(res => {
      process.stdout.write(ui.wrapBlock(label));
      if (queue.length) return res(queue.shift());
      if (closed) return res('');
      waiters.push(res);
    });
    return { ask, close: () => rl.close() };
  }
  const ask = (label, hidden = false) => new Promise(resolve => {
    const stdin = process.stdin;
    process.stdout.write(ui.wrapBlock(label));
    const wasRaw = !!stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let val = '';
    let done = false;
    const cleanup = () => { stdin.off('data', onData); try { stdin.setRawMode(wasRaw); } catch {} stdin.pause(); };
    // Audit R7: sesudah field TERSEMBUNYI (apiKey), paste multi-baris yang
    // sisa barisnya masih mengalir di stdin akan terjawab OTOMATIS ke
    // pertanyaan berikutnya (sisa paste key masuk ke field model). Karena
    // itu khusus sesudah field sensitif, stdin di-DRAIN: data dibuang
    // sampai hening 150ms (potongan paste tiba beruntun dalam hitungan ms;
    // ketikan manusia untuk pertanyaan berikut datang sesudah ia membaca
    // prompt-nya), dibatasi maks 1 detik, baru jawaban diserahkan.
    const drainThenResolve = () => {
      let silence = null;
      let cap = null;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (silence) clearTimeout(silence);
        if (cap) clearTimeout(cap);
        stdin.off('data', onDrain);
        try { stdin.setRawMode(wasRaw); } catch {}
        stdin.pause();
        resolve(val);
      };
      const arm = () => { if (silence) clearTimeout(silence); silence = setTimeout(finish, 150); };
      const onDrain = (d) => {
        if (String(d).includes('\x03')) { // Ctrl+C di tengah drain = keluar bersih
          if (silence) clearTimeout(silence);
          if (cap) clearTimeout(cap);
          stdin.off('data', onDrain);
          try { stdin.setRawMode(wasRaw); } catch {}
          process.stdout.write('\n');
          process.exit(130);
        }
        arm(); // data paste masih mengalir -> perpanjang masa buang
      };
      cap = setTimeout(finish, 1000);
      stdin.on('data', onDrain);
      arm();
    };
    const onData = (d) => {
      if (done) return;
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          done = true;
          stdin.off('data', onData);
          process.stdout.write('\n');
          if (hidden) { drainThenResolve(); return; }
          try { stdin.setRawMode(wasRaw); } catch {} stdin.pause();
          return resolve(val);
        }
        if (ch === '\x03') { cleanup(); process.stdout.write('\n'); process.exit(130); }
        if (ch === '\x7f' || ch === '\b') { if (val.length) { val = val.slice(0, -1); process.stdout.write('\b \b'); } continue; }
        if (ch >= ' ') { val += ch; process.stdout.write(hidden ? '•' : ch); }
      }
    };
    stdin.on('data', onData);
  });
  return { ask, close: () => {} };
}

// Nama provider kosong/tidak dikenal (v0.53.0 temuan 30): SATU pesan
// jujur — bukan "tidak ditemukan:  — Belum ada provider — ..." yang
// bertumpuk. Di pipa nama wajib disebut; tanpa nama hanya terminal
// interaktif yang bisa membuka picker panah.
function providerNameErrorText(store, name, usage) {
  const names = configuredProviderNames(store);
  if (!names.length) return '✗ ' + copy.NO_PROVIDER_TEXT;
  if (!name) {
    return `✗ Pakai: ${usage} — di pipa/non-interaktif nama wajib disebut (tanpa nama hanya bisa pilih pakai panah di terminal). Pilihan: ${names.join(', ')}.`;
  }
  return `✗ Provider tidak ditemukan: ${name} — pilihan: ${names.join(', ')}.`;
}
async function cmdProvider(args) {
  const sub = args[0];
  const store = loadStore();
  if (!sub) {
    // v0.14.0: tanpa subcommand di TTY = menu interaktif provider.
    // Non-TTY/pipa: daftar + bantuan subcommand, tidak menggantung.
    if (interactiveEnabled()) {
      ui.setTheme(store.theme);
      try {
        await providerMenu({ store, fetchModels, reloadStore: () => loadStore(false) });
      } catch (e) {
        if (e instanceof CancelError) { log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
      return;
    }
    printProviders(store);
    log('\n' + C.boldCyan('Subcommand:') + ' ' + ['keya provider add','use [nama]','rename <lama> <baru>','remove [nama] [--force]','list'].map(s=>C.cyan(s)).join(' | '));
    return;
  }
  if (sub === 'list') return printProviders(store);
  if (sub === 'use') {
    let name = args[1];
    if (!name && interactiveEnabled() && configuredProviderNames(store).length) {
      try { ui.setTheme(store.theme);
      name = await pickProviderInteractive(store, 'Provider aktif'); }
      catch (e) {
        if (e instanceof CancelError) { log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
    }
    if (!name || !hasOwn(store.providers, name) || isPlaceholderProvider(name, store.providers[name])) {
      err(C.red(providerNameErrorText(store, name, 'keya provider use <nama>')));
      process.exitCode = 1; return;
    }
    store.activeProvider = name;
    saveStore(store);
    return log(C.green('✓ Provider aktif:') + ` ${C.boldCyan(name)} · model ${store.providers[name].model}`);
  }
  if (sub === 'remove') {
    let name = args.find((a, i) => i > 0 && a !== '--force');
    const force = args.includes('--force');
    if (!name && interactiveEnabled() && configuredProviderNames(store).length) {
      try {
        ui.setTheme(store.theme);
        name = await pickProviderInteractive(store, 'Hapus provider');
      } catch (e) {
        if (e instanceof CancelError) { log('Dibatalkan — provider tidak dihapus.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      }
    }
    if (!name || !hasOwn(store.providers, name) || isPlaceholderProvider(name, store.providers[name])) {
      err(C.red(providerNameErrorText(store, name, 'keya provider remove <nama> [--force]')));
      process.exitCode = 1; return;
    }
    // Destruktif seragam (temuan 16): TTY wajib konfirmasi detail;
    // non-TTY wajib --force eksplisit (bukan hanya provider aktif).
    if (!force) {
      if (!interactiveEnabled()) {
        err(C.red('✗ ' + providerRemoveDetail(store, name) + ' Jalankan di terminal interaktif untuk konfirmasi, atau tambahkan --force bila memang yakin.'));
        process.exitCode = 1; return;
      }
      ui.setTheme(store.theme);
      const session = new PromptSession({ frame: promptFrame('provider') });
      let yakin;
      try {
        yakin = await session.selectList({
          title: providerRemoveDetail(store, name),
          items: [
            { label: 'Tidak, batalkan', value: false, hint: 'provider tidak berubah' },
            { label: 'Ya, hapus provider', value: true, hint: 'tidak bisa dibatalkan' },
          ],
        });
      } catch (e) {
        if (e instanceof CancelError) { log('Dibatalkan — provider tidak dihapus.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      } finally { session.close(); }
      if (!yakin) { log('Dibatalkan — provider tidak dihapus.'); return; }
    }
    const wasActive = store.activeProvider === name;
    delete store.providers[name];
    if (wasActive) store.activeProvider = configuredProviderNames(store)[0] || null;
    saveStore(store);
    return log(`Provider "${name}" dihapus. Penghapusan ini tidak bisa dibatalkan.${wasActive ? (store.activeProvider ? ` Provider aktif sekarang: ${store.activeProvider}.` : ' Sekarang belum ada provider aktif — tambahkan dengan keya provider add.') : ''}`);
  }
  if (sub === 'rename') {
    const oldName = args[1];
    const newName = args[2];
    if (!oldName || !newName) { err(C.red('✗ Pakai: keya provider rename <lama> <baru>')); process.exitCode = 1; return; }
    if (!hasOwn(store.providers, oldName) || isPlaceholderProvider(oldName, store.providers[oldName])) { err(C.red('✗ Provider tidak ditemukan: ' + oldName)); process.exitCode = 1; return; }
    const nameErr = providerNameError(newName);
    if (nameErr) { err(C.red('✗ ' + nameErr)); process.exitCode = 1; return; }
    if (hasOwn(store.providers, newName)) { err(C.red('✗ Nama provider sudah dipakai: ' + newName)); process.exitCode = 1; return; }
    const rebuilt = {};
    for (const [k, v] of Object.entries(store.providers)) rebuilt[k === oldName ? newName : k] = v;
    store.providers = rebuilt;
    if (store.activeProvider === oldName) store.activeProvider = newName;
    // Combo + cadangan yang menyebut nama lama ikut diganti —
    // rename tidak boleh membuat anggota combo basi diam-diam.
    let comboTouched = 0;
    const combos = require('./combo').normalizeCombos(store.combos);
    for (const combo of Object.values(combos)) {
      for (const m of combo.members) {
        if (m.provider === oldName) { m.provider = newName; comboTouched++; }
      }
    }
    if (comboTouched) store.combos = combos;
    if (Array.isArray(store.fallbackProviders)) {
      store.fallbackProviders = store.fallbackProviders.map(n => n === oldName ? newName : n);
    }
    saveStore(store);
    return log(C.green('✓ Provider diganti nama:') + ` ${oldName} → ${C.boldCyan(newName)}`
      + (comboTouched ? ` · ${comboTouched} anggota combo ikut diganti` : ''));
  }
  if (sub === 'add') {
    let name = flagVal(args, '--name');
    let baseURL = flagVal(args, '--base-url');
    let apiKey = flagVal(args, '--api-key');
    let model = flagVal(args, '--model');
    let fetchedModels = null; // daftar model hasil fetch wizard (disimpan ke config)
    if ((!name || !baseURL || validateBaseURL(baseURL) || !model) && interactiveEnabled()) {
      // v0.13.0: wizard interaktif penuh di TTY (panah/filter/konfirmasi).
      let hasil;
      try {
        ui.setTheme(store.theme);
        hasil = await providerAddInteractive(store, { name, baseURL, apiKey, model }, { fetchModels });
      } catch (e) {
        if (e instanceof CancelError) {
          log('Dibatalkan — provider tidak tersimpan.');
          process.exitCode = e.ctrlC ? 130 : 1;
          return;
        }
        throw e;
      }
      if (!hasil || hasil.cancelled) { log('Dibatalkan — provider tidak tersimpan.'); return; }
      ({ name, baseURL, apiKey, model, fetchedModels } = hasil);
    } else if (!name || !baseURL || validateBaseURL(baseURL) || !model) {
      // Urutan wizard teks: nama -> alamat API -> kunci API tersembunyi
      // -> model -> ringkasan yang bisa dikoreksi per field. Tidak ada
      // langkah preset; contoh yang ditampilkan generik.
      const asker = createAsker();
      const askName = async () => (await asker.ask('Nama provider (nama bebas, mis. provider-saya): ')).trim();
      const askBaseURL = async () => {
        let v = baseURL;
        for (let attempt = 0; attempt < 5 && (!v || validateBaseURL(v)); attempt++) {
          if (v) log(validateBaseURL(v));
          v = (await asker.ask(`Alamat API / baseURL (mis. ${BASE_URL_EXAMPLE}): `)).trim();
          if (!v) log(validateBaseURL(v));
        }
        return v;
      };
      const askModel = async () => {
        const want = (await asker.ask('Ambil daftar model dari provider? (Y/n): ')).trim().toLowerCase();
        if (want === '' || want === 'y' || want === 'ya' || want === 'yes' || want === 'ok') {
          try {
            fetchedModels = await fetchModels({ baseURL, apiKey: apiKey || '' });
            if (fetchedModels.length) {
              log('Model dari provider:');
              fetchedModels.forEach((m, i) => log(`  ${i + 1}) ${m}`));
              const pick = (await asker.ask('Pilih nomor model (atau ketik nama manual): ')).trim();
              if (/^\d+$/.test(pick) && fetchedModels[parseInt(pick, 10) - 1]) return fetchedModels[parseInt(pick, 10) - 1];
              if (pick) return pick;
            } else log('(provider tidak mengembalikan model — isi nama model manual)');
          } catch (e) { log('Gagal ambil daftar model: ' + e.message + ' — isi nama model manual.'); fetchedModels = null; }
        }
        return (await asker.ask('Nama model (persis seperti di provider): ')).trim();
      };
      try {
        log(copy.PROVIDER_MODEL_GLOSS);
        if (!name) name = await askName();
        if (!baseURL || validateBaseURL(baseURL)) baseURL = await askBaseURL();
        if (validateBaseURL(baseURL)) {
          err(C.red('✗ ' + validateBaseURL(baseURL)));
          process.exitCode = 1;
          return;
        }
        if (apiKey === undefined) apiKey = await asker.ask('Kunci API / apiKey (boleh kosong, tampil sebagai •): ', true);
        if (!model) model = await askModel();
        // Ringkasan + koreksi per field tanpa ulang dari awal (temuan 17).
        let summaryAttempts = 0;
        for (;;) {
          log('Ringkasan provider — periksa sebelum simpan:');
          log(`  1) nama: ${name}`);
          log(`  2) alamat API: ${String(baseURL).replace(/\/+$/, '')}`);
          log(`  3) kunci API: ${apiKey ? 'terisi (***)' : 'kosong'}`);
          log(`  4) model: ${model}`);
          const aksi = (await asker.ask('Simpan? Ketik s untuk simpan, 1–4 untuk ubah field itu, atau q untuk batal: ')).trim().toLowerCase();
          if (aksi === 's' || aksi === 'simpan' || aksi === 'y' || aksi === 'ya') break;
          if (aksi === 'q' || aksi === 'batal' || aksi === 'n') { log('Dibatalkan — provider tidak tersimpan.'); return; }
          if (aksi === '1') name = await askName();
          else if (aksi === '2') { const lama = baseURL; baseURL = ''; baseURL = await askBaseURL(); if (validateBaseURL(baseURL)) baseURL = lama; fetchedModels = null; }
          else if (aksi === '3') apiKey = await asker.ask('Kunci API / apiKey baru (boleh kosong, tampil sebagai •): ', true);
          else if (aksi === '4') { model = ''; model = await askModel(); }
          else {
            summaryAttempts++;
            if (summaryAttempts >= 5) { log('Dibatalkan — pilihan ringkasan tidak dikenal; provider tidak tersimpan.'); return; }
            log('Pilihan tidak dikenal — ketik s (simpan), 1–4 (ubah field), atau q (batal).');
          }
        }
      } finally { asker.close(); }
    }
    if (!name || !baseURL || !model) { err(C.red('✗ Nama provider, alamat API, dan model wajib diisi.')); process.exitCode = 1; return; }
    const addNameErr = providerNameError(name);
    if (addNameErr) { err(C.red('✗ ' + addNameErr)); process.exitCode = 1; return; }
    const baseURLError = validateBaseURL(baseURL);
    if (baseURLError) { err(C.red('✗ ' + baseURLError)); process.exitCode = 1; return; }
    apiKey = apiKey || '';
    baseURL = String(baseURL).replace(/\/+$/, '');
    const firstProvider = !hasConfiguredProvider(store);
    const wasActive = store.activeProvider === name;
    store.providers[name] = { baseURL, apiKey, model, ...(fetchedModels && fetchedModels.length ? { models: fetchedModels } : {}) };
    if (firstProvider) {
      for (const n of Object.keys(store.providers)) {
        if (n !== name && isPlaceholderProvider(n, store.providers[n])) delete store.providers[n];
      }
      store.activeProvider = name;
    }
    saveStore(store);
    return log(firstProvider
      ? `Provider "${name}" tersimpan dan langsung aktif (provider pertama). Model: ${model}.`
      : wasActive
        ? `Provider "${name}" tersimpan dan tetap aktif. Model: ${model}.`
        : `Provider "${name}" tersimpan, belum aktif. Aktifkan dengan: keya provider use ${name}`);
  }
  err(C.red('✗ Sub-perintah provider tidak dikenal: ' + sub));
  process.exitCode = 1;
}

// --- Skill CLI (v0.18.0): keya skill list|show|add|remove ---
async function cmdSkill(args) {
  const sub = args[0];
  const cwd = process.cwd();
  const force = args.includes('--force');
  const positional = args.slice(1).filter(a => a !== '--force');
  try { ui.setTheme(loadStore(false).theme); } catch {}
  if (!sub || sub === 'list') {
    log(skillsLib.formatSkillList(skillsLib.discoverSkills({ cwd }), { color: true }));
    if (!sub) log('\n' + C.boldCyan('Subcommand:') + ' ' + ['keya skill list','show <nama>','add <folder|url-git> [--force]','remove <nama> [--force]'].map(s=>C.cyan(s)).join(' | '));
    return;
  }
  if (sub === 'show') {
    const name = positional[0];
    if (!name) { err(C.red('✗ Pakai: keya skill show <nama>')); process.exitCode = 1; return; }
    const result = skillsLib.discoverSkills({ cwd });
    const skill = skillsLib.findSkill(result, name);
    if (!skill) {
      const untrusted = (result.untrusted || []).find(s => s.name.toLowerCase() === String(name).toLowerCase());
      if (untrusted) {
        err(C.red(`✗ [skill ${untrusted.name}] skill project belum dipercaya — tidak ditampilkan. Baca ${untrusted.path}, lalu izinkan lewat REPL: /trust skills/${untrusted.name}.`));
        process.exitCode = 1;
        return;
      }
      const saran = skillsLib.suggestSkills(result, name);
      err(C.red(`✗ Skill tidak ditemukan: ${name}${saran.length ? ' — mungkin maksudmu: ' + saran.join(', ') : ''}`));
      process.exitCode = 1;
      return;
    }
    const { body } = skillsLib.loadSkillBody(skill);
    log(`[skill: ${sanitizeTerminalText(skill.name)} (${skill.source})${skill.description ? ' — ' + sanitizeTerminalText(skill.description) : ''}]`);
    let syntax = true;
    try { syntax = loadStore(false).syntaxHighlight !== false; } catch {}
    console.log(highlightLib.highlightBlock(sanitizeTerminalText(body), 'markdown', {
      theme: ui.getTheme(), color: ui.enabled, enabled: syntax,
    }));
    return;
  }
  if (sub === 'add') {
    const source = positional[0];
    if (!source) { err(C.red('✗ Pakai: keya skill add <folder|url-git> [--force]')); process.exitCode = 1; return; }
    // Repo berisi banyak skill: di TTY pilih pakai menu panah; non-TTY
    // installSkill melempar error berisi daftar nama (gagal jelas).
    const choose = interactiveEnabled() ? async (candidates) => {
      const session = new PromptSession({ frame: promptFrame('skill') });
      try {
        return await session.selectList({
          title: 'Pilih skill dari repo',
          items: candidates.map(c => ({ label: c.name, value: c, hint: c.description ? c.description.slice(0, 60) : '' })),
        });
      } finally { session.close(); }
    } : null;
    try {
      const installed = await skillsLib.installSkill(source, { cwd, force, choose });
      log(C.green('✓') + ` Skill "${C.boldCyan(installed.name)}" terpasang di ${installed.dest}${installed.description ? ' — ' + installed.description : ''}`);
      log('Pakai di sesi: /skills ' + installed.name + ' (atau biarkan keya memuatnya sendiri saat tugasnya cocok).');
    } catch (e) {
      if (e instanceof CancelError) { log('Dibatalkan — skill tidak dipasang.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
      err(C.red('✗ Gagal pasang skill: ' + e.message));
      process.exitCode = 1;
    }
    return;
  }
  if (sub === 'remove') {
    const name = positional[0];
    if (!name) { err(C.red('✗ Pakai: keya skill remove <nama> [--force]')); process.exitCode = 1; return; }
    if (!force) {
      if (!interactiveEnabled()) {
        err(C.red('✗ Hapus skill butuh konfirmasi: jalankan di terminal interaktif, atau tambahkan --force.'));
        process.exitCode = 1;
        return;
      }
      const session = new PromptSession({ frame: promptFrame('skill') });
      let yakin;
      try {
        yakin = await session.selectList({
          title: `Hapus skill global "${name}"?`,
          items: [{ label: 'Tidak, batalkan', value: false }, { label: 'Ya, hapus', value: true }],
        });
      } catch (e) {
        if (e instanceof CancelError) { log('Dibatalkan.'); process.exitCode = e.ctrlC ? 130 : 1; return; }
        throw e;
      } finally { session.close(); }
      if (!yakin) { log('Dibatalkan.'); return; }
    }
    try {
      const removed = skillsLib.removeSkill(name);
      log(C.green('✓ Skill dihapus:') + ' ' + removed.name);
    } catch (e) { err(C.red('✗ ' + e.message)); process.exitCode = 1; }
    return;
  }
  err(C.red('✗ Sub-perintah skill tidak dikenal: ' + sub + ' (list|show|add|remove)'));
  process.exitCode = 1;
}

module.exports = { providersText, printProviders, flagVal, createAsker, cmdProvider, cmdSkill };
