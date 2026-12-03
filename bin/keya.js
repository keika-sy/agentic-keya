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
const { Tui } = require('../lib/tui');

const VERSION = require('../package.json').version;

const HELP = `Agentic Keya v${VERSION} — coding agent clean untuk terminal (Termux/Linux)

Pakai:
  keya                        REPL interaktif (tampilan simpel)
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
  --dashboard                 Dashboard TUI full-screen (opsional)
  --simple                    Sama seperti default sekarang (diterima, no-op)
  --model <nama>              Override model sesi ini

Config: ~/.keya/config.json (format v2: providers + activeProvider; config lama flat dimigrasi otomatis, backup .bak)
Env override: KEYA_PROVIDER / KEYA_BASE_URL / KEYA_API_KEY / KEYA_MODEL / KEYA_YOLO=1 / KEYA_SIMPLE=1 / KEYA_DASHBOARD=1 / KEYA_IDLE_TIMEOUT_MS (timeout diam provider, default 60000)
REPL default: tampilan simpel linear. Dashboard TUI (MONITORING kiri, EKSEKUSI kanan, CHAT bawah) opt-in via --dashboard / KEYA_DASHBOARD=1. Di dashboard: PgUp/PgDn scroll chat, ↑/↓ riwayat, Ctrl+L redraw.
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

function providersText(store) {
  const names = Object.keys(store.providers);
  if (!names.length) return '(belum ada provider — keya provider add)';
  return names.map(n => {
    const p = store.providers[n];
    const mark = n === store.activeProvider ? '*' : ' ';
    return `${mark} ${n}  model=${p.model}  ${p.baseURL}  apiKey=${maskKey(p.apiKey)}`;
  }).join('\n');
}
function printProviders(store) { console.log(providersText(store)); }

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
  const flags = { yolo: process.env.KEYA_YOLO === '1', plan: false, model: null, simple: process.env.KEYA_SIMPLE === '1', dashboard: process.env.KEYA_DASHBOARD === '1' };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yolo') flags.yolo = true;
    else if (argv[i] === '--plan') flags.plan = true;
    else if (argv[i] === '--dashboard') flags.dashboard = true;
    else if (argv[i] === '--simple') flags.simple = true;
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

// Proses satu slash command. ctx: { cfg, gate, cwd, getMessages, setMessages }
// Return: { handled, exit, output }
async function processSlash(input, ctx) {
  const { cfg, gate, cwd } = ctx;
  const [cmd, ...args] = input.slice(1).split(/\s+/);
  if (cmd === 'exit' || cmd === 'quit') return { handled: true, exit: true, output: '' };
  if (cmd === 'help') return { handled: true, output: slashHelpText() };
  if (cmd === 'provider') {
    if (!args[0]) return { handled: true, output: providersText(loadStore()) };
    const store = loadStore();
    const p = store.providers[args[0]];
    if (!p) return { handled: true, output: 'Provider tidak ditemukan: ' + args[0] };
    store.activeProvider = args[0];
    saveStore(store);
    cfg.provider = args[0]; cfg.activeProvider = args[0];
    cfg.baseURL = p.baseURL; cfg.apiKey = p.apiKey || ''; cfg.model = p.model;
    cfg.providers = store.providers;
    return { handled: true, output: `[provider aktif: ${args[0]} · model ${p.model}]` };
  }
  if (cmd === 'model') { if (args[0]) cfg.model = args[0]; return { handled: true, output: 'model: ' + cfg.model }; }
  if (cmd === 'models') return { handled: true, output: (await listModels(cfg)).join('\n') };
  if (cmd === 'clear') { ctx.setMessages([{ role: 'system', content: systemPrompt(cwd) }]); return { handled: true, output: '[sesi dibersihkan]' }; }
  if (cmd === 'plan') { gate.mode = 'plan'; return { handled: true, output: '[mode PLAN — read-only]' }; }
  if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; return { handled: true, output: '[mode BUILD — ' + gate.mode + ']' }; }
  if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; return { handled: true, output: '[yolo: ' + gate.mode + ']' }; }
  if (cmd === 'diff') return { handled: true, output: await runBash(cwd, 'git diff --stat; git diff | head -c 4000') };
  if (cmd === 'save') return { handled: true, output: '[tersimpan] ' + saveSession(ctx.getMessages()) };
  if (cmd === 'resume') {
    let last = null;
    try { last = loadLastSession(); } catch {}
    if (last) { ctx.setMessages(last); return { handled: true, output: '[sesi terakhir dimuat: ' + last.length + ' pesan]' }; }
    return { handled: true, output: '[belum ada sesi tersimpan]' };
  }
  return { handled: true, output: 'Slash tidak dikenal: /' + cmd };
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
    const first = String(summary).split('\n')[0].replace(/^(\w+): /, '$1 — ');
    console.log('\n' + C.yellow('⚠ izin: ' + first));
    rl.question('[y]a/[n]o/[a]uto > ', a => {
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
  rl.prompt();

  rl.on('line', async line => {
    const input = line.trim();
    if (!input) return rl.prompt();
    if (input.startsWith('/')) {
      try {
        const r = await processSlash(input, { cfg, gate, cwd, getMessages: () => messages, setMessages: m => { messages = m; } });
        if (r.exit) return rl.close();
        if (r.output) console.log(r.output);
      } catch (e) { console.error(C.red('✗ ' + e.message)); }
      return rl.prompt();
    }
    messages.push({ role: 'user', content: input });
    ctrl = new AbortController();
    try {
      await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal });
      saveSession(messages);
    } catch (e) {
      if (e.name !== 'AbortError') console.error(C.red('✗ ' + e.message));
    } finally { ctrl = null; }
    console.log('');
    rl.prompt();
  });
  rl.on('close', () => process.exit(0));
}

async function replTui(cfg, flags, cwd) {
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: true, auto: false, ask: null };
  let messages = [{ role: 'system', content: systemPrompt(cwd) }];
  let ctrl = null;
  let exited = false;
  const tui = new Tui({
    version: VERSION,
    cfg,
    cwd,
    getMode: () => gate.mode,
    onCtrlC: () => {
      if (ctrl) { ctrl.abort(); tui.addChat('system', '[dibatalkan]'); }
      else { tui.stop(); process.exit(0); }
    },
    onExit: () => { exited = true; },
    onLine: async (input) => {
      if (input.startsWith('/')) {
        try {
          const r = await processSlash(input, { cfg, gate, cwd, getMessages: () => messages, setMessages: m => { messages = m; } });
          if (r.exit) return 'exit';
          if (r.output) tui.addChat('system', r.output);
        } catch (e) { tui.addChat('system', 'Error: ' + e.message); }
        return;
      }
      tui.addChat('user', input);
      messages.push({ role: 'user', content: input });
      ctrl = new AbortController();
      try {
        await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal, renderer: tui });
        saveSession(messages);
      } catch (e) {
        if (e.name !== 'AbortError') tui.addChat('system', 'Error: ' + e.message);
        tui.setStatus('idle');
      } finally { ctrl = null; }
    },
  });
  gate.ask = async (summary) => {
    const raw = await tui.waitPermission(summary);
    const a = String(raw).trim().toLowerCase();
    return a === 'a' ? 'a' : a === 'y' || a === 'ya' ? 'y' : 'n';
  };
  tui.addChat('system', '/help untuk slash commands · PgUp/PgDn scroll chat · Ctrl+C batal/keluar');
  try {
    tui.start();
    // Tahan proses sampai /exit atau Ctrl+C (keduanya memanggil process.exit / onExit).
    await new Promise(resolve => {
      const iv = setInterval(() => { if (exited || tui.stopped) { clearInterval(iv); resolve(); } }, 100);
    });
  } finally {
    tui.stop();
  }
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
  // v0.4.0 "Simpel": default = REPL linear simpel. Dashboard opt-in saja.
  if (flags.dashboard && process.stdout.isTTY && process.stdin.isTTY) return replTui(cfg, flags, cwd);
  return repl(cfg, flags, cwd);
}

main().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
