#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { loadConfig, loadStore, saveStore, publicConfig, maskKey, SESSIONS_DIR } = require('../lib/config');
const { systemPrompt, runTurn, listModels } = require('../lib/agent');
const { runBash } = require('../lib/tools');
const ui = require('../lib/ui');
const { C } = ui;

const VERSION = require('../package.json').version;

const HELP = `Agentic Keya v${VERSION} — coding agent clean untuk terminal (Termux/Linux)

Pakai:
  keya                        REPL interaktif
  keya run "<prompt>"         Sekali jalan (non-interaktif; write/bash butuh --yolo)
  keya models                 List model dari provider aktif
  keya config                 Tampilkan semua provider (apiKey ter-mask)
  keya provider               List provider (aktif ditandai *)
  keya provider add           Tambah provider (wizard / flag --name --base-url --api-key --model)
  keya provider use <nama>    Jadikan provider aktif
  keya provider remove <nama> Hapus provider (--force untuk yang aktif)
  keya --help                 Bantuan ini
  keya --version              Versi

Opsi:
  --yolo                      Skip semua permission gate
  --plan                      Mode read-only (write/edit/bash ditolak)
  --model <nama>              Override model sesi ini

Config: ~/.keya/config.json (format v2: providers + activeProvider; config lama flat dimigrasi otomatis, backup .bak)
Env override: KEYA_PROVIDER / KEYA_BASE_URL / KEYA_API_KEY / KEYA_MODEL / KEYA_YOLO=1
Slash di REPL: /help /provider [nama] /model [nama] /models /clear /plan /build /yolo /diff /save /resume /exit`;

const SLASH_HELP = [
  ['/help', 'Bantuan ini'],
  ['/provider', 'List provider'],
  ['/provider <nama>', 'Ganti provider aktif (model ikut provider)'],
  ['/model [nama]', 'Lihat / override model provider aktif'],
  ['/models', 'List model dari provider aktif'],
  ['/clear', 'Bersihkan sesi'],
  ['/plan', 'Mode read-only'],
  ['/build', 'Mode build (ask/yolo)'],
  ['/yolo', 'Toggle mode yolo'],
  ['/diff', 'git diff ringkas'],
  ['/save', 'Simpan sesi'],
  ['/resume', 'Muat sesi terakhir'],
  ['/exit', 'Keluar'],
];
function slashHelpText() {
  const w = Math.max(...SLASH_HELP.map(([c]) => c.length));
  return SLASH_HELP.map(([c, d]) => `  ${c.padEnd(w)}  ${d}`).join('\n');
}

const PRESETS = [
  ['9Router publik', 'https://9router.keikanasygor.biz.id/v1'],
  ['9Router lokal', 'http://127.0.0.1:20128/v1'],
  ['Nulla', 'https://nulla.us.ci/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
  ['Manual', ''],
];

function printProviders(store) {
  const names = Object.keys(store.providers);
  if (!names.length) return console.log('(belum ada provider — keya provider add)');
  for (const n of names) {
    const p = store.providers[n];
    const mark = n === store.activeProvider ? '*' : ' ';
    console.log(`${mark} ${n}  model=${p.model}  ${p.baseURL}  apiKey=${maskKey(p.apiKey)}`);
  }
}

function flagVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function askAll(questions) {
  // Antrean berbasis event 'line': aman untuk terminal interaktif maupun input pipa.
  const rl = readline.createInterface({ input: process.stdin });
  const queue = [];
  const waiters = [];
  let closed = false;
  rl.on('line', l => { if (waiters.length) waiters.shift()(l); else queue.push(l); });
  rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
  const next = () => new Promise(res => {
    if (queue.length) return res(queue.shift());
    if (closed) return res('');
    waiters.push(res);
  });
  return (async () => {
    const answers = {};
    for (const [key, label] of questions) {
      process.stdout.write(label);
      answers[key] = (await next()).trim();
    }
    rl.close();
    return answers;
  })();
}

async function cmdProvider(args) {
  const sub = args[0];
  const store = loadStore();
  if (!sub || sub === 'list') return printProviders(store);
  if (sub === 'use') {
    const name = args[1];
    if (!name || !store.providers[name]) { console.error('Provider tidak ditemukan: ' + (name || '')); process.exitCode = 1; return; }
    store.activeProvider = name;
    saveStore(store);
    return console.log('Provider aktif: ' + name);
  }
  if (sub === 'remove') {
    const name = args[1];
    const force = args.includes('--force');
    if (!name || !store.providers[name]) { console.error('Provider tidak ditemukan: ' + (name || '')); process.exitCode = 1; return; }
    if (name === store.activeProvider && !force) { console.error(`Provider "${name}" sedang aktif — pakai --force untuk menghapus.`); process.exitCode = 1; return; }
    delete store.providers[name];
    if (store.activeProvider === name) store.activeProvider = Object.keys(store.providers)[0] || null;
    saveStore(store);
    return console.log('Provider dihapus: ' + name);
  }
  if (sub === 'add') {
    let name = flagVal(args, '--name');
    let baseURL = flagVal(args, '--base-url');
    let apiKey = flagVal(args, '--api-key');
    let model = flagVal(args, '--model');
    if (!name || !baseURL || !model) {
      console.log('Preset baseURL:');
      PRESETS.forEach(([label, url], i) => console.log(`  ${i + 1}) ${label}${url ? ' — ' + url : ''}`));
      const a = await askAll([
        ['name', 'Nama provider: '],
        ['preset', 'Pilih preset (1-6): '],
        ['baseURL', 'baseURL (Enter = pakai preset): '],
        ['apiKey', 'apiKey (boleh kosong): '],
        ['model', 'Model: '],
      ]);
      name = name || a.name;
      const preset = PRESETS[parseInt(a.preset, 10) - 1] || PRESETS[5];
      baseURL = baseURL || a.baseURL || preset[1];
      apiKey = apiKey ?? a.apiKey;
      model = model || a.model;
    }
    if (!name || !baseURL || !model) { console.error('name, baseURL, dan model wajib diisi.'); process.exitCode = 1; return; }
    store.providers[name] = { baseURL: String(baseURL).replace(/\/+$/, ''), apiKey: apiKey || '', model };
    if (!store.activeProvider) store.activeProvider = name;
    saveStore(store);
    return console.log(`Provider "${name}" tersimpan. Aktifkan: keya provider use ${name}`);
  }
  console.error('Sub-perintah provider tidak dikenal: ' + sub);
  process.exitCode = 1;
}

function parseFlags(argv) {
  const flags = { yolo: process.env.KEYA_YOLO === '1', plan: false, model: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yolo') flags.yolo = true;
    else if (argv[i] === '--plan') flags.plan = true;
    else if (argv[i] === '--model') flags.model = argv[++i];
    else rest.push(argv[i]);
  }
  return { flags, rest };
}

function saveSession(messages) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const file = path.join(SESSIONS_DIR, new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(file, JSON.stringify(messages, null, 2));
  return file;
}

function loadLastSession() {
  const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json')).sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, files[files.length - 1]), 'utf8'));
}

async function cmdRun(prompt, cfg, flags, cwd) {
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: false, auto: false, ask: async () => 'n' };
  const messages = [{ role: 'system', content: systemPrompt(cwd) }, { role: 'user', content: prompt }];
  const ctrl = new AbortController();
  process.on('SIGINT', () => ctrl.abort());
  try {
    await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal });
    saveSession(messages);
  } catch (e) {
    if (e.name === 'AbortError') console.error('\n[dibatalkan]');
    else { console.error('Error: ' + e.message); process.exitCode = 1; }
  }
}

async function repl(cfg, flags, cwd) {
  const gate = {
    mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask',
    interactive: true, auto: false,
    ask: null, // diisi setelah rl dibuat
  };
  let messages = [{ role: 'system', content: systemPrompt(cwd) }];
  const promptStr = ui.enabled ? C.boldCyan('keya ❯ ') : 'keya> ';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: promptStr });
  gate.ask = summary => new Promise(resolve => {
    console.log('\n' + ui.panel('⚠ Izin diperlukan', summary));
    rl.question('[y]a / [n]o / [a]uto sesi ini > ', a => {
      a = a.trim().toLowerCase();
      resolve(a === 'a' ? 'a' : a === 'y' || a === 'ya' ? 'y' : 'n');
    });
  });

  let ctrl = null;
  process.on('SIGINT', () => {
    if (ctrl) { ctrl.abort(); console.log('\n[dibatalkan]'); }
    else { console.log('\nSampai jumpa.'); process.exit(0); }
  });

  console.log(ui.banner({ version: VERSION, provider: cfg.provider, model: cfg.model, mode: gate.mode, cwd }));
  console.log(C.dim('/help untuk slash commands'));
  rl.prompt();

  rl.on('line', async line => {
    const input = line.trim();
    if (!input) return rl.prompt();
    if (input.startsWith('/')) {
      const [cmd, ...args] = input.slice(1).split(/\s+/);
      try {
        if (cmd === 'exit' || cmd === 'quit') return rl.close();
        else if (cmd === 'help') console.log(slashHelpText());
        else if (cmd === 'provider') {
          if (!args[0]) printProviders(loadStore());
          else {
            const store = loadStore();
            const p = store.providers[args[0]];
            if (!p) console.log('Provider tidak ditemukan: ' + args[0]);
            else {
              store.activeProvider = args[0];
              saveStore(store);
              cfg.provider = args[0]; cfg.activeProvider = args[0];
              cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = p.model;
              cfg.providers = store.providers;
              console.log(`[provider aktif: ${args[0]} · model ${p.model}]`);
            }
          }
        }
        else if (cmd === 'model') { if (args[0]) { cfg.model = args[0]; } console.log('model: ' + cfg.model); }
        else if (cmd === 'models') console.log((await listModels(cfg)).join('\n'));
        else if (cmd === 'clear') { messages = [{ role: 'system', content: systemPrompt(cwd) }]; console.log('[sesi dibersihkan]'); }
        else if (cmd === 'plan') { gate.mode = 'plan'; console.log('[mode PLAN — read-only]'); }
        else if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; console.log('[mode BUILD — ' + gate.mode + ']'); }
        else if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; console.log('[yolo: ' + gate.mode + ']'); }
        else if (cmd === 'diff') console.log(await runBash(cwd, 'git diff --stat; git diff | head -c 4000'));
        else if (cmd === 'save') console.log('[tersimpan] ' + saveSession(messages));
        else if (cmd === 'resume') {
          const last = loadLastSession();
          if (last) { messages = last; console.log('[sesi terakhir dimuat: ' + last.length + ' pesan]'); }
          else console.log('[belum ada sesi tersimpan]');
        } else console.log('Slash tidak dikenal: /' + cmd);
      } catch (e) { console.error('Error: ' + e.message); }
      return rl.prompt();
    }
    messages.push({ role: 'user', content: input });
    ctrl = new AbortController();
    try {
      await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal });
      saveSession(messages);
    } catch (e) {
      if (e.name !== 'AbortError') console.error('Error: ' + e.message);
    } finally { ctrl = null; }
    rl.prompt();
  });
  rl.on('close', () => process.exit(0));
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) return console.log(HELP);
  if (argv.includes('--version') || argv.includes('-v')) return console.log(VERSION);
  if (argv[0] === 'provider') return cmdProvider(argv.slice(1));
  const { flags, rest } = parseFlags(argv);
  const cfg = loadConfig();
  if (flags.model) cfg.model = flags.model;
  const cwd = process.cwd();

  if (rest[0] === 'config') return console.log(JSON.stringify(publicConfig(cfg), null, 2));
  if (rest[0] === 'models') {
    try { console.log((await listModels(cfg)).join('\n')); }
    catch (e) { console.error('Error: ' + e.message); process.exitCode = 1; }
    return;
  }
  if (rest[0] === 'run') {
    const prompt = rest.slice(1).join(' ');
    if (!prompt) { console.error('Pakai: keya run "<prompt>"'); process.exitCode = 1; return; }
    return cmdRun(prompt, cfg, flags, cwd);
  }
  if (rest.length) { console.error('Perintah tidak dikenal. Lihat keya --help'); process.exitCode = 1; return; }
  return repl(cfg, flags, cwd);
}

main().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
